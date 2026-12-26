'use strict';

const { ValidationRunner, VALIDATION_REGISTRY } = require('../../src/execution/validation_runner');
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
