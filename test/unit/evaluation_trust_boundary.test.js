'use strict';
const { EvaluationRunner } = require('../../src/evaluation/evaluation_runner');
const { WorktreeSandbox } = require('../../src/evaluation/worktree_sandbox');

it('refuses to evaluate candidates without an explicit trusted-code decision', async () => {
  const runner = new EvaluationRunner({ oracle: { generateManifest() {} } });
  const spy = jest.spyOn(WorktreeSandbox, 'withSandbox');
  try {
    await expect(runner.evaluateCandidate({ scenarioId: 'x' }, 'code')).rejects.toThrow(/trusted/i);
    expect(spy).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});

it('refuses direct command execution in an untrusted worktree', async () => {
  const sandbox = new WorktreeSandbox();
  sandbox.worktreePath = process.cwd();
  await expect(sandbox.runCommand(process.execPath, ['--version'])).rejects.toThrow(/trusted/i);
});

it('does not inherit unrelated secret environment variables in trusted mode', async () => {
  const sandbox = new WorktreeSandbox({ trustedCode: true });
  sandbox.worktreePath = process.cwd();
  process.env.TK_TEST_SECRET_MARKER = 'secret';
  try {
    const result = await sandbox.runCommand(process.execPath, [
      '-e',
      'console.log(process.env.TK_TEST_SECRET_MARKER || "absent")',
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe('absent');
  } finally {
    delete process.env.TK_TEST_SECRET_MARKER;
  }
});
