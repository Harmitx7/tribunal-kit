'use strict';

/**
 * src/context/portable_exporter.js — Canonical Phase 5C Universal Portable Exporter
 *
 * Unifies portable Markdown export with:
 * - Skill-local `references/`, domain `references/domains/...`, and shared `references/` resolution
 * - Nested relative paths, cycle guard, Windows/POSIX normalization
 * - Strict workspace containment (rejects `..`, absolute paths, drive prefixes, symlink escapes)
 * - URL vs local path distinction & illustrative code-example exclusion
 * - Explicit `SOFT_TARGET` / `HARD_CEILING` / `BUDGET_EXCEEDED_MANDATORY`
 * - Honest heuristic token provenance (never mislabeled as exact provider-native counts)
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { countTokens } = require('./token_accounting');

function sha256(str) {
  return crypto.createHash('sha256').update(String(str), 'utf8').digest('hex');
}

function estTokens(text) {
  return countTokens(String(text || ''), { model: 'gpt-4o', kind: 'prose' }).tokens;
}

function stripFrontmatter(md) {
  return String(md || '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
}

function balanceCodeFences(md) {
  const lines = String(md || '').split(/\r?\n/);
  let openFence = null;
  for (const line of lines) {
    const m = line.match(/^[ ]{0,3}(`{3,})/);
    if (m) {
      if (!openFence) openFence = m[1];
      else if (m[1].length >= openFence.length) openFence = null;
    }
  }
  if (openFence) {
    lines.push(openFence);
  }
  return lines.join('\n');
}

function stripProviderSpecificSyntax(md) {
  return String(md || '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
    .replace(/\{\{\s*ANTIGRAVITY_[A-Z0-9_]+\s*\}\}/g, '');
}

function deduplicateGovernance(rules) {
  const seen = new Set();
  const out = [];
  for (const r of rules) {
    const k = String(r || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (k && !seen.has(k)) {
      seen.add(k);
      out.push(String(r).trim());
    }
  }
  return out;
}

function isSafeRelativeRef(rawRef) {
  if (!rawRef || typeof rawRef !== 'string') return false;
  if (/^https?:\/\//i.test(rawRef) || /^mailto:/i.test(rawRef)) return false;
  const norm = rawRef.replace(/\\/g, '/').trim();
  if (!norm || norm.includes('\0')) return false;
  if (path.isAbsolute(norm) || /^[a-zA-Z]:/.test(norm)) return false;
  const segs = norm.split('/');
  if (segs.some(s => s === '..')) return false;
  return true;
}

function safeRealResolve(rootDir, relPath) {
  try {
    const realRoot = fs.realpathSync(rootDir);
    const candidate = path.resolve(realRoot, relPath);
    if (!candidate.startsWith(realRoot + path.sep)) return null;
    if (!fs.existsSync(candidate)) return null;
    const realTarget = fs.realpathSync(candidate);
    if (!realTarget.startsWith(realRoot + path.sep)) return null; // symlink escape blocked
    return realTarget;
  } catch {
    return null;
  }
}

/**
 * Resolves references inside Markdown relative to BOTH:
 *  1) originating skill directory (`<skillDir>/references/...` or `<skillDir>/<rel>`)
 *  2) shared `.agent/references/` directory
 * Protects against path traversal, absolute paths, symlink escapes, and circular chains.
 */
function inlinePortableRefs(md, agentDir, options = {}) {
  const skillDir = options.skillDir || null;
  const maxDepth = typeof options.maxDepth === 'number' ? options.maxDepth : 2;
  const depth = options._depth || 0;
  const visited = options._visited || new Set();

  const inlined = [];
  const unresolved = [];
  const blocked = [];
  const circular = [];
  const refsRoot = path.resolve(agentDir, 'references');
  const normSkillDir = skillDir ? path.resolve(skillDir) : null;

  // Match `.agent/references/...`, `references/...`, or relative `./references/...`
  const text = String(md || '').replace(
    /(?:\.\/)?(?:\.agent\/references\/|references\/)([A-Za-z0-9_./-]+\.md)/g,
    (full, rel) => {
      if (!isSafeRelativeRef(rel)) {
        blocked.push(full);
        return `[Reference blocked — unsafe path: ${rel}]`;
      }
      const normRel = rel.replace(/\\/g, '/');

      // 1) Try skill-local `<skillDir>/references/<rel>` first
      let abs = null;
      let scope = 'global';
      if (normSkillDir) {
        const localRefsRoot = path.join(normSkillDir, 'references');
        if (fs.existsSync(localRefsRoot)) {
          abs = safeRealResolve(localRefsRoot, normRel);
          if (abs) scope = 'skill_local';
        }
      }
      // 2) Try global `.agent/references/<rel>`
      if (!abs && fs.existsSync(refsRoot)) {
        abs = safeRealResolve(refsRoot, normRel);
        if (abs) scope = 'global';
      }
      // 3) Try originating directory for nested relative refs
      if (!abs && options.originDir && fs.existsSync(options.originDir)) {
        abs = safeRealResolve(options.originDir, normRel);
        if (abs) scope = 'relative_nested';
      }

      if (!abs) {
        unresolved.push(full);
        return `[Reference omitted — unavailable in portable bundle: ${normRel}]`;
      }

      const realKey = abs.toLowerCase();
      if (visited.has(realKey)) {
        circular.push(normRel);
        return `[Reference already included / circular guard: ${normRel}]`;
      }
      inlined.push({ ref: normRel, scope, path: abs });

      if (options.inlineBody && depth < maxDepth) {
        const nextVisited = new Set(visited);
        nextVisited.add(realKey);
        const body = fs.readFileSync(abs, 'utf8');
        const nested = inlinePortableRefs(body, agentDir, {
          skillDir: normSkillDir,
          originDir: path.dirname(abs),
          inlineBody: false,
          maxDepth,
          _depth: depth + 1,
          _visited: nextVisited,
        });
        for (const nr of nested.inlined) inlined.push(nr);
        for (const nu of nested.unresolved) unresolved.push(nu);
        for (const nb of nested.blocked) blocked.push(nb);
        for (const nc of nested.circular) circular.push(nc);
        return `[Reference (${scope}): ${normRel}]`;
      }
      return `[Reference available locally (${scope}): ${normRel}]`;
    },
  );

  // Deduplicate by ref name
  const uniqInlined = [];
  const seenRef = new Set();
  for (const item of inlined) {
    const key = `${item.scope}:${item.ref}`;
    if (!seenRef.has(key)) {
      seenRef.add(key);
      uniqInlined.push(item);
    }
  }

  return {
    text,
    inlined: uniqInlined,
    unresolved: [...new Set(unresolved)],
    blocked: [...new Set(blocked)],
    circular: [...new Set(circular)],
  };
}

function exportPortable({
  task = '',
  skillName = null,
  files = [],
  profile = 'compact',
  budget = null,
  budgetMode = 'SOFT_TARGET',
  includeGovernance = true,
  agentDir = null,
} = {}) {
  if (!['SOFT_TARGET', 'HARD_CEILING'].includes(budgetMode)) {
    return { status: 'INVALID_BUDGET_MODE', reason: `Expected SOFT_TARGET or HARD_CEILING, got ${budgetMode}` };
  }
  if (budget !== null && (typeof budget !== 'number' || !Number.isFinite(budget) || budget < 0)) {
    return { status: 'INVALID_BUDGET', reason: `Invalid budget: ${budget}` };
  }
  if (budget === 0) {
    return {
      status: 'BUDGET_EXCEEDED_MANDATORY',
      budget_mode: budgetMode,
      requested_budget: 0,
      delivered_estimate: 0,
      overflow_tokens: 0,
      overflow_pct: 0,
      silent_truncation: false,
      reason: 'EXPLICIT_ZERO_BUDGET_REFUSED',
      tokenizer_provenance: 'HEURISTIC_ESTIMATE (o200k_base offline unavailable)',
    };
  }

  const brokerPath = path.resolve(__dirname, '../../.agent/scripts/context_broker.js');
  const brokerMod = require(brokerPath);
  const resolvedAgentDir = agentDir || path.resolve(__dirname, '../../.agent');
  const allSkills = brokerMod.loadSkills(resolvedAgentDir, { noCache: true });
  const byName = new Map(allSkills.map(s => [s.name, s]));

  let selected = [];
  if (skillName) {
    const found = byName.get(skillName);
    if (!found) return { status: 'SKILL_NOT_FOUND', reason: skillName };
    selected = [found];
  } else {
    const r = brokerMod.broker(
      { task, files, model: profile === 'compact' ? 'small' : 'large', maxTokenLimit: budget || undefined, budgetMode },
      files,
      profile === 'compact' ? 'small' : 'large',
      resolvedAgentDir,
    );
    selected = r.essential || [];
  }

  const gov = includeGovernance
    ? deduplicateGovernance([
        'Preserve user requirements, brand identity, functional correctness, and WCAG AA accessibility (>=4.5:1 text / >=3:1 UI, visible focus rings, keyboard reachability).',
        'Respect negative constraints and brownfield invariants: preserve existing navigation links, form fields, and test identifiers unless explicitly asked to change them.',
        'Do not fabricate test passes or browser checks; mark missing capabilities explicitly (e.g. UNVERIFIED_NO_BROWSER).',
      ])
    : [];

  const header = [
    '# Task Engineering Context',
    task ? `\n## Objective\n${task}` : '',
    includeGovernance ? `\n## Core Obligations & Constraints\n${gov.map(g => `- ${g}`).join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const extractCompact = sk => {
    const body = stripFrontmatter(sk.content || sk.body || '');
    if (typeof brokerMod.buildProgressiveSkillLayers === 'function') {
      const layers = brokerMod.buildProgressiveSkillLayers(sk);
      if (layers && typeof layers.l1 === 'string' && layers.l1.trim().length >= 30) {
        return balanceCodeFences(layers.l1.trim());
      }
    }
    if (typeof sk.keyRules === 'string' && sk.keyRules.trim().length >= 30) {
      return balanceCodeFences(sk.keyRules.trim());
    }
    return balanceCodeFences(body.slice(0, 1200));
  };

  const prepared = selected.map(sk => {
    const skillDir = path.join(resolvedAgentDir, 'skills', sk.name);
    const raw =
      profile === 'compact'
        ? extractCompact(sk)
        : balanceCodeFences(stripFrontmatter(sk.content || sk.body || ''));
    const clean = stripProviderSpecificSyntax(raw);
    const refRes = inlinePortableRefs(clean, resolvedAgentDir, { skillDir, inlineBody: false });
    const block = `\n\n## Guidance: ${sk.name}\n${balanceCodeFences(refRes.text.trim())}`;
    return {
      name: sk.name,
      layer: profile === 'compact' ? 'L1_ESSENTIAL' : 'L2_FULL',
      block,
      est: estTokens(block),
      inlined: refRes.inlined,
      unresolved: refRes.unresolved,
      blocked: refRes.blocked,
      circular: refRes.circular,
    };
  });

  const buildCandidate = (kept, omitted) => {
    const footer =
      omitted.length > 0
        ? `\n\n## Omitted Guidance (Budget=${budget})\n- ${omitted.map(o => `${o.name} (~${o.est} tok)`).join('\n- ')}\n`
        : '';
    const full = balanceCodeFences(header + kept.map(k => k.block).join('') + footer);
    return { full, tokens: estTokens(full), footerTokens: estTokens(footer) };
  };

  const kept = [];
  const omitted = [...prepared];

  if (budget === null) {
    kept.push(...prepared);
    omitted.length = 0;
  } else {
    for (let i = 0; i < prepared.length; i++) {
      const next = prepared[i];
      const trialKept = [...kept, next];
      const trialOmitted = prepared.slice(i + 1);
      const trial = buildCandidate(trialKept, trialOmitted);
      if (trial.tokens <= budget) {
        kept.push(next);
        omitted.shift();
      } else if (kept.length === 0 && profile !== 'compact') {
        const rawSk = byName.get(next.name);
        const cText = balanceCodeFences(stripProviderSpecificSyntax(extractCompact(rawSk)));
        const cBlock = `\n\n## Guidance: ${next.name} (L1)\n${cText}`;
        const cItem = { ...next, layer: 'L1_FALLBACK', block: cBlock, est: estTokens(cBlock) };
        const cTrial = buildCandidate([cItem], trialOmitted);
        if (cTrial.tokens <= budget) {
          kept.push(cItem);
          omitted.shift();
        }
      }
    }
  }

  let built = buildCandidate(kept, omitted);
  let footerDroppedForHardCeiling = false;
  if (budget !== null && budgetMode === 'HARD_CEILING' && built.tokens > budget) {
    const noFooter = balanceCodeFences(header + kept.map(k => k.block).join(''));
    const noFooterTok = estTokens(noFooter);
    if (kept.length > 0 && noFooterTok <= budget) {
      built = { full: noFooter, tokens: noFooterTok, footerTokens: 0 };
      footerDroppedForHardCeiling = true;
    } else {
      const diff = built.tokens - budget;
      return {
        status: 'BUDGET_EXCEEDED_MANDATORY',
        budget_mode: budgetMode,
        requested_budget: budget,
        delivered_estimate: built.tokens,
        overflow_tokens: diff,
        overflow_pct: Number(((diff / budget) * 100).toFixed(2)),
        overflow_reason:
          'Complete serialized payload (header + minimum guidance + formatting) exceeds HARD_CEILING.',
        silent_truncation: false,
        tokenizer_provenance: 'HEURISTIC_ESTIMATE (o200k_base offline unavailable)',
      };
    }
  }

  const overflowTokens = budget !== null ? Math.max(0, built.tokens - budget) : 0;
  return {
    status: 'OK',
    budget_mode: budgetMode,
    requested_budget: budget,
    delivered_estimate: built.tokens,
    overflow_tokens: overflowTokens,
    overflow_pct: budget !== null && budget > 0 ? Number(((overflowTokens / budget) * 100).toFixed(2)) : 0,
    footer_dropped_for_hard_ceiling: footerDroppedForHardCeiling,
    governance_count: gov.length,
    kept_skills: kept.map(k => k.name),
    omitted_skills: omitted.map(o => o.name),
    references_inlined: kept.flatMap(k => k.inlined),
    references_unresolved: [...new Set(kept.flatMap(k => k.unresolved))],
    references_blocked: [...new Set(kept.flatMap(k => k.blocked))],
    references_circular: [...new Set(kept.flatMap(k => k.circular))],
    payload_sha256: sha256(built.full),
    payload: built.full,
    tokenizer_provenance: 'HEURISTIC_ESTIMATE (o200k_base offline unavailable)',
  };
}

module.exports = {
  exportPortable,
  inlinePortableRefs,
  isSafeRelativeRef,
  balanceCodeFences,
  stripProviderSpecificSyntax,
  deduplicateGovernance,
};
