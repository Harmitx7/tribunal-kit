#!/usr/bin/env node
'use strict';
/**
 * tribunal-kit CLI Core (TypeScript version)
 *
 * Commands are lazy-loaded: only the invoked command's module is require()'d.
 * This means `tk status` loads ~4 files instead of ~17, cutting startup I/O by ~70%.
 */
Object.defineProperty(exports, '__esModule', { value: true });
exports.main = main;
// For tests only, so they stay out of the public export list.
Object.defineProperty(exports, 'parseArgs', { value: parseArgs, enumerable: false });
Object.defineProperty(exports, 'cmdHelp', { value: cmdHelp, enumerable: false });

// ── Lazy Command Exports (Programmatic API parity with ESM & index.d.ts) ──
exports.cmdInit = (flags, quiet) => loadCmd('./commands/init', 'cmdInit')(flags, quiet);
exports.cmdUpdate = flags => loadCmd('./commands/update', 'cmdUpdate')(flags);
exports.cmdStatus = (flags, quiet) => loadCmd('./commands/status', 'cmdStatus')(flags, quiet);
exports.cmdLearn = (flags, quiet) => loadCmd('./commands/learn', 'cmdLearn')(flags, quiet);
exports.cmdCase = (flags, argv, quiet) => loadCmd('./commands/case', 'cmdCase')(flags, argv, quiet);
exports.cmdHook = flags => loadCmd('./commands/hook', 'cmdHook')(flags);
exports.cmdGraph = (flags, quiet) => loadCmd('./commands/graph', 'cmdGraph')(flags, quiet);
exports.cmdArch = (flags, argv, quiet) => loadCmd('./commands/arch', 'cmdArch')(flags, argv, quiet);
exports.cmdMutate = (flags, argv) => loadCmd('./commands/mutate', 'cmdMutate')(flags, argv);
exports.cmdContext = (flags, argv) => loadCmd('./commands/context', 'cmdContext')(flags, argv);
exports.cmdSync = (flags = {}, quiet = false, processArgs = process.argv) =>
  loadCmd('./commands/sync', 'cmdSync')(flags, quiet, processArgs);
exports.cmdAlign = (flags, argv, quiet) =>
  loadCmd('./commands/align', 'cmdAlign')(flags, argv, quiet);
exports.alignText = text => loadCmd('./commands/align', 'alignText')(text);
exports.cmdMarathon = (flags, argv, quiet) =>
  loadCmd('./commands/marathon', 'cmdMarathon')(flags, argv, quiet);
exports.cmdMinimal = (flags, quiet) => loadCmd('./commands/minimal', 'cmdMinimal')(flags, quiet);
exports.cmdCompile = (flags, quiet) => loadCmd('./commands/compile', 'cmdCompile')(flags, quiet);
exports.cmdUninstall = (flags, quiet) =>
  loadCmd('./commands/uninstall', 'cmdUninstall')(flags, quiet);
exports.cmdMemory = (flags, argv, quiet) =>
  loadCmd('./commands/memory', 'cmdMemory')(flags, argv, quiet);
exports.cmdOptimizeSkill = (flags, argv, quiet) =>
  loadCmd('./commands/optimize', 'cmdOptimizeSkill')(flags, argv, quiet);
exports.cmdEvalOpt = (flags, argv, quiet) =>
  loadCmd('./commands/evalopt', 'cmdEvalOpt')(flags, argv, quiet);
exports.cmdEvolve = (flags, argv, quiet) =>
  loadCmd('./commands/evolve', 'cmdEvolve')(flags, argv, quiet);
exports.cmdGuardrail = (flags, argv, quiet) =>
  loadCmd('./commands/guardrail', 'cmdGuardrail')(flags, argv, quiet);
exports.cmdRsi = (flags, argv, quiet) => loadCmd('./commands/rsi', 'cmdRsi')(flags, argv, quiet);
exports.cmdContract = (flags, argv, quiet) =>
  loadCmd('./commands/contract', 'cmdContract')(flags, argv, quiet);
exports.cmdValidate = (flags, quiet = false) =>
  loadCmd('./commands/validate', 'cmdValidate')(flags, quiet);
exports.cmdMinContext = (argv, quiet) => loadCmd('./commands/native', 'cmdMinContext')(argv, quiet);
exports.cmdDagSchedule = (argv, quiet) =>
  loadCmd('./commands/native', 'cmdDagSchedule')(argv, quiet);
exports.cmdContextCompress = (argv, quiet) =>
  loadCmd('./commands/native', 'cmdContextCompress')(argv, quiet);
exports.cmdOptimizeStep = (argv, quiet) =>
  loadCmd('./commands/native', 'cmdOptimizeStep')(argv, quiet);
exports.cmdImpactTier = (argv, quiet) => loadCmd('./commands/native', 'cmdImpactTier')(argv, quiet);
exports.cmdContextRank = (flags, argv, quiet) =>
  loadCmd('./commands/context', 'cmdContextRank')(flags, argv, quiet);
exports.cmdSystem1 = (flags, argv, quiet) =>
  loadCmd('./commands/system1', 'cmdSystem1')(flags, argv, quiet);
exports.cmdBrowse = (flags, argv, quiet) =>
  loadCmd('./commands/browse', 'cmdBrowse')(flags, argv, quiet);
exports.cmdAuditWeb = (flags, argv, quiet) =>
  loadCmd('./commands/audit-web', 'cmdAuditWeb')(flags, argv, quiet);
exports.cmdCompareWeb = (flags, argv, quiet) =>
  loadCmd('./commands/compare-web', 'cmdCompareWeb')(flags, argv, quiet);
exports.cmdDeconstruct = (flags, argv, quiet) =>
  loadCmd('./commands/deconstruct', 'cmdDeconstruct')(flags, argv, quiet);
exports.cmdHeal = (flags, argv, quiet) => loadCmd('./commands/heal', 'cmdHeal')(flags, argv, quiet);
exports.cmdReview = (flags, argv, quiet) =>
  loadCmd('./commands/review', 'cmdReview')(flags, argv, quiet);
exports.cmdSdd = (flags, argv, quiet) => loadCmd('./commands/sdd', 'cmdSdd')(flags, argv, quiet);
exports.cmdSkillIntel = (flags, argv, quiet) =>
  loadCmd('./commands/skill-intelligence', 'cmdSkillIntel')(flags, argv, quiet);
exports.cmdActivity = (flags, argv, quiet) =>
  loadCmd('./commands/activity', 'cmdActivity')(flags, argv, quiet);
exports.cmdCockpit = (flags, argv, quiet) =>
  loadCmd('./commands/cockpit', 'cmdCockpit')(flags, argv, quiet);
exports.cmdMcp = () => loadCmd('./commands/mcp', 'cmdMcp')();
async function cmdAdapt(subArgs = []) {
  const path = require('path');
  const child_process = require('child_process');
  const adapterScript = path.resolve(__dirname, '..', 'bin', 'adapter-install.js');
  return new Promise((resolve, reject) => {
    const child = child_process.fork(adapterScript, subArgs, { stdio: 'inherit' });
    child.on('error', err => {
      (0, logger_1.err)(`Failed to execute adapter script: ${err.message || err}`);
      process.exitCode = 1;
      reject(err);
    });
    child.on('close', (code, signal) => {
      if (signal) {
        process.exitCode = 128 + 15;
        resolve({ code: 128 + 15, signal });
      } else if (code !== 0) {
        process.exitCode = code || 1;
        resolve({ code: code || 1 });
      } else {
        resolve({ code: 0 });
      }
    });
  });
}
exports.cmdAdapt = cmdAdapt;
exports.cmdUnderstand = (flags, argv, quiet) =>
  loadCmd('./commands/understand', 'cmdUnderstand')(flags, argv, quiet);
exports.cmdAutopilot = argv => loadCmd('./commands/autopilot', 'cmdAutopilot')(argv);
exports.generateIDEBridges = (cwd, agentDest, dryRun = false, isMinimal = false, options = {}) =>
  loadCmd('./commands/init', 'generateIDEBridges')(cwd, agentDest, dryRun, isMinimal, options);

let _activityCache = null;
function getActivity() {
  if (!_activityCache) {
    _activityCache = require('./activity');
  }
  return _activityCache;
}

const baseExports = exports;
module.exports = new Proxy(baseExports, {
  get(target, prop) {
    if (prop === 'activity') return getActivity();
    if (prop in target) return target[prop];
    return getActivity()[prop];
  },
  has(target, prop) {
    return prop === 'activity' || prop in target || prop in getActivity();
  },
  ownKeys(target) {
    return Array.from(
      new Set(['activity', ...Reflect.ownKeys(target), ...Reflect.ownKeys(getActivity())]),
    );
  },
  getOwnPropertyDescriptor(target, prop) {
    if (prop === 'activity') {
      return { enumerable: true, configurable: true, get: getActivity };
    }
    if (prop in target) return Reflect.getOwnPropertyDescriptor(target, prop);
    return Reflect.getOwnPropertyDescriptor(getActivity(), prop);
  },
});
const logger_1 = require('./utils/logger');
const helpers_1 = require('./utils/helpers');
const { inspectInvocation } = require('./utils/cli_contract');
exports.C = logger_1.C;
exports.colorize = logger_1.colorize;
exports.c = logger_1.c;
exports.bold = logger_1.bold;
exports.setLogLevels = logger_1.setLogLevels;
exports.log = logger_1.log;
exports.ok = logger_1.ok;
exports.warn = logger_1.warn;
exports.err = logger_1.err;
exports.dim = logger_1.dim;
exports.dbg = logger_1.dbg;
exports.runShellAsync = helpers_1.runShellAsync;
exports.getKitAgent = helpers_1.getKitAgent;
exports.banner = helpers_1.banner;
const PKG = require('../package.json');
const CURRENT_VERSION = PKG.version;
// ── Arg Parser ───────────────────────────────────────────
function parseArgs(argv) {
  const args = { command: null, flags: {} };
  const raw = argv.slice(2);
  for (let i = 0; i < raw.length; i++) {
    const arg = raw[i];
    if (!arg.startsWith('-')) {
      if (!args.command) {
        args.command = arg;
      }
      continue;
    }
    if (arg === '--version' || arg === '-v') {
      args.flags.version = true;
      if (!args.command) {
        args.command = '--version';
      }
    } else if (arg === '--force') {
      args.flags.force = true;
    } else if (arg === '--quiet') {
      args.flags.quiet = true;
    } else if (arg === '--verbose') {
      args.flags.verbose = true;
    } else if (arg === '--dry-run') {
      args.flags.dryRun = true;
    } else if (arg === '--minimal') {
      args.flags.minimal = true;
    } else if (arg.startsWith('--profile=')) {
      args.flags.profile = arg.split('=').slice(1).join('=');
    } else if (arg === '--profile') {
      const nextVal = raw[++i];
      args.flags.profile = nextVal || 'full';
    } else if (arg === '--skip-update-check') {
      args.flags.skipUpdateCheck = true;
    } else if (arg === '--write') {
      args.flags.write = true;
    } else if (arg === '--head') {
      args.flags.head = true;
    } else if (arg.startsWith('--path=')) {
      args.flags.path = arg.split('=').slice(1).join('=');
    } else if (arg === '--path') {
      const nextVal = raw[++i];
      if (!nextVal || nextVal.startsWith('--')) {
        (0, logger_1.err)('--path requires a directory argument');
        process.exit(1);
      }
      args.flags.path = nextVal;
    } else if (arg.startsWith('--file=')) {
      args.flags.file = arg.split('=').slice(1).join('=');
    } else if (arg === '--file') {
      const nextVal = raw[++i];
      if (!nextVal || nextVal.startsWith('--')) {
        (0, logger_1.err)('--file requires an argument');
        process.exit(1);
      }
      args.flags.file = nextVal;
    } else if (arg === '--schema' || arg.startsWith('--schema=')) {
      const nextVal = arg === '--schema' ? raw[++i] : arg.slice('--schema='.length);
      if (!nextVal || nextVal.startsWith('--')) {
        (0, logger_1.err)('--schema requires an argument');
        process.exit(1);
      }
      args.flags.schema = nextVal;
    } else if (arg.startsWith('--target=')) {
      args.flags.target = arg.split('=').slice(1).join('=');
    } else if (arg === '--target') {
      const nextVal = raw[++i];
      if (!nextVal || nextVal.startsWith('--')) {
        (0, logger_1.err)('--target requires an argument');
        process.exit(1);
      }
      args.flags.target = nextVal;
    } else if (arg.startsWith('--branch=')) {
      args.flags.branch = arg.split('=').slice(1).join('=');
    } else if (arg === '--branch') {
      args.flags.branch = raw[++i];
    } else if (arg.startsWith('--log=')) {
      args.flags.log = arg.split('=').slice(1).join('=');
    } else if (arg === '--log') {
      args.flags.log = raw[++i];
    } else if (arg.startsWith('--strategy=')) {
      args.flags.strategy = arg.split('=').slice(1).join('=');
    } else if (arg === '--strategy') {
      args.flags.strategy = raw[++i];
    } else if (arg.startsWith('--fuzz-depth=')) {
      args.flags['fuzz-depth'] = parseInt(arg.split('=').slice(1).join('='), 10);
    } else if (arg === '--fuzz-depth') {
      args.flags['fuzz-depth'] = parseInt(raw[++i], 10);
    } else if (arg.startsWith('--promote=')) {
      args.flags.promote = arg.split('=').slice(1).join('=');
    } else if (arg === '--promote') {
      args.flags.promote = raw[++i];
    } else if (arg === '--status') {
      args.flags.status = true;
    } else if (arg === '--json') {
      args.flags.json = true;
    } else if (arg === '--sandbox') {
      args.flags.sandbox = true;
    } else if (arg === '--no-sandbox') {
      args.flags['no-sandbox'] = true;
    } else if (arg.startsWith('--rounds=')) {
      args.flags.rounds = parseInt(arg.split('=').slice(1).join('='), 10);
    } else if (arg === '--rounds') {
      args.flags.rounds = parseInt(raw[++i], 10);
    } else if (arg.startsWith('--harness=')) {
      args.flags.harness = arg.split('=').slice(1).join('=');
    } else if (arg === '--harness') {
      args.flags.harness = raw[++i];
    } else if (arg.startsWith('--harness-cmd=')) {
      args.flags['harness-cmd'] = arg.split('=').slice(1).join('=');
    } else if (arg === '--harness-cmd') {
      args.flags['harness-cmd'] = raw[++i];
    } else if (arg === '--auto-promote') {
      args.flags['auto-promote'] = true;
    } else if (arg === '--bridge') {
      args.flags.bridge = true;
    } else if (arg === '--no-bridge') {
      args.flags.bridge = false;
    } else if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx > 2) {
        const key = arg.slice(2, eqIdx);
        const val = arg.slice(eqIdx + 1);
        args.flags[key] = val;
      } else {
        const key = arg.slice(2);
        args.flags[key] = true;
      }
    }
  }
  return args;
}
function cmdHelp(quiet = false) {
  (0, helpers_1.banner)(quiet);
  const tui = require('./tui');
  const { color, dim, emphasize, renderEntry, wrapLines, RGB, COLORS, GLYPHS } = tui;
  const isAscii = tui.isTTY && !tui.isUtf8;

  const cmd = (name, desc) => renderEntry(`    ${color(RGB.CYAN, name.padEnd(16))}`, desc, dim);
  const opt = (flag, desc) => renderEntry(`    ${color(RGB.AMBER, flag.padEnd(24))}`, desc, dim);
  const ex = s =>
    renderEntry(`    ${color(COLORS.accent, isAscii ? GLYPHS.marker : '▸')}`, s, line =>
      color(COLORS.text, line),
    );
  const section = (title, icon = '✦') => {
    console.log();
    const mark = color(COLORS.accent, isAscii ? GLYPHS.star : icon);
    console.log(tui.fitLine(`  ${mark} ${emphasize('title', title)}`));
    const rule = (isAscii ? GLYPHS.boxH : '─').repeat(48);
    console.log(`  ${dim(tui.isTTY ? rule.slice(0, Math.max(1, tui.getColumns() - 2)) : rule)}`);
  };

  section('Core Lifecycle & Platform', '⚡');
  console.log(cmd('init', 'Install .agent/ into current workspace'));
  console.log(cmd('status', 'Display high-density architecture cockpit'));
  console.log(cmd('cockpit', 'Interactive real-time TUI swarm monitor dashboard'));
  console.log(cmd('autopilot', 'Plan scoped work or run bounded repository inspection'));
  console.log(cmd('update', 'Re-install to upgrade to latest engine'));
  console.log(cmd('sync', 'Synchronize IDE bridge files (.cursorrules, etc.)'));
  console.log(cmd('mcp', 'Run the MCP server over stdio (for MCP clients)'));
  console.log(cmd('guardrail', 'Validate .agent/ integrity & detect drift'));
  console.log(cmd('uninstall', 'Remove .agent/ folder from current project'));

  section('Governance & Architecture Intelligence', '🛡');
  console.log(cmd('validate', 'Check JSON payloads or the structure of .agent/'));
  console.log(cmd('arch', 'Architecture Intelligence (map, verify, impact, audit)'));
  console.log(cmd('graph', 'Build and visualize dependency architecture graph'));
  console.log(cmd('contract', 'AI Agent Behavioral Contract Testing (verify, replay)'));
  console.log(cmd('impact-tier', 'Classify task governance impact tier (0-3)'));

  section('Recursive Self-Improvement & Learning', '🏛');
  console.log(cmd('rsi', 'Recursive Self-Improvement Engine (status, run, watch)'));
  console.log(cmd('evolve', 'Continuous Asymmetric Dual-Loop Auto-Tuning'));
  console.log(cmd('learn', 'Evolve project idioms based on git diffs'));
  console.log(cmd('case', 'Case Law Precedent Engine (add, search, list, overrule)'));
  console.log(cmd('memory', '4-Type Taxonomy Persistent Memory Engine'));
  console.log(cmd('mutate', 'Mutation Engine to test test-suite reliability'));
  console.log(cmd('evalopt', 'Adversarial red-teaming & evaluation mutation'));

  section('Agentic Context & Subagent Workflows', '🧠');
  console.log(cmd('marathon', 'Long-running autonomous agent harness'));
  console.log(cmd('sdd', 'Subagent-Driven Development workspace & brief slicing'));
  console.log(cmd('skill-intel', 'Autonomous Skill Intelligence Engine (discover, gate)'));
  console.log(cmd('compile', 'Compile rules into static instructions for CLI agents'));
  console.log(cmd('context', 'Retrieve highly-optimized Context Snapshot for a file'));
  console.log(cmd('align', 'Clean AI outputs (strip slop, collapse lists)'));

  section('Web & Browser Intelligence', '🌐');
  console.log(cmd('browse', 'Token-efficient web reader (pruned to <4k bytes)'));
  console.log(cmd('audit-web', 'Live browser accessibility, console & vitals auditor'));
  console.log(cmd('compare-web', 'Visual regression differ for CI & release gating'));
  console.log(cmd('deconstruct', 'Reverse-engineer live web elements into React TSX'));
  console.log(cmd('heal', 'Runtime Sentinel error hunter & live fix verifier'));

  section('Options & Flags', '⚙');
  console.log(opt('--force', 'Overwrite existing .agent/ folder'));
  console.log(opt('--path <dir>', 'Target specific directory'));
  console.log(opt('--json', 'Emit machine-readable JSON output'));
  console.log(opt('--quiet', 'Suppress all non-essential output'));
  console.log(opt('--verbose', 'Show detailed debug logging'));
  console.log(opt('--dry-run', 'Preview actions without writing disk changes'));
  let coreAgentCount = 21;
  try {
    const { CORE_AGENTS } = require('./commands/init');
    if (CORE_AGENTS && CORE_AGENTS.size) coreAgentCount = CORE_AGENTS.size;
  } catch {
    // fallback default
  }
  console.log(
    opt('--minimal', `Install core agents & skills only (~${coreAgentCount} specialists)`),
  );
  console.log(opt('--version, -v', 'Print installed package version'));
  const nativeNote =
    'Native-only acceleration tools require a verified core binary; uncertified legacy commands are disabled.';
  for (const line of wrapLines(nativeNote, 4)) console.log(`    ${dim(line)}`);

  section('Aliases & Shortcuts', '❯');
  const shorthand = 'Shorthand for tribunal-kit (e.g., tk status, tk rsi)';
  console.log(renderEntry(`    ${color(RGB.CYAN, 'tk')}           `, shorthand, dim));

  section('Key Examples', '💡');
  console.log(ex('tk status'));
  console.log(ex('tk init --force'));
  console.log(ex('tk validate --file payload.json'));
  console.log(ex('tk rsi status'));
  console.log(ex('tk skill-intel "Build payment idempotency API"'));
  console.log(ex('tk case search "useEffect"'));
  console.log(ex('tk marathon init "Implement user billing"'));
  console.log();
}
// ── Lazy Loaders ─────────────────────────────────────────
// Each command module is require()'d only when invoked.
// Running `tk status` loads ~4 files instead of ~17.
function loadCmd(modulePath, exportName) {
  return require(modulePath)[exportName];
}
async function runWithUpdateCheck(command, flags) {
  const shouldSkip = flags.skipUpdateCheck || process.env.TK_SKIP_UPDATE_CHECK === '1';
  if (!shouldSkip && !flags.dryRun && (command === 'init' || command === 'update')) {
    // version.ts is only loaded for init/update — not every command
    const { autoUpdateCheck } = require('./utils/version');
    const originalArgs = process.argv.slice(2);
    const didReInvoke = await autoUpdateCheck(originalArgs, CURRENT_VERSION);
    if (didReInvoke) {
      process.exit(0);
    }
  }
  const quiet = Boolean(flags.quiet || flags.json);
  switch (command) {
    case 'init': {
      const cmdInit = loadCmd('./commands/init', 'cmdInit');
      await cmdInit(flags, quiet);
      break;
    }
    case 'update': {
      const cmdUpdate = loadCmd('./commands/update', 'cmdUpdate');
      await cmdUpdate(flags);
      break;
    }
    case 'status': {
      const cmdStatus = loadCmd('./commands/status', 'cmdStatus');
      cmdStatus(flags, quiet);
      break;
    }
    case 'learn': {
      const cmdLearn = loadCmd('./commands/learn', 'cmdLearn');
      await cmdLearn(flags, quiet);
      break;
    }
    case 'case': {
      const cmdCase = loadCmd('./commands/case', 'cmdCase');
      await cmdCase(flags, process.argv, quiet);
      break;
    }
    case 'hook': {
      const cmdHook = loadCmd('./commands/hook', 'cmdHook');
      cmdHook(flags);
      break;
    }
    case 'graph': {
      const cmdGraph = loadCmd('./commands/graph', 'cmdGraph');
      await cmdGraph(flags, quiet);
      break;
    }
    case 'arch': {
      const cmdArch = loadCmd('./commands/arch', 'cmdArch');
      await cmdArch(flags, process.argv, quiet);
      break;
    }
    case 'understand':
    case 'tribunal-understand': {
      const cmdUnderstand = loadCmd('./commands/understand', 'cmdUnderstand');
      await cmdUnderstand(flags, process.argv, quiet);
      break;
    }
    case 'autopilot': {
      await loadCmd('./commands/autopilot', 'cmdAutopilot')(process.argv);
      break;
    }
    case 'mutate': {
      const cmdMutate = loadCmd('./commands/mutate', 'cmdMutate');
      await cmdMutate(flags, process.argv);
      break;
    }
    case 'context': {
      const cmdContext = loadCmd('./commands/context', 'cmdContext');
      cmdContext(flags, process.argv);
      break;
    }
    case 'sync': {
      const cmdSync = loadCmd('./commands/sync', 'cmdSync');
      await cmdSync(flags, quiet, process.argv);
      break;
    }
    case 'align': {
      const cmdAlign = loadCmd('./commands/align', 'cmdAlign');
      await cmdAlign(flags, process.argv, quiet);
      break;
    }
    case 'marathon': {
      const cmdMarathon = loadCmd('./commands/marathon', 'cmdMarathon');
      await cmdMarathon(flags, process.argv, quiet);
      break;
    }
    case 'minimal': {
      const cmdMinimal = loadCmd('./commands/minimal', 'cmdMinimal');
      cmdMinimal(flags, quiet);
      break;
    }
    case 'compile': {
      const cmdCompile = loadCmd('./commands/compile', 'cmdCompile');
      await cmdCompile(flags, quiet);
      break;
    }
    case 'uninstall': {
      const cmdUninstall = loadCmd('./commands/uninstall', 'cmdUninstall');
      cmdUninstall(flags, quiet);
      break;
    }
    case 'memory': {
      const cmdMemory = loadCmd('./commands/memory', 'cmdMemory');
      await cmdMemory(flags, process.argv, quiet);
      break;
    }
    case 'optimize-skill': {
      const cmdOptimizeSkill = loadCmd('./commands/optimize', 'cmdOptimizeSkill');
      await cmdOptimizeSkill(flags, process.argv, quiet);
      break;
    }
    case 'evalopt':
    case 'redteam': {
      const cmdEvalOpt = loadCmd('./commands/evalopt', 'cmdEvalOpt');
      await cmdEvalOpt(flags, process.argv, quiet);
      break;
    }
    case 'evolve':
    case 'auto-tune': {
      const cmdEvolve = loadCmd('./commands/evolve', 'cmdEvolve');
      await cmdEvolve(flags, process.argv, quiet);
      break;
    }
    case 'guardrail': {
      const cmdGuardrail = loadCmd('./commands/guardrail', 'cmdGuardrail');
      await cmdGuardrail(flags, process.argv, quiet);
      break;
    }
    case 'rsi': {
      const cmdRsi = loadCmd('./commands/rsi', 'cmdRsi');
      await cmdRsi(flags, process.argv, quiet);
      break;
    }
    case 'contract': {
      const cmdContract = loadCmd('./commands/contract', 'cmdContract');
      await cmdContract(flags, process.argv, quiet);
      break;
    }
    case 'validate': {
      const cmdValidate = loadCmd('./commands/validate', 'cmdValidate');
      await cmdValidate(flags, quiet);
      break;
    }
    case 'min-context': {
      const cmdMinContext = loadCmd('./commands/native', 'cmdMinContext');
      cmdMinContext(process.argv, quiet);
      break;
    }
    case 'dag-schedule': {
      const cmdDagSchedule = loadCmd('./commands/native', 'cmdDagSchedule');
      cmdDagSchedule(process.argv, quiet);
      break;
    }
    case 'context-compress': {
      const cmdContextCompress = loadCmd('./commands/native', 'cmdContextCompress');
      cmdContextCompress(process.argv, quiet);
      break;
    }
    case 'optimize-step': {
      const cmdOptimizeStep = loadCmd('./commands/native', 'cmdOptimizeStep');
      cmdOptimizeStep(process.argv, quiet);
      break;
    }
    case 'impact-tier': {
      const cmdImpactTier = loadCmd('./commands/native', 'cmdImpactTier');
      await cmdImpactTier(process.argv, quiet);
      break;
    }
    case 'context-rank': {
      const cmdContextRank = loadCmd('./commands/context', 'cmdContextRank');
      cmdContextRank(flags, process.argv, quiet);
      break;
    }
    case 'system1': {
      const cmdSystem1 = loadCmd('./commands/system1', 'cmdSystem1');
      await cmdSystem1(flags, process.argv, quiet);
      break;
    }
    case 'intelligence':
    case 'cases':
    case 'similar':
    case 'failures':
    case 'risk':
    case 'review-plan':
    case 'evidence-plan':
    case 'reviewer-stats':
    case 'governance-drift':
    case 'simulate-policy':
    case 'policy-proposals': {
      const { cmdIntelligence } = require('./commands/intelligence');
      const realArgs = process.argv.slice(2).filter(a => !a.startsWith('-'));
      let sub = command;
      let subArgs = realArgs.slice(1);
      if (command === 'intelligence') {
        sub = subArgs[0] || 'cases';
        subArgs = subArgs.slice(1);
      }
      await cmdIntelligence(sub, subArgs);
      break;
    }
    case 'browse': {
      const cmdBrowse = loadCmd('./commands/browse', 'cmdBrowse');
      await cmdBrowse(flags, process.argv, quiet);
      break;
    }
    case 'audit-web': {
      const cmdAuditWeb = loadCmd('./commands/audit-web', 'cmdAuditWeb');
      await cmdAuditWeb(flags, process.argv, quiet);
      break;
    }
    case 'compare-web': {
      const cmdCompareWeb = loadCmd('./commands/compare-web', 'cmdCompareWeb');
      await cmdCompareWeb(flags, process.argv, quiet);
      break;
    }
    case 'deconstruct': {
      const cmdDeconstruct = loadCmd('./commands/deconstruct', 'cmdDeconstruct');
      await cmdDeconstruct(flags, process.argv, quiet);
      break;
    }
    case 'heal': {
      const cmdHeal = loadCmd('./commands/heal', 'cmdHeal');
      await cmdHeal(flags, process.argv, quiet);
      break;
    }
    case 'review': {
      const cmdReview = loadCmd('./commands/review', 'cmdReview');
      await cmdReview(flags, process.argv, quiet);
      break;
    }
    case 'sdd': {
      const cmdSdd = loadCmd('./commands/sdd', 'cmdSdd');
      await cmdSdd(flags, process.argv, quiet);
      break;
    }
    case 'skill-intel':
    case 'skill-intelligence': {
      const cmdSkillIntel = loadCmd('./commands/skill-intelligence', 'cmdSkillIntel');
      await cmdSkillIntel(flags, process.argv, quiet);
      break;
    }
    case 'adapt':
    case 'tk-adapt': {
      const subArgs = process.argv.slice(3);
      await cmdAdapt(subArgs);
      break;
    }
    case 'activity': {
      const cmdActivity = loadCmd('./commands/activity', 'cmdActivity');
      await cmdActivity(flags, process.argv, quiet);
      break;
    }
    case 'cockpit':
    case 'tui':
    case 'monitor': {
      const cmdCockpit = loadCmd('./commands/cockpit', 'cmdCockpit');
      await cmdCockpit(flags, process.argv, quiet);
      break;
    }
    case 'mcp': {
      loadCmd('./commands/mcp', 'cmdMcp')();
      break;
    }
    case 'help':
    case '--help':
    case '-h':
    case null:
      cmdHelp(quiet);
      break;
    case '--version':
    case '-v':
      (0, logger_1.log)(CURRENT_VERSION);
      break;
    default: {
      const QUARANTINED_WITHOUT_JS = new Set([
        'benchmark',
        'genome',
        'heatmap',
        'leaderboard',
        'telemetry-summary',
        'fitness',
        'pollinate',
        'purge',
      ]);
      const NATIVE_ONLY_NO_JS = new Set([
        'context-broker',
        'telemetry-record',
        'resolve-skills',
        'ast-extract',
      ]);
      if (QUARANTINED_WITHOUT_JS.has(command)) {
        (0, logger_1.err)(
          `Command "${command}" is quarantined and unavailable (uncertified native handler with no JS fallback).`,
        );
      } else if (NATIVE_ONLY_NO_JS.has(command)) {
        (0, logger_1.err)(
          `Command "${command}" requires a verified native core binary and is unavailable in JS fallback mode.`,
        );
      } else {
        (0, logger_1.err)(`Unknown command: "${command}"`);
      }
      console.log();
      (0, logger_1.dim)('Run tribunal-kit --help for usage');
      process.exit(1);
    }
  }
}
// ── Main ──────────────────────────────────────────────────
async function main() {
  const invocation = inspectInvocation(process.argv.slice(2));
  if (invocation.action === 'help') {
    console.log(invocation.text);
    return;
  }
  if (invocation.action === 'version') {
    console.log(CURRENT_VERSION);
    return;
  }
  if (invocation.action === 'reject') {
    (0, logger_1.err)(invocation.message);
    (0, logger_1.err)(`Nothing was changed. Run: tribunal-kit ${invocation.command} --help`);
    process.exitCode = 1;
    return;
  }
  const { command, flags } = parseArgs(process.argv);
  (0, logger_1.setLogLevels)(Boolean(flags.quiet || flags.json), flags.verbose || false);
  await runWithUpdateCheck(command, flags);
}
if (require.main === module) {
  main().catch(err => {
    (0, logger_1.err)(`Fatal Error: ${err.message || err}`);
    process.exit(1);
  });
}
