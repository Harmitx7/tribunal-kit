'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { EvaluationRunner } = require('../../src/evaluation/evaluation_runner');
const { WorktreeSandbox } = require('../../src/evaluation/worktree_sandbox');

it('rejects an outside worktree base before creating it', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tribunal-root-'));
  const outside = `${root}-outside`;
  try {
    const sandbox = new WorktreeSandbox({ repoRoot: root, sandboxBase: outside });
    await expect(sandbox.create()).rejects.toThrow();
    expect(fs.existsSync(outside)).toBe(false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('quarantines protected files changed by the verification command', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tribunal-integrity-'));
  const oracle = {
    generateManifest: jest.fn(),
    _matchesPattern: jest.fn().mockReturnValue(false),
    verifyIntegrity: jest
      .fn()
      .mockReturnValueOnce({ valid: true })
      .mockReturnValueOnce({ valid: true })
      .mockReturnValueOnce({ valid: false, violations: [{ file: 'test/protected.js' }] }),
  };
  const spy = jest
    .spyOn(WorktreeSandbox, 'withSandbox')
    .mockImplementation(async (_options, callback) =>
      callback({
        worktreePath: root,
        runCommand: async () => ({ exitCode: 0, timedOut: false, durationMs: 1 }),
      }),
    );
  try {
    const runner = new EvaluationRunner({ repoRoot: root, oracle, trustedCode: true });
    const result = await runner.evaluateCandidate(
      { scenarioId: 'test', targetFile: 'candidate.js', verificationCommand: { cmd: 'node' } },
      'code',
    );
    expect(result.verdict).toBe('QUARANTINED');
    expect(result.violations[0].file).toBe('test/protected.js');
  } finally {
    spy.mockRestore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
