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
const { extractPositionalArgs, printIdentity } = require('../utils/helpers');
const { startOperation } = require('../utils/operation');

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

const KEPT_REASONS = {
  user: 'not changed, it has no Tribunal part and counts as your own file',
  damaged: 'not changed, the start or end of its Tribunal part is missing',
};
const OLDER_VERSION_ADVICE = [
  'If you added your own text to them: text between the old rules is only in the saved versions.',
  'Text above and below the old rules was kept if their end was clear. Check that it is yours.',
];

/**
 * For a terminal: the files as a list, and the rest in the panel.
 * @returns {boolean} Whether it was shown. If not, the plain text is still missing
 */
function showResult(operation, { targetDir, written, forceCommand }) {
  if (!operation.isShown) {
    operation.complete('The files are up to date.');
    return false;
  }
  const changed = written.filter(({ kept }) => !kept);
  const kept = written.filter(bridge => bridge.kept);
  const older = written.filter(({ isOlder }) => isOlder).map(({ relPath }) => relPath);
  for (const { relPath, backup } of changed) {
    (0, logger_1.ok)(relPath);
    if (backup) (0, logger_1.dim)(`  previous version saved to ${backup}`);
  }
  console.log();
  for (const bridge of kept) operation.warn(`${bridge.relPath} ${KEPT_REASONS[bridge.kept]}`);
  if (older.length > 0) {
    const names = `Updated from an older version: ${older.join(', ')}.`;
    operation.warn([names, ...OLDER_VERSION_ADVICE].join(' '));
  }
  return operation.complete(
    'The files have the rules of this project.',
    { Project: targetDir, Updated: changed.length, 'Not changed': kept.length },
    kept.length > 0 ? `To replace these files too, after a backup: ${forceCommand}` : null,
  );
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
  const operation = startOperation('Sync IDE bridge files', { isQuiet, printsSteps: false });
  if (operation.isShown) printIdentity('IDE Sync');
  operation.check('Checking the project', targetDir);

  if (!fs_1.default.existsSync(agentDest)) {
    const isShown = operation.fail('.agent/ directory not found.', {
      next: 'Run `tk init` first.',
    });
    if (!isQuiet && !isShown) {
      console.error(`│  ${(0, logger_1.c)('red', '✖ Error: .agent/ directory not found.')}`);
      console.error(`│  ${(0, logger_1.c)('gray', 'Run `tk init` first.')}`);
    }
    process.exit(1);
  }

  const rules = readRules(agentDest);
  if (!rules) {
    const isShown = operation.fail('.agent/rules/kernel.md (or GEMINI.md) not found, or empty.');
    if (!isQuiet && !isShown) {
      console.error(
        `│  ${(0, logger_1.c)('red', '✖ Error: .agent/rules/kernel.md (or GEMINI.md) not found, or empty.')}`,
      );
    }
    process.exit(1);
  }

  if (!isQuiet && !operation.isShown) {
    console.log(`\n╭─ ${(0, logger_1.c)('bold', 'Tribunal IDE Sync')} ──────────────────`);
    console.log('│');
    console.log(`│  ${(0, logger_1.c)('gray', '✦ Regenerating IDE bridge files...')}`);
  }

  operation.step('Updating the files');
  /** @type {import('../utils/bridge_content').BridgeResult[]} */
  let written;
  try {
    const bridges = buildBridges(rules);
    written = isForce
      ? overwriteBridges(targetDir, bridges)
      : updateBridges(targetDir, bridges, rules);
  } catch (error) {
    operation.fail(error);
    throw error;
  }
  const isHere = path_1.default.relative(process.cwd(), targetDir) === '';
  const forceCommand = `tk sync --force${isHere ? '' : ` --path "${targetDir}"`}`;
  if (showResult(operation, { targetDir, written, forceCommand })) return;

  for (const { relPath, backup, kept } of written) {
    if (!isQuiet) {
      if (kept) {
        console.log(`│  ${(0, logger_1.c)('yellow', '•')} ${relPath} ${KEPT_REASONS[kept]}`);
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
      gray(`To replace these files too, after a backup: ${forceCommand}`);
    }
    const older = written.filter(bridge => bridge.isOlder).map(bridge => bridge.relPath);
    if (older.length > 0) {
      gray(`Updated from an older version: ${older.join(', ')}`);
      OLDER_VERSION_ADVICE.forEach(gray);
    }
    console.log(`│  ${(0, logger_1.c)('green', '✔ Sync complete.')}`);
    console.log('╰────────────────────────────────────────\n');
  }
}
