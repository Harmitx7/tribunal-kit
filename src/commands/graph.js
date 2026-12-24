'use strict';
const __importDefault = function (mod) {
  return mod && mod.__esModule ? mod : { default: mod };
};
Object.defineProperty(exports, '__esModule', { value: true });
exports.cmdGraph = cmdGraph;
const fs_1 = __importDefault(require('fs'));
const path_1 = __importDefault(require('path'));
const logger_1 = require('../utils/logger');
const helpers_1 = require('../utils/helpers');
const { buildSemanticGraph } = require('../mcp/semantic_graph');

/**
 * @param {Record<string, any>} [flags]
 * @param {boolean} [quiet]
 */
async function cmdGraph(flags = {}, quiet = false) {
  const safeFlags = flags && typeof flags === 'object' ? flags : {};
  let targetArg = safeFlags.path;
  if (!targetArg && Array.isArray(process.argv)) {
    const positionals = (0, helpers_1.extractPositionalArgs)(process.argv, 'graph', ['--path']);
    if (positionals.length > 0) {
      targetArg = positionals[0];
    }
  }
  const targetDir = targetArg ? path_1.default.resolve(targetArg) : process.cwd();

  if (safeFlags.json || safeFlags.semantic) {
    try {
      const result = await buildSemanticGraph(targetDir);
      if (safeFlags.json) {
        console.log(JSON.stringify(result));
      } else if (!quiet) {
        (0, logger_1.log)(
          `  ${(0, logger_1.c)('green', '✔')} Semantic graph written to ${result.graph_path} (${result.nodes} nodes, ${result.edges} edges)`,
        );
      }
      return result;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      (0, logger_1.err)(`Graph generation failed: ${msg}`);
      process.exit(1);
    }
  }

  const agentDest = path_1.default.join(targetDir, '.agent');
  if (!fs_1.default.existsSync(agentDest)) {
    (0, logger_1.err)('.agent/ not found. Run: npx tribunal-kit init');
    process.exit(1);
  }
  (0, helpers_1.banner)(quiet);
  const builderScript = path_1.default.join(agentDest, 'scripts', 'graph_builder.js');
  const visualizerScript = path_1.default.join(agentDest, 'scripts', 'graph_visualizer.js');
  const htmlFile = path_1.default.join(agentDest, 'history', 'architecture-explorer.html');
  try {
    await (0, helpers_1.runShellAsync)('node', [builderScript], {
      stdio: 'inherit',
      cwd: targetDir,
    });
    await (0, helpers_1.runShellAsync)('node', [visualizerScript], {
      stdio: 'inherit',
      cwd: targetDir,
    });
    await buildSemanticGraph(targetDir);

    const suppressBrowser =
      quiet ||
      Boolean(safeFlags.noOpen || safeFlags['no-open']) ||
      process.env.CI === 'true' ||
      process.env.NODE_ENV === 'test';
    if (!suppressBrowser) {
      (0, logger_1.log)(`  ${(0, logger_1.c)('cyan', '▸')} Opening visualizer in browser...`);
      const child_process = require('child_process');
      if (process.platform === 'win32') {
        if (/[&|<>^%\r\n]/.test(htmlFile)) {
          throw new Error('Security Violation: html path contains unsafe shell metacharacters.');
        }
        child_process
          .spawn('cmd.exe', ['/c', 'start', '', htmlFile], { stdio: 'ignore', detached: true })
          .unref();
      } else if (process.platform === 'darwin') {
        child_process.spawn('open', [htmlFile], { stdio: 'ignore', detached: true }).unref();
      } else {
        child_process.spawn('xdg-open', [htmlFile], { stdio: 'ignore', detached: true }).unref();
      }
    }
  } catch (e) {
    if (e instanceof Error) {
      (0, logger_1.err)(`Graph generation failed: ${e.message}`);
    } else {
      (0, logger_1.err)(`Graph generation failed: ${String(e)}`);
    }
    process.exit(1);
  }
}
