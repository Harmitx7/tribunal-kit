'use strict';

const { spawn, execFileSync } = require('child_process');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { assertContainedPath, assertWithinRoot } = require('../utils/path_containment');

const VALIDATION_REGISTRY = {
  unit_tests: {
    command: 'npm',
    args: ['run', 'test'],
    timeout: 120000,
    riskLevel: 'LOW',
    parser: 'jest',
  },
  lint: {
    command: 'npm',
    args: ['run', 'lint'],
    timeout: 60000,
    riskLevel: 'LOW',
    parser: 'eslint',
  },
};

/**
 * PASSED             something was checked and nothing failed
 * FAILED             something was checked and failed
 * NO_TESTS_EXECUTED  the selection contained nothing to check
 * SKIPPED            there was something to check, but all of it is marked as skipped
 * TIMEOUT            the command was stopped after its time limit
 * ERROR              the command gave no usable result
 * UNSUPPORTED        the request cannot be served: unknown check, refused argument, no script
 * Only PASSED is evidence.
 */
const VALIDATION_STATUS = Object.freeze({
  PASSED: 'PASSED',
  FAILED: 'FAILED',
  NO_TESTS_EXECUTED: 'NO_TESTS_EXECUTED',
  SKIPPED: 'SKIPPED',
  TIMEOUT: 'TIMEOUT',
  ERROR: 'ERROR',
  UNSUPPORTED: 'UNSUPPORTED',
});
const { PASSED, FAILED, NO_TESTS_EXECUTED, SKIPPED, TIMEOUT, ERROR, UNSUPPORTED } =
  VALIDATION_STATUS;

const MAX_CUSTOM_ARGS = 100;
const MAX_CUSTOM_ARG_LENGTH = 1024;
// Letters, digits and a few separators. Quotes, shell characters, colons and control
// characters are left out because npm hands these values to the system shell.
const PLAIN_TEXT = /^[\p{L}\p{N}_.@+][\p{L}\p{N}_.@+=, /\\-]*$/u;

/**
 * Accepts only arguments that select what to check: paths inside the workspace and,
 * for tests, a name filter. Every other option is refused, because options such as
 * --fix, -u, --config or --cache-location write files or load other code.
 *
 * This limits the arguments, not the project's own commands: those run with normal
 * permissions and can still change files.
 *
 * @returns {string|null} why the arguments are refused, or null when they are allowed
 */
function findArgumentProblem(customArgs, parser, workspaceRoot) {
  if (!Array.isArray(customArgs)) return 'customArgs must be a list of text values';
  if (customArgs.length > MAX_CUSTOM_ARGS) return `Too many customArgs (limit ${MAX_CUSTOM_ARGS})`;
  for (let index = 0; index < customArgs.length; index += 1) {
    const arg = customArgs[index];
    if (typeof arg !== 'string') return 'customArgs must be a list of text values';
    const refused = `Argument ${JSON.stringify(arg.slice(0, 80))} is not allowed`;
    if (arg.length > MAX_CUSTOM_ARG_LENGTH) return `${refused}: too long`;
    if (parser === 'jest') {
      if (arg === '--runInBand' || arg === '-i') continue;
      const inlineFilter = /^--testNamePattern=([^]*)$/.exec(arg);
      if (inlineFilter || arg === '-t' || arg === '--testNamePattern') {
        const filter = inlineFilter ? inlineFilter[1] : customArgs[(index += 1)];
        if (
          typeof filter === 'string' &&
          filter.length <= MAX_CUSTOM_ARG_LENGTH &&
          PLAIN_TEXT.test(filter)
        ) {
          continue;
        }
        return `${refused}: the test name filter must be plain text`;
      }
    }
    if (!PLAIN_TEXT.test(arg)) {
      return `${refused}: only relative workspace paths${parser === 'jest' ? ' and -t <test name>' : ''} are accepted`;
    }
    try {
      // Follows links, so a linked folder cannot lead the command elsewhere.
      assertContainedPath(arg, workspaceRoot, { allowRoot: true });
    } catch (_) {
      return `${refused}: it leads outside the workspace`;
    }
  }
  return null;
}

const isTestNameFilter = arg =>
  typeof arg === 'string' && /^(?:-t|--testNamePattern)(?:=|$)/.test(arg);

/** @returns {boolean} true if package.json is readable and does not have the script */
function lacksScript(workspaceRoot, name) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(workspaceRoot, 'package.json'), 'utf8'));
    return !Object.hasOwn(Object(pkg.scripts), name);
  } catch {
    return false; // npm reports the problem itself
  }
}

/** The status of a command that wrote structured results, or should have. */
function structuredStatus(parsed, exitCode, output, customArgs) {
  if (!parsed.valid) {
    // Jest writes no result file when it finds no test files.
    return /^No tests found, exiting with code \d+/m.test(output) ? NO_TESTS_EXECUTED : ERROR;
  }
  if (parsed.testsFailed > 0) return FAILED;
  if (exitCode !== 0) return FAILED;
  if (!parsed.success) return ERROR;
  if (parsed.testsPassed > 0) return PASSED;
  // Jest counts tests that a name filter leaves out as skipped.
  return parsed.testsSkipped > 0 && !customArgs.some(isTestNameFilter)
    ? SKIPPED
    : NO_TESTS_EXECUTED;
}

class TestResultParser {
  static parse(output, parserType) {
    const result = {
      valid: false,
      testsPassed: null,
      testsFailed: null,
      testsSkipped: null,
      failedTestNames: [],
      suiteCount: null,
    };

    if (parserType === 'jest') {
      try {
        const data = JSON.parse(output);
        const keys = [
          'numPassedTests',
          'numFailedTests',
          'numPendingTests',
          'numTodoTests',
          'numTotalTests',
          'numTotalTestSuites',
        ];
        if (
          !data ||
          typeof data.success !== 'boolean' ||
          !keys.every(key => Number.isSafeInteger(data[key]) && data[key] >= 0) ||
          !Array.isArray(data.testResults) ||
          data.numPassedTests + data.numFailedTests + data.numPendingTests + data.numTodoTests !==
            data.numTotalTests
        )
          return result;
        return {
          valid: true,
          success: data.success,
          testsPassed: data.numPassedTests,
          testsFailed: data.numFailedTests,
          testsSkipped: data.numPendingTests + data.numTodoTests,
          suiteCount: data.numTotalTestSuites,
          failedTestNames: data.testResults.flatMap(suite =>
            (suite.assertionResults || [])
              .filter(test => test.status === 'failed')
              .map(test => test.fullName),
          ),
        };
      } catch (_) {
        return result;
      }
    }

    if (parserType === 'eslint') {
      try {
        const data = JSON.parse(output);
        if (
          !Array.isArray(data) ||
          !data.every(
            entry =>
              entry &&
              typeof entry.filePath === 'string' &&
              Number.isSafeInteger(entry.errorCount) &&
              entry.errorCount >= 0,
          )
        ) {
          return result;
        }
        const totalErrors = data.reduce((sum, entry) => sum + entry.errorCount, 0);
        const failedFiles = data.filter(entry => entry.errorCount > 0);
        const isIgnored = ({ errorCount, messages }) =>
          errorCount === 0 &&
          Array.isArray(messages) &&
          messages.some(({ ruleId, message }) => !ruleId && /^File ignored /.test(message));
        const ignored = data.filter(isIgnored).length;
        return {
          valid: true,
          success: totalErrors === 0,
          testsPassed: data.length - failedFiles.length - ignored,
          testsFailed: failedFiles.length,
          testsSkipped: ignored,
          suiteCount: data.length,
          failedTestNames: failedFiles.map(entry => entry.filePath),
        };
      } catch (_) {
        return result;
      }
    }

    return result;
  }
}

class ValidationRunner {
  constructor(options = {}) {
    this.workspaceRoot = options.workspaceRoot || process.cwd();
    // Security: Only allow specific benign environment variables
    this.allowedEnv = {
      PATH: process.env.PATH,
      ...(process.platform === 'win32'
        ? {
            SystemRoot: process.env.SystemRoot,
            PATHEXT: process.env.PATHEXT,
            ComSpec: process.env.ComSpec, // npm 10 and older cannot start scripts without it
          }
        : {}),
      NODE_ENV: 'test',
      CI: 'true',
    };
  }

  async run(validationId, requestedArgs) {
    const customArgs = requestedArgs ?? [];
    const config =
      typeof validationId === 'string' && Object.hasOwn(VALIDATION_REGISTRY, validationId)
        ? VALIDATION_REGISTRY[validationId]
        : null;
    if (!config) {
      return this._failClosed(
        `Unknown validation ID: ${validationId}`,
        undefined,
        undefined,
        UNSUPPORTED,
      );
    }

    const start = Date.now();
    let command = config.command;
    const problem = findArgumentProblem(
      customArgs,
      config.parser,
      path.resolve(this.workspaceRoot),
    );
    if (problem) return this._failClosed(problem, validationId, undefined, UNSUPPORTED);
    const script = config.command === 'npm' && config.args[0] === 'run' ? config.args[1] : null;
    if (script && lacksScript(path.resolve(this.workspaceRoot), script)) {
      return this._failClosed(
        `package.json has no "${script}" script`,
        validationId,
        undefined,
        UNSUPPORTED,
      );
    }
    let args = [
      ...config.args,
      ...(config.command === 'npm' && (config.parser === 'jest' || config.parser === 'eslint')
        ? ['--']
        : []),
      ...customArgs,
    ];
    if (process.platform === 'win32' && command === 'npm') {
      const candidates = [
        process.env.npm_execpath,
        path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      ];
      const npmCli = candidates.find(
        candidate => candidate && candidate.endsWith('.js') && fs.existsSync(candidate),
      );
      if (!npmCli)
        return this._failClosed('Unable to locate npm CLI for Node.js on Windows', validationId);
      command = process.execPath;
      args = [npmCli, ...args];
    }
    const commandFingerprint = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          command,
          args,
          environment: this.allowedEnv,
          structuredJest: config.parser === 'jest',
          structuredParser: config.parser || null,
        }),
      )
      .digest('hex');

    return new Promise(resolve => {
      let stdout = '';
      let stderr = '';
      const MAX_BUFFER = 1024 * 1024 * 5; // 5MB

      // Enforce Workspace Boundary
      const runDir = path.resolve(this.workspaceRoot);
      const systemRoot = path.resolve(process.cwd());
      try {
        assertWithinRoot(systemRoot, runDir);
      } catch (_) {
        return resolve(this._failClosed('Path traversal detected in workspace root.'));
      }

      let resultDir = null;
      let resultFile = null;
      if (config.parser === 'jest' || config.parser === 'eslint') {
        try {
          resultDir = fs.mkdtempSync(path.join(os.tmpdir(), `tribunal-${config.parser}-`));
          resultFile = path.join(resultDir, 'results.json');
          if (config.parser === 'jest') {
            args = [...args, '--json', `--outputFile=${resultFile}`];
          } else {
            args = [...args, '--format', 'json', '--output-file', resultFile];
          }
        } catch (error) {
          return resolve(
            this._failClosed(
              `Cannot prepare ${config.parser} structured output: ${error.message}`,
              validationId,
              commandFingerprint,
            ),
          );
        }
      }
      const cleanup = () => {
        if (resultDir) {
          try {
            fs.rmSync(resultDir, { recursive: true, force: true });
          } catch (_) {}
        }
      };

      // We explicitly avoid shell: true to prevent injection
      const proc = spawn(command, args, {
        cwd: runDir,
        env: this.allowedEnv,
        shell: false,
        detached: false,
      });

      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        this._terminateProcessTree(proc);
      }, config.timeout);

      proc.stdout.on('data', data => {
        if (stdout.length < MAX_BUFFER) stdout += data.toString();
      });

      proc.stderr.on('data', data => {
        if (stderr.length < MAX_BUFFER) stderr += data.toString();
      });

      proc.on('close', code => {
        clearTimeout(timer);
        const duration = Date.now() - start;

        let structuredOutput = '';
        if (resultFile) {
          try {
            if (fs.statSync(resultFile).size <= 32 * 1024 * 1024)
              structuredOutput = fs.readFileSync(resultFile, 'utf8');
          } catch (_) {}
        }
        if (!structuredOutput && config.parser === 'eslint') {
          structuredOutput = stdout;
        }
        const parsed = TestResultParser.parse(structuredOutput, config.parser);
        let status;
        if (timedOut) status = TIMEOUT;
        else if (code === null) status = ERROR;
        else if (config.parser === 'jest' || config.parser === 'eslint') {
          status = structuredStatus(parsed, code, `${stdout}\n${stderr}`, customArgs);
        } else status = code === 0 ? PASSED : FAILED;
        cleanup();

        resolve({
          validationId,
          status,
          exitCode: code,
          duration,
          stdout: stdout.substring(0, 10000), // Trim for payload size
          stderr: (
            stderr +
            ((config.parser === 'jest' || config.parser === 'eslint') && !parsed.valid
              ? `\n${config.parser} structured results unavailable or invalid.`
              : '')
          ).substring(0, 10000),
          testsPassed: parsed.testsPassed,
          testsFailed: parsed.testsFailed,
          testsSkipped: parsed.testsSkipped,
          suiteCount: parsed.suiteCount,
          failedTestNames: parsed.failedTestNames,
          startedAt: new Date(start).toISOString(),
          completedAt: new Date().toISOString(),
          commandFingerprint,
          repositoryFingerprint: 'UNKNOWN',
        });
      });

      proc.on('error', err => {
        clearTimeout(timer);
        cleanup();
        resolve(
          this._failClosed(`Process crash: ${err.message}`, validationId, commandFingerprint),
        );
      });
    });
  }

  _terminateProcessTree(proc) {
    if (!proc) return;
    const pid = proc.pid;
    if (process.platform === 'win32' && Number.isSafeInteger(pid) && pid > 0) {
      try {
        execFileSync('taskkill', ['/F', '/T', '/PID', String(pid)], {
          shell: false,
          stdio: 'ignore',
        });
        return;
      } catch (_) {}
    }
    try {
      proc.kill('SIGKILL');
    } catch (_) {}
  }

  /**
   * @param {string} reason
   * @param {string} [validationId]
   * @param {string} [fingerprint]
   * @param {string} [status]
   */
  _failClosed(reason, validationId = 'UNKNOWN', fingerprint = 'UNKNOWN', status = ERROR) {
    return {
      validationId,
      status,
      exitCode: -1,
      duration: 0,
      stdout: '',
      stderr: reason,
      testsPassed: null,
      testsFailed: null,
      testsSkipped: null,
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      commandFingerprint: fingerprint,
      repositoryFingerprint: 'UNKNOWN',
    };
  }
}

module.exports = { ValidationRunner, TestResultParser, VALIDATION_REGISTRY, VALIDATION_STATUS };
