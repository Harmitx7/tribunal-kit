'use strict';

/**
 * Argument checks that run before any command is dispatched.
 *
 * - `--help`, `-h`, `--version` and `-v` never start a command.
 * - Commands listed in STRICT_COMMANDS change files even without arguments, so they
 *   refuse options and arguments they do not implement instead of ignoring them.
 */

const GLOBAL_FLAGS = ['quiet', 'verbose', 'json', 'skip-update-check'];

// Options that consume the following token when written without `=`. Must match parseArgs
// in src/cli.js: the command name is found by skipping these values.
const VALUE_FLAGS = new Set([
  'path',
  'file',
  'schema',
  'target',
  'branch',
  'log',
  'strategy',
  'fuzz-depth',
  'promote',
  'rounds',
  'harness',
  'harness-cmd',
  'profile',
]);

// On/off options. A value would be misread: `--dry-run=true` used to run for real.
const SWITCHES = new Set([
  'quiet',
  'verbose',
  'json',
  'skip-update-check',
  'q',
  'force',
  'minimal',
  'dry-run',
  'dryRun',
  'uninstall',
  'remove',
  'status',
  'sandbox',
  'no-sandbox',
  'bridge',
  'no-bridge',
  'auto-promote',
  'autoPromote',
  'global',
  'write',
  'fix',
  'scan',
  'head',
  'proposals',
]);

// Commands with a real preview. Everywhere else `--dry-run` would be ignored and the
// command would run for real, so it is refused.
const PREVIEW_COMMANDS = new Set(['init', 'update', 'uninstall', 'learn', 'evolve', 'auto-tune']);

// Commands that work on the current folder, or on no project at all.
const NO_PATH_COMMANDS = new Set([
  'autopilot',
  'deconstruct',
  'heal',
  'review',
  'sdd',
  'understand',
  'tribunal-understand',
  'intelligence',
  'cases',
  'similar',
  'failures',
  'risk',
  'review-plan',
  'evidence-plan',
  'reviewer-stats',
  'governance-drift',
  'simulate-policy',
  'policy-proposals',
  'browse',
  'audit-web',
  'compare-web',
  'system1',
  'activity',
  'mcp',
]);

const EVALOPT = {
  flags: [
    'path',
    'status',
    'promote',
    'target',
    'fuzz-depth',
    'depth',
    'sandbox',
    'no-sandbox',
    'bridge',
    'no-bridge',
  ],
};
const EVOLVE = {
  positionals: true,
  flags: [
    'path',
    'status',
    'strategy',
    'target',
    'rounds',
    'harness',
    'harness-cmd',
    'fuzz-depth',
    'dry-run',
    'dryRun',
    'sandbox',
    'no-sandbox',
    'auto-promote',
    'autoPromote',
  ],
};
const ADAPT = { positionals: true, flags: ['global'] };

const STRICT_COMMANDS = {
  init: { flags: ['path', 'force', 'minimal', 'profile', 'dry-run', 'dryRun'] },
  update: { flags: ['path', 'force', 'minimal', 'profile', 'dry-run', 'dryRun'] },
  uninstall: { flags: ['path', 'force', 'dry-run', 'dryRun'] },
  hook: { flags: ['path', 'uninstall', 'remove'] },
  sync: { positionals: true, oneProject: true, flags: ['path', 'q', 'force'] },
  compile: { flags: ['target', 'file', 'skills'], values: ['skills'] },
  graph: { positionals: true, oneProject: true, flags: ['path'] },
  guardrail: { flags: ['path', 'write', 'fix', 'scan', 'file'] },
  learn: {
    positionals: true,
    flags: [
      'path',
      'head',
      'dry-run',
      'dryRun',
      'status',
      'proposals',
      'approve',
      'reject',
      'reason',
      'approver',
      'signature',
      'approvalFile',
      'approval-file',
      'approvalId',
      'approval-id',
      'issuedAt',
      'issued-at',
      'expiresAt',
      'expires-at',
    ],
  },
  evalopt: EVALOPT,
  redteam: EVALOPT,
  evolve: EVOLVE,
  'auto-tune': EVOLVE,
  adapt: ADAPT,
  'tk-adapt': ADAPT,
};

// One line per registered command; also the list of commands that get central help.
const COMMAND_SUMMARIES = {
  init: 'Install .agent/ into a project',
  update: 'Upgrade the installed .agent/ folder',
  uninstall: 'Remove the .agent/ folder from a project',
  status: 'Show installation status',
  learn: 'Evolve project idioms from git diffs, or review staged proposals',
  case: 'Case law precedent engine',
  hook: 'Install or remove Tribunal git hooks',
  graph: 'Build and open the dependency graph',
  arch: 'Architecture intelligence (map, verify, impact, audit)',
  understand: 'Explain a codebase area',
  'tribunal-understand': 'Alias of understand',
  autopilot: 'Plan scoped work or run a bounded repository inspection',
  mutate: 'Run mutation testing against the test suite',
  context: 'Print a context snapshot for a file',
  sync: 'Regenerate IDE instruction bridges',
  align: 'Clean AI output text',
  marathon: 'Long-running agent harness',
  minimal: 'Evaluate a task against the minimalism rules',
  compile: 'Compile rules into static instructions',
  memory: 'Persistent project memory',
  'optimize-skill': 'Optimize a skill',
  evalopt: 'Run the adversarial evaluation campaign',
  redteam: 'Alias of evalopt',
  evolve: 'Run a co-evolution tuning round',
  'auto-tune': 'Alias of evolve',
  guardrail: 'Validate .agent/ integrity and detect drift',
  rsi: 'Recursive self-improvement engine',
  contract: 'Agent contract testing',
  validate: 'Validate a JSON payload or the .agent/ folder',
  'min-context': 'Native minimal context query',
  'dag-schedule': 'Native DAG scheduling',
  'context-compress': 'Native context compression',
  'optimize-step': 'Native optimization step',
  'impact-tier': 'Classify the governance impact tier of a task',
  'context-rank': 'Rank context files',
  system1: 'Manage the local System-1 classifier',
  intelligence: 'Query the case intelligence index',
  cases: 'List intelligence cases',
  similar: 'Find similar cases',
  failures: 'List failure cases',
  risk: 'Estimate change risk',
  'review-plan': 'Suggest a review plan',
  'evidence-plan': 'Suggest an evidence plan',
  'reviewer-stats': 'Show reviewer statistics',
  'governance-drift': 'Show governance drift',
  'simulate-policy': 'Simulate a policy',
  'policy-proposals': 'List policy proposals',
  browse: 'Read a web page as compact text',
  'audit-web': 'Audit a live web page',
  'compare-web': 'Compare two web pages visually',
  deconstruct: 'Turn a web element into a component',
  heal: 'Find and verify fixes for runtime errors',
  review: 'Run a code review',
  sdd: 'Subagent-driven development workspace',
  'skill-intel': 'Skill intelligence engine',
  'skill-intelligence': 'Alias of skill-intel',
  adapt: 'Configure installed CLI agents',
  'tk-adapt': 'Alias of adapt',
  activity: 'Activity announcements',
  cockpit: 'Live terminal dashboard',
  tui: 'Alias of cockpit',
  monitor: 'Alias of cockpit',
  mcp: 'Run the MCP server over stdio',
};

// Commands that print their own usage when the help flag is their first argument and no
// subcommand follows. With a subcommand, some of them would skip the flag and run it.
const OWN_HELP = new Set(['case', 'marathon', 'memory', 'sdd', 'sync']);

function isHelpFlag(arg) {
  return arg === '--help' || arg === '-h';
}

function ownsHelp(command, rest) {
  const flagAt = command === 'memory' && rest[0] === 'recall' ? 1 : 0;
  return (
    OWN_HELP.has(command) &&
    isHelpFlag(rest[flagAt]) &&
    rest.slice(flagAt + 1).every(arg => arg.startsWith('-'))
  );
}

function commandHelp(command) {
  const spec = STRICT_COMMANDS[command];
  const lines = [
    `Usage: tribunal-kit ${command} ${spec && !spec.positionals ? '' : '[arguments] '}[options]`,
    '',
    `  ${COMMAND_SUMMARIES[command]}`,
  ];
  if (spec) {
    const names = [...spec.flags, ...GLOBAL_FLAGS].filter(name => !/[A-Z]/.test(name));
    lines.push('', 'Options:');
    for (const name of names) {
      const prefix = name.length === 1 ? '-' : '--';
      lines.push(`  ${prefix}${name}${VALUE_FLAGS.has(name) ? ' <value>' : ''}`);
    }
  }
  lines.push('', 'Run tribunal-kit --help for all commands.');
  return lines.join('\n');
}

function hasOption(args, name) {
  return args.some(arg => arg === `--${name}` || arg.startsWith(`--${name}=`));
}

/** Checks that apply to every command. `options` stops at the `--` separator. */
function findCommonError(command, options) {
  // Always a mistyped preview flag. Ignoring it would run the real operation.
  const mistyped = options.find(arg => /^--(dryrun|dry_run|dry)$/i.test(arg) && arg !== '--dryRun');
  if (mistyped) return `Unknown option "${mistyped}". Did you mean --dry-run?`;
  if (options.some(arg => /^--(dry-run|dryRun)=/.test(arg))) {
    return 'Option "--dry-run" does not take a value.';
  }
  if (hasOption(options, 'dry-run') || hasOption(options, 'dryRun')) {
    if (!PREVIEW_COMMANDS.has(command))
      return `"${command}" has no preview, so --dry-run is refused.`;
    if (command === 'learn' && (hasOption(options, 'approve') || hasOption(options, 'reject'))) {
      return 'Approving or rejecting a proposal has no preview, so --dry-run is refused.';
    }
  }
  if (NO_PATH_COMMANDS.has(command) && hasOption(options, 'path')) {
    return `"${command}" works on the current folder, so --path is refused.`;
  }
  return null;
}

function findArgumentError(command, rest) {
  const spec = STRICT_COMMANDS[command];
  if (!spec) return null;
  const allowed = new Set([...spec.flags, ...GLOBAL_FLAGS]);
  let projects = hasOption(rest, 'path') ? 1 : 0;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (!arg.startsWith('-')) {
      if (!spec.positionals) return `Unexpected argument "${arg}".`;
      if (spec.oneProject && ++projects > 1) return 'Name only one project folder.';
      continue;
    }
    const equals = arg.indexOf('=');
    const option = equals === -1 ? arg : arg.slice(0, equals);
    const name = option.replace(/^--?/, '');
    const wellFormed = option.startsWith('--') ? name.length > 1 : name.length === 1;
    if (!wellFormed || !allowed.has(name)) return `Unknown option "${option}".`;
    if (equals !== -1 && SWITCHES.has(name)) return `Option "${option}" does not take a value.`;
    if (VALUE_FLAGS.has(name) || spec.values?.includes(name)) {
      const value = equals === -1 ? rest[++i] : arg.slice(equals + 1);
      if (!value || (equals === -1 && value.startsWith('--')))
        return `Option "${option}" requires a value.`;
    }
  }
  return null;
}

/**
 * Find the command the way parseArgs does: the first non-empty argument that is neither an
 * option nor the value of the option before it.
 */
function findCommandIndex(args) {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '') continue;
    if (!args[i].startsWith('-')) return i;
    if (args[i].startsWith('--') && VALUE_FLAGS.has(args[i].slice(2))) i++;
  }
  return -1;
}

/**
 * Decide whether a command may start.
 *
 * @param {string[]} args arguments after the executable name
 * @param {string} [fixedCommand] command implied by a dedicated executable
 * @returns {{action: 'run'} | {action: 'help'|'version', command: string, text?: string}
 *   | {action: 'reject', command: string, message: string}}
 */
function inspectInvocation(args, fixedCommand) {
  const at = fixedCommand ? -1 : findCommandIndex(args);
  const command = fixedCommand || args[at];
  if (!command || !Object.hasOwn(COMMAND_SUMMARIES, command)) return { action: 'run' };

  const before = fixedCommand ? [] : args.slice(0, at);
  const after = args.slice(at + 1);
  const separator = after.indexOf('--');
  const options = [...before, ...(separator === -1 ? after : after.slice(0, separator))];

  if (options.some(isHelpFlag)) {
    if (before.length === 0 && ownsHelp(command, after)) return { action: 'run' };
    return { action: 'help', command, text: commandHelp(command) };
  }
  if (options.some(arg => arg === '--version' || arg === '-v'))
    return { action: 'version', command };

  const message =
    findCommonError(command, options) || findArgumentError(command, [...before, ...after]);
  return message ? { action: 'reject', command, message } : { action: 'run' };
}

module.exports = {
  inspectInvocation,
  findCommandIndex,
  COMMAND_SUMMARIES,
  STRICT_COMMANDS,
  VALUE_FLAGS,
};
