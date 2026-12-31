'use strict';

/**
 * Multi-column reviewer status matrix. Shows recorded results only.
 */

const {
  isTTY,
  hasColor,
  RGB,
  COLORS,
  GLYPHS,
  color,
  dim,
  getColumns,
  visibleWidth,
  sanitizeTerminal,
} = require('./theme');
const { fitLine, wrapLines } = require('./layout');
const { renderProgressBar } = require('./progress');
const { summarizeReviewers } = require('../utils/reviewer_status');

const ALL_REVIEWERS = [
  ['logic-auditor', 'Logic & Correctness'],
  ['security-scanner', 'Security / OWASP'],
  ['type-safety-gate', 'Type Safety'],
  ['schema-reviewer', 'Schema / Database'],
  ['resilience-guard', 'Fault Tolerance'],
  ['sql-injection-gate', 'SQL Parameterization'],
  ['dependency-analyzer', 'Supply Chain / Deps'],
  ['prompt-injection-def', 'Prompt Defense'],
  ['complexity-reviewer', 'Code Complexity'],
  ['memory-leak-auditor', 'Resource Leaks'],
  ['pipeline-checker', 'CI/CD Workflows'],
  ['cognitive-boundary', 'Fabel Protocol'],
  ['accessibility-eval', 'WCAG 2.2 AA'],
  ['auth-boundary-gate', 'Auth & RBAC'],
  ['jwt-algorithm-guard', 'JWT Algorithms'],
  ['anti-hallucination-p0', 'Package Verification'],
  ['rate-limit-reviewer', 'API Throttling'],
  ['error-handling-gate', 'Async Error Traps'],
  ['context-budget-auditor', 'Context Windows'],
  ['model-param-validator', 'Model Signatures'],
  ['stream-error-reviewer', 'SSE / Streaming'],
  ['cost-explosion-guard', 'Token Runaway'],
  ['case-law-enforcer', 'Precedent Engine'],
  ['behavioral-contract', 'Contract Tests'],
  ['sanitization-auditor', 'Input Sanitization'],
  ['secrets-leak-guard', 'Zero Hardcoded Keys'],
  ['dag-cycle-detector', 'DAG Schedules'],
  ['vbc-evidence-auditor', 'Evidence Gate'],
];

function getIcon(status) {
  if (status === 'PASSED') return color(RGB.EMERALD, GLYPHS.success);
  if (['FAILED', 'ERROR', 'TIMEOUT'].includes(status)) return color(COLORS.error, GLYPHS.failure);
  return dim(GLYPHS.bullet);
}

/** @param {Array<{name: string, status: string}>} [records] - results of reviewers that ran */
function renderReviewerGrid(records) {
  const g = GLYPHS;
  const { available, executed, passed, status, reviewers, others } = summarizeReviewers(
    ALL_REVIEWERS.map(([name]) => name),
    records,
  );
  const didPass = status === 'PASSED';
  const summary = `${passed}/${available} reviewers passed, ${executed} run (${status})`;
  const shown = others
    .slice(0, 10)
    .map(other => `${sanitizeTerminal(other.name).replace(/\s+/g, ' ')} ${other.status}`);
  const more = others.length > shown.length ? ` and ${others.length - shown.length} more` : '';
  const otherProblems = shown.join(', ') + more;
  if (!isTTY && !hasColor) {
    console.log(`  ${didPass ? g.success : g.bullet} ${summary}`);
    if (otherProblems) console.log(`  Not in this list: ${otherProblems}`);
    return;
  }

  const cols = getColumns();
  const numCols = cols >= 110 ? 3 : cols >= 72 ? 2 : 1;
  const colWidth = Math.floor(Math.max(25, cols - 6) / numCols);

  console.log();
  const pct = (passed / available) * 100;
  console.log(
    renderProgressBar('Tribunal Swarm', pct, { width: 30, color: RGB.CYAN, labelWidth: 16 }),
  );
  console.log();

  for (let r = 0; r < Math.ceil(available / numCols); r++) {
    let line = '  ';
    for (let c = 0; c < numCols; c++) {
      const idx = r * numCols + c;
      if (idx >= available) break;

      const { name, status: result } = reviewers[idx];
      const icon = getIcon(result);
      const nameColored = result === 'NOT_RUN' ? dim(name) : color(RGB.ZINC_200, name);

      const itemStr = `${icon} ${nameColored}`;
      const rawLen = 2 + visibleWidth(name);
      const pad = Math.max(1, colWidth - rawLen);

      line += itemStr + ' '.repeat(pad);
    }
    console.log(fitLine(line));
  }

  console.log();
  for (const line of wrapLines(summary)) {
    console.log(`  ${color(didPass ? COLORS.success : COLORS.warning, line)}`);
  }
  if (otherProblems) {
    for (const line of wrapLines(`Not in this list: ${otherProblems}`)) console.log(`  ${line}`);
  }
  console.log();
}

module.exports = {
  renderReviewerGrid,
  ALL_REVIEWERS,
};
