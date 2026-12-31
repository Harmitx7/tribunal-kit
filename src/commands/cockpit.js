'use strict';

/**
 * Tribunal Swarm Cockpit — Interactive Real-Time TUI Terminal Dashboard.
 *
 * Full-screen terminal monitor for inspecting parallel multi-agent swarms,
 * 28-reviewer verification grids, DAG execution waves, and cognitive telemetry.
 */

Object.defineProperty(exports, '__esModule', { value: true });
exports.cmdCockpit = cmdCockpit;
exports.renderCockpitFrame = renderCockpitFrame;
exports.gatherOperationalTelemetry = gatherOperationalTelemetry;

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const {
  color,
  bold,
  dim,
  RGB,
  COLORS,
  GLYPHS,
  isTTY,
  fitLine,
  getColumns,
  renderBanner,
  renderPanel,
  renderProgressBar,
  renderMetric,
  renderReviewerGrid,
  ALL_REVIEWERS,
} = require('../tui');
const { normalizeStatus, summarizeReviewers } = require('../utils/reviewer_status');

// Agents that record their results under another name than the dashboard shows.
const REVIEWER_ALIASES = {
  'logic-reviewer': 'logic-auditor',
  'security-auditor': 'security-scanner',
  'type-safety-reviewer': 'type-safety-gate',
  'resilience-reviewer': 'resilience-guard',
  'dependency-reviewer': 'dependency-analyzer',
  'pipeline-reviewer': 'pipeline-checker',
};

/**
 * Inspect workspace metrics for the dashboard.
 */
function gatherWorkspaceMetrics(targetDir) {
  const agentDest = path.join(targetDir, '.agent');
  const isInstalled = fs.existsSync(agentDest);

  let agentsCount = 0;
  let skillsCount = 0;
  let workflowsCount = 0;
  let memoryCount = 0;

  if (isInstalled) {
    try {
      const agentsDir = path.join(agentDest, 'agents');
      if (fs.existsSync(agentsDir)) {
        agentsCount = fs
          .readdirSync(agentsDir)
          .filter(f => f.endsWith('.md') && f !== 'README.md').length;
      }
      const skillsDir = path.join(agentDest, 'skills');
      if (fs.existsSync(skillsDir)) {
        skillsCount = fs.readdirSync(skillsDir).length;
      }
      const workflowsDir = path.join(agentDest, 'workflows');
      if (fs.existsSync(workflowsDir)) {
        workflowsCount = fs.readdirSync(workflowsDir).filter(f => f.endsWith('.md')).length;
      }
      const memFile = path.join(agentDest, '.tribunal', 'memory.json');
      if (fs.existsSync(memFile)) {
        const mem = JSON.parse(fs.readFileSync(memFile, 'utf8'));
        memoryCount = Array.isArray(mem.entries) ? mem.entries.length : 0;
      }
    } catch {
      // Fallback defaults on read error
    }
  }

  // Get active git branch
  let gitBranch = 'main';
  try {
    const headFile = path.join(targetDir, '.git', 'HEAD');
    if (fs.existsSync(headFile)) {
      const head = fs.readFileSync(headFile, 'utf8').trim();
      const match = head.match(/ref:\s+refs\/heads\/(.+)/);
      if (match) gitBranch = match[1];
    }
  } catch {
    gitBranch = 'detached';
  }

  return {
    isInstalled,
    agentsCount,
    skillsCount,
    workflowsCount,
    memoryCount,
    gitBranch,
  };
}

function countLockFiles(dirPath) {
  let count = 0;
  try {
    if (!fs.existsSync(dirPath)) return 0;
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.lock')) count++;
    }
  } catch {
    return 0;
  }
  return count;
}

function detectRustCoreAvailability(targetDir) {
  const pkgRoot = path.resolve(__dirname, '../..');
  const candidates = [
    path.join(pkgRoot, 'bin', 'tribunal-core.exe'),
    path.join(pkgRoot, 'bin', 'tribunal-core'),
    path.join(pkgRoot, 'bin', `tribunal-core-${process.platform}-${process.arch}`),
    path.join(pkgRoot, 'native', 'target', 'release', 'tribunal_core.exe'),
    path.join(pkgRoot, 'native', 'target', 'release', 'tribunal-core'),
    path.join(targetDir, 'bin', 'tribunal-core.exe'),
    path.join(targetDir, 'bin', 'tribunal-core'),
  ];
  return candidates.some(p => fs.existsSync(p));
}

function gatherOperationalTelemetry(targetDir) {
  const dispatchPath = path.join(targetDir, '.tribunal', 'telemetry', 'dispatch.jsonl');
  const ledgerPath = path.join(targetDir, '.agent', 'data', 'skill_certification_ledger.jsonl');

  let dispatchCount = 0;
  let dispatchPassed = 0;
  let totalTokens = 0;
  const reviewerRecords = [];
  const observedWaves = [];

  if (fs.existsSync(dispatchPath)) {
    try {
      const lines = fs
        .readFileSync(dispatchPath, 'utf8')
        .split(/\r?\n/)
        .filter(l => l.trim().length > 0);
      for (const line of lines) {
        try {
          const row = JSON.parse(line);
          dispatchCount++;
          const status = row.outcome || row.status;
          if (normalizeStatus(status) === 'PASSED') dispatchPassed++;
          if (typeof row.token_budget_used === 'number' && Number.isFinite(row.token_budget_used)) {
            totalTokens += row.token_budget_used;
          }
          reviewerRecords.push({
            name: REVIEWER_ALIASES[row.agent_name] || row.agent_name,
            status,
          });
          if (row.wave) {
            observedWaves.push(String(row.wave));
          }
        } catch {
          reviewerRecords.push(null);
        }
      }
    } catch {
      reviewerRecords.push(null);
    }
  }

  let certCount = 0;
  let certPassed = 0;
  if (fs.existsSync(ledgerPath)) {
    try {
      const lines = fs
        .readFileSync(ledgerPath, 'utf8')
        .split(/\r?\n/)
        .filter(l => l.trim().length > 0);
      for (const line of lines) {
        try {
          const row = JSON.parse(line);
          if (row.event === 'REVOKED' || row.status === 'REVOKED') {
            certCount++;
          } else if (row.event === 'CERTIFIED' || row.status === 'CERTIFIED' || row.verdict === 'CERTIFIED') {
            certCount++;
            certPassed++;
          }
        } catch {}
      }
    } catch {}
  }

  const activeLocks =
    countLockFiles(path.join(targetDir, '.tribunal')) +
    countLockFiles(path.join(targetDir, '.tribunal', 'telemetry')) +
    countLockFiles(path.join(targetDir, '.agent', 'history'));

  const hasTelemetry = dispatchCount > 0 || certCount > 0;
  const contextBudgetLimit = 128000;
  const tokenBudgetPct = totalTokens > 0 ? ((totalTokens / contextBudgetLimit) * 100).toFixed(1) : '0.0';
  const zeroHallucinationIndex =
    dispatchCount > 0 ? `${Math.round((dispatchPassed / dispatchCount) * 100)}%` : 'UNAVAILABLE';
  const reviewers = summarizeReviewers(
    ALL_REVIEWERS.map(([name]) => name),
    reviewerRecords,
  );
  const rustCoreAvailable = detectRustCoreAvailability(targetDir);

  return {
    hasTelemetry,
    dispatchCount,
    dispatchPassed,
    certCount,
    certPassed,
    totalTokens,
    contextBudgetLimit,
    tokenBudgetUsage: dispatchCount > 0 ? `${tokenBudgetPct}%` : 'UNAVAILABLE',
    zeroHallucinationIndex,
    activeLocks,
    completedReviewers: reviewers.passed,
    reviewers,
    reviewerRecords,
    observedWaves,
    rustCoreAvailable,
  };
}

/**
 * Render a single frame of the Cockpit dashboard.
 */
function renderCockpitFrame(options = {}) {
  const targetDir = options.targetDir || process.cwd();
  const PKG = require('../../package.json');
  const metrics = gatherWorkspaceMetrics(targetDir);
  const telemetry = gatherOperationalTelemetry(targetDir);
  const g = GLYPHS;
  const cols = getColumns();
  const contentWidth = Math.min(108, cols - 2) - 4; // inside the borders and padding
  const showReviewers = options.showReviewers !== false;
  const { completedReviewers } = telemetry;

  // 1. Header & Version Banner
  if (!options.quiet) {
    renderBanner(PKG.version, false);
  }

  // 2. Swarm Overview & Execution Status Panel
  const statusLines = [
    `${color(RGB.CYAN, g.bullet)} ${bold('Workspace:')}  ${color(RGB.WHITE, path.basename(targetDir))} ${dim(`(${targetDir})`)}`,
    `${color(RGB.EMERALD, g.bullet)} ${bold('Git Branch:')}  ${color(RGB.EMERALD, metrics.gitBranch)}    ${dim('Governance:')} ${metrics.isInstalled ? color(RGB.EMERALD, 'ACTIVE') : color(COLORS.error, 'INACTIVE')}`,
    `${color(RGB.AMBER, g.bullet)} ${bold('Inventory:')}   ${metrics.agentsCount} Specialists  ${dim('│')}  ${metrics.skillsCount} Skills  ${dim('│')}  ${metrics.workflowsCount} Workflows`,
  ];

  renderPanel('TRIBUNAL SWARM COCKPIT & RUNTIME MONITOR', statusLines, {
    accessory: `v${PKG.version} [${telemetry.hasTelemetry ? 'TELEMETRY' : 'NO RUNS'}]`,
    borderColor: RGB.CYAN,
    titleColor: RGB.CYAN,
    width: Math.min(108, cols - 2),
  });

  console.log();

  // 3. Execution Wave Matrix (Live Telemetry)
  const waveProgress = telemetry.dispatchCount > 0
    ? Math.round((telemetry.dispatchPassed / telemetry.dispatchCount) * 100)
    : 0;
  const waveLines = [
    renderProgressBar('Wave 1: Dispatch & Eval', waveProgress, {
      width: 26,
      color: waveProgress > 0 ? RGB.EMERALD : RGB.ZINC_400,
      labelWidth: 26,
      maxWidth: contentWidth,
    }),
    `  ${dim('   └─ Events:')} ${telemetry.dispatchCount} dispatches (${telemetry.dispatchPassed} passed)`,
    '',
    renderProgressBar('Wave 2: Skill Certification', telemetry.certCount > 0 ? Math.round((telemetry.certPassed / telemetry.certCount) * 100) : 0, {
      width: 26,
      color: telemetry.certCount > 0 ? RGB.EMERALD : RGB.ZINC_400,
      labelWidth: 26,
      maxWidth: contentWidth,
    }),
    `  ${dim('   └─ Ledger:')} ${telemetry.certCount} certification records`,
  ];

  renderPanel('DAG EXECUTION WAVES (LIVE WORKSPACE TELEMETRY)', waveLines, {
    accessory: `${telemetry.dispatchCount} EVENTS / ${telemetry.reviewers.executed} REVIEWERS`,
    borderColor: RGB.EMERALD,
    titleColor: RGB.EMERALD,
    width: Math.min(108, cols - 2),
  });

  // 4. 28-Reviewer Matrix
  if (showReviewers) {
    console.log();
    renderReviewerGrid(telemetry.reviewerRecords);
  }

  // 5. Cognitive Telemetry & Safety Invariants Panel
  const tokensLabel = telemetry.dispatchCount > 0
    ? `${(telemetry.totalTokens / 1000).toFixed(1)}k / 128k (${telemetry.tokenBudgetUsage})`
    : `0 / 128k (${telemetry.tokenBudgetUsage})`;
  const telemetryLines = [
    `${renderMetric('Zero-Hallucination Index', telemetry.zeroHallucinationIndex, { color: telemetry.hasTelemetry ? RGB.EMERALD : RGB.AMBER, labelWidth: 28 })}  ${dim('│')}  ${renderMetric('Precedent Cache', `${metrics.memoryCount} entries`, { color: RGB.CYAN, labelWidth: 16 })}`,
    `${renderMetric('Context Token Budget', tokensLabel, { color: RGB.ZINC_200, labelWidth: 28 })}  ${dim('│')}  ${renderMetric('Active Leases', `${telemetry.activeLocks} lock(s)`, { color: RGB.ZINC_400, labelWidth: 16 })}`,
    `${renderMetric('Native Rust Core', telemetry.rustCoreAvailable ? `available (${PKG.version})` : 'UNAVAILABLE (JS fallback)', { color: telemetry.rustCoreAvailable ? RGB.EMERALD : RGB.AMBER, labelWidth: 28 })}  ${dim('│')}  ${renderMetric('Reviewers Passed', `${completedReviewers}/${ALL_REVIEWERS.length}`, { color: completedReviewers > 0 ? RGB.EMERALD : RGB.ZINC_400, labelWidth: 16 })}`,
  ];

  renderPanel('SYSTEM INTEGRITY & COGNITIVE TELEMETRY', telemetryLines, {
    accessory: 'LIVE WORKSPACE STATE',
    borderColor: RGB.AMBER,
    titleColor: RGB.AMBER,
    width: Math.min(108, cols - 2),
  });

  // 6. Navigation Footer (Interactive Mode Only)
  if (options.interactive) {
    console.log();
    const navText = `  ${color(COLORS.accent, '▸')} ${dim('Keys:')} ${bold('[q]')} ${dim('Quit')}  ${dim('│')}  ${bold('[r]')} ${dim('Refresh')}  ${dim('│')}  ${bold('[c]')} ${dim('Toggle Grid')}  ${dim('│')}  ${bold('[h]')} ${dim('Help')}`;
    console.log(fitLine(navText));
  }

  return [];
}

/**
 * Command entry point for `tk cockpit`.
 */
async function cmdCockpit(flags = {}, _argv = process.argv, quiet = false) {
  const targetDir = flags.path ? path.resolve(flags.path) : process.cwd();
  const isJson = Boolean(flags.json);
  const isOnce = Boolean(flags.once || !isTTY || quiet || flags['no-interactive']);
  const intervalMs = Math.max(250, Number(flags.interval) || 1000);

  // Machine-readable JSON output
  if (isJson) {
    const PKG = require('../../package.json');
    const metrics = gatherWorkspaceMetrics(targetDir);
    const telemetry = gatherOperationalTelemetry(targetDir);
    const waveProgress = telemetry.dispatchCount > 0
      ? Math.round((telemetry.dispatchPassed / telemetry.dispatchCount) * 100)
      : 0;
    const certProgress = telemetry.certCount > 0
      ? Math.round((telemetry.certPassed / telemetry.certCount) * 100)
      : 0;
    const data = {
      command: 'cockpit',
      version: PKG.version,
      targetDir,
      workspace: metrics,
      reviewers: {
        total: ALL_REVIEWERS.length,
        executed: telemetry.reviewers.executed,
        passed: telemetry.reviewers.passed,
        verdict: telemetry.reviewers.status,
        status: telemetry.dispatchCount > 0 ? 'LIVE' : 'UNAVAILABLE',
        reviewers: ALL_REVIEWERS.map(([name, domain], index) => ({
          name,
          domain,
          status: telemetry.reviewers.reviewers[index].status,
        })),
        others: telemetry.reviewers.others,
      },
      waves: [
        {
          name: 'Dispatch & Evaluation',
          status: telemetry.dispatchCount > 0 ? 'RECORDED' : 'PENDING',
          progress: waveProgress,
        },
        {
          name: 'Skill Certification',
          status: telemetry.certCount > 0 ? 'RECORDED' : 'PENDING',
          progress: certProgress,
        },
      ],
      telemetry: {
        hasTelemetry: telemetry.hasTelemetry,
        dispatchCount: telemetry.dispatchCount,
        certCount: telemetry.certCount,
        zeroHallucinationIndex: telemetry.zeroHallucinationIndex,
        tokenBudgetUsage: telemetry.tokenBudgetUsage,
        activeLocks: telemetry.activeLocks,
        rustCoreAvailable: telemetry.rustCoreAvailable,
      },
    };
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  // Non-interactive or Single-Frame Mode
  if (isOnce) {
    renderCockpitFrame({
      targetDir,
      quiet,
      interactive: false,
      showReviewers: true,
    });
    return;
  }

  // Interactive Live Dashboard Mode
  let showReviewers = true;
  let timer = null;

  const cleanup = () => {
    if (timer) clearInterval(timer);
    if (process.stdin.isTTY) {
      try {
        process.stdin.setRawMode(false);
      } catch (_) {}
      process.stdin.pause();
    }
    // Restore primary screen buffer and show cursor
    process.stdout.write('\x1b[?1049l\x1b[?25h');
  };

  const render = () => {
    // Clear screen and position cursor at top-left of alternate buffer
    process.stdout.write('\x1b[H\x1b[2J');
    renderCockpitFrame({
      targetDir,
      quiet: false,
      interactive: true,
      showReviewers,
    });
  };

  // Switch to alternate screen buffer and hide cursor
  process.stdout.write('\x1b[?1049h\x1b[?25l');

  process.once('SIGINT', () => {
    cleanup();
    process.exit(130);
  });
  process.once('SIGTERM', () => {
    cleanup();
    process.exit(143);
  });

  // Enable raw keyboard input
  readline.emitKeypressEvents(process.stdin);
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
    process.stdin.resume();

    process.stdin.on('keypress', (_str, key) => {
      if (!key) return;
      if (key.name === 'q' || (key.ctrl && key.name === 'c') || key.name === 'escape') {
        cleanup();
        process.exit(0);
      } else if (key.name === 'r' || key.name === 'space') {
        render();
      } else if (key.name === 'c') {
        showReviewers = !showReviewers;
        render();
      }
    });
  }

  render();
  timer = setInterval(render, intervalMs);
}
