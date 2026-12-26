#!/usr/bin/env node
/**
 * impact_classifier.js — Adaptive Governance Impact Classifier
 * ===============================================================
 * Analyzes diffs, file extensions, and structural changes to classify
 * tasks into Governance Impact Tiers (Tier 0 to Tier 3).
 *
 * Impact Tiers:
 *   Tier 0 (Fast-Pass):      Score < 0.15. Typo, pure CSS, markdown, comments, <10 lines.
 *                            0 LLM calls, 0 Socratic gate, <10ms execution.
 *   Tier 1 (Express Pass):   Score 0.15 - 0.35. Single file logic change.
 *                            1 domain specialist reviewer, 0 Socratic gate.
 *   Tier 2 (Targeted Audit): Score 0.35 - 0.70. Multi-file edits, non-critical domain logic.
 *                            2 reviewers, Socratic gate if ambiguity > 0.5.
 *   Tier 3 (Full Gauntlet):  Score > 0.70 or critical paths (auth, schema, security, payment).
 *                            Full multi-agent gauntlet + strict Human Gate.
 *
 * Usage:
 *   node .agent/scripts/impact_classifier.js --files "src/app.css" --diff "+color: red;"
 *   node .agent/scripts/impact_classifier.js --task "Fix typo in comment"
 */

'use strict';

const { requireKit } = require('./_kit');
const path = require('path');
const { parseArgs } = require('./_utils');
const { HIGH_RISK_PATTERNS, HIGH_RISK_EXTENSIONS } = requireKit('src/system1/constants');

let _cachedMonotonicResolver = null;
function getMonotonicResolver() {
  if (!_cachedMonotonicResolver) {
    // Lazy resolve to prevent circular require with intent_context.js -> impact_classifier.js
    _cachedMonotonicResolver =
      requireKit('src/system1/decision_engine').resolveMonotonicImpactTier;
  }
  return _cachedMonotonicResolver;
}

// Critical file patterns that automatically force Tier 3
const CRITICAL_PATTERNS = [
  /auth/i,
  /security/i,
  /payment/i,
  /billing/i,
  /schema/i,
  /migration/i,
  /permission/i,
  /jwt/i,
  /crypto/i,
  /secret/i,
  /eval/i,
  /credential/i,
  /package\.json/i,
  /package-lock\.json/i,
  /pnpm-lock\.yaml/i,
  /yarn\.lock/i,
  /cargo\.lock/i,
  /cargo\.toml/i,
  /\.github[/\\]workflows/i,
  /\.agent[/\\]/i,
  /\.tribunal[/\\]/i,
  /dockerfile/i,
  /docker-compose/i,
  /\.tf$/i,
  /\.tfvars$/i,
  /\.env/i,
  /server\.js/i,
];

// Low-impact extensions / patterns for Tier 0
const FAST_PASS_EXTENSIONS = ['.css', '.scss', '.less', '.md', '.txt', '.svg', '.png', '.jpg'];

/**
 * Classify impact based on files, diff content, and task description
 * @param {Object} opts - Options { files, diff, task, lineCount }
 * @returns {Object} Tier payload { tier, score, reasoning, maxReviewers, requireGate }
 */
function classifyImpact(opts = {}) {
  if (!opts || typeof opts !== 'object') opts = {};
  const stripZeroWidth = value =>
    typeof value === 'string' ? value.replace(/[\u200B-\u200D\uFEFF]/g, '') : '';
  const rawFiles = opts.files;
  const files = Array.isArray(rawFiles)
    ? rawFiles.map(f => (typeof f === 'string' ? stripZeroWidth(f).trim() : '')).filter(Boolean)
    : typeof rawFiles === 'string' && stripZeroWidth(rawFiles).trim().length > 0
      ? [stripZeroWidth(rawFiles).trim()]
      : [];
  const diff = stripZeroWidth(opts.diff);
  const rawTaskInput = opts.task;
  const task = stripZeroWidth(
    typeof rawTaskInput === 'string'
      ? rawTaskInput
      : rawTaskInput && typeof rawTaskInput === 'object'
        ? rawTaskInput.task || rawTaskInput.spec || ''
        : '',
  );
  const hasExplicitLineCount =
    typeof opts.lineCount === 'number' && Number.isFinite(opts.lineCount) && opts.lineCount >= 0;
  const lineCount = hasExplicitLineCount
    ? opts.lineCount
    : diff.length > 0
      ? diff.split('\n').length
      : 0;

  // Fail-closed on completely empty governance contexts (including malformed non-finite without files/task/diff)
  if (files.length === 0 && !diff && !task && !hasExplicitLineCount) {
    return {
      tier: 3,
      score: 1.0,
      maxReviewers: 8,
      requireGate: true,
      reasoning: ['Fail-closed: No valid files, diff, task, or lineCount governance evidence supplied'],
      fastPass: false,
    };
  }

  let score = 0.2; // Base baseline score
  const reasoning = [];

  const isCriticalPatternMatch = value =>
    CRITICAL_PATTERNS.some(pat => pat.test(value)) ||
    HIGH_RISK_PATTERNS.test(value) ||
    HIGH_RISK_EXTENSIONS.test(value);

  // Check 1: Critical File Patterns & Diff
  const isCriticalFile = files.some(file => isCriticalPatternMatch(file));
  const isCriticalTask = isCriticalPatternMatch(task);
  const isCriticalDiff = diff && isCriticalPatternMatch(diff);

  if (isCriticalFile || isCriticalTask || isCriticalDiff) {
    score += 0.6;
    reasoning.push('Critical path detected (auth/security/schema/payment)');
  }

  // Check 2: File Extensions & Types
  const allFastPass =
    files.length > 0 &&
    files.every(f => FAST_PASS_EXTENSIONS.includes(path.extname(f).toLowerCase()));
  if (allFastPass) {
    score -= 0.25;
    reasoning.push('All modified files are low-risk assets (styles/docs/assets)');
  }

  // Check 3: Line Count & Diff Size
  // If critical path is detected, small line count MUST NOT lower score below Tier 3
  if (!isCriticalFile && !isCriticalTask && !isCriticalDiff) {
    if (lineCount <= 10) {
      score -= 0.15;
      reasoning.push('Small diff size (<= 10 lines)');
    } else if (lineCount > 100) {
      score += 0.3;
      reasoning.push('Large diff size (> 100 lines)');
    } else if (lineCount > 30) {
      score += 0.15;
      reasoning.push('Medium diff size (30-100 lines)');
    }
  } else {
    // For critical paths, large diff increases risk further, small diff never reduces risk
    if (lineCount > 100) {
      score += 0.3;
      reasoning.push('Large diff size in critical path (> 100 lines)');
    } else if (lineCount > 30) {
      score += 0.15;
      reasoning.push('Medium diff size in critical path (30-100 lines)');
    }
  }

  // Check 4: Task Keywords
  const taskStr = task;
  const taskLower = taskStr.toLowerCase();
  if (/typo|fix comment|format|lint|rename|css|style|docs|readme/i.test(taskLower)) {
    score -= 0.2;
    reasoning.push('Task signals simple edit or formatting');
  }
  if (/refactor|rewrite|architecture|redesign|migration|overhaul|security/i.test(taskLower)) {
    score += 0.35;
    reasoning.push('Task signals structural refactor or security review');
  }

  // Clamp score between 0.0 and 1.0
  score = Math.max(0.0, Math.min(1.0, score));

  // Determine legacy tier
  let tier = 1;
  if (isCriticalFile || isCriticalTask || isCriticalDiff) {
    tier = 3;
    score = Math.max(score, 0.85);
  } else if (score < 0.15 && allFastPass) {
    tier = 0;
  } else if (score < 0.35) {
    tier = 1;
  } else if (score < 0.7) {
    tier = 2;
  } else {
    tier = 3;
  }

  // Monotonic alignment with canonical decision_engine.js (M503 fast-pass safe, critical risk upward-monotonic).
  // Preserve single-file Express Pass (Tier 1) when monotonicTier is strictly a 2-word ambiguity bump on <=50 lines.
  const resolveMonotonicImpactTier = getMonotonicResolver();
  const monotonicTier = resolveMonotonicImpactTier({
    files,
    lines: lineCount,
    task: taskStr,
    diff,
  });
  const singleNonCriticalFileExpress =
    tier === 1 &&
    monotonicTier === 2 &&
    files.length === 1 &&
    lineCount <= 50 &&
    !isCriticalFile &&
    !isCriticalTask &&
    !isCriticalDiff;
  if (!singleNonCriticalFileExpress && monotonicTier > tier) {
    tier = monotonicTier;
    score = Math.max(score, tier === 3 ? 0.85 : tier === 2 ? 0.45 : 0.2);
    reasoning.push(`Monotonic safety alignment upgraded tier to Tier ${tier}`);
  }

  const maxReviewers = tier === 0 ? 0 : tier === 1 ? 1 : tier === 2 ? 2 : 8;
  const requireGate = tier >= 2;

  return {
    tier,
    score: parseFloat(score.toFixed(2)),
    maxReviewers,
    requireGate,
    reasoning,
    fastPass: tier === 0,
  };
}

module.exports = { classifyImpact };

// Direct CLI Execution
if (require.main === module) {
  try {
    const schema = {
      files: { type: 'string', default: null },
      diff: { type: 'string', default: null },
      task: { type: 'string', default: null },
      lines: { type: 'number', default: null },
      json: { type: 'boolean', default: false },
    };
    const parsed = parseArgs(process.argv.slice(2), schema);
    const flags = (parsed && parsed.flags) || {};
    const rawFiles = flags.files;
    const files = Array.isArray(rawFiles)
      ? rawFiles
      : typeof rawFiles === 'string' && rawFiles.length > 0
        ? rawFiles
            .split(',')
            .map(f => f.trim())
            .filter(Boolean)
        : [];
    const diff = typeof flags.diff === 'string' ? flags.diff : '';
    const task = typeof flags.task === 'string' ? flags.task : '';
    const lineCount =
      flags.lines !== undefined && flags.lines !== null ? parseInt(flags.lines, 10) : undefined;

    // Fail-closed check: if called with no arguments at all, fail closed to Tier 3
    if (
      files.length === 0 &&
      !diff &&
      !task &&
      (lineCount === undefined || Number.isNaN(lineCount))
    ) {
      const failClosedResult = {
        tier: 3,
        score: 1.0,
        maxReviewers: 8,
        requireGate: true,
        reasoning: ['Fail-closed: No files, diff, or task context provided to CLI'],
        fastPass: false,
      };
      if (flags.json) {
        console.log(JSON.stringify(failClosedResult, null, 2));
      } else {
        console.log(`\n━━━ Adaptive Governance Impact Tier ━━━━━━━━━━━━━`);
        console.log(`  Tier:         Tier 3 (GAUNTLET)`);
        console.log(`  Score:        1.0`);
        console.log(`  Max Reviewers:8`);
        console.log(`  Require Gate: true`);
        console.log(`  Reasoning:    Fail-closed: No files, diff, or task context provided`);
        console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`);
      }
      process.exit(0);
    }

    const result = classifyImpact({
      files,
      diff,
      task,
      lineCount: Number.isNaN(lineCount) ? undefined : lineCount,
    });

    if (flags.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`\n━━━ Adaptive Governance Impact Tier ━━━━━━━━━━━━━`);
      console.log(
        `  Tier:         Tier ${result.tier} (${result.fastPass ? 'FAST-PASS' : result.tier === 1 ? 'EXPRESS' : result.tier === 2 ? 'TARGETED' : 'GAUNTLET'})`,
      );
      console.log(`  Score:        ${result.score}`);
      console.log(`  Max Reviewers:${result.maxReviewers}`);
      console.log(`  Require Gate: ${result.requireGate}`);
      console.log(`  Reasoning:    ${result.reasoning.join(' | ') || 'Baseline assessment'}`);
      console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`);
    }
  } catch (err) {
    const failClosedResult = {
      tier: 3,
      score: 1.0,
      maxReviewers: 8,
      requireGate: true,
      reasoning: [`Fail-closed error: ${err.message}`],
      fastPass: false,
    };
    console.log(JSON.stringify(failClosedResult, null, 2));
    process.exit(1);
  }
}
