'use strict';

const { spawn, execFileSync } = require('child_process');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const os = require('os');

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
        return {
          valid: true,
          success: totalErrors === 0,
          testsPassed: data.length - failedFiles.length,
          testsFailed: failedFiles.length,
          testsSkipped: 0,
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
        ? { SystemRoot: process.env.SystemRoot, PATHEXT: process.env.PATHEXT }
        : {}),
      NODE_ENV: 'test',
      CI: 'true',
    };
  }

  async run(validationId, customArgs = []) {
    const config = VALIDATION_REGISTRY[validationId];
    if (!config) {
      return this._failClosed(`Unknown validation ID: ${validationId}`);
    }

    const start = Date.now();
    let command = config.command;
    if (
      config.parser === 'jest' &&
      customArgs.some(arg => /^--(?:json|outputFile)(?:=|$)/i.test(arg))
    )
      return this._failClosed('Jest result options are reserved', validationId);
    if (
      config.parser === 'eslint' &&
      customArgs.some(arg => /^(?:--format|--output-file|-f|-o)(?:=|$)/i.test(arg))
    )
      return this._failClosed('ESLint output format options are reserved', validationId);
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
        require('../utils/path_containment').assertWithinRoot(systemRoot, runDir);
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

        let status = 'PASSED';
        if (timedOut) status = 'TIMEOUT';
        else if (code !== 0) status = 'FAILED';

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
        if (
          (config.parser === 'jest' || config.parser === 'eslint') &&
          status === 'PASSED' &&
          (!parsed.valid || !parsed.success || parsed.testsFailed !== 0)
        ) {
          status = !parsed.valid
            ? 'CRASHED'
            : config.parser === 'eslint' && parsed.testsFailed > 0
              ? 'FAILED'
              : 'CRASHED';
        }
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

  _failClosed(reason, validationId = 'UNKNOWN', fingerprint = 'UNKNOWN') {
    return {
      validationId,
      status: 'CRASHED',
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

module.exports = { ValidationRunner, TestResultParser, VALIDATION_REGISTRY };
