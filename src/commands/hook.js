'use strict';

Object.defineProperty(exports, '__esModule', { value: true });
exports.cmdHook = cmdHook;
exports.generateHookScript = generateHookScript;
exports.generatePreCommitHookScript = generatePreCommitHookScript;

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const logger = require('../utils/logger');
const { asksForConsent } = require('../evolution/external_ai_consent');

const OWNERSHIP_MARKER = '# tribunal-kit:managed-hook';
// Added next to a hook the user already has. Holds the Tribunal checks for that hook.
const HELPER_SUFFIX = '.tribunal-kit';
// The checker of the project itself. npx would run whichever version of the kit it finds first,
// for example an older one that accepts missing rules.
const CHECKER = '.agent/scripts/guardrail_engine.js';
const UPDATER = '.agent/scripts/push_update.js';
const BLOCK_START = '# >>> tribunal-kit hook >>>';
const BLOCK_END = '# <<< tribunal-kit hook <<<';
const SHELL_SHEBANG = /^#!\s*(\S*\/)?(env\s+(-S\s+)?)?(sh|bash|dash|ksh|zsh)(\s.*)?$/;

/**
 * The lines added to a user's own hook, directly after its first line. The hook stays where
 * git expects it, because hooks may rely on their name, their folder or their own content.
 */
function hookBlock(name) {
  return [
    '',
    `${BLOCK_START} remove with: npx tribunal-kit hook --uninstall`,
    `sh "$(dirname "$0")/${name}${HELPER_SUFFIX}" </dev/null || exit $?`,
    BLOCK_END,
  ].join('\n');
}

/**
 * Generates the POSIX shell pre-commit hook script with strict LF line endings.
 */
function generatePreCommitHookScript() {
  const lines = [
    '#!/bin/sh',
    '# Tribunal Kit — Pre-Commit Mirror & Skill Integrity Guard',
    OWNERSHIP_MARKER,
    'set -e',
    '',
    'echo "⚖️  Verifying Tribunal Skills & Workspace Mirror Parity..."',
    'if [ -f "scripts/sync-skills.js" ]; then',
    '  node scripts/sync-skills.js --check',
    'elif [ -f "tribunal-kit/scripts/sync-skills.js" ]; then',
    '  node tribunal-kit/scripts/sync-skills.js --check',
    'fi',
    '',
  ];
  return lines.join('\n');
}

/**
 * The part of the pre-push hook that only checks. A user's own hook gets just this part:
 * learning changes files in .agent/, which could make the user's checks fail.
 */
function generateGuardrailScript() {
  const lines = [
    '#!/bin/sh',
    '# Tribunal Kit — Pre-Push Guardrail & Auto Learn',
    OWNERSHIP_MARKER,
    'set -e',
    '',
    'if [ ! -d .agent ]; then',
    '  echo "Push blocked by Tribunal Guardrail: this project has no .agent/ folder." >&2',
    '  echo "To install it: npx tribunal-kit init" >&2',
    '  echo "To push without this check: git push --no-verify" >&2',
    '  echo "To remove the Tribunal hooks: npx tribunal-kit hook --uninstall" >&2',
    '  exit 1',
    'fi',
    '',
    'check_guardrail() {',
    'echo "🛡️  Tribunal Guardrail: checking .agent/ before push..."',
    '# Some versions of the check rewrite this file. It is put back, so that the push changes nothing.',
    'manifest=.agent/history/integrity_manifest.json',
    'saved=""',
    'is_new=0',
    'if [ -f "$manifest" ]; then',
    '  saved="$(mktemp)" && cp -p "$manifest" "$saved" || saved=""',
    'else',
    '  is_new=1',
    'fi',
    'guardrail_status=0',
    `report="$(node ${CHECKER} --scan </dev/null)" || guardrail_status=$?`,
    '# Exit code 0 alone is no proof: a damaged or older checker can end without checking.',
    '# Only the last line counts, because the report also quotes the files it checked.',
    'case "$guardrail_status:$report" in',
    '  *"   Verdict: FAILED")',
    '    guardrail_status=1',
    `    echo "Details, in the project folder: node ${CHECKER} --scan" >&2`,
    '    ;;',
    '  0:*"   Verdict: PASSED") ;;',
    '  *)',
    '    guardrail_status=1',
    '    echo "Tribunal Guardrail could not check this project. It needs node, and a complete .agent/ folder of this version." >&2',
    '    echo "To repair .agent/: npx tribunal-kit@latest update" >&2',
    '    ;;',
    'esac',
    'if [ -n "$saved" ]; then',
    '  cp -p "$saved" "$manifest" && rm -f "$saved" || true',
    'elif [ "$is_new" -eq 1 ]; then',
    '  rm -f "$manifest" || true',
    'fi',
    'if [ "$guardrail_status" -ne 0 ]; then',
    '  echo "Push blocked by Tribunal Guardrail." >&2',
    '  echo "To push without this check: git push --no-verify" >&2',
    '  exit "$guardrail_status"',
    'fi',
    '}',
    'check_guardrail',
    '',
  ];
  return lines.join('\n');
}

/**
 * Generates the POSIX shell hook script with strict LF line endings.
 * Learning is an extra: when it fails, the project may still be correct, so the push goes on
 * with a warning. When the project's own copy cannot run it at all, nothing else is tried.
 * Instruction files such as CLAUDE.md are not written here. Only tk sync does that.
 */
function generateHookScript() {
  const lines = [
    'echo "⚖️  Tribunal Supreme Court: Evolving Skills..."',
    'update_status=0',
    `report="$(node ${UPDATER} </dev/null)" || update_status=$?`,
    `printf '%s\\n' "$report"`,
    'case "$update_status:$report" in',
    '  0:*"   Update: DONE" | 0:*"   Update: INCOMPLETE") ;;',
    '  1:*"   Update: FAILED")',
    '    echo "Tribunal: Skill Evolution failed, see above. The push does not depend on it." >&2',
    `    echo "To try again, in the project folder: node ${UPDATER}" >&2`,
    '    echo "If it fails again, repair .agent/: npx tribunal-kit@latest update" >&2',
    '    ;;',
    '  *)',
    '    echo "Push blocked: Skill Evolution needs node, and a complete .agent/ folder of this version." >&2',
    '    echo "To repair .agent/: npx tribunal-kit@latest update" >&2',
    '    echo "To push without this check: git push --no-verify" >&2',
    '    exit 1',
    '    ;;',
    'esac',
    '# Learning changes files in .agent/, so the first check no longer describes the project.',
    'check_guardrail',
    '',
  ];
  return `${generateGuardrailScript()}\n${lines.join('\n')}`;
}

const LEARN_ON_PUSH = [
  '#!/bin/sh',
  '# Supreme Court - Auto Learn on Push',
  'echo "⚖️  Tribunal Supreme Court: Evolving Skills..."',
  'npx tribunal-kit learn --head',
  '',
].join('\n');

// Exact hooks written by versions up to 9.5.1, which carried no ownership marker.
const LEGACY_HOOKS = {
  'pre-commit': [
    [
      '#!/bin/sh',
      '# Tribunal Kit — Pre-Commit Mirror & Skill Integrity Guard',
      'set -e',
      '',
      'echo "⚖️  Verifying Tribunal Skills & Workspace Mirror Parity..."',
      'if [ -f "scripts/sync-skills.js" ]; then',
      '  node scripts/sync-skills.js --check',
      'elif [ -f "tribunal-kit/scripts/sync-skills.js" ]; then',
      '  node tribunal-kit/scripts/sync-skills.js --check',
      'fi',
      '',
    ].join('\n'),
  ],
  'pre-push': [
    // 4.0.0 to 4.4.3
    LEARN_ON_PUSH,
    // 4.4.5 to 9.4.0
    `${LEARN_ON_PUSH}echo "✦ Synchronizing IDE bridges..."\nnpx tribunal-kit sync\n`,
    // 9.5.0 and 9.5.1
    [
      '#!/bin/sh',
      '# Supreme Court - Auto Learn on Push',
      'set -e',
      '',
      'echo "⚖️  Tribunal Supreme Court: Evolving Skills..."',
      'if command -v npx >/dev/null 2>&1; then',
      '  npx tribunal-kit learn --head || true',
      '  echo "✦ Synchronizing IDE bridges..."',
      '  npx tribunal-kit sync || true',
      'elif command -v tribunal-kit >/dev/null 2>&1; then',
      '  tribunal-kit learn --head || true',
      '  echo "✦ Synchronizing IDE bridges..."',
      '  tribunal-kit sync || true',
      'fi',
      '',
    ].join('\n'),
  ],
};

function entryExists(file) {
  try {
    fs.lstatSync(file);
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}

/** Remove the Tribunal block. latin1 keeps every byte of the user's file. */
function withoutBlock(bytes) {
  const pattern = new RegExp(`\\r?\\n${BLOCK_START}[^\\n]*\\n[\\s\\S]*?${BLOCK_END}`);
  return Buffer.from(bytes.toString('latin1').replace(pattern, ''), 'latin1');
}

function withBlock(bytes, name) {
  const text = bytes.toString('latin1');
  const firstLine = text.split(/\r?\n/, 1)[0];
  return Buffer.from(firstLine + hookBlock(name) + text.slice(firstLine.length), 'latin1');
}

function replaceHook(file, bytes) {
  const temporary = `${file}.tribunal-tmp-${process.pid}`;
  const { mode } = fs.statSync(file);
  try {
    fs.writeFileSync(temporary, bytes);
    fs.chmodSync(temporary, mode);
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

/** Uses of the hook's own path that do not read the hook itself. Must stay exact. */
const HARMLESS_OWN_PATHS = [
  // Only its folder or its name
  /\$\{(?:0|BASH_SOURCE(?:\[0\])?)(?:%\/\*|##\*\/)\}/g,
  /\b(?:dirname|basename)[ \t]+(?:--[ \t]+)?"?(?:\$\((?:readlink|realpath)[ \t]+(?:-f[ \t]+)?"?)?\$\{?(?:0\b|BASH_SOURCE)/g,
  // The start of a message
  /\becho[ \t]+"\$0:/g,
];

/**
 * Added lines would break a hook that is also run by another program or read by line number.
 * Refusing a hook costs the user a message, accepting a wrong one breaks it: when in doubt,
 * this returns true. Not recognised: a path that was
 * first stored in a variable, or put together again from its folder and name.
 */
function dependsOnLinePositions(text) {
  // A # after a line break inside quotes starts no comment, so lines that could be that stay.
  const uncommented = text.replace(/^[ \t]*#.*$/gm, line =>
    line.slice(line.search(/["'`]|$/)).includes('$') ? line : '',
  );
  let code = HARMLESS_OWN_PATHS.reduce((rest, pattern) => rest.replace(pattern, ''), uncommented);
  // In awk '{print $0}' the shell never sees $0. The options before the program do count.
  code = code.replace(
    /(\bawk[ \t]+(?:-[Fv][ \t]*\S+[ \t]+)*)('[^'\n]*')/g,
    (_call, options, program) => options + program.replace(/\$0/g, ''),
  );

  const ownPath = /\$\{?(?:0\b|BASH_SOURCE)/;
  const waysToRead = [
    [
      /(?:^|[\s;&|(/\\"'`])(?:tail|head|node|nodejs|deno|bun|tsx|ts-node|python[\d.]*|perl|ruby|php|lua)\b/,
    ],
    [/\bawk\b/, /\bNR\b/],
    [/\bsed\b/, /['"\s]\d+\s*[,a-z]/],
  ];
  const containsInOrder = (line, patterns) => {
    let rest = line;
    return patterns.every(pattern => {
      const match = pattern.exec(rest);
      if (match) rest = rest.slice(match.index + match[0].length);
      return match !== null;
    });
  };
  // Also with continued lines joined, and with sed scripts that start on their own line.
  return [code, code.replace(/\\\r?\n/g, ' '), code.replace(/\r?\n(?=[ \t]*\d)/g, ' ')].some(
    version =>
      version
        .split('\n')
        .some(line => waysToRead.some(way => containsInOrder(line, [...way, ownPath]))),
  );
}

/** Windows refuses to replace a read-only file. Elsewhere only the folder's rights matter. */
function isReadOnly(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  return process.platform === 'win32' && Boolean(stat) && (stat.mode & 0o200) === 0;
}

/**
 * Tells who a hook belongs to.
 * - managed: written by us; edited: written by us, then changed
 * - extended: the user's hook with our block; user: the user's hook without it
 * - unsupported: we cannot add our block safely; `reason` says why
 */
function classifyHook(file, script, legacyScripts = []) {
  if (!entryExists(file)) return { owner: 'absent' };
  const stat = fs.lstatSync(file);
  if (!stat.isFile()) return { owner: 'unsupported', reason: 'it is a link or a folder' };
  const bytes = fs.readFileSync(file);
  const content = bytes.toString('utf8').replace(/\r\n/g, '\n');
  if (content === script || legacyScripts.includes(content)) return { owner: 'managed' };

  const own = withoutBlock(bytes);
  const ownText = own.toString('latin1');
  if (ownText.includes(BLOCK_START) || ownText.includes(BLOCK_END)) {
    return { owner: 'unsupported', reason: 'its Tribunal block is damaged' };
  }
  if (own.length !== bytes.length) return { owner: 'extended', own };
  if (content.split('\n').includes(OWNERSHIP_MARKER)) return { owner: 'edited' };
  if (!SHELL_SHEBANG.test(ownText.split(/\r?\n/, 1)[0])) {
    return { owner: 'unsupported', reason: 'it is not a shell script with a #! line' };
  }
  if (process.platform !== 'win32' && (stat.mode & 0o111) === 0) {
    return { owner: 'unsupported', reason: 'it is not executable, so git ignores it' };
  }
  if (dependsOnLinePositions(ownText)) {
    return { owner: 'unsupported', reason: 'it reads or runs its own file by position' };
  }
  return { owner: 'user', own };
}

function setAside(file) {
  const backup = `${file}.tribunal-backup-${Date.now()}`;
  fs.renameSync(file, backup);
  logger.log(`  ${logger.c('yellow', '⚠')} Kept your edited file as ${path.basename(backup)}.`);
}

/** Remove a script that only this tool writes, keeping it if someone changed it. */
function removeOwned(file, { owner }) {
  if (owner === 'managed') fs.unlinkSync(file);
  else if (owner === 'edited') setAside(file);
}

function uninstallHooks(hooks, hooksDir) {
  let removedAny = false;
  for (const { name, file, state, helper, helperState } of hooks) {
    if (state.owner === 'user' || state.owner === 'unsupported') {
      logger.log(`  ${logger.c('gray', '▸')} Left ${name} in place: it is not a Tribunal hook.`);
    }
    try {
      if (state.owner === 'extended') replaceHook(file, state.own);
      removeOwned(file, state);
      const helperName = path.basename(helper);
      if (
        entryExists(helper) &&
        entryExists(file) &&
        fs.readFileSync(file, 'latin1').includes(helperName)
      ) {
        // Without the file it calls, the hook would block every commit or push.
        logger.err(`Your ${name} hook still calls ${helperName}, so that file was kept.`);
        logger.err(`Remove the Tribunal lines from ${file}, then run this command again.`);
        process.exitCode = 1;
        continue;
      }
      removeOwned(helper, helperState);
      if (['managed', 'edited', 'extended'].includes(state.owner)) {
        logger.log(`  ${logger.c('green', '✔')} Removed the Tribunal ${name} hook.`);
        removedAny = true;
      }
    } catch (err) {
      logger.err(`Failed to remove ${name} hook: ${err.message}`);
      process.exitCode = 1;
    }
  }
  if (!removedAny) {
    logger.log(`  ${logger.c('yellow', '⚠')} No Tribunal git hooks found at ${hooksDir}.`);
  }
  console.log();
}

/** @returns {string|null} what git printed, or null if the command failed */
function askGit(cwd, args) {
  const env = { ...process.env };
  // Set while git itself runs a hook. They would point at another repository.
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE']) {
    delete env[name];
  }
  const run = spawnSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true });
  return run.status === 0 ? run.stdout.replace(/\r?\n$/, '') : null;
}

function isSamePath(a, b) {
  const real = p => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return path.resolve(p);
    }
  };
  return path.relative(real(a), real(b)) === '';
}

/**
 * Asks git where hooks belong. Linked worktrees share the folder of the main repository.
 * @returns {{ hooksDir?: string, configured?: string|null, problem?: string }}
 *   `configured` is the core.hooksPath setting when git uses another folder because of it
 */
function locateHooks(targetDir) {
  const top = fs.existsSync(targetDir) ? askGit(targetDir, ['rev-parse', '--show-toplevel']) : null;
  const common = top && askGit(targetDir, ['rev-parse', '--git-common-dir']);
  if (!common) return { problem: 'Not a git repository. Cannot install git hooks here.' };
  if (!isSamePath(top, targetDir)) {
    return { problem: `This is a subfolder. Run the command in the repository folder: ${top}` };
  }
  const hooksDir = path.join(path.resolve(targetDir, common), 'hooks');
  const configured = askGit(targetDir, ['config', '--show-origin', '--get', 'core.hooksPath']);
  if (configured === null) return { hooksDir, configured };
  const effective = askGit(targetDir, ['rev-parse', '--git-path', 'hooks']);
  const isDefault = Boolean(effective) && isSamePath(path.resolve(targetDir, effective), hooksDir);
  return { hooksDir, configured: isDefault ? null : configured };
}

function cmdHook(flags = {}) {
  const targetDir = flags.path ? path.resolve(flags.path) : process.cwd();
  const { hooksDir, configured, problem } = locateHooks(targetDir);

  if (problem) {
    logger.err(problem);
    logger.err('Nothing was changed. This command also needs the git program.');
    process.exit(1);
  }
  const isUninstall = Boolean(flags.uninstall || flags.remove);
  if (configured !== null && !isUninstall) {
    // Another tool or the user owns that folder, so it is not changed.
    logger.err('Git does not use the default hooks folder here, because core.hooksPath is set:');
    logger.err(`  ${configured.replace(/\t/g, '  ')}`);
    logger.err('Hooks installed by this command would never run. Nothing was changed.');
    logger.err('To check .agent/ before each push, add this line to your own pre-push hook:');
    logger.err(
      `  node ${CHECKER} --scan </dev/null | tail -n 1 | grep "^   Verdict: PASSED$" >/dev/null || exit 1`,
    );
    process.exit(1);
  }

  if (!isUninstall && !fs.existsSync(path.join(targetDir, '.agent'))) {
    logger.err('This project has no .agent/ folder, so there is nothing for the hooks to check.');
    logger.err('Nothing was changed. Run this first: npx tribunal-kit init');
    process.exit(1);
  }

  const skillEvolution = path.join(targetDir, '.agent', 'scripts', 'skill_evolution.js');
  if (!isUninstall && fs.existsSync(skillEvolution) && !asksForConsent(skillEvolution)) {
    logger.err(
      'Skill Evolution in .agent/ is an older version. With every push it would send code to an AI provider without asking, if an API key is set.',
    );
    logger.err('Nothing was changed. Run this first: npx tribunal-kit update');
    process.exit(1);
  }

  const hooks = [
    ['pre-push', generateHookScript()],
    ['pre-commit', generatePreCommitHookScript()],
  ].map(([name, script]) => {
    const file = path.join(hooksDir, name);
    const helper = `${file}${HELPER_SUFFIX}`;
    const helperScript = name === 'pre-push' ? generateGuardrailScript() : script;
    return {
      name,
      script,
      file,
      state: classifyHook(file, script, LEGACY_HOOKS[name]),
      helper,
      helperScript,
      helperState: classifyHook(helper, helperScript),
    };
  });

  if (isUninstall) {
    uninstallHooks(hooks, hooksDir);
    return;
  }

  // Check everything before changing anything.
  for (const { file, state, helper } of hooks) {
    if (isReadOnly(file) || isReadOnly(helper)) {
      state.owner = 'unsupported';
      state.reason = 'it is read-only';
    }
  }
  const blocked = hooks.filter(
    ({ state, helperState }) =>
      state.owner === 'unsupported' || !['absent', 'managed', 'edited'].includes(helperState.owner),
  );
  if (blocked.length > 0) {
    for (const { name, state, helper } of blocked) {
      const reason = state.reason || `${path.basename(helper)} is not a Tribunal file`;
      logger.err(`Cannot add the Tribunal check to your ${name} hook: ${reason}.`);
    }
    logger.err('Nothing was changed. Fix or remove that hook, then run this command again.');
    process.exit(1);
  }

  fs.mkdirSync(hooksDir, { recursive: true });
  const scripts = [];
  for (const { name, script, file, state, helper, helperScript, helperState } of hooks) {
    const isUserHook = state.owner === 'user' || state.owner === 'extended';
    const target = isUserHook ? helper : file;
    if (state.owner === 'edited') setAside(file);
    if (helperState.owner === 'edited') setAside(helper);
    fs.writeFileSync(target, isUserHook ? helperScript : script, { encoding: 'utf8', mode: 0o755 });
    scripts.push(target);
    // The helper exists before the user's hook starts calling it.
    if (isUserHook) {
      replaceHook(file, withBlock(state.own, name));
      logger.log(
        `  ${logger.c('green', '✔')} Kept your ${name} hook. The Tribunal check runs before it.`,
      );
    }
  }

  // On non-Windows platforms, ensure executable bit is explicitly set
  if (process.platform !== 'win32') {
    try {
      for (const file of scripts) fs.chmodSync(file, 0o755);
    } catch (chmodErr) {
      logger.warn(`Failed to set executable mode on git hook: ${chmodErr.message}`);
    }
  }

  console.log();
  logger.log(`  ${logger.c('green', '✔')} Installed pre-commit & pre-push git hooks.`);
  logger.log(`  ${logger.c('gray', '▸')} Skill Mirror Parity check runs before each commit.`);
  logger.log(
    `  ${logger.c('gray', '▸')} The guardrail in .agent/ runs before each push and blocks it on critical violations.`,
  );
  const pushState = hooks[0].state;
  const keepsUserPush = ['user', 'extended'].includes(pushState.owner);
  // Says only that the name occurs: reading shell code is guesswork, and it can contain secrets.
  const ownText = keepsUserPush ? pushState.own.toString('latin1') : '';
  const [kitName] = /\b(?:tribunal-kit|tk)\b/.exec(ownText) || [];
  if (kitName) {
    logger.warn(
      `Your own pre-push hook mentions ${kitName}. Lines that start it were kept, and may run another version: ${hooks[0].file}`,
    );
    logger.warn(
      'Remove "tribunal-kit sync" or "tk sync" from it if it is there: it can change CLAUDE.md, AGENTS.md and similar files during a push.',
    );
  }
  logger.log(
    keepsUserPush
      ? `  ${logger.c('gray', '▸')} Skill Evolution is not added to your own pre-push hook. Run it with: tk learn --head`
      : `  ${logger.c('gray', '▸')} Skill Evolution runs automatically every time you git push.`,
  );
  if (!kitName) {
    logger.log(
      `  ${logger.c('gray', '▸')} A push does not change CLAUDE.md, AGENTS.md or other instruction files. To update them: tk sync`,
    );
  }
  logger.log(
    `  ${logger.c('gray', '▸')} No code is sent to an AI provider without a signed consent: node .agent/scripts/skill_evolution.js consent`,
  );
  console.log();
}
