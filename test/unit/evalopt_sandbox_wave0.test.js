'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { cmdEvalOpt } = require('../../src/commands/evalopt');
const { WorktreeSandbox } = require('../../src/evaluation/worktree_sandbox');

describe('Wave 0 WS-B: evalopt Fail-Closed WorktreeSandbox Isolation (DEF-035.1)', () => {
  let tmpRoot;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w0-evalopt-'));
    fs.mkdirSync(path.join(tmpRoot, '.agent'), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, '.tribunal'), { recursive: true });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (fs.existsSync(tmpRoot)) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test('DEF-035.1: fails closed when WorktreeSandbox.create() throws without --no-sandbox (never mutates host dir)', async () => {
    // Non-git tmpRoot causes WorktreeSandbox.create() to throw naturally
    const spyCreate = jest.spyOn(WorktreeSandbox.prototype, 'create').mockRejectedValue(
      new Error('Simulated git worktree creation failure'),
    );

    const sentinelPath = path.join(tmpRoot, 'src', 'utils', 'evalopt_target_sentinel.js');
    fs.mkdirSync(path.dirname(sentinelPath), { recursive: true });
    fs.writeFileSync(sentinelPath, 'ORIGINAL_HOST_FILE', 'utf8');

    await expect(
      cmdEvalOpt(
        {
          path: tmpRoot,
          target: 'SCENARIO_TIER1_MATH_FEATURE',
          'fuzz-depth': 1,
          bridge: false,
        },
        [],
        true,
      ),
    ).rejects.toThrow(/WorktreeSandbox|sandbox|Simulated git worktree creation failure/i);

    expect(spyCreate).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(sentinelPath, 'utf8')).toBe('ORIGINAL_HOST_FILE');
  });

  test('DEF-035.1 explicit opt-out: --no-sandbox permits direct mode intentionally', async () => {
    const spyCreate = jest.spyOn(WorktreeSandbox.prototype, 'create');
    const result = await cmdEvalOpt(
      {
        path: tmpRoot,
        target: 'SCENARIO_TIER1_MATH_FEATURE',
        'fuzz-depth': 1,
        'no-sandbox': true,
        bridge: false,
      },
      [],
      true,
    );
    expect(spyCreate).not.toHaveBeenCalled();
    expect(result).toBeDefined();
    expect(result.totalTested).toBeGreaterThanOrEqual(1);
  });
});
