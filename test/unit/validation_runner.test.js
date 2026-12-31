'use strict';

const {
  TestResultParser,
  ValidationRunner,
  VALIDATION_REGISTRY,
} = require('../../src/execution/validation_runner');
const fs = require('fs');
const path = require('path');

describe('ValidationRunner', () => {
  let runner;

  beforeEach(() => {
    runner = new ValidationRunner({ workspaceRoot: process.cwd() });
  });

  it('fails closed when validationId is unknown (allowlist enforcement)', async () => {
    const result = await runner.run('arbitrary_malicious_command');
    expect(result.status).toBe('UNSUPPORTED');
    expect(result.stderr).toContain('Unknown validation ID');
  });

  it('executes a known validation safely', async () => {
    // We add a safe mock to the registry for testing
    VALIDATION_REGISTRY.test_echo = {
      command: 'node',
      args: ['-e', 'console.log("Tests: 5 passed")'],
      timeout: 5000,
    };

    const result = await runner.run('test_echo');
    expect(result.status).toBe('PASSED');
    expect(result.testsPassed).toBeNull();
  });

  it('fails closed on workspace traversal attempts (sandbox constraint)', async () => {
    runner = new ValidationRunner({
      workspaceRoot: path.resolve(process.cwd(), '../fake-outside-dir'),
    });

    const result = await runner.run('test_echo');
    expect(result.status).toBe('ERROR');
    expect(result.stderr).toContain('Path traversal detected');
  });

  // npm 12 finds the shell without ComSpec, so real npm runs only expose this with npm 10.
  it('passes npm the Windows shell location and nothing beyond the allowlist', () => {
    const windowsOnly = process.platform === 'win32' ? ['ComSpec', 'PATHEXT', 'SystemRoot'] : [];
    expect(Object.keys(runner.allowedEnv).sort()).toEqual(
      ['CI', 'NODE_ENV', 'PATH', ...windowsOnly].sort(),
    );
    if (process.platform === 'win32') {
      expect(runner.allowedEnv.ComSpec).toBe(process.env.ComSpec);
    }
  });

  it('rejects sibling directories sharing the workspace prefix', async () => {
    const sibling = new ValidationRunner({ workspaceRoot: `${process.cwd()}-other` });
    const result = await sibling.run('test_echo');
    expect(result.status).toBe('ERROR');
    expect(result.stderr).toContain('Path traversal');
  });

  it('binds custom arguments into the command fingerprint', async () => {
    const first = await runner.run('test_echo', ['first']);
    const second = await runner.run('test_echo', ['second']);
    expect(first.commandFingerprint).not.toBe(second.commandFingerprint);
    expect(first.repositoryFingerprint).toBe('UNKNOWN');
  });

  it('launches the real npm executable without a shell', async () => {
    VALIDATION_REGISTRY.npm_version = { command: 'npm', args: ['--version'], timeout: 10000 };
    try {
      const result = await runner.run('npm_version');
      expect(result.status).toBe('PASSED');
      expect(result.stdout).toMatch(/\d+\.\d+\.\d+/);
    } finally {
      delete VALIDATION_REGISTRY.npm_version;
    }
  });

  it('fails closed when the command cannot be started', async () => {
    VALIDATION_REGISTRY.missing_command = {
      command: 'tribunal-kit-no-such-command',
      args: [],
      timeout: 5000,
    };
    try {
      const result = await runner.run('missing_command');
      expect(result.status).toBe('ERROR');
      expect(result.stderr).toContain('Process crash');
    } finally {
      delete VALIDATION_REGISTRY.missing_command;
    }
  });

  it('fails closed when it cannot prepare a place for structured results', async () => {
    VALIDATION_REGISTRY.no_result_dir = {
      command: 'node',
      args: ['-e', ''],
      timeout: 5000,
      parser: 'jest',
    };
    const mkdtemp = jest.spyOn(fs, 'mkdtempSync').mockImplementation(() => {
      throw new Error('disk full');
    });
    try {
      const result = await runner.run('no_result_dir');
      expect(result.status).toBe('ERROR');
      expect(result.stderr).toContain('Cannot prepare jest structured output: disk full');
    } finally {
      mkdtemp.mockRestore();
      delete VALIDATION_REGISTRY.no_result_dir;
    }
  });

  it.each([
    '{broken',
    '{}',
    '[null]',
    '[{"filePath":"a.js"}]',
    '[{"filePath":"a.js","errorCount":-1}]',
  ])('does not accept malformed ESLint results: %s', output => {
    expect(TestResultParser.parse(output, 'eslint').valid).toBe(false);
  });

  it('handles timeouts correctly (resource constraint)', async () => {
    VALIDATION_REGISTRY.test_timeout = {
      command: 'node',
      args: ['-e', 'setTimeout(() => {}, 10000)'],
      timeout: 100, // Very short timeout
    };

    const result = await runner.run('test_timeout');
    expect(result.status).toBe('TIMEOUT');
  });
});
