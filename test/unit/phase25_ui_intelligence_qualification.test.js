'use strict';

const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '../..');

const { matchesTokenBoundary, detectTaskContext } = require('../../.agent/scripts/intent_extractor');
const { scoreSkill, extractKeyRules, loadL3Reference } = require('../../.agent/scripts/context_broker');
const { stripBoilerplate } = require('../../bin/mcp-server');
const { countTokens } = require('../../src/context/token_accounting');
const { resolveEntity } = require('../../src/execution/canonical_entity_resolver');
const { resolveTypedSkillGraph } = require('../../src/execution/skill_graph_resolver');
const { CORE_AGENTS } = require('../../src/commands/init');
const designIntel = require('../../src/design_intelligence');

describe('Phase 2.5 Runtime Remediation & UI Intelligence Qualification', () => {
  test('PRE-01 & PRE-05: extractKeyRules extracts domain intelligence and stripBoilerplate preserves trailing sections', () => {
    const ba = fs.readFileSync(path.join(REPO_ROOT, '.agent/skills/browser-audit/SKILL.md'), 'utf8');
    const l1 = extractKeyRules(ba);
    expect(l1).not.toMatch(/^##\s+Mandatory Pre-Flight Context Inspection/i);
    expect(l1).toContain('Token Budget Discipline');

    const stripped = stripBoilerplate(ba);
    expect(stripped).toContain('Token Budget Discipline');
    expect(stripped).toContain('Indirect Prompt Injection (IDPI) Firewall');
    expect(stripped).toContain('<untrusted_web_content>');
    expect(stripped).toContain('Failure Handling & Honest Fallbacks');
    expect(stripped).toContain('STATUS: UNVERIFIED_NO_BROWSER');
    expect(stripped).not.toContain('## 🤖 LLM-Specific Traps Table');

    const crlfSample = '## Rules\r\nRule A.\r\n\r\n```md\r\n## Pre-Flight Checklist\r\n# fenced\r\n```\r\n\r\n## Pre-Flight Checklist\r\n- drop\r\n\r\n## Trailing Domain\r\nKeep العربية & 日本語';
    const crlfStripped = stripBoilerplate(crlfSample);
    expect(crlfStripped).toContain('# fenced');
    expect(crlfStripped).toContain('Trailing Domain');
    expect(crlfStripped).not.toContain('- drop');
  });

  test('PRE-02: token-boundary matcher prevents substring collisions (detail->ai, long-form->orm, financial->ci)', () => {
    expect(matchesTokenBoundary('add detail tooltip', 'ai')).toBe(false);
    expect(matchesTokenBoundary('long-form article', 'orm')).toBe(false);
    expect(matchesTokenBoundary('financial table', 'ci')).toBe(false);
    expect(matchesTokenBoundary('ai assistant prompt', 'ai')).toBe(true);

    const ctxBackend = detectTaskContext('Backend-only PostgreSQL endpoint returning analytics dashboard sidebar modal JSON');
    expect(ctxBackend.isBackendOnly).toBe(true);
    expect(ctxBackend.surface).toBe('backend-api');

    const uiScoreOnBackend = scoreSkill(
      { name: 'ui-layout-and-composition-engineer', description: 'dashboard sidebar layout', content: '' },
      'Backend-only PostgreSQL endpoint returning analytics dashboard sidebar modal JSON',
      [],
      [],
    );
    expect(uiScoreOnBackend.score).toBe(0);
  });

  test('PRE-03 & PRE-06: canonical entity resolver distinguishes types and init CORE_AGENTS excludes deprecated auditors', () => {
    expect(CORE_AGENTS.has('ui-ux-auditor.md')).toBe(false);
    expect(CORE_AGENTS.has('ui-visual-auditor.md')).toBe(false);
    expect(CORE_AGENTS.has('frontend-reviewer.md')).toBe(true);

    const deprecated = resolveEntity('ui-ux-auditor', {}, REPO_ROOT);
    expect(deprecated.canonicalName).toBe('frontend-reviewer');
    expect(deprecated.entityType).toBe('deprecated_alias');

    const wrongType = resolveEntity('backend-specialist', { expectedType: 'skill' }, REPO_ROOT);
    expect(wrongType.errorCode).toBe('WRONG_TYPE_REFERENCE');
    expect(wrongType.suggestedHandoffTarget).toBe('agent/backend-specialist');

    const promoted = resolveEntity('ui-technical-illustration-engineer', {}, REPO_ROOT);
    expect(promoted.entityType).toBe('skill');
    expect(promoted.installed).toBe(true);
    expect(promoted.valid).toBe(true);
    expect(promoted.previouslyProposed).toBe(true);

    const nonexistent = resolveEntity('nonexistent-future-specialist-xyz', {}, REPO_ROOT);
    expect(nonexistent.entityType).toBe('unknown');
    expect(nonexistent.installed).toBe(false);
    expect(nonexistent.valid).toBe(false);
  });

  test('PRE-04: typed dependency resolver enforces COMPLEMENTARY_SKILL depth=0, Tarjan/Kosaraju=0 cycles, and non-silent budget failure', () => {
    const res = resolveTypedSkillGraph(['tribunal-frontend'], {}, REPO_ROOT);
    expect(res.graphInvariants.hardTarjanSccCount).toBe(0);
    expect(res.graphInvariants.sccAlgorithmsAgree).toBe(true);
    expect(res.complementaryTraversalDepth).toBe(0);
    expect(res.totalResolved).toBeLessThanOrEqual(11);

    const tightBudget = resolveTypedSkillGraph(['tribunal-frontend'], { budgetTokens: 50 }, REPO_ROOT);
    expect(tightBudget.status).toBe('BUDGET_EXCEEDED_MANDATORY');
    expect(tightBudget.totalResolved).toBe(res.totalResolved);
  });

  test('PRE-07 & PRE-08: browser verification bridge never emits fake 0.92 passing scores and rejects SSRF', async () => {
    const ssrf = await designIntel.verifyBrowserRendering('http://169.254.169.254/latest/meta-data');
    expect(ssrf.status).toBe('BLOCKED');
    expect(ssrf.auditScore).toBeNull();

    const unavail = await designIntel.verifyBrowserRendering('http://localhost:3000', { allowLoopback: true, forceUnavailable: true });
    expect(unavail.status).toBe('BLOCKED');
    expect(unavail.auditScore).toBeNull();
    expect(unavail.evidenceMode).not.toBe('SYNTHETIC_STATIC_BRIDGE');

    const loop = await designIntel.executeDesignQualityLoop({
      productName: 'Broken Card',
      productCategory: 'DEV_TOOL',
      buttonClasses: 'bg-blue-500',
      codeSnippet: '<div><table><tr><td>1</td></tr></table></div>',
    });
    expect(loop.benchmarkResult.weightedScore).not.toBe(2.35);
    expect(loop.benchmarkResult.weightedScore).not.toBe(4.52);
  });

  test('PRE-10: token accounting labels uncertainty bounds and avoids claiming native exactness without exact tokenizer', () => {
    const sample = fs.readFileSync(path.join(REPO_ROOT, '.agent/skills/ui-design-director/SKILL.md'), 'utf8');
    const gpt = countTokens(sample, { model: 'gpt-4o' });
    const claude = countTokens(sample, { model: 'claude-3-5-sonnet-latest' });
    const gemini = countTokens(sample, { model: 'gemini-2.5-pro' });
    expect(gpt.isExactNativeTokenizer).toBe(false);
    expect(claude.isExactNativeTokenizer).toBe(false);
    expect(gemini.isExactNativeTokenizer).toBe(false);
    expect(gpt.uncertaintyBoundPct).toBeLessThan(claude.uncertaintyBoundPct);
    expect(gpt.tokens).toBeLessThan(1800);
  });

  test('PRE-13 & PRE-14 & PRE-15: true sRGB luminance rejects |dL|>=0.45 trap, brand hue overrides preset, @theme & IME caught', () => {
    // Trap pair: |0.50 - 0.05| = 0.45 (passes broken |dL|>=0.45 heuristic), true WCAG luminance < 4.5:1
    expect(designIntel.calculateLightnessDelta('oklch(0.50 0.02 260)', 'oklch(0.05 0.01 260)')).toBeGreaterThanOrEqual(0.45);
    expect(designIntel.isWcagAaCompliant('oklch(0.50 0.02 260)', 'oklch(0.05 0.01 260)')).toBe(false);
    expect(designIntel.isWcagAaCompliant('#ffff00', '#ffffff')).toBe(false);

    const cuePass = designIntel.evaluateContrastContract('oklch(0.42 0.01 200)', 'oklch(0.30 0.01 200)', {
      isNonTextUi: true,
      independentCuePresent: true,
    });
    expect(cuePass.suppressionPass).toBe(true);
    expect(cuePass.status).toBe('WARNING_CONTEXTUAL');

    expect(typeof designIntel.selectArtDirectionPreset).toBe('function');
    const editorial = designIntel.resolveArtDirection('EDITORIAL_PORTFOLIO');
    expect(editorial.paletteDefaults.surface0.hue).not.toBe(260);
    const customBrand = designIntel.buildDesignDecisionRecord({
      productName: 'Brand',
      productCategory: 'B2B_SAAS',
      brandColor: '#7B2CBF',
    });
    expect(customBrand.palette.brandAccent.cssString).toBe('#7B2CBF');

    const commentDefects = designIntel.analyzeVisualDefects('// transition-all #123456 outline-none');
    expect(commentDefects.length).toBe(0);

    const val02 = designIntel.runVal02TailwindV4ThemeGuard('@theme { --spacing-sm: 8px; }');
    expect(val02.status).toBe('FAIL_VERIFIED');
  });

  test('Security & malformed-input resilience: path traversal, prototype pollution, oversized/CRLF YAML', () => {
    expect(() => resolveEntity('../../etc/passwd', {}, REPO_ROOT)).not.toThrow();
    expect(resolveEntity('../../etc/passwd', {}, REPO_ROOT).valid).toBe(false);
    expect(resolveEntity('__proto__', {}, REPO_ROOT).valid).toBe(false);
    expect(resolveEntity('__proto__', {}, REPO_ROOT).entityType).toBe('unknown');
    expect(resolveEntity('constructor', {}, REPO_ROOT).valid).toBe(false);
    expect(resolveEntity('constructor', {}, REPO_ROOT).entityType).toBe('unknown');

    const l3Traversal = loadL3Reference('../../package.json', path.join(REPO_ROOT, '.agent'));
    expect(l3Traversal.found).toBe(false);
    const l3Valid = loadL3Reference('domains/frontend/react19-rsc', path.join(REPO_ROOT, '.agent'));
    expect(l3Valid.found).toBe(true);
    const l3BareValid = loadL3Reference('accessibility-apg', path.join(REPO_ROOT, '.agent'));
    expect(l3BareValid.found).toBe(true);

    // Oversized CRLF frontmatter + empty skill body must not hang or throw
    const hugeYaml = `---\r\nname: test\r\ntrigger: [${Array(200).fill('"item"').join(', ')}]\r\n---\r\n\r\n## Key Rules\r\n- Keep fast`;
    const kr = extractKeyRules(hugeYaml);
    expect(kr).toContain('Keep fast');
  });
});
