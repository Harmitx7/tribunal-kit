'use strict';
const __importDefault = function (mod) {
  return mod && mod.__esModule ? mod : { default: mod };
};
Object.defineProperty(exports, '__esModule', { value: true });
exports.runShellAsync = runShellAsync;
exports.getKitAgent = getKitAgent;
exports.banner = banner;
exports.printIdentity = printIdentity;
exports.extractPositionalArgs = extractPositionalArgs;
const child_process_1 = require('child_process');
const fs_1 = __importDefault(require('fs'));
const path_1 = __importDefault(require('path'));
const logger_1 = require('./logger');
function ignoreLateChildError() {}

/**
 * Execute a subprocess cleanly without shell injection and with deterministic timer/abort cleanup.
 * @param {string} command
 * @param {string[]} [args]
 * @param {Record<string, any>} [options]
 * @returns {Promise<void>}
 */
function runShellAsync(command, args = [], options = {}) {
  return new Promise((resolve, reject) => {
    /** @type {Record<string, any>} */
    const opts = options && typeof options === 'object' ? options : {};
    const rawTimeout = opts.timeout;
    const timeoutMs =
      rawTimeout === undefined || rawTimeout === null ? 120000 : rawTimeout;
    if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      reject(new Error(`Invalid timeoutMs for ${command}: ${rawTimeout}`));
      return;
    }

    const signal = opts.signal;
    if (signal && signal.aborted) {
      const abortErr =
        signal.reason instanceof Error
          ? signal.reason
          : new Error(String(signal.reason || `Command aborted: ${command}`));
      reject(abortErr);
      return;
    }

    let child;
    try {
      child = (0, child_process_1.spawn)(command, args, { ...opts, shell: false });
    } catch (spawnErr) {
      reject(spawnErr);
      return;
    }

    if (!child || typeof child.on !== 'function') {
      reject(new Error(`Failed to spawn command (${command}): invalid child process handle`));
      return;
    }

    let settled = false;
    let timer = null;

    const detach = (target, event, handler) => {
      if (!target || !handler) return;
      if (typeof target.removeListener === 'function') {
        target.removeListener(event, handler);
      } else if (typeof target.off === 'function') {
        target.off(event, handler);
      } else if (typeof target.removeEventListener === 'function') {
        target.removeEventListener(event, handler);
      }
    };

    const cleanup = (guardLateError = false) => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      detach(child, 'close', onClose);
      detach(child, 'error', onError);
      if (signal && onAbort) {
        detach(signal, 'abort', onAbort);
      }
      if (guardLateError && typeof child.on === 'function') {
        // Prevent Node ERR_UNHANDLED_ERROR if child emits async 'error' while terminating,
        // and clean up the static no-op handler once 'close' arrives.
        child.on('error', ignoreLateChildError);
        const onLateClose = () => {
          detach(child, 'close', onLateClose);
          detach(child, 'error', ignoreLateChildError);
        };
        child.on('close', onLateClose);
      }
    };

    const terminateChild = () => {
      if (!child || typeof child.kill !== 'function') return null;
      try {
        child.kill('SIGTERM');
        return null;
      } catch (killErr) {
        return killErr;
      }
    };

    const settleResolve = () => {
      if (settled) return;
      settled = true;
      cleanup(false);
      resolve();
    };

    const settleReject = (err, guardLateError = false) => {
      if (settled) return;
      settled = true;
      cleanup(guardLateError);
      reject(err);
    };

    const onClose = code => {
      if (code !== 0) {
        const failure = new Error(`Command failed with exit code ${code}`);
        settleReject(Object.assign(failure, { exitCode: code }), false);
      } else {
        settleResolve();
      }
    };

    const onError = err => {
      settleReject(err, false);
    };

    const onAbort = signal
      ? () => {
          const killErr = terminateChild();
          const baseErr =
            signal.reason instanceof Error
              ? signal.reason
              : new Error(String(signal.reason || `Command aborted: ${command}`));
          if (killErr) {
            baseErr.message = `${baseErr.message}; failed to terminate child: ${killErr.message}`;
          }
          settleReject(baseErr, true);
        }
      : null;

    child.on('close', onClose);
    child.on('error', onError);
    if (signal && onAbort && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    timer = setTimeout(() => {
      const killErr = terminateChild();
      const suffix = killErr ? `; failed to terminate child: ${killErr.message}` : '';
      settleReject(
        new Error(`Command timed out after ${timeoutMs}ms: ${command}${suffix}`),
        true,
      );
    }, timeoutMs);
    if (timer && typeof timer.unref === 'function') {
      timer.unref();
    }
  });
}
function getKitAgent() {
  // When installed via npm, the .agent/ folder is next to this script's package (two directories up from src/commands)
  // In src/utils, __dirname is .../src/utils. We go up to src, then to root. So path.resolve(__dirname, '../../.agent')
  const kitRoot = path_1.default.resolve(__dirname, '../..');
  const agentDir = path_1.default.join(kitRoot, '.agent');
  if (!fs_1.default.existsSync(agentDir)) {
    (0, logger_1.err)(`Kit .agent/ folder not found at: ${agentDir}`);
    (0, logger_1.err)('The package may be corrupted. Try: npm install -g tribunal-kit');
    process.exit(1);
  }
  return agentDir;
}
const { renderBanner } = require('../tui/banner');

function banner(quiet) {
  if (quiet) return;
  const PKG = require('../../package.json');
  renderBanner(PKG.version, quiet);
}

/** The name of the kit on one line, with what the command is about. For terminals only. */
function printIdentity(context) {
  const { identityHeader } = require('../tui/components');
  const { version } = require('../../package.json');
  console.log(`\n${identityHeader({ version, context }).join('\n')}\n`);
}

function extractPositionalArgs(argv = process.argv, commandName, optionsWithValues = []) {
  if (!Array.isArray(argv)) return [];
  const valueOptions = new Set(optionsWithValues);
  const raw = argv.slice(2);
  const positionals = [];
  let skippedCommand = !commandName;

  for (let i = 0; i < raw.length; i++) {
    const token = raw[i];
    if (!skippedCommand && token === commandName) {
      skippedCommand = true;
      continue;
    }
    if (typeof token === 'string' && token.startsWith('-')) {
      if (!token.includes('=')) {
        if (valueOptions.has(token)) {
          i++;
        }
      }
      continue;
    }
    positionals.push(token);
  }
  return positionals;
}
