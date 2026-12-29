'use strict';
const __importDefault = function (mod) {
  return mod && mod.__esModule ? mod : { default: mod };
};
Object.defineProperty(exports, '__esModule', { value: true });
exports.cmdSync = cmdSync;
const fs_1 = __importDefault(require('fs'));
const path_1 = __importDefault(require('path'));
const logger_1 = require('../utils/logger');
const { overwriteBridges } = require('../utils/bridge_files');
const { buildBridges, readRules, updateBridges } = require('../utils/bridge_content');
const { extractPositionalArgs } = require('../utils/helpers');

function parseSyncArgs(flags = {}, quiet = false, processArgs = process.argv) {
  const rawArgs = Array.isArray(processArgs) ? processArgs.slice(2) : [];
  let resolvedPath = flags && flags.path ? String(flags.path) : null;
  let isQuiet = Boolean(quiet || (flags && (flags.quiet || flags.q)));
  let isHelp = Boolean(flags && (flags.help || flags.h));

  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i];
    if (arg === '--help' || arg === '-h') {
      isHelp = true;
    } else if (arg === '--quiet' || arg === '-q') {
      isQuiet = true;
    } else if (arg === '--path' && rawArgs[i + 1] && !rawArgs[i + 1].startsWith('-')) {
      resolvedPath = rawArgs[i + 1];
      i++;
    } else if (arg.startsWith('--path=')) {
      resolvedPath = arg.slice('--path='.length);
    }
  }
  if (!resolvedPath && rawArgs.includes('sync')) {
    resolvedPath = extractPositionalArgs(processArgs, 'sync', ['--path'])[0] || null;
  }

  return {
    targetDir: resolvedPath ? path_1.default.resolve(resolvedPath) : process.cwd(),
    isQuiet,
    isHelp,
    // Only from flags: the default for processArgs is the command line of the program that calls this.
    isForce: Boolean(flags && flags.force),
  };
}

async function cmdSync(flags = {}, quiet = false, processArgs = process.argv) {
  const { targetDir, isQuiet, isHelp, isForce } = parseSyncArgs(flags, quiet, processArgs);
  if (isHelp) {
    if (!isQuiet) {
      console.log('Usage: tribunal-kit sync [--path <dir>] [--quiet] [--force]');
      console.log('Your own files, and your text above or below the Tribunal part, are kept.');
      console.log(
        'Files from version 9.5.1 or older do not mark that part yet. They are updated once, after a',
      );
      console.log(
        'backup. Your text in them is kept where the end of the old rules can be recognized.',
      );
      console.log('--force replaces the whole files, after a backup.');
    }
    return;
  }
  const agentDest = path_1.default.join(targetDir, '.agent');

  if (!fs_1.default.existsSync(agentDest)) {
    if (!isQuiet) {
      console.error(`│  ${(0, logger_1.c)('red', '✖ Error: .agent/ directory not found.')}`);
      console.error(`│  ${(0, logger_1.c)('gray', 'Run `tk init` first.')}`);
    }
    process.exit(1);
  }

  const rules = readRules(agentDest);
  if (!rules) {
    if (!isQuiet) {
      console.error(
        `│  ${(0, logger_1.c)('red', '✖ Error: .agent/rules/kernel.md (or GEMINI.md) not found, or empty.')}`,
      );
    }
    process.exit(1);
  }

  if (!isQuiet) {
    console.log(`\n╭─ ${(0, logger_1.c)('bold', 'Tribunal IDE Sync')} ──────────────────`);
    console.log('│');
    console.log(`│  ${(0, logger_1.c)('gray', '✦ Regenerating IDE bridge files...')}`);
  }

  const bridges = buildBridges(rules);
  /** @type {import('../utils/bridge_content').BridgeResult[]} */
  const written = isForce
    ? overwriteBridges(targetDir, bridges)
    : updateBridges(targetDir, bridges, rules);
  const reasons = {
    user: 'not changed, it has no Tribunal part and counts as your own file',
    damaged: 'not changed, the start or end of its Tribunal part is missing',
  };
  for (const { relPath, backup, kept } of written) {
    if (!isQuiet) {
      if (kept) {
        console.log(`│  ${(0, logger_1.c)('yellow', '•')} ${relPath} ${reasons[kept]}`);
        continue;
      }
      console.log(`│  ${(0, logger_1.c)('green', '✔')} ${relPath}`);
      if (backup) {
        console.log(`│    ${(0, logger_1.c)('gray', `previous version saved to ${backup}`)}`);
      }
    }
  }

  if (!isQuiet) {
    const gray = text => console.log(`│    ${(0, logger_1.c)('gray', text)}`);
    if (written.some(bridge => bridge.kept)) {
      const isHere = path_1.default.relative(process.cwd(), targetDir) === '';
      const project = isHere ? '' : ` --path "${targetDir}"`;
      gray(`To replace these files too, after a backup: tk sync --force${project}`);
    }
    const older = written.filter(bridge => bridge.isOlder).map(bridge => bridge.relPath);
    if (older.length > 0) {
      gray(`Updated from an older version: ${older.join(', ')}`);
      gray(
        'If you added your own text to them: text between the old rules is only in the saved versions.',
      );
      gray(
        'Text above and below the old rules was kept if their end was clear. Check that it is yours.',
      );
    }
    console.log(`│  ${(0, logger_1.c)('green', '✔ Sync complete.')}`);
    console.log('╰────────────────────────────────────────\n');
  }
}
