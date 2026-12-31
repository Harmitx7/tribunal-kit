'use strict';
const __importDefault = function (mod) {
  return mod && mod.__esModule ? mod : { default: mod };
};
Object.defineProperty(exports, '__esModule', { value: true });
exports.cmdUninstall = cmdUninstall;
const fs_1 = __importDefault(require('fs'));
const path_1 = __importDefault(require('path'));
const logger_1 = require('../utils/logger');
const helpers_1 = require('../utils/helpers');
const fs_2 = require('../utils/fs');
const { startOperation } = require('../utils/operation');
const { keepBridgeBackups } = require('../utils/bridge_files');
function cmdUninstall(flags, quiet = false) {
  const targetDir = flags.path ? path_1.default.resolve(flags.path) : process.cwd();
  const pkgStr = fs_1.default.readFileSync(
    path_1.default.resolve(__dirname, '../../package.json'),
    'utf8',
  );
  const pkg = JSON.parse(pkgStr);
  if ((0, fs_2.isSelfInstall)(targetDir, pkg.name, path_1.default.resolve(__dirname, '../..'))) {
    (0, logger_1.err)('Cannot run uninstall inside the tribunal-kit package itself.');
    (0, logger_1.err)(`Target: ${targetDir}`);
    console.log();
    (0, logger_1.dim)('This command is designed to remove .agent/ from OTHER projects.');
    (0, logger_1.dim)('Run it from the root of the target project you want to uninstall from.');
    console.log();
    process.exit(1);
  }
  const agentDest = path_1.default.join(targetDir, '.agent');
  (0, helpers_1.banner)(quiet);
  if (!fs_1.default.existsSync(agentDest)) {
    (0, logger_1.log)(
      `  ${(0, logger_1.c)('yellow', '⚠')} ${(0, logger_1.bold)('.agent/')} is not installed in this project.`,
    );
    console.log();
    return;
  }
  if (flags.dryRun) {
    (0, logger_1.log)((0, logger_1.colorize)('yellow', '  DRY RUN — would remove:'));
    (0, logger_1.log)(`  ${(0, logger_1.c)('gray', '  ╰─')} ${agentDest}`);
    console.log();
    return;
  }
  const operation = startOperation('Remove Tribunal Kit', { isQuiet: quiet });
  try {
    operation.step('Keeping your saved instruction files');
    const keptBackups = keepBridgeBackups(targetDir);
    if (keptBackups) {
      (0, logger_1.log)(
        `  ${(0, logger_1.c)('green', '✔')} Your saved instruction files are now in ${(0, logger_1.bold)(`${keptBackups}/`)}`,
      );
    }
    operation.step('Removing .agent/');
    fs_1.default.rmSync(agentDest, { recursive: true, force: true });
    const isShown = operation.complete(
      '.agent/ has been removed from this project.',
      { Project: targetDir, ...(keptBackups && { Kept: `${keptBackups}/` }) },
      'To reinstall: npx tribunal-kit init',
    );
    if (isShown) return;
    (0, logger_1.log)(
      `  ${(0, logger_1.c)('green', '✔')} ${(0, logger_1.bold)('.agent/')} has been removed from this project.`,
    );
    console.log();
    (0, logger_1.log)(
      `  ${(0, logger_1.c)('gray', '▸')} To reinstall: ${(0, logger_1.c)('cyan', 'npx tribunal-kit init')}`,
    );
    console.log();
  } catch (e) {
    if (operation.fail(e)) {
      // The panel says it.
    } else if (e instanceof Error) {
      (0, logger_1.err)(`Failed to remove .agent/: ${e.message}`);
    } else {
      (0, logger_1.err)(`Failed to remove .agent/: ${String(e)}`);
    }
    process.exit(1);
  }
}
