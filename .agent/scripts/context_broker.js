#!/usr/bin/env node
/**
 * context_broker.js — Tribunal Kit Context Density Broker
 * =========================================================
 * "Focus without Compromise" — Intelligent skill selection for all model sizes.
 *
 * Philosophy:
 *   This is NOT a filter that removes context. It is a PRIORITIZER that
 *   ensures the most relevant rules occupy the highest-attention positions
 *   in the AI's context window. Supplementary context is condensed, not cut.
 *
 *   For LARGER models (Claude Opus, Gemini 2.5 Pro, GPT-4o):
 *     → Level 0 (Essential) skills are injected with full fidelity at the top.
 *     → Level 1 (Supplementary) skills are condensed to their key rules only.
 *     → Nothing is removed — the model gets everything, ordered optimally.
 *
 *   For SMALLER/FASTER models (Gemini Flash, GPT-4o-mini):
 *     → Only Level 0 (Essential) skills are included.
 *     → This prevents context overflow and attention dilution.
 *     → Quality gates remain uncompromised — just fewer rules to track.
 *
 * Tiered Context Priority:
 *   Level 0 — Essential:     Top matches, full SKILL.md text, injected first
 *   Level 1 — Supplementary: Medium matches, condensed to "key rules" section
 *   Level 2 — Available:     Low matches, listed by name only (for reference)
 *
 * Scoring Algorithm:
 *   - Task keyword TF-IDF match against skill frontmatter + description
 *   - File type affinity (e.g., .tsx → react-specialist gets +2 boost)
 *   - Domain tag match (e.g., "sql" in task → sql-pro gets +3 boost)
 *   - Recency boost: skills referenced in the last 3 sessions rank higher
 *   - Tribunal alignment: skills matching active reviewers rank higher
 *
 * Usage:
 *   node .agent/scripts/context_broker.js --task "Build a login API with JWT"
 *   node .agent/scripts/context_broker.js --task "Design a premium landing page" --file Login.tsx
 *   node .agent/scripts/context_broker.js --task "..." --model large --output json
 *   node .agent/scripts/context_broker.js --task "..." --model small --output names
 *   node .agent/scripts/context_broker.js demo
 *
 * Output modes:
 *   report  (default) — human-readable tiered selection report
 *   json             — JSON with tiered skill lists
 *   names            — newline-separated skill names only (for piping)
 *   prompt           — full injected prompt text ready for an LLM
 */

'use strict';

const { requireKit } = require('./_kit');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { extractIntent, matchesTokenBoundary, detectTaskContext } = require('./intent_extractor');
const {
  stripBoilerplateLossless,
  extractKeyRulesDomain,
  buildProgressiveSkillLayers,
} = requireKit('src/context/markdown_section_parser');
const { countTokens } = requireKit('src/context/token_accounting');
const {
  CONTEXT_PROFILES,
  selectContextProfile,
  ensureBalancedFences,
  measureComposition,
  estimateHeuristicTokens,
  createExpansionState,
  planExpansion,
} = requireKit('src/context/adaptive_profiles');

// ── Colours & Shared Utilities ────────────────────────────────────────────────
const { GREEN, YELLOW, CYAN, RED, BOLD, DIM, RESET } = require('./_colors');
const { findAgentDir } = require('./_utils');

/**
 * Attempt native Rust context resolution for sub-15ms execution
 */
function loadWrapperModule() {
  return requireKit('bin/wrapper');
}

function resolveUnquarantinedBinary(command) {
  if (
    process.env.TK_DISABLE_RUST === '1' ||
    process.env.TRIBUNAL_FORCE_JS === '1' ||
    process.env.TRIBUNAL_FORCE_JS === 'true'
  ) {
    return null;
  }
  const wrapper = loadWrapperModule();
  if (wrapper) {
    if (
      (typeof wrapper.isCommandQuarantined === 'function' &&
        wrapper.isCommandQuarantined(command)) ||
      (wrapper.QUARANTINED_NATIVE_COMMANDS && wrapper.QUARANTINED_NATIVE_COMMANDS.has(command))
    ) {
      return null;
    }
    if (wrapper.RUST_COMMANDS && !wrapper.RUST_COMMANDS.has(command)) {
      return null;
    }
  }
  try {
    const { getBinaryPath } = require('./_utils');
    return getBinaryPath();
  } catch (_) {
    return null;
  }
}

function tryNativeContextBroker(repoPath, targetFile) {
  const bin = resolveUnquarantinedBinary('context-broker');
  if (!bin) return null;

  try {
    const args = ['context-broker', '--repo-path', repoPath];
    if (targetFile) args.push('--target-file', targetFile);
    const out = execFileSync(bin, args, {
      encoding: 'utf8',
      timeout: 30000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (out && out.trim().startsWith('{')) {
      return JSON.parse(out);
    }
  } catch (_) {
    // fallback
  }
  return null;
}

// ── Domain → Skill affinity map ───────────────────────────────────────────────
// Keywords in the user's task that strongly indicate specific skills.
// Higher weight = stronger signal.
const DOMAIN_AFFINITIES = [
  // Backend / API
  {
    keywords: ['api', 'rest', 'route', 'endpoint', 'handler', 'express', 'fastapi', 'hono'],
    skills: ['api-patterns', 'nodejs-best-practices', 'error-resilience'],
    agentHandoffs: ['backend-specialist'],
    weight: 3,
  },
  // Database
  {
    keywords: [
      'sql',
      'query',
      'database',
      'prisma',
      'drizzle',
      'orm',
      'postgres',
      'mysql',
      'schema',
    ],
    skills: ['database-design', 'sql-pro', 'supabase-postgres-best-practices'],
    weight: 3,
  },
  // Authentication
  {
    keywords: ['auth', 'jwt', 'login', 'oauth', 'session', 'password', 'token', 'rbac'],
    skills: ['authentication-best-practices', 'vulnerability-scanner', 'api-security-auditor'],
    weight: 3,
  },
  // React / Next.js
  {
    keywords: [
      'react',
      'next',
      'nextjs',
      'component',
      'hook',
      'jsx',
      'tsx',
      'server component',
      'server action',
    ],
    skills: ['react-specialist', 'nextjs-react-expert', 'frontend-design'],
    weight: 3,
  },
  // Frontend / UI
  {
    keywords: [
      'ui',
      'design',
      'landing',
      'page',
      'layout',
      'responsive',
      'tailwind',
      'css',
      'style',
    ],
    skills: ['frontend-design', 'ui-ux-pro-max', 'tailwind-patterns', 'web-design-guidelines'],
    weight: 2,
  },
  // Animation / Motion
  {
    keywords: ['animation', 'gsap', 'framer', 'motion', 'scroll', 'transition', 'parallax'],
    skills: ['motion-engineering', 'framer-motion-expert', 'gsap-core', 'gsap-scrolltrigger'],
    weight: 3,
  },
  // AI / LLM
  {
    keywords: [
      'llm',
      'openai',
      'anthropic',
      'gemini',
      'embedding',
      'ai',
      'rag',
      'vector',
      'chat',
      'prompt',
    ],
    skills: ['llm-engineering', 'ai-prompt-injection-defense', 'agentic-patterns'],
    weight: 3,
  },
  // Security
  {
    keywords: [
      'security',
      'xss',
      'injection',
      'owasp',
      'vulnerability',
      'csrf',
      'sanitize',
      'audit',
    ],
    skills: ['vulnerability-scanner', 'api-security-auditor', 'authentication-best-practices'],
    weight: 3,
  },
  // Testing
  {
    keywords: ['test', 'spec', 'jest', 'vitest', 'playwright', 'unit test', 'e2e', 'mock'],
    skills: ['testing-patterns', 'playwright-best-practices', 'tdd-workflow'],
    weight: 3,
  },
  // Performance
  {
    keywords: ['performance', 'optimize', 'bundle', 'cache', 'speed', 'slow', 'lighthouse', 'cwv'],
    skills: ['performance-profiling', 'motion-engineering', 'edge-computing'],
    weight: 2,
  },
  // Responsive Web (CSS viewports, NOT native mobile apps)
  {
    keywords: [
      'responsive',
      'mobile viewports',
      'mobile-responsive',
      'container query',
      'container queries',
      'media query',
      'media queries',
      'fluid typography',
      'fluid layout',
      'phone browser',
    ],
    skills: ['ui-responsive-engineer', 'ui-layout-and-composition-engineer', 'adapt'],
    weight: 4,
  },
  // Native Mobile (strictly native iOS/Android/React Native/Expo/SwiftUI)
  {
    keywords: [
      'react native',
      'expo',
      'expo router',
      'ios app',
      'android app',
      'native mobile',
      'haptic checkout',
      'swiftui',
      'dynamic type',
      'checkout sheet',
    ],
    skills: ['building-native-ui', 'mobile-design', 'expo-router-v4', 'swiftui-expert'],
    weight: 4,
  },
  // Edge AI / On-Device Mobile ML
  {
    keywords: ['coreml', 'tflite', 'onnx', 'executorch', 'on-device classifier', 'on-device ml'],
    skills: ['edge-ai-mobile'],
    weight: 5,
  },
  // Multilingual / RTL / CJK Typography (new specialist)
  {
    keywords: [
      'arabic',
      'hebrew',
      'rtl',
      'bidi',
      'persian',
      'farsi',
      'urdu',
      'cjk',
      'japanese',
      'korean',
      'chinese',
      'multilingual',
      'kinsoku',
      'keep-all',
      'niqqud',
      'bilingual',
    ],
    skills: ['ui-multilingual-typography', 'i18n-localization', 'ui-typography-specialist'],
    weight: 5,
  },
  // Procedural WebGL / GLSL Shader & Creative Canvas (strictly scoped)
  {
    keywords: [
      'webgl',
      'webgl2',
      'glsl',
      'fragment shader',
      'vertex shader',
      'shader canvas',
      'procedural grain',
      'noise texture',
      'particle field',
      'generative canvas',
      'webglcontextlost',
    ],
    skills: ['ui-shader-and-creative-canvas'],
    weight: 6,
  },
  // Technical Illustration / Isometric / Dimetric Diagrams (new specialist)
  {
    keywords: [
      'isometric',
      'dimetric',
      'axonometric',
      'architecture diagram',
      'topology diagram',
      'topology illustration',
      'infrastructure diagram',
      'network diagram',
      'painter depth',
      'occlusion order',
      'svg diagram',
    ],
    skills: ['ui-technical-illustration-engineer'],
    weight: 6,
  },
  // Quantitative Data Visualization & Observability Charts (new specialist)
  {
    keywords: [
      'time-series',
      'time series',
      'bar chart',
      'line chart',
      'area chart',
      'scatter chart',
      'heatmap',
      'histogram',
      'delta bars',
      'diverging',
      'okabe-ito',
      'vega-lite',
      'recharts',
      'echarts',
      'observability dashboard',
      'metrics visualization',
      'data table fallback',
    ],
    skills: ['ui-data-visualization-engineer', 'ui-performance-engineer'],
    weight: 5,
  },
  // Ethical Conversion Psychology & Transparent Pricing (new specialist)
  {
    keywords: [
      'pricing page',
      'pricing',
      'checkout',
      'cancellation flow',
      'dark patterns',
      'hidden fees',
      'renewal terms',
      'guardrail metrics',
      'subscription tiers',
      'billing comparison',
    ],
    skills: ['ui-conversion-psychology', 'pricing-page'],
    weight: 5,
  },
  // Brownfield Redesign & Legacy Preservation
  {
    keywords: [
      'brownfield',
      'legacy',
      'redesign',
      'data-testid',
      'preserve routes',
      'preserving routes',
      'existing account settings',
      'existing pricing',
    ],
    skills: ['redesign-skill', 'ui-design-system-migration-engineer', 'enhance'],
    weight: 5,
  },
  // State-Heavy Interactive UI Components
  {
    keywords: [
      'table filters',
      'status badges',
      'rotation dialogs',
      'inline error',
      'error recovery',
      'dense tables',
      'loading/empty/error',
      'offline',
      'focus trap',
    ],
    skills: ['ui-component-state-engineer', 'ui-accessibility-engineer', 'harden'],
    weight: 4,
  },
  // DevOps / CI
  {
    keywords: ['docker', 'ci', 'cd', 'deploy', 'pipeline', 'k8s', 'kubernetes', 'github actions'],
    skills: ['devops-engineer', 'deployment-procedures', 'observability'],
    weight: 2,
  },
  // Real-time
  {
    keywords: ['realtime', 'websocket', 'sse', 'socket', 'live', 'multiplayer', 'collaborative'],
    skills: ['realtime-patterns', 'error-resilience'],
    weight: 3,
  },
  // TypeScript
  {
    keywords: ['typescript', 'type', 'generic', 'interface', 'satisfies', 'zod', 'pydantic'],
    skills: ['typescript-advanced', 'data-validation-schemas'],
    weight: 2,
  },
  // Python
  {
    keywords: ['python', 'fastapi', 'django', 'flask', 'pydantic', 'asyncio'],
    skills: ['python-pro', 'python-patterns'],
    weight: 3,
  },
  // Architecture
  {
    keywords: [
      'architecture',
      'refactor',
      'clean',
      'solid',
      'design pattern',
      'monorepo',
      'microservice',
    ],
    skills: ['architecture', 'clean-code', 'monorepo-management'],
    weight: 2,
  },
  // C# / .NET
  {
    keywords: ['csharp', 'c#', 'dotnet', '.net', 'blazor', 'aspnet', 'entity framework'],
    skills: ['csharp-developer'],
    weight: 3,
  },
  // AI Agent Security & Governance
  {
    keywords: [
      'prompt injection',
      'jailbreak',
      'mcp security',
      'tool permission',
      'data leakage',
      'agent shield',
      'agent threat model',
      'execution safety',
      'untrusted content',
    ],
    skills: [
      'agent-execution-safety-auditor',
      'agent-tool-permission-auditor',
      'ai-prompt-injection-defense',
      'ai-data-leakage-auditor',
      'ai-agent-threat-modeler',
      'agentshield-security',
    ],
    weight: 3,
  },
  // Agent Runtime Reliability & Recovery
  {
    keywords: [
      'circuit breaker',
      'checkpoint',
      'retry',
      'timeout',
      'idempotency',
      'backoff',
      'fault injection',
      'runtime failure',
      'state machine',
      'deadlock',
      'cancellation',
    ],
    skills: [
      'agent-fallback-and-degradation-auditor',
      'agent-fault-injection-engineer',
      'agent-recovery-and-resume-auditor',
      'agent-retry-and-idempotency-auditor',
      'agent-runtime-reliability-auditor',
      'agent-state-machine-integrity-auditor',
      'error-resilience',
    ],
    weight: 3,
  },
  // Software Verification & Formal Methods
  {
    keywords: [
      'contract',
      'invariant',
      'formal spec',
      'differential testing',
      'metamorphic',
      'mutation testing',
      'property-based testing',
      'pact',
      'consumer-driven contract',
      'fuzz testing',
    ],
    skills: [
      'api-contract-verification-auditor',
      'api-contract-testing',
      'api-fuzz-testing',
      'differential-and-metamorphic-testing-auditor',
      'formal-specification-auditor',
      'mutation-testing-auditor',
      'property-based-testing-engineer',
      'verification-before-completion',
    ],
    weight: 3,
  },
  // Supply Chain Intelligence & Dependency Audit
  {
    keywords: [
      'sbom',
      'spdx',
      'cyclonedx',
      'malicious package',
      'typosquatting',
      'dependency confusion',
      'registry security',
      'license compliance',
      'dependency drift',
      'supply chain',
    ],
    skills: [
      'artifact-and-release-integrity-auditor',
      'build-and-ci-supply-chain-auditor',
      'dependency-confusion-and-registry-security-auditor',
      'dependency-maintenance-and-abandonment-auditor',
      'dependency-provenance-and-integrity-auditor',
      'license-compliance-and-policy-auditor',
      'malicious-package-and-typosquatting-auditor',
      'sbom-generation-and-validation-auditor',
    ],
    weight: 3,
  },
  // UI Design Engineering & Design Systems
  {
    keywords: [
      'design token',
      'design system',
      '8pt grid',
      'spatial layout',
      'color harmony',
      'typography scale',
      'art direction',
      'visual defect',
      'design debt',
      'magic number',
      'microcopy',
      'optical balance',
      'tailwind v4',
      'locked tokens',
      'design.md',
    ],
    skills: [
      'ui-design-system-engineer',
      'ui-design-director',
      'ui-layout-and-composition-engineer',
      'better-colors',
      'ui-accessibility-engineer',
      'ui-component-state-engineer',
    ],
    weight: 4,
  },
  // UI Landing Pages, Editorial & Creative Direction
  {
    keywords: [
      'landing page',
      'marketing page',
      'storefront',
      'editorial',
      'long-form',
      'magazine',
      'agency portfolio',
      'portfolio',
      'creative direction',
    ],
    skills: [
      'landing-page',
      'ui-creative-direction-engineer',
      'ui-layout-and-composition-engineer',
      'ui-typography-specialist',
    ],
    weight: 4,
  },
  // UI Typography & Script Layout
  {
    keywords: [
      'typography',
      'font pairing',
      'type scale',
      'line breaking',
      'cjk',
      'japanese',
      'arabic',
      'hebrew',
      'rtl',
      'bidi',
      'multilingual',
    ],
    skills: ['ui-typography-specialist', 'better-typography', 'ui-layout-and-composition-engineer'],
    weight: 4,
  },
  // UI Component States, Forms & Micro-components (bug-fix/maintenance safe — no creative director leak)
  {
    keywords: [
      'tooltip',
      'card',
      'button',
      'modal',
      'dialog',
      'alertdialog',
      'form validation',
      'inline error',
      'focus-visible',
      'currency formatting',
    ],
    skills: [
      'ui-component-state-engineer',
      'better-colors',
      'ui-accessibility-engineer',
      'better-ui',
    ],
    weight: 4,
  },
  // UI Dashboards, Command Palettes & High-Structure Surfaces
  {
    keywords: [
      'command palette',
      'settings form',
      'financial table',
      'dashboard',
    ],
    skills: [
      'ui-component-state-engineer',
      'ui-design-director',
      'better-colors',
      'ui-accessibility-engineer',
      'better-ui',
    ],
    weight: 4,
  },
  // UI Accessibility & Verification
  {
    keywords: [
      'wcag',
      'a11y',
      'accessibility',
      'accessible',
      'aria',
      'focus trap',
      'focus ring',
      'keyboard',
      'remediation',
    ],
    skills: [
      'ui-accessibility-engineer',
      'ui-component-state-engineer',
      'ui-browser-verification-engineer',
    ],
    weight: 4,
  },
  // UI Motion, ScrollTrigger & Animation
  {
    keywords: [
      'gsap',
      'scrolltrigger',
      'motion-heavy',
      'framer motion',
      'crossfade',
      'prefers-reduced-motion',
      'reduced-motion',
      'animation',
      'rest-pose',
      'scroll chapters',
    ],
    skills: [
      'ui-interaction-motion-engineer',
      'motion-engineering',
      'animation-on-scroll',
      'accessible-animation',
      'gsap-scrolltrigger',
    ],
    weight: 5,
  },
  // UI Pricing & Checkout
  {
    keywords: [
      'pricing page',
      'pricing transparency',
      'checkout',
      'hidden fees',
      'prechecked',
      'cancel hurdles',
      'subscription',
    ],
    skills: ['pricing-page', 'ui-accessibility-engineer', 'ui-component-state-engineer'],
    weight: 4,
  },
  // UI Color Palette & Brand Constraints
  {
    keywords: [
      'brand-mandated',
      'palette',
      'oklch',
      'contrast',
      'fintech',
      'dark obsidian',
      'electric violet',
    ],
    skills: ['better-colors', 'ui-design-system-engineer', 'ui-design-director'],
    weight: 4,
  },
  // HuggingFace & Machine Learning Pipelines
  {
    keywords: [
      'huggingface',
      'safetensors',
      'gguf',
      'transformer',
      'sentence-transformer',
      'lora',
      'fine-tune',
      'sagemaker',
      'gradio',
    ],
    skills: [
      'hf-mem',
      'huggingface-best',
      'huggingface-gradio',
      'huggingface-llm-trainer',
      'transformers-js',
      'trl-training',
      'train-sentence-transformers',
    ],
    weight: 3,
  },
  // Advanced Database & OLAP Engineering
  {
    keywords: [
      'clickhouse',
      'duckdb',
      'olap',
      'pgvector',
      'vector search',
      'rls',
      'multi-tenant',
      'connection pool',
      'concurrency lock',
      'pitr',
    ],
    skills: [
      'clickhouse-olap-engineering',
      'duckdb-analytical-sql',
      'vector-search-pgvector',
      'vector-database-engineering',
      'db-multi-tenant-rls',
      'db-connection-pool-management',
      'db-concurrency-lock-management',
      'db-backup-pitr-recovery',
    ],
    weight: 3,
  },
];

// ── File extension → skill boost map ─────────────────────────────────────────
const EXT_AFFINITIES = {
  '.tsx': ['react-specialist', 'nextjs-react-expert', 'typescript-advanced'],
  '.jsx': ['react-specialist', 'frontend-design'],
  '.ts': ['typescript-advanced', 'nodejs-best-practices'],
  '.vue': ['vue-expert'],
  '.py': ['python-pro', 'python-patterns'],
  '.cs': ['csharp-developer'],
  '.sql': ['sql-pro', 'database-design'],
  '.css': ['tailwind-patterns', 'frontend-design'],
};

// ── Core baseline skills — always available to all model sizes ────────────────
// These are injected for every request at a condensed level.
const BASELINE_SKILLS = ['clean-code', 'systematic-debugging', 'error-resilience'];

// ── Skill catalogue (loaded from disk) ───────────────────────────────────────

/**
 * Parse the YAML frontmatter from a SKILL.md file.
 * Returns { name, description, ... } or null on parse failure.
 * @param {string} content - Full SKILL.md file text
 */
function parseFrontmatter(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  const yaml = match[1];
  const obj = {};
  let currentArrayKey = null;

  for (const line of yaml.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Check if it's an array item
    if (trimmed.startsWith('- ') && currentArrayKey) {
      const val = trimmed
        .slice(2)
        .trim()
        .replace(/^["']|["']$/g, '');
      obj[currentArrayKey].push(val);
      continue;
    }

    const sep = line.indexOf(':');
    if (sep === -1) continue;

    const key = line.slice(0, sep).trim();
    const val = line.slice(sep + 1).trim();

    if (val === '') {
      currentArrayKey = key;
      obj[key] = [];
    } else {
      currentArrayKey = null;
      obj[key] = val.replace(/^["']|["']$/g, '');
    }
  }
  return obj;
}

/**
 * Extract the "key rules" section from a SKILL.md for condensed Level-1 context.
 * Falls back to first 800 chars of content if no section found.
 * @param {string} content
 */
function extractKeyRules(content, options = {}) {
  return extractKeyRulesDomain(content, options);
}

function findReferenceRecursive(dir, targetFile) {
  if (!fs.existsSync(dir)) return null;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isFile() && e.name.toLowerCase() === targetFile.toLowerCase()) {
      return full;
    }
    if (e.isDirectory()) {
      const nested = findReferenceRecursive(full, targetFile);
      if (nested) return nested;
    }
  }
  return null;
}

function splitMarkdownSectionsAtomic(text) {
  const lines = String(text || '').split(/\r?\n/);
  const sections = [];
  let curTitle = 'Preamble';
  let curLines = [];
  let openFence = null;

  for (const line of lines) {
    const f = line.match(/^[ ]{0,3}(`{3,})/);
    if (f) {
      if (!openFence) openFence = f[1];
      else if (f[1].length >= openFence.length) openFence = null;
    }
    if (!openFence && /^#{1,3}\s+/.test(line)) {
      if (curLines.length > 0) {
        sections.push({
          title: curTitle,
          text: curLines.join('\n').trim(),
        });
      }
      curTitle = line.replace(/^#{1,3}\s+/, '').trim();
      curLines = [line];
    } else {
      curLines.push(line);
    }
  }
  if (curLines.length > 0) {
    sections.push({
      title: curTitle,
      text: curLines.join('\n').trim(),
    });
  }
  return sections.filter(s => s.text.length > 0);
}

function loadL3Reference(refName, agentDir = null, options = {}) {
  const resolvedAgentDir = agentDir || findAgentDir();
  const rawRef = String(refName || '').trim().replace(/\\/g, '/');
  if (!rawRef) {
    return { found: false, ref: refName, error: 'EMPTY_REFERENCE_NAME', fallbackSummary: '' };
  }
  // Strict path traversal / root escape guard
  if (
    rawRef.includes('..') ||
    path.isAbsolute(rawRef) ||
    /^[a-zA-Z]:/.test(rawRef) ||
    rawRef.includes('\0')
  ) {
    return {
      found: false,
      ref: refName,
      error: `L3_REFERENCE_OUT_OF_BOUNDS: ${rawRef}`,
      fallbackSummary: `Reference '${rawRef}' rejected by boundary guard; preserve P0/P1 safety & WCAG floor invariants.`,
    };
  }

  const refsRoot = path.resolve(resolvedAgentDir, 'references');
  const cleanRel = rawRef.replace(/^\.?\//, '').replace(/^(?:\.agent\/)?references\//i, '').replace(/\.md$/i, '');
  let candidate = null;
  let refScope = 'global';

  // Optional skill-local `<skillDir>/references/` check first
  if (options.skillDir) {
    const localRoot = path.resolve(options.skillDir, 'references');
    const localCand = path.resolve(localRoot, `${cleanRel}.md`);
    if (localCand.startsWith(localRoot + path.sep) && fs.existsSync(localCand)) {
      try {
        const realRoot = fs.realpathSync(localRoot);
        const realCand = fs.realpathSync(localCand);
        if (realCand.startsWith(realRoot + path.sep)) {
          candidate = realCand;
          refScope = 'skill_local';
        }
      } catch {
        candidate = null;
      }
    }
  }

  if (!candidate) {
    const globalCand = path.resolve(refsRoot, `${cleanRel}.md`);
    if (!globalCand.startsWith(refsRoot + path.sep)) {
      return {
        found: false,
        ref: refName,
        error: `L3_REFERENCE_OUT_OF_BOUNDS: ${rawRef}`,
        fallbackSummary: `Reference '${cleanRel}' escaped references root; preserve P0/P1 safety & WCAG floor invariants.`,
      };
    }
    if (fs.existsSync(globalCand)) {
      try {
        const realRoot = fs.realpathSync(refsRoot);
        const realCand = fs.realpathSync(globalCand);
        if (realCand.startsWith(realRoot + path.sep)) candidate = realCand;
      } catch {
        candidate = null;
      }
    }
  }

  if (!candidate) {
    const bareName = `${path.basename(cleanRel)}.md`;
    const discovered = findReferenceRecursive(refsRoot, bareName);
    if (discovered && path.resolve(discovered).startsWith(refsRoot + path.sep)) {
      candidate = path.resolve(discovered);
    }
  }

  const baseName = path.basename(cleanRel);
  if (!candidate || !fs.existsSync(candidate)) {
    return {
      found: false,
      ref: refName,
      error: `L3_REFERENCE_MISSING: ${cleanRel}`,
      fallbackSummary: `Reference '${baseName}' unavailable on disk; preserve P0/P1 safety & WCAG floor invariants.`,
    };
  }

  const text = fs.readFileSync(candidate, 'utf8');
  const sections = splitMarkdownSectionsAtomic(text);
  const fullTokens = countTokens(text, { model: 'gpt-4o' }).tokens;

  // Section-aware retrieval — NEVER silently slice mid-code-block at 6,000 chars!
  const maxChars =
    options.maxChars === null || options.full === true
      ? text.length + 1
      : typeof options.maxChars === 'number' && Number.isFinite(options.maxChars) && options.maxChars > 0
        ? options.maxChars
        : 24000;

  if (text.length <= maxChars && !options.query && !options.requiredSections) {
    return {
      found: true,
      ref: cleanRel,
      scope: refScope,
      path: candidate,
      content: text,
      fullChars: text.length,
      deliveredChars: text.length,
      truncated: false,
      sectionsIncluded: sections.map(s => s.title),
      sectionsOmitted: [],
      tokens: fullTokens,
      fullTokens,
      tokenizerProvenance: 'HEURISTIC_OFFLINE_ESTIMATE',
    };
  }

  const queryTerms = String(options.query || '')
    .toLowerCase()
    .split(/[^a-z0-9-]+/)
    .filter(t => t.length >= 3);
  const required = (options.requiredSections || []).map(r => String(r).toLowerCase());

  const scored = sections.map((sec, idx) => {
    const low = (sec.title + '\n' + sec.text).toLowerCase();
    const isReq =
      required.some(r => sec.title.toLowerCase().includes(r)) ||
      /\b(?:exception|safety|wcag|precedence|invariant|dark pattern|negative constraint)\b/i.test(sec.title);
    const hits = queryTerms.reduce((acc, qt) => acc + (low.includes(qt) ? 1 : 0), 0);
    const priority = idx === 0 ? 1000 : isReq ? 500 + hits * 10 : hits * 10;
    return { ...sec, idx, isReq, priority };
  });

  const ranked = [...scored].sort((a, b) => b.priority - a.priority || a.idx - b.idx);
  const chosen = [];
  const omitted = [];
  let usedChars = 0;

  for (const s of ranked) {
    const addLen = s.text.length + (chosen.length > 0 ? 2 : 0);
    if (usedChars + addLen <= maxChars) {
      chosen.push(s);
      usedChars += addLen;
    } else if (s.isReq && chosen.length === 0) {
      // Explicit budget error instead of silently chopping a required derivation/code fence
      return {
        found: true,
        ref: cleanRel,
        scope: refScope,
        path: candidate,
        status: 'BUDGET_EXCEEDED_MANDATORY',
        content: '',
        fullChars: text.length,
        deliveredChars: 0,
        truncated: false,
        sectionsIncluded: [],
        sectionsOmitted: sections.map(x => x.title),
        reason: `Required section '${s.title}' (${s.text.length} chars) exceeds maxChars=${maxChars}; refused mid-fence truncation.`,
        tokens: 0,
        fullTokens,
        tokenizerProvenance: 'HEURISTIC_OFFLINE_ESTIMATE',
      };
    } else {
      omitted.push(s);
    }
  }

  chosen.sort((a, b) => a.idx - b.idx);
  omitted.sort((a, b) => a.idx - b.idx);
  const assembled = chosen.map(s => s.text).join('\n\n');

  return {
    found: true,
    ref: cleanRel,
    scope: refScope,
    path: candidate,
    status: omitted.length > 0 ? 'SECTION_FILTERED' : 'FULL',
    content: assembled,
    fullChars: text.length,
    deliveredChars: assembled.length,
    truncated: omitted.length > 0,
    sectionsIncluded: chosen.map(s => s.title),
    sectionsOmitted: omitted.map(s => s.title),
    tokens: countTokens(assembled, { model: 'gpt-4o' }).tokens,
    fullTokens,
    tokenizerProvenance: 'HEURISTIC_OFFLINE_ESTIMATE',
  };
}

let _loadedSkillsCache = null;
let _loadedSkillsAgentDir = null;

/**
 * Load all skills from .agent/skills/ directory.
 * Returns an array of { name, file, frontmatter, content, keyRules, tokens } objects.
 * @param {string} agentDir
 */
function loadSkills(agentDir, options = {}) {
  const noCache = options && options.noCache === true;
  if (!noCache && _loadedSkillsCache && _loadedSkillsAgentDir === agentDir) {
    return _loadedSkillsCache;
  }

  const responsibilities = {};

  const skillsDir = path.join(agentDir, 'skills');
  if (!fs.existsSync(skillsDir)) return [];

  const skills = [];
  const entries = fs.readdirSync(skillsDir, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillFile = path.join(skillsDir, entry.name, 'SKILL.md');
    if (!fs.existsSync(skillFile)) continue;

    try {
      let content = fs.readFileSync(skillFile, 'utf8');

      content = content.trim();

      const frontmatter = parseFrontmatter(content) || {};
      const keyRules = extractKeyRules(content);
      const description = frontmatter.description || '';
      const triggers = frontmatter.trigger || [];
      const skillText = (entry.name + ' ' + description).toLowerCase();
      const tokens = new Set(tokenize(skillText));

      skills.push({
        name: entry.name,
        file: skillFile,
        frontmatter,
        content,
        keyRules,
        description,
        triggers,
        tokens,
        responsibility: responsibilities[entry.name] || {},
      });
    } catch {
      // Skip unreadable skills silently
    }
  }

  if (!noCache) {
    _loadedSkillsCache = skills;
    _loadedSkillsAgentDir = agentDir;
  }
  return skills;
}

// ── Scoring engine ────────────────────────────────────────────────────────────

/**
 * Tokenize text into lowercase words (3+ chars).
 * @param {string} text
 * @returns {string[]}
 */
const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'this',
  'that',
  'from',
  'when',
  'what',
  'how',
  'use',
  'using',
  'can',
  'not',
  'you',
  'are',
  'your',
  'has',
  'have',
]);

function tokenize(text) {
  const str =
    typeof text === 'string'
      ? text
      : text && typeof text === 'object'
        ? text.task || text.spec || JSON.stringify(text)
        : String(text || '');
  return (str.match(/\b[a-zA-Z_][a-zA-Z0-9_]{2,}\b/g) || [])
    .map(t => t.toLowerCase())
    .filter(t => !STOP_WORDS.has(t));
}

/**
 * Compute a relevance score for a skill against the user's task.
 *
 * Scoring breakdown:
 *   - Text overlap between task tokens and skill description/name: up to +5
 *   - Domain affinity keyword match: +weight (2 or 3) per match
 *   - File extension affinity: +2 per match
 *   - Baseline skill bonus: +1 (always present)
 *
 * @param {{ name, description, content, tokens }} skill
 * @param {string} task           - Raw task text from the user
 * @param {string[]} fileExts     - File extensions being touched
 * @param {string[]} taskTokens   - Pre-tokenized task
 * @returns {number} score
 */
const GENERIC_NOISE_TRIGGERS = new Set([
  'design',
  'smooth',
  'modern',
  'system',
  'adapt',
  'preview',
  'polish',
  'review',
  'ui',
  'page',
  'web',
  'clean',
  'make',
  'improve',
  'form',
  'data',
  'type',
  'layout',
  'style',
  'test',
  'code',
  'file',
]);

function isUiSkillName(name) {
  return /^(?:ui-|better-|frontend-|landing-|pricing-|tailwind-|react-|nextjs-|vue-|mobile-|expo-|swiftui-|motion-|gsap-|framer-|lottie-|animation-|accessible-|marquee-|masked-|morphing-|progressive-|impeccable|critique|polish|clarify|distill|quieter|bolder|shape|typeset|colorize|delight|harden|adapt|anti-slop|product-aware|web-design|web-quality|baseline-ui|apple-design|swiss-design|svg-animation|shadcn|building-native-ui|compact-landing|company-logos|appflow|create-design-md|extract-design-system|redesign-skill|improve-ui|browser-audit)/i.test(
    String(name || ''),
  );
}

function getProposedSpecialistsAdvisory(taskContext) {
  const advisory = [];
  if (!taskContext || taskContext.isBackendOnly) return advisory;
  let resolveEntityFn = null;
  try {
    resolveEntityFn = requireKit('src/execution/canonical_entity_resolver').resolveEntity;
  } catch {
    resolveEntityFn = null;
  }
  const buildEntry = (id, fallbackInstalledSkill, reason) => {
    const resolvedAgentDir = findAgentDir();
    const ent = resolveEntityFn ? resolveEntityFn(id, { agentDir: resolvedAgentDir }) : null;
    const isInstalled = Boolean(ent && ent.installed === true && ent.valid === true);
    return {
      id,
      entityType: (ent && ent.entityType) || 'proposed_specialist',
      installed: isInstalled,
      status: isInstalled ? 'INSTALLED' : (ent && ent.status) || 'PROPOSED_UNINSTALLED',
      fallbackInstalledSkill: isInstalled ? null : (ent && ent.fallbackOwner) || fallbackInstalledSkill,
      reason,
    };
  };
  if (taskContext.hasMultilingualOrRtl) {
    advisory.push(buildEntry('ui-multilingual-typography', 'ui-typography-specialist', 'Multilingual/RTL script typography detected'));
  }
  if (taskContext.isTechnicalDiagramTask) {
    advisory.push(buildEntry('ui-technical-illustration-engineer', 'accessible-animation', 'Technical architecture/isometric diagram detected'));
  }
  if (taskContext.isDataVizTask) {
    advisory.push(buildEntry('ui-data-visualization-engineer', 'ui-design-director', 'Data chart/telemetry visualization detected'));
  }
  if (taskContext.isPricingCheckoutTask) {
    advisory.push(buildEntry('ui-conversion-psychology', 'pricing-page', 'Pricing/checkout conversion ethics & clarity context detected'));
  }
  return advisory;
}

function scoreSkill(skill, task, fileExts, taskTokens, precomputedIntent = null) {
  let score = 0;
  const signals = { keyword: [], semantic: [], domain: [], explicit: [], concept: [] };
  const taskStr =
    typeof task === 'string'
      ? task
      : task && typeof task === 'object'
        ? task.task || task.spec || ''
        : String(task || '');
  const taskLower = taskStr.toLowerCase();

  // Phase 14 + Phase 2.5 Wave C: Boundary-aware Intent & Context Extraction
  const intent = precomputedIntent || extractIntent(taskStr, fileExts);
  const taskCtx = intent.context || detectTaskContext(taskStr, fileExts);
  const evalText = taskCtx.sanitizedPrimaryText || taskLower;
  const exclCaps = new Set(taskCtx.excludedCapabilities || []);

  // Honor explicit capability exclusions discovered from Non-Goals / negated clauses
  if (exclCaps.has('redis') && skill.name === 'backend-redis') return { score: 0, signals };
  if (exclCaps.has('mysql') && skill.name === 'backend-mysql') return { score: 0, signals };
  if (exclCaps.has('postgresql') && skill.name === 'backend-postgresql') return { score: 0, signals };
  if (exclCaps.has('mongodb') && skill.name === 'backend-mongodb') return { score: 0, signals };
  if (exclCaps.has('sqlite') && skill.name === 'backend-sqlite') return { score: 0, signals };
  if (exclCaps.has('database') && /^(?:database-design|sql-pro|backend-postgresql|backend-mysql|backend-sqlite|backend-mongodb)$/i.test(skill.name) && !/\b(?:postgres|postgresql|mysql|sqlite|mongodb|sql)\b/i.test(evalText)) {
    return { score: 0, signals };
  }
  if (exclCaps.has('shader') && skill.name === 'ui-shader-and-creative-canvas' && !taskCtx.isShaderCanvasTask) {
    return { score: 0, signals };
  }
  if (exclCaps.has('dataviz') && skill.name === 'ui-data-visualization-engineer' && !taskCtx.isDataVizTask) {
    return { score: 0, signals };
  }
  if (exclCaps.has('auth') && /^(?:zero-trust-passkeys|authentication-best-practices)$/i.test(skill.name) && !/\b(?:jwt|oauth|csrf|xss|session|login|passkey)\b/i.test(evalText)) {
    return { score: 0, signals };
  }
  if (
    exclCaps.has('backend') &&
    !taskCtx.isBackendOnly &&
    /^(?:backend-redis|backend-mysql|backend-postgresql|backend-mongodb|backend-sqlite|backend-architecture-auditor|api-security-auditor)$/i.test(skill.name) &&
    !/\b(?:redis|mysql|postgres|postgresql|mongodb|sqlite|jwt|oauth|csrf|xss|security audit|api security)\b/i.test(evalText)
  ) {
    return { score: 0, signals };
  }
  // On explicit UI deliverables, do not leak pure backend/DB/cache/ORM skills unless positive intent names them
  if (
    taskCtx.hasExplicitUiDeliverable &&
    !taskCtx.isBackendOnly &&
    /^(?:backend-|api-security-auditor$)/i.test(skill.name) &&
    !/\b(?:redis|mysql|postgres|postgresql|mongodb|sqlite|alembic|sqlalchemy|prisma|drizzle|jwt|oauth|csrf|xss|security audit|api security|rest endpoint|api endpoint|express route|fastapi route|login form)\b/i.test(evalText)
  ) {
    return { score: 0, signals };
  }

  // Hard surface exclusion: pure backend/API tasks returning JSON payloads MUST NOT activate UI skills
  if (taskCtx.isBackendOnly && isUiSkillName(skill.name)) {
    return { score: 0, signals };
  }
  // Responsive mobile WEB must NEVER activate native iOS/Android/Expo/SwiftUI/edge-ML skills
  if (
    taskCtx.isResponsiveWeb &&
    /^(?:building-native-ui|mobile-design|expo-router-v4|swiftui-expert|tribunal-mobile|edge-ai-mobile)$/i.test(
      skill.name,
    )
  ) {
    return { score: 0, signals };
  }
  // Edge AI mobile ML only when explicit on-device ML runtime detected
  if (skill.name === 'edge-ai-mobile' && !taskCtx.isEdgeAiMobile) {
    return { score: 0, signals };
  }
  // Explicit frontend-only tasks suppress pure backend/DB/cache skills (including backend-*, api-security-auditor) unless UI-side auth/security is explicitly requested
  if (
    taskCtx.isFrontendOnly &&
    /^(?:backend-|database-design|sql-pro|duckdb-analytical-sql|supabase-postgres-best-practices|vector-search-pgvector|api-patterns|api-security-auditor|nodejs-best-practices)/i.test(
      skill.name,
    )
  ) {
    return { score: 0, signals };
  }
  if (
    taskCtx.hasExplicitUiDeliverable &&
    !taskCtx.isBackendOnly &&
    /^(?:database-design|sql-pro|duckdb-analytical-sql|supabase-postgres-best-practices|vector-search-pgvector|api-patterns|nodejs-best-practices)$/i.test(
      skill.name,
    ) &&
    !/\b(?:sql query|schema migration|create index|write .*sql|rest endpoint|api endpoint|express route|fastapi route)\b/i.test(
      evalText,
    )
  ) {
    return { score: 0, signals };
  }
  // Database skills should not enter frontend/motion briefs solely on shared word 'design'
  if (
    taskCtx.surface === 'frontend' &&
    skill.name === 'database-design' &&
    !/\b(?:sql|database|postgres|mysql|sqlite|schema|prisma|drizzle|table query|orm)\b/i.test(evalText)
  ) {
    return { score: 0, signals };
  }

  // Ambiguous generic-word brief barrier: steer to ui-reasoning-engine instead of noise matches
  if (taskCtx.isAmbiguousBrief) {
    if (skill.name === 'ui-reasoning-engine') {
      score += 8;
      signals.domain.push('ambiguous-brief-router');
    } else if (skill.name === 'preview' || skill.name === 'adapt') {
      return { score: 0, signals };
    }
  }

  // Deterministic creative-divergence gate: prevent creative-specialist activation on maintenance/reference/backend tasks
  const isExplicitlyInvoked =
    matchesTokenBoundary(taskLower, `/use ${skill.name}`) ||
    matchesTokenBoundary(taskLower, `/invoke ${skill.name}`) ||
    matchesTokenBoundary(taskLower, `@${skill.name}`) ||
    (skill.name.includes('-') && matchesTokenBoundary(evalText, skill.name));

  if (
    taskCtx.creativeDepth === 'none' &&
    !isExplicitlyInvoked &&
    !taskCtx.isDataVizTask &&
    /^(?:ui-reasoning-engine|ui-design-director|ui-creative-direction-engineer|design-lab)$/i.test(
      skill.name,
    )
  ) {
    return { score: 0, signals };
  }

  // Motion, SVG & Negation Restraint
  const isMotionSkill = /^(?:animation-|gsap-|framer-|motion-|svg-animation|lottie-animation|transitions-dev|accessible-animation|review-animations|12-principles-of-animation|60fps-animation|fixing-motion-performance)/i.test(
    skill.name,
  );
  if (
    taskCtx.isSimpleIconTask &&
    (skill.name === 'ui-technical-illustration-engineer' ||
      skill.name === 'svg-animation' ||
      skill.name === 'lottie-animation')
  ) {
    return { score: 0, signals };
  }
  if (
    skill.name === 'svg-animation' &&
    !/\b(?:animate|animated|animation|morph|draw|stroke-dashoffset|motion|gsap|keyframes)\b/i.test(evalText)
  ) {
    return { score: 0, signals };
  }

  const negatedMotion = (taskCtx.negatedTerms || []).some(n =>
    /\b(?:animation|animations|motion|scroll|transitions?|parallax|gsap|framer)\b/i.test(n),
  );
  const hasLoadingException = /\bloading\s+(?:feedback|spinner|indicator|state)\b/i.test(evalText);
  if (
    isMotionSkill &&
    ((negatedMotion && !hasLoadingException) ||
      (negatedMotion && hasLoadingException && skill.name !== 'ui-component-state-engineer' && skill.name !== 'ui-interaction-motion-engineer') ||
      (!taskCtx.hasExplicitMotionIntent && !taskCtx.hasReducedMotionReq))
  ) {
    return { score: 0, signals };
  }

  // Suppress ML/HuggingFace & unrelated language runtimes unless explicitly mentioned in positive intent
  if (
    taskCtx.surface !== 'backend-api' &&
    /^(?:hf-|huggingface-)/.test(skill.name) &&
    !/\b(?:hugging\s*face|transformers|diffusers|gradio|llm|lora|safetensors|gguf|dataset|arxiv|paper)\b/i.test(evalText)
  ) {
    return { score: 0, signals };
  }
  if (
    taskCtx.surface === 'frontend' &&
    skill.name === 'csharp-developer' &&
    !matchesTokenBoundary(evalText, skill.name)
  ) {
    return { score: 0, signals };
  }
  // Technical schematic/illustration tasks should not be overtaken by software-architecture audit skills
  if (
    taskCtx.isTechnicalDiagramTask &&
    /^(?:architecture|architecture-drift|architecture-intelligence|backend-architecture-auditor|improve-codebase-architecture)$/i.test(skill.name) &&
    !/\b(?:codebase|drift|blast radius|monolith|adr|trust boundar)/i.test(evalText)
  ) {
    return { score: 0, signals };
  }

  // App-scope landing-page restraint unless landing/marketing page explicitly requested
  if (
    skill.name === 'landing-page' &&
    !matchesTokenBoundary(evalText, 'landing page') &&
    !matchesTokenBoundary(evalText, 'landing') &&
    !matchesTokenBoundary(evalText, 'marketing page') &&
    !matchesTokenBoundary(evalText, 'marketing website') &&
    /\b(?:dashboard|settings form|modal|dialog|pricing transparency|checkout|editorial|reading page|console|native|swiftui|expo)\b/i.test(
      evalText,
    )
  ) {
    return { score: 0, signals };
  }
  // Strict non-activation for shader/canvas specialist unless shader/canvas explicitly requested
  if (skill.name === 'ui-shader-and-creative-canvas' && !taskCtx.isShaderCanvasTask) {
    return { score: 0, signals };
  }
  // Technical illustration excludes decorative SVG/Lottie animations
  if (
    taskCtx.isTechnicalDiagramTask &&
    /^(?:svg-animation|lottie-animation)$/i.test(skill.name) &&
    !/\b(?:animate|animated|lottie|morph)\b/i.test(evalText)
  ) {
    return { score: 0, signals };
  }

  const primaryTokens = new Set(
    (intent.clauses.primary.match(/\b[a-zA-Z_][a-zA-Z0-9_]{2,}\b/g) || []).map(t =>
      t.toLowerCase(),
    ),
  );
  const contextualTokens = new Set(
    (intent.clauses.contextual.match(/\b[a-zA-Z_][a-zA-Z0-9_]{2,}\b/g) || []).map(t =>
      t.toLowerCase(),
    ),
  );

  // 0. Explicit invocation (strict slash/@/hyphenated symbol only — ordinary spaced prose like 'landing page' is scored by DOMAIN_AFFINITIES)
  if (
    matchesTokenBoundary(taskLower, `/use ${skill.name}`) ||
    matchesTokenBoundary(taskLower, `/invoke ${skill.name}`) ||
    matchesTokenBoundary(taskLower, `@${skill.name}`) ||
    (skill.name.includes('-') && matchesTokenBoundary(evalText, skill.name))
  ) {
    score += 12;
    signals.explicit.push(skill.name);
  }

  // 1. Token overlap (lightweight TF match scored strictly against positive-intent evalText!)
  const effectiveTaskTokens = tokenize(evalText);
  const skillSet =
    skill.tokens || new Set(tokenize((skill.name + ' ' + skill.description).toLowerCase()));
  for (const token of effectiveTaskTokens) {
    if (skillSet.has(token)) {
      score += 1;
      signals.keyword.push(token);
    }
  }

  // 1.5 Semantic Trigger match (strict word boundary + generic stopword gate)
  if (skill.triggers && Array.isArray(skill.triggers)) {
    for (const trigger of skill.triggers) {
      const trigNorm = String(trigger || '').trim().toLowerCase();
      if (!trigNorm) continue;
      if (GENERIC_NOISE_TRIGGERS.has(trigNorm)) continue;
      if (matchesTokenBoundary(evalText, trigNorm)) {
        score += 5;
        signals.semantic.push(trigger);
      }
    }
  }

  // 2. Domain affinity boost (strict word boundary, never naive .includes substring!)
  for (const affinity of DOMAIN_AFFINITIES) {
    const keywordMatch = affinity.keywords.find(k => matchesTokenBoundary(evalText, k));
    if (!keywordMatch) continue;
    if (affinity.skills.includes(skill.name)) {
      let weight = affinity.weight;
      if (contextualTokens.has(keywordMatch) && !primaryTokens.has(keywordMatch)) {
        weight = Math.max(1, weight - 2);
      } else if (primaryTokens.has(keywordMatch)) {
        weight += 1;
      }

      score += weight;
      signals.domain.push(keywordMatch);
    }
  }

  // Phase 14: Action Match & Artifact Match
  if (skill.responsibility) {
    // If skill explicitly matches the requested primary action
    if (
      skill.responsibility.actions &&
      skill.responsibility.actions.includes(intent.action.primary)
    ) {
      score += 5;
      signals.concept.push(`action:${intent.action.primary}`);
    }

    // If skill produces the requested artifact
    const artifactNames = Object.keys(intent.artifact);
    if (artifactNames.length > 0 && skill.responsibility.outputs) {
      if (skill.responsibility.outputs.some(out => artifactNames.includes(out))) {
        score += 8; // Heavy boost for producing the exact requested artifact
        signals.concept.push(`artifact:${artifactNames[0]}`);
      }
    }

    // If skill handles the requested subject
    if (skill.responsibility.subjects) {
      const STOP_WORDS = [
        'to',
        'or',
        'not',
        'on',
        'the',
        'for',
        'in',
        'of',
        'and',
        'with',
        'using',
        'by',
        'is',
        'a',
        'an',
        'at',
        'web',
      ];
      for (const subject of skill.responsibility.subjects) {
        if (STOP_WORDS.includes(subject)) continue;
        const cleanTask = taskLower.replace(/\./g, '');
        if (new RegExp(`\\b${subject}\\b`, 'i').test(cleanTask)) {
          const genericSubjects = [
            'architecture',
            'design',
            'code',
            'project',
            'system',
            'app',
            'application',
            'ui',
            'component',
            'pipeline',
            'caching',
          ];
          if (genericSubjects.includes(subject)) continue;

          let subWeight = 15;
          if (
            ['architecture', 'orchestrator', 'debugger'].includes(skill.name) ||
            BASELINE_SKILLS.includes(skill.name)
          ) {
            subWeight = 5;
          } else if (contextualTokens.has(subject) && !primaryTokens.has(subject)) {
            subWeight = 5; // Demote incidental technologies
          }
          score += subWeight;
          signals.concept.push(`subject:${subject}`);
        }
      }
    }
  }

  // 3. File extension boost
  for (const ext of fileExts) {
    const extSkills = EXT_AFFINITIES[ext] || [];
    if (extSkills.includes(skill.name)) {
      score += 2;
      signals.domain.push(`ext:${ext}`);
    }
  }

  // Phase 14: Negative Evidence Penalty (boundary-matched against positive-intent text)
  if (skill.responsibility && skill.responsibility.negative) {
    for (const neg of skill.responsibility.negative) {
      if (matchesTokenBoundary(evalText, neg)) {
        score -= 10; // Heavy penalty for explicitly forbidden contexts
        signals.concept.push(`negative:${neg}`);
      }
    }
  }

  // Reduced-motion, scrollytelling & core UI architectural co-specialists
  if (!negatedMotion && taskCtx.hasReducedMotionReq) {
    if (skill.name === 'accessible-animation') {
      score += 6;
      signals.domain.push('reduced-motion-mandate');
    } else if (skill.name === 'ui-accessibility-engineer') {
      score += 8;
      signals.domain.push('reduced-motion-a11y-mandate');
    }
  }
  if (!negatedMotion && taskCtx.hasExplicitMotionIntent && skill.name === 'ui-interaction-motion-engineer') {
    score += 7;
    signals.domain.push('motion-architecture-owner');
  }
  if (
    !negatedMotion &&
    skill.name === 'animation-on-scroll' &&
    /\b(?:scrollytelling|scrolltrigger|scroll[- ]driven|sticky chapter|scroll reveal|parallax)\b/i.test(taskLower)
  ) {
    score += 6;
    signals.domain.push('scroll-storytelling');
  }
  if (
    taskCtx.surface === 'frontend' &&
    skill.name === 'ui-typography-specialist' &&
    (taskCtx.hasMultilingualOrRtl || /\b(?:landing|editorial|article|portfolio|typography|font|copy|heading)\b/i.test(evalText))
  ) {
    score += 5;
    signals.domain.push('frontend-typography-owner');
  }
  if (
    taskCtx.surface === 'frontend' &&
    skill.name === 'ui-layout-and-composition-engineer' &&
    /\b(?:landing|dashboard|design system|storefront|portfolio|layout|grid|composition)\b/i.test(evalText)
  ) {
    score += 5;
    signals.domain.push('frontend-layout-owner');
  }
  if (taskCtx.isPricingCheckoutTask && (skill.name === 'ui-conversion-psychology' || skill.name === 'pricing-page' || skill.name === 'ui-accessibility-engineer')) {
    score += skill.name === 'ui-conversion-psychology' ? 14 : skill.name === 'pricing-page' ? 8 : 5;
    signals.domain.push('pricing-transparency-a11y');
  }
  if (taskCtx.isDataVizTask && (skill.name === 'ui-data-visualization-engineer' || skill.name === 'ui-design-director')) {
    score += skill.name === 'ui-data-visualization-engineer' ? 16 : 4;
    signals.domain.push('dataviz-specialist-owner');
  }
  if (taskCtx.hasMultilingualOrRtl && (skill.name === 'ui-multilingual-typography' || skill.name === 'ui-typography-specialist')) {
    score += skill.name === 'ui-multilingual-typography' ? 16 : 5;
    signals.domain.push('multilingual-typography-owner');
  }
  if (taskCtx.isTechnicalDiagramTask && skill.name === 'ui-technical-illustration-engineer') {
    score += 18;
    signals.domain.push('technical-illustration-owner');
  }
  if (taskCtx.isShaderCanvasTask && skill.name === 'ui-shader-and-creative-canvas') {
    score += 18;
    signals.domain.push('shader-creative-canvas-owner');
  }
  if (taskCtx.isBrownfieldTask && (skill.name === 'redesign-skill' || skill.name === 'ui-design-system-migration-engineer')) {
    score += 10;
    signals.domain.push('brownfield-preservation-owner');
  }
  if (taskCtx.isStateHeavyUi && skill.name === 'ui-component-state-engineer') {
    score += 10;
    signals.domain.push('state-heavy-ui-owner');
  }
  if (taskCtx.isResponsiveWeb && skill.name === 'ui-responsive-engineer') {
    score += 12;
    signals.domain.push('responsive-web-owner');
  }
  if (taskCtx.hasExplicitUiDeliverable && !taskCtx.isBackendOnly && skill.name === 'ui-implementation-engineer') {
    score += 5;
    signals.domain.push('ui-deliverable-anchor');
  }

  // Antialgorithm creative-depth routing (reuses existing specialists without displacing core implementation skills)
  if (taskCtx.creativeDepth === 'deep') {
    if (skill.name === 'ui-reasoning-engine') {
      score += 9;
      signals.domain.push('creative-depth-deep');
    } else if (skill.name === 'ui-design-director') {
      score += 4;
      signals.domain.push('creative-depth-deep');
    } else if (skill.name === 'ui-creative-direction-engineer' && taskCtx.creativeFreedom === 'open') {
      score += 3;
      signals.domain.push('creative-depth-deep');
    } else if (skill.name === 'design-lab' && taskCtx.creativeFreedom === 'open') {
      score += 3;
      signals.domain.push('creative-depth-deep');
    }
  } else if (taskCtx.creativeDepth === 'compact') {
    if (skill.name === 'ui-reasoning-engine') {
      score += taskCtx.creativeFreedom === 'constrained' ? 8 : 6;
      signals.domain.push(
        taskCtx.creativeFreedom === 'constrained'
          ? 'creative-constrained-compact'
          : 'creative-depth-compact',
      );
    } else if (skill.name === 'ui-design-director' && taskCtx.creativeFreedom === 'constrained') {
      score += 2;
      signals.domain.push('creative-brand-preservation');
    }
  }

  // 4. Baseline skill safety net
  if (BASELINE_SKILLS.includes(skill.name)) score += 1;

  // Phase 16: Hierarchy Compatibility (Specificity)
  try {
    const { getSpecificity } = require('./skill_ontology_engine');
    const specificity = getSpecificity(skill.name);
    // Only boost specificity if the skill actually matches the request context
    if (specificity > 1 && score >= 5) {
      score += specificity * 2;
      signals.concept.push(`specificity:${specificity}`);
    }
  } catch (_e) {
    // Ontology engine might not be loaded yet during tests
  }

  // Prevent negative scores from bubbling up unless explicit
  if (score < 0) score = 0;

  return { score, signals };
}

/**
 * Run the tiered selection algorithm.
 *
 * @param {string}   task     - Raw user task description
 * @param {string[]} files    - Affected filenames (for ext detection)
 * @param {string}   model    - 'large' | 'small' | 'auto'
 * @param {object[]} skills   - Loaded skills array from loadSkills()
 * @returns {{ essential: object[], supplementary: object[], available: object[], scores: Map }}
 */
function selectSkills(task, files = [], model = 'large', skills = []) {
  const taskStr =
    typeof task === 'string'
      ? task
      : task && typeof task === 'object'
        ? task.task || task.spec || ''
        : String(task || '');
  const sharedIntent = extractIntent(taskStr, files);
  const taskCtx = sharedIntent.context || detectTaskContext(taskStr, files);
  const taskTokens = tokenize(taskCtx.sanitizedPrimaryText || taskStr);
  const fileExts = (Array.isArray(files) ? files : [])
    .map(f => path.extname(f).toLowerCase())
    .filter(Boolean);

  // Score every available skill using shared boundary-aware intent & context
  const scored = skills.map(skill => {
    const evaluation = scoreSkill(skill, taskStr, fileExts, taskTokens, sharedIntent);
    let confidence = 'LOW';
    if (evaluation.score >= 10 || evaluation.signals.explicit.length > 0) confidence = 'HIGH';
    else if (evaluation.score >= 5) confidence = 'MEDIUM';

    return {
      ...skill,
      score: evaluation.score,
      signals: evaluation.signals,
      confidence,
    };
  });
  scored.sort((a, b) => b.score - a.score);

  // Determine tier thresholds
  let maxScore = scored[0]?.score || 0;

  // Phase 14: Conflict Resolution & Ambiguity
  const secondScore = scored.length > 1 ? scored[1].score : 0;
  let margin = maxScore - secondScore;
  const isAmbiguous =
    maxScore > 0 &&
    margin < 3 &&
    (!scored[0].signals.explicit || scored[0].signals.explicit.length === 0);

  let conflictResolution = null;
  if (isAmbiguous && scored.length > 1) {
    const top = scored[0];
    const second = scored[1];

    // Responsibility wins over pure lexical keyword matching
    const topHasResponsibility = top.signals.concept.length > 0;
    const secondHasResponsibility = second.signals.concept.length > 0;

    if (!topHasResponsibility && secondHasResponsibility) {
      // Conflict resolved: second has responsibility match, first doesn't
      conflictResolution = {
        trigger: 'lexical_conflict',
        responsibility: 'second_candidate',
        candidate: top.name,
        competing: [second.name],
        resolution: 'responsibility_wins',
      };
      // Tie-breaker: If ambiguous, prefer the skill with a matching responsibility domain
      if (
        top?.responsibility?.domain &&
        second?.responsibility?.domain
      ) {
        // Did the top skill have domain signal?
        const topHasDomain = top.signals.domain.length > 0;
        const secondHasDomain = second.signals.domain.length > 0;

        if (secondHasDomain && !topHasDomain) {
          // Swap them if the second has domain affinity and first doesn't
          const temp = top.score;
          top.score = second.score;
          second.score = temp;

          scored.sort((a, b) => b.score - a.score);
          maxScore = scored[0].score;
          margin = maxScore - scored[1].score;
        }
      }
    }
  }

  // Abstention check
  const isConfidentMatch = maxScore >= 3;

  const tier0Cut = Math.max(maxScore * 0.45, 2); // Essential: top 45%+ of max score without starving co-specialists
  const tier1Cut = Math.max(maxScore * 0.2, 1); // Supplementary: 20–45% (no rank>10 eviction hole)

  // Family cap: prevent leaf skill packs (e.g., 8 gsap-* or huggingface-* skills) from crowding out core co-specialists in essential
  const essential = [];
  const prefixCounts = new Map();
  for (const s of scored) {
    if (s.score < tier0Cut) break;
    const fam = /^(gsap|huggingface|hf)-/.exec(s.name)?.[1] || null;
    if (fam) {
      const cnt = prefixCounts.get(fam) || 0;
      if (cnt >= 3) continue;
      prefixCounts.set(fam, cnt + 1);
    }
    essential.push(s);
    if (essential.length >= 10) break;
  }
  const essentialSet = new Set(essential.map(s => s.name));
  const supplementary = scored.filter(s => !essentialSet.has(s.name) && s.score >= tier1Cut).slice(0, 8);
  const supplementarySet = new Set(supplementary.map(s => s.name));
  const available = scored
    .filter(s => !essentialSet.has(s.name) && !supplementarySet.has(s.name) && s.score > 0)
    .slice(0, 10);

  // Primary and Supporting distinction
  const primarySkills = essential.filter(
    s => s.score >= tier0Cut * 1.2 || s.signals?.explicit?.length > 0,
  );
  const supportingSkills = [...essential.filter(s => !primarySkills.includes(s)), ...supplementary];

  // Ensure baseline skills always appear at minimum in supplementary
  for (const base of BASELINE_SKILLS) {
    const inEssential = essential.find(s => s.name === base);
    const inSupplementary = supplementary.find(s => s.name === base);
    if (!inEssential && !inSupplementary) {
      const baseSkill = skills.find(s => s.name === base);
      if (baseSkill) supplementary.push({ ...baseSkill, score: 0.5 });
    }
  }

  // Format Traces for Top Skills
  const trace = [];
  if (isConfidentMatch) {
    for (let i = 0; i < Math.min(scored.length, 5); i++) {
      const s = scored[i];
      if (s.score === 0) continue;
      trace.push({
        candidate: s.name,
        score: s.score,
        confidence: s.confidence,
        signals: s.signals,
        role: primarySkills.includes(s) ? 'PRIMARY' : 'SUPPORTING',
        status: essential.includes(s) ? 'SELECTED' : 'REJECTED',
      });
    }
  }

  const match_status = isConfidentMatch
    ? isAmbiguous
      ? 'AMBIGUOUS_MATCH'
      : 'CONFIDENT_MATCH'
    : 'NO_CONFIDENT_MATCH';

  const proposedSpecialistsAdvisory = getProposedSpecialistsAdvisory(taskCtx);
  const agentHandoffs = new Set();
  for (const aff of DOMAIN_AFFINITIES) {
    if (aff.agentHandoffs && aff.keywords.some(k => matchesTokenBoundary(taskCtx.sanitizedPrimaryText, k))) {
      for (const a of aff.agentHandoffs) agentHandoffs.add(a);
    }
  }

  let typedGraphClosure = null;
  try {
    if (essential.length > 0) {
      const repoRoot = path.resolve(__dirname, '../..');
      const { resolveTypedSkillGraph } = requireKit('src/execution/skill_graph_resolver');
      const gr = resolveTypedSkillGraph(essential.map(s => s.name), {}, repoRoot);
      typedGraphClosure = {
        status: gr.status,
        complementaryTraversalDepth: gr.complementaryTraversalDepth,
        totalResolved: gr.totalResolved,
        resolvedSkills: gr.resolvedSkills,
        estimatedTokens: gr.estimatedTokens,
        sharedReferencesTokens: gr.sharedReferencesTokens || 0,
        sharedReferences: gr.sharedReferences || [],
        budgetExceeded: Boolean(gr.budgetExceeded),
      };
    }
  } catch {
    typedGraphClosure = null;
  }

  const creativeClassification = {
    creativeFreedom: taskCtx.creativeFreedom || 'none',
    creativeDepth: taskCtx.creativeDepth || 'none',
    creativeReasons: Array.isArray(taskCtx.creativeReasons) ? taskCtx.creativeReasons : [],
  };

  // For small models: collapse supplementary into available
  if (model === 'small') {
    return {
      match_status,
      margin,
      conflict_resolution: conflictResolution,
      primary: primarySkills.map(s => s.name),
      supporting: supportingSkills.map(s => s.name),
      essential: essential.slice(0, 6),
      supplementary: [],
      available: [...supplementary, ...available].slice(0, 8),
      scores: buildScoreMap(scored),
      trace,
      surfaceContext: taskCtx.surface,
      creativeClassification,
      proposedSpecialistsAdvisory,
      agentHandoffs: [...agentHandoffs],
      typedGraphClosure,
    };
  }

  return {
    match_status,
    margin,
    conflict_resolution: conflictResolution,
    primary: primarySkills.map(s => s.name),
    supporting: supportingSkills.map(s => s.name),
    essential,
    supplementary,
    available,
    scores: buildScoreMap(scored),
    trace,
    surfaceContext: taskCtx.surface,
    creativeClassification,
    proposedSpecialistsAdvisory,
    agentHandoffs: [...agentHandoffs],
    typedGraphClosure,
  };
}

function buildScoreMap(scored) {
  const m = new Map();
  for (const s of scored) m.set(s.name, s.score);
  return m;
}

// ── Output formatters ─────────────────────────────────────────────────────────

function formatReport(task, model, selection, elapsed) {
  const { essential, supplementary, available } = selection;
  const total = essential.length + supplementary.length + available.length;

  console.log(`\n${BOLD}${CYAN}━━━ Context Broker — Skill Selection ━━━━━━━━━━━━━━━${RESET}`);
  console.log(`  Task   : ${BOLD}${task.slice(0, 80)}${task.length > 80 ? '...' : ''}${RESET}`);
  console.log(
    `  Model  : ${model === 'large' ? GREEN : YELLOW}${model}${RESET}  ${DIM}(Focus without Compromise)${RESET}`,
  );
  console.log(
    `  Skills : ${GREEN}${essential.length} essential${RESET} + ${YELLOW}${supplementary.length} supplementary${RESET} + ${DIM}${available.length} available${RESET}  of ${total} matched`,
  );
  console.log(`  Time   : ${elapsed}ms\n`);

  if (essential.length) {
    console.log(`  ${GREEN}${BOLD}▶ Level 0 — Essential (Full Context, Top Priority):${RESET}`);
    for (const s of essential) {
      const score = selection.scores.get(s.name) || 0;
      console.log(
        `    ${GREEN}✦${RESET} ${BOLD}${s.name}${RESET}  ${DIM}score=${score.toFixed(1)}${RESET}`,
      );
      if (s.description) console.log(`       ${DIM}${s.description.slice(0, 90)}${RESET}`);
    }
  }

  if (supplementary.length) {
    console.log(`\n  ${YELLOW}${BOLD}▶ Level 1 — Supplementary (Key Rules Only):${RESET}`);
    for (const s of supplementary) {
      const score = selection.scores.get(s.name) || 0;
      console.log(`    ${YELLOW}◆${RESET} ${s.name}  ${DIM}score=${score.toFixed(1)}${RESET}`);
    }
  }

  if (available.length) {
    console.log(`\n  ${DIM}▶ Level 2 — Available (Name Reference Only):${RESET}`);
    console.log(`    ${DIM}${available.map(s => s.name).join(', ')}${RESET}`);
  }

  if (model === 'small') {
    console.log(
      `\n  ${YELLOW}⚡ Small model mode: supplementary collapsed. Essential only injected.${RESET}`,
    );
  }

  console.log(`\n${CYAN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}\n`);
}

function formatJson(task, model, selection) {
  return JSON.stringify(
    {
      task,
      model,
      timestamp: new Date().toISOString(),
      creativeClassification: selection.creativeClassification || {
        creativeFreedom: 'none',
        creativeDepth: 'none',
        creativeReasons: [],
      },
      essential: selection.essential.map(s => ({
        name: s.name,
        score: selection.scores.get(s.name),
        description: s.description,
      })),
      supplementary: selection.supplementary.map(s => ({
        name: s.name,
        score: selection.scores.get(s.name),
      })),
      available: selection.available.map(s => s.name),
    },
    null,
    2,
  );
}

function formatNames(selection, model) {
  const all =
    model === 'large' ? [...selection.essential, ...selection.supplementary] : selection.essential;
  return all.map(s => s.name).join('\n');
}

/**
 * Build a full LLM-ready context prompt string.
 * This is the full output to be injected into an AI system prompt.
 *
 * For large models: Essential = full SKILL.md, Supplementary = key rules section.
 * For small models: Essential = key rules section only.
 *
 * @param {string} task
 * @param {string} model
 * @param {object} selection
 * @returns {string}
 */
function formatPrompt(task, model, selection) {
  const lines = [
    `# Tribunal Context Broker — Injected Skills`,
    `# Task: ${task}`,
    `# Model tier: ${model}`,
    `# Generated: ${new Date().toISOString()}`,
    '',
    '## Instructions for the AI',
    'The following skills are ordered by relevance to the current task.',
    'Level 0 skills contain full rule sets. Level 1 skills contain key rules only.',
    'Treat ALL injected rules as mandatory constraints, not suggestions.',
    '',
    '## Shared Governance Contract (1x Central Header)',
    '- Pre-Flight: Inspect callers, imports, and existing schemas before editing.',
    '- Anti-Hallucination & Verification-Before-Completion: Verify APIs/packages locally and run tests after edits; never fabricate results.',
    '- Security & Human Gate: Validate boundaries/queries and require confirmation for risky actions.',
    '',
    '---',
    '',
  ];

  // Phase 6: Dynamic Provisional Profile + Complete Serialized Composition Accounting
  const hasExplicitBudget =
    selection.maxTokenLimit !== undefined && selection.maxTokenLimit !== null;
  if (
    hasExplicitBudget &&
    (typeof selection.maxTokenLimit !== 'number' ||
      !Number.isFinite(selection.maxTokenLimit) ||
      selection.maxTokenLimit < 0)
  ) {
    return `STATUS: INVALID_BUDGET\nInvalid maxTokenLimit=${String(selection.maxTokenLimit)} (must be finite non-negative number or null/undefined).`;
  }
  const budgetMode = selection.budgetMode === 'HARD_CEILING' ? 'HARD_CEILING' : 'SOFT_TARGET';
  if (hasExplicitBudget && selection.maxTokenLimit === 0) {
    return [
      '# Tribunal Context Broker — Injected Skills',
      `# Task: ${task}`,
      `# Budget Mode: ${budgetMode}`,
      'STATUS: BUDGET_EXCEEDED_MANDATORY',
      'Reason: EXPLICIT_ZERO_BUDGET_REFUSED (maxTokenLimit=0 cannot accommodate header, governance, or mandatory skills; zero does NOT mean unlimited).',
    ].join('\n');
  }

  const profileObj =
    selection.contextProfile ||
    selectContextProfile(
      { surface: selection.surfaceContext },
      { model, profile: selection.profileName, maxTokenLimit: hasExplicitBudget ? selection.maxTokenLimit : null },
    );

  const effectiveLimit = hasExplicitBudget
    ? selection.maxTokenLimit
    : profileObj.maxTokens !== null
      ? profileObj.maxTokens
      : model === 'large'
        ? 12000
        : 4000;

  // Separate header/governance strings cleanly for exact composition accounting
  const headerBlock = [
    '# Tribunal Context Broker — Injected Skills',
    `# Task: ${task}`,
    `# Model tier: ${model}`,
    `# Adaptive Profile: ${profileObj.name} (${profileObj.provenance || 'PROVISIONAL_ENGINEERING_HYPOTHESIS'})`,
    `# Budget Mode: ${budgetMode}`,
    `# Effective Limit (heuristic est): ${effectiveLimit}`,
    ...(selection.creativeClassification && selection.creativeClassification.creativeDepth !== 'none'
      ? [
          `# Creative Mode: ${selection.creativeClassification.creativeFreedom} / ${selection.creativeClassification.creativeDepth}${
            selection.creativeClassification.creativeReasons?.length
              ? ` (${selection.creativeClassification.creativeReasons.join(', ')})`
              : ''
          }`,
        ]
      : []),
    `# Generated: ${new Date().toISOString()}`,
    '',
    '## Instructions for the AI',
    'The following skills are ordered by relevance to the current task.',
    'Level 0 skills contain full (or L1-compact when constrained) actionable rules. Level 1 skills contain key rules only.',
    'Treat ALL injected rules as mandatory constraints, not suggestions.',
  ].join('\n');

  const govBlock = [
    '## Shared Governance Contract (1x Central Header)',
    '- Pre-Flight: Inspect callers, imports, and existing schemas before editing.',
    '- Anti-Hallucination & Verification-Before-Completion: Verify APIs/packages locally and run tests after edits; never fabricate results.',
    '- Security & Human Gate: Validate boundaries/queries and require confirmation for risky actions.',
  ].join('\n');

  const availBlock = selection.available.length
    ? [
        '## Level 2 — Available Skills (Reference Names Only)',
        '',
        'The following skills are relevant but not injected to maintain context density.',
        'Request their full content if needed: ' + selection.available.map(s => s.name).join(', '),
      ].join('\n')
    : '';

  const baseHeader = `${headerBlock}\n\n${govBlock}\n\n---\n\n`;
  const essParts = [];
  const supParts = [];
  const seenSkills = new Set();
  const omittedNames = [];
  let minRequiredTok = estimateHeuristicTokens(baseHeader);
  let essentialInjected = 0;

  const assemble = (eArr, sArr, availStr, footerStr) => {
    const chunks = [baseHeader.trimEnd()];
    if (eArr.length) chunks.push('## Level 0 — Essential Skills\n\n' + eArr.join('\n\n---\n\n'));
    if (sArr.length) chunks.push('## Level 1 — Supplementary Skills (Key Rules)\n\n' + sArr.join('\n\n---\n\n'));
    if (availStr) chunks.push(availStr);
    if (footerStr) chunks.push(footerStr);
    return ensureBalancedFences(chunks.join('\n\n') + '\n');
  };

  // Atomic packing — NEVER slice mid-sentence or mid-code-block!
  const essentialBudgetCount =
    hasExplicitBudget || profileObj.maxEssentialSkills === undefined
      ? selection.essential.length
      : Math.max(1, Math.min(selection.essential.length, profileObj.maxEssentialSkills));

  let budgetExceeded = false;
  for (let i = 0; i < selection.essential.length; i++) {
    const s = selection.essential[i];
    if (seenSkills.has(s.name)) continue;
    seenSkills.add(s.name);

    const l2Body =
      model === 'large'
        ? ensureBalancedFences(stripBoilerplateLossless(s.content || '', { preserveActivationBoundaries: true }) || s.keyRules || '')
        : ensureBalancedFences(s.keyRules || '');
    const l1Body = ensureBalancedFences(s.keyRules || l2Body.slice(0, 1000));
    const l2Entry = `### Skill: ${s.name}\n\n${l2Body}`;
    const l1Entry = `### Skill: ${s.name} (L1 essential)\n\n${l1Body}`;

    if (i === 0) minRequiredTok = estimateHeuristicTokens(assemble([l1Entry], [], '', ''));

    // Try L2 first if allowed, then atomic L1 fallback if L2 exceeds effectiveLimit
    const trialL2 = assemble([...essParts, l2Entry], supParts, availBlock, '');
    const trialL2Tok = estimateHeuristicTokens(trialL2);
    if (i < essentialBudgetCount && trialL2Tok <= effectiveLimit) {
      essParts.push(l2Entry);
      essentialInjected++;
    } else {
      const trialL1 = assemble([...essParts, l1Entry], supParts, availBlock, '');
      const trialL1Tok = estimateHeuristicTokens(trialL1);
      if (trialL1Tok <= effectiveLimit) {
        essParts.push(l1Entry);
        essentialInjected++;
      } else if (budgetMode === 'SOFT_TARGET' && essentialInjected === 0) {
        // Soft target preserves first mandatory skill atomically and discloses overflow
        essParts.push(l1Entry);
        essentialInjected++;
        budgetExceeded = true;
      } else {
        omittedNames.push(s.name);
        if (essentialInjected === 0) budgetExceeded = true;
      }
    }
  }

  if (model === 'large' && profileObj.includeSupplementary !== false && selection.supplementary.length) {
    for (const s of selection.supplementary) {
      if (seenSkills.has(s.name)) continue;
      seenSkills.add(s.name);
      const entry = `### Skill: ${s.name} (condensed)\n\n${ensureBalancedFences(s.keyRules || '')}`;
      const trial = assemble(essParts, [...supParts, entry], availBlock, '');
      if (estimateHeuristicTokens(trial) <= effectiveLimit) {
        supParts.push(entry);
      } else {
        omittedNames.push(s.name);
      }
    }
  }

  let footerBlock = '';
  if (budgetExceeded && essentialInjected === 0 && budgetMode === 'HARD_CEILING') {
    const errPayload = [
      '# Tribunal Context Broker — Injected Skills',
      `# Task: ${task}`,
      `# Adaptive Profile: ${profileObj.name}`,
      `# Budget Mode: HARD_CEILING`,
      `# Effective Limit (heuristic est): ${effectiveLimit}`,
      'STATUS: BUDGET_EXCEEDED_MANDATORY',
      `Minimum estimated tokens required for header + governance + first atomic L1 skill: ~${minRequiredTok} (requested=${effectiveLimit}).`,
      'Silent mid-instruction truncation refused.',
    ].join('\n');
    selection._composition = measureComposition({
      discoveryHeader: errPayload,
      fullSerialized: errPayload,
    });
    return errPayload;
  }
  if (omittedNames.length > 0) {
    const candFooter = `## Context Budget Notice\nOmitted (atomic, non-truncated): ${omittedNames.join(', ')}`;
    const withFooter = assemble(essParts, supParts, availBlock, candFooter);
    if (budgetMode !== 'HARD_CEILING' || estimateHeuristicTokens(withFooter) <= effectiveLimit) {
      footerBlock = candFooter;
    }
  }

  let finalOut = assemble(essParts, supParts, availBlock, footerBlock);
  // HARD_CEILING final safety check: drop available inventory before overflowing; SOFT_TARGET discloses overflow explicitly
  if (estimateHeuristicTokens(finalOut) > effectiveLimit) {
    if (budgetMode === 'HARD_CEILING') {
      const noAvail = assemble(essParts, supParts, '', footerBlock);
      if (estimateHeuristicTokens(noAvail) <= effectiveLimit) {
        finalOut = noAvail;
      } else {
        const noFooter = assemble(essParts, supParts, '', '');
        if (estimateHeuristicTokens(noFooter) <= effectiveLimit) {
          finalOut = noFooter;
        } else {
          return [
            '# Tribunal Context Broker — Injected Skills',
            `# Task: ${task}`,
            `# Budget Mode: HARD_CEILING`,
            `# Effective Limit (heuristic est): ${effectiveLimit}`,
            'STATUS: BUDGET_EXCEEDED_MANDATORY',
            `Complete serialized payload (~${estimateHeuristicTokens(finalOut)} est tok) exceeds HARD_CEILING=${effectiveLimit}.`,
          ].join('\n');
        }
      }
    } else {
      const ovTok = estimateHeuristicTokens(finalOut) - effectiveLimit;
      const ovNotice = `STATUS: SOFT_TARGET_OVERFLOW (+${ovTok} heuristic est tok over provisional target=${effectiveLimit}; atomic mandatory knowledge preserved).`;
      footerBlock = footerBlock ? `${footerBlock}\n${ovNotice}` : `## Context Budget Notice\n${ovNotice}`;
      finalOut = assemble(essParts, supParts, availBlock, footerBlock);
    }
  }

  selection._composition = measureComposition({
    discoveryHeader: headerBlock,
    governance: govBlock,
    essentialSkills: essParts.join('\n\n---\n\n'),
    supplementarySkills: supParts.join('\n\n---\n\n'),
    availableInventory: availBlock,
    diagnosticFooter: footerBlock,
    fullSerialized: finalOut,
  });
  return finalOut;
}

// ── Built-in demo ─────────────────────────────────────────────────────────────

function runDemo(agentDir) {
  const skills = loadSkills(agentDir);

  const scenarios = [
    {
      task: 'Build a JWT authentication API with Express.js and Zod validation',
      file: 'auth.ts',
      model: 'large',
    },
    {
      task: 'Design a premium landing page with GSAP scroll animations',
      file: 'Hero.tsx',
      model: 'large',
    },
    {
      task: 'Write a Prisma query for paginated user orders',
      file: 'orders.ts',
      model: 'small',
    },
    {
      task: 'Add RAG pipeline to an OpenAI-powered chat interface',
      file: 'chat.ts',
      model: 'large',
    },
  ];

  console.log(`\n${BOLD}${CYAN}━━━ Context Broker — Demo Mode ━━━━━━━━━━━━━━━━━━━━━${RESET}`);
  console.log(`  Loaded ${skills.length} skills from .agent/skills/\n`);

  for (const scenario of scenarios) {
    const t0 = Date.now();
    const model = scenario.model;
    const selection = selectSkills(scenario.task, [scenario.file], model, skills);
    const elapsed = Date.now() - t0;

    console.log(
      `\n  ${BOLD}Task: "${scenario.task.slice(0, 70)}"${RESET}  ${DIM}[${model} model]${RESET}`,
    );
    console.log(
      `    Essential     : ${GREEN}${selection.essential.map(s => s.name).join(', ')}${RESET}`,
    );
    console.log(
      `    Supplementary : ${YELLOW}${selection.supplementary.map(s => s.name).join(', ') || '(small mode)'}${RESET}`,
    );
    console.log(`    Time          : ${DIM}${elapsed}ms${RESET}`);
  }

  console.log(`\n${CYAN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}\n`);
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Programmatic API for use by other Tribunal scripts.
 *
 * @param {string}   task    - User task description
 * @param {string[]} files   - Files being touched
 * @param {string}   model   - 'large' | 'small' | 'auto'
 * @param {string}   agentDir - Path to .agent/ directory
 * @returns {{ essential, supplementary, available, promptText }}
 */
function broker(task, files = [], model = 'large', agentDir = null) {
  let taskStr = task;
  let filesArr = files;
  let modelStr = model;

  let maxTokenLimit = null;
  let budgetMode = 'SOFT_TARGET';
  let profileName = null;

  if (typeof task === 'object' && task !== null) {
    taskStr = task.task || task.spec || '';
    if (task.files) filesArr = task.files;
    if (task.file) filesArr = [task.file];
    if (task.model) modelStr = task.model;
    if (task.maxTokenLimit !== undefined && task.maxTokenLimit !== null) {
      maxTokenLimit = task.maxTokenLimit;
    }
    if (task.budgetMode === 'HARD_CEILING' || task.budgetMode === 'SOFT_TARGET') {
      budgetMode = task.budgetMode;
    }
    if (typeof task.profile === 'string') profileName = task.profile;
  }

  const resolvedAgentDir = agentDir || findAgentDir();
  const skills = loadSkills(resolvedAgentDir);
  const selection = selectSkills(taskStr, filesArr, modelStr, skills);
  const taskCtx = detectTaskContext(taskStr, filesArr);
  const contextProfile = selectContextProfile(taskCtx, {
    model: modelStr,
    profile: profileName,
    maxTokenLimit: typeof maxTokenLimit === 'number' ? maxTokenLimit : null,
  });
  if (maxTokenLimit !== null) selection.maxTokenLimit = maxTokenLimit;
  selection.budgetMode = budgetMode;
  selection.profileName = profileName;
  selection.contextProfile = contextProfile;
  const promptText = formatPrompt(taskStr, modelStr, selection);
  return {
    ...selection,
    contextProfile,
    composition: selection._composition || null,
    promptText,
  };
}

/**
 * Pipeline-specific broker for the 3-pass hybrid architecture.
 * Returns context tailored to each pipeline phase:
 *   - "plan":     Skill names + descriptions only (for task classification)
 *   - "build":    Top 2-3 essential skills' keyRules only (for code generation)
 *   - "validate": Validator configuration (which patterns to check)
 *
 * @param {string}   task     - User task description
 * @param {string[]} files    - Files being touched
 * @param {string}   phase    - 'plan' | 'build' | 'validate'
 * @param {string}   agentDir - Path to .agent/ directory
 * @returns {object} Phase-specific context
 */
function brokerForPipeline(task, files = [], phase = 'build', agentDir = null) {
  const resolvedAgentDir = agentDir || findAgentDir();
  const skills = loadSkills(resolvedAgentDir);
  // Always use "small" model tier for aggressive pruning in pipeline mode
  const selection = selectSkills(task, files, 'small', skills);

  if (phase === 'plan') {
    // Plan phase: skill names and descriptions only — no content, no keyRules
    return {
      phase: 'plan',
      skills: selection.essential.slice(0, 6).map(s => ({
        name: s.name,
        description: s.description,
        score: selection.scores.get(s.name) || 0,
      })),
      total_matched: selection.essential.length + selection.available.length,
    };
  }

  if (phase === 'build') {
    // Build phase: top 3 essential keyRules — maximum density, minimum tokens
    return {
      phase: 'build',
      skills: selection.essential.slice(0, 3).map(s => ({
        name: s.name,
        keyRules: s.keyRules || '',
        score: selection.scores.get(s.name) || 0,
      })),
    };
  }

  if (phase === 'validate') {
    // Validate phase: return detected stack for targeted pattern matching
    const fileExts = files.map(f => path.extname(f).toLowerCase()).filter(Boolean);
    return {
      phase: 'validate',
      detectedExtensions: fileExts,
      essentialSkillNames: selection.essential.slice(0, 3).map(s => s.name),
    };
  }

  // Fallback: return full selection
  return { phase, ...selection };
}

/**
 * Format pipeline-plan output: compact skill list for planner context.
 * @param {string} task
 * @param {object} pipelineResult - Output of brokerForPipeline(task, files, "plan")
 * @returns {string}
 */
function formatPipelinePlan(task, pipelineResult) {
  const lines = [
    '# Pipeline Planner Context',
    `# Task: ${task}`,
    '',
    '## Matched Skills (by relevance)',
    '',
  ];
  for (const s of pipelineResult.skills) {
    lines.push(
      `- **${s.name}** (score: ${s.score.toFixed(1)}): ${(s.description || '').slice(0, 120)}`,
    );
  }
  lines.push('');
  lines.push(`Total matched: ${pipelineResult.total_matched}`);
  return lines.join('\n');
}

/**
 * Format pipeline-build output: condensed keyRules for builder prompt injection.
 * @param {string} task
 * @param {object} pipelineResult - Output of brokerForPipeline(task, files, "build")
 * @returns {string}
 */
function formatPipelineBuild(task, pipelineResult) {
  const lines = ['# Builder Context — Essential Rules Only', `# Task: ${task}`, ''];
  for (const s of pipelineResult.skills) {
    lines.push(`## ${s.name}`);
    lines.push('');
    lines.push(s.keyRules || '(no key rules extracted)');
    lines.push('');
    lines.push('---');
    lines.push('');
  }
  return lines.join('\n');
}

function resolveContext(opts = {}) {
  if (typeof opts === 'string') {
    return broker(opts, [], 'large', null);
  }
  if (opts && typeof opts === 'object') {
    const files = opts.files || (opts.file ? [opts.file] : []);
    const model = opts.model || 'large';
    const agentDir = opts.agentDir || null;
    return broker(opts, files, model, agentDir);
  }
  return broker('', [], 'large', null);
}

/**
 * Stateful progressive context expansion helper — retrieves additional skills & L3 refs
 * only when execution triggers fire, deduplicating against already-delivered state.
 */
function expandContextOnDemand(state, triggerKey, agentDir = null) {
  const activeState = state || createExpansionState();
  const plan = planExpansion(activeState, triggerKey);
  if (plan.status !== 'EXPANDED') return { ...plan, skills: [], references: [], state: activeState };
  const resolvedAgentDir = agentDir || findAgentDir();
  const allSkills = loadSkills(resolvedAgentDir);
  const byName = new Map(allSkills.map(s => [s.name, s]));
  const retrievedSkills = plan.newSkills
    .map(n => byName.get(n))
    .filter(Boolean)
    .map(s => ({
      name: s.name,
      content: ensureBalancedFences(s.keyRules || stripBoilerplateLossless(s.content || '')),
      estTokens: estimateHeuristicTokens(s.keyRules || s.content || ''),
    }));
  const retrievedRefs = plan.newRefs.map(r => loadL3Reference(r, resolvedAgentDir));
  return { ...plan, skills: retrievedSkills, references: retrievedRefs, state: activeState };
}

module.exports = {
  broker,
  resolveContext,
  brokerForPipeline,
  selectSkills,
  loadSkills,
  scoreSkill,
  tokenize,
  findAgentDir,
  extractKeyRules,
  tryNativeContextBroker,
  formatPrompt,
  buildProgressiveSkillLayers,
  loadL3Reference,
  expandContextOnDemand,
  createExpansionState,
  CONTEXT_PROFILES,
  selectContextProfile,
};

// ── CLI Entry ─────────────────────────────────────────────────────────────────

if (require.main === module) {
  const argv = process.argv.slice(2);

  if (!argv.length || argv.includes('--help') || argv.includes('-h')) {
    console.log(`
${BOLD}context_broker.js${RESET} — Tribunal Focus-without-Compromise Context Engine

${BOLD}Usage:${RESET}
  node .agent/scripts/context_broker.js --task "<description>" [options]
  node .agent/scripts/context_broker.js demo

${BOLD}Options:${RESET}
  --task    <text>     Task description to match against skill catalogue
  --file    <path>     File being touched (repeat for multiple files)
  --model   <size>     large (default) | small  — model tier
  --output  <format>   report (default) | json | names | prompt

${BOLD}Model tiers:${RESET}
  large   Full Essential + condensed Supplementary (Claude Opus, Gemini 2.5 Pro, GPT-4o)
  small   Essential only (Gemini Flash, GPT-4o-mini)

${BOLD}Examples:${RESET}
  node .agent/scripts/context_broker.js --task "JWT auth API" --model large
  node .agent/scripts/context_broker.js --task "landing page" --file Hero.tsx --output names
  node .agent/scripts/context_broker.js --task "RAG pipeline" --output prompt > context.md
  node .agent/scripts/context_broker.js demo
`);
    process.exit(0);
  }

  const agentDir = findAgentDir();

  if (argv[0] === 'demo') {
    runDemo(agentDir);
    process.exit(0);
  }

  // Parse args
  const taskIdx = argv.indexOf('--task');
  const modelIdx = argv.indexOf('--model');
  const outputIdx = argv.indexOf('--output');

  const task = taskIdx !== -1 && argv[taskIdx + 1] ? argv[taskIdx + 1] : '';
  const model = modelIdx !== -1 && argv[modelIdx + 1] ? argv[modelIdx + 1] : 'large';
  const output = outputIdx !== -1 && argv[outputIdx + 1] ? argv[outputIdx + 1] : 'report';

  if (!task) {
    console.error(`${RED}✖ --task is required${RESET}`);
    process.exit(1);
  }

  // Collect --file arguments (may appear multiple times)
  const files = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--file' && argv[i + 1]) files.push(argv[i + 1]);
  }

  const validModels = ['large', 'small'];
  let effectiveModel = model;
  if (!validModels.includes(model)) {
    console.error(`${YELLOW}⚠ Unknown model tier "${model}" — defaulting to "large"${RESET}`);
    effectiveModel = 'large';
  }

  const t0 = Date.now();
  const skills = loadSkills(agentDir);
  const selection = selectSkills(task, files, effectiveModel, skills);
  const elapsed = Date.now() - t0;

  switch (output) {
    case 'json':
      console.log(formatJson(task, effectiveModel, selection));
      break;
    case 'names':
      console.log(formatNames(selection, effectiveModel));
      break;
    case 'prompt':
      console.log(formatPrompt(task, effectiveModel, selection));
      break;
    case 'pipeline-plan': {
      const pipelinePlan = brokerForPipeline(task, files, 'plan', agentDir);
      console.log(formatPipelinePlan(task, pipelinePlan));
      break;
    }
    case 'pipeline-build': {
      const pipelineBuild = brokerForPipeline(task, files, 'build', agentDir);
      console.log(formatPipelineBuild(task, pipelineBuild));
      break;
    }
    default: // 'report'
      formatReport(task, effectiveModel, selection, elapsed);
      break;
  }
}
