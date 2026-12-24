'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

describe('WS-E Wave 2 — Laya Lifecycle, Install Lock & Async Decision Plan', () => {
  const cleanupDirs = [];
  const origEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...origEnv };
    jest.resetModules();
    jest.restoreAllMocks();
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop();
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  });

  test('DEF-027.1: TK_MOCK_LAYA_DOWNLOAD installs complete health artifacts and detects deleted laya.onnx.data as CORRUPT', async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-0271-'));
    cleanupDirs.push(tmpHome);
    process.env.HOME = tmpHome;
    process.env.USERPROFILE = tmpHome;
    process.env.TRIBUNAL_LAYA_DIR = path.join(tmpHome, '.tribunal-kit', 'laya');
    process.env.TK_MOCK_LAYA_DOWNLOAD = '1';
    jest.resetModules();

    const { cmdSystem1, checkHealth } = require('../../src/commands/system1');
    const { getLayaDir } = require('../../src/system1/provider');

    await cmdSystem1([], ['node', 'cli.js', 'enable'], true);
    const layaDir = getLayaDir();

    expect(fs.existsSync(path.join(layaDir, 'models', 'laya.onnx'))).toBe(true);
    expect(fs.existsSync(path.join(layaDir, 'models', 'laya.onnx.data'))).toBe(true);
    expect(fs.existsSync(path.join(layaDir, 'models', 'tokenizer', 'tokenizer.json'))).toBe(true);
    expect(fs.existsSync(path.join(layaDir, 'models', 'tokenizer', 'tokenizer_config.json'))).toBe(true);
    expect(await checkHealth()).toBe(true);

    const logs = [];
    jest.spyOn(console, 'log').mockImplementation((...a) => logs.push(a.join(' ')));
    await cmdSystem1([], ['node', 'cli.js', 'status'], false);
    const statusOut = logs.join('\n');
    expect(statusOut).toMatch(/MOCKED/);
    expect(statusOut).not.toMatch(/Integrity:\s+VERIFIED/);

    // Deleting laya.onnx.data accurately transitions health to unhealthy/CORRUPT
    fs.unlinkSync(path.join(layaDir, 'models', 'laya.onnx.data'));
    expect(await checkHealth()).toBe(false);
    logs.length = 0;
    await cmdSystem1([], ['node', 'cli.js', 'status'], false);
    expect(logs.join('\n')).toMatch(/CORRUPT/);
  });

  test('DEF-027.2: acquireInstallLock uses atomic wx PID lock, recovers dead PIDs, blocks live concurrent installs, and guards nonce release', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-0272-'));
    cleanupDirs.push(ws);
    jest.resetModules();
    const { acquireInstallLock, releaseInstallLock } = require('../../src/commands/system1');

    // Recover stale dead-PID lockfile atomically
    const lockPath = path.join(ws, '.install.lock');
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999, nonce: 'dead', acquiredAt: 1 }), 'utf8');
    const handle = await acquireInstallLock(ws, { maxAttempts: 3, retryDelayMs: 5 });
    expect(handle.pid).toBe(process.pid);
    expect(fs.lstatSync(lockPath).isFile()).toBe(true);

    // Wrong nonce cannot release held lock
    releaseInstallLock({ lockPath, nonce: 'wrong-nonce' });
    expect(fs.existsSync(lockPath)).toBe(true);

    // Live concurrent installer is rejected rather than stealing lock
    await expect(
      acquireInstallLock(ws, { maxAttempts: 2, retryDelayMs: 5 }),
    ).rejects.toThrow(/already|in progress/i);

    releaseInstallLock(handle);
    expect(fs.existsSync(lockPath)).toBe(false);

    // Concurrent race against free lock yields exactly one winner
    const [r1, r2] = await Promise.allSettled([
      acquireInstallLock(ws, { maxAttempts: 2, retryDelayMs: 5 }),
      acquireInstallLock(ws, { maxAttempts: 2, retryDelayMs: 5 }),
    ]);
    const wins = [r1, r2].filter(r => r.status === 'fulfilled');
    const losses = [r1, r2].filter(r => r.status === 'rejected');
    expect(wins).toHaveLength(1);
    expect(losses).toHaveLength(1);
    releaseInstallLock(wins[0].value);
  });

  test('DEF-027.3: buildDecisionPlanAsync invokes Laya classifier asynchronously, enforces monotonic Tier-3 safety ceiling, and falls back gracefully', async () => {
    const {
      buildDecisionPlanAsync,
      classifyLayaTierAsync,
      validateDecisionPlan,
    } = require('../../src/system1');

    const classifySpy = jest.fn(async () => 2);
    const healthyProvider = {
      isAvailable: () => true,
      classifyImpact: classifySpy,
    };

    const tierRes = await classifyLayaTierAsync({
      files: ['src/feature.js'],
      task: 'Implement multi-file widget update',
      provider: healthyProvider,
    });
    expect(tierRes.layaTier).toBe(2);
    expect(tierRes.fallbackReason).toBeNull();
    expect(classifySpy).toHaveBeenCalledTimes(1);

    const plan = await buildDecisionPlanAsync({
      files: ['src/feature.js'],
      task: 'Implement multi-file widget update',
      provider: healthyProvider,
    });
    expect(plan.tier).toBe(2);
    expect(plan.decision_source.laya_available).toBe(true);
    expect(plan.decision_source.laya_tier).toBe(2);
    expect(validateDecisionPlan(plan).valid).toBe(true);

    // Adversarial Laya returning Tier 0 on auth/JWT code must be overridden monotonically to Tier 3
    const lowBallProvider = {
      isAvailable: () => true,
      classifyImpact: jest.fn(async () => 0),
    };
    const authPlan = await buildDecisionPlanAsync({
      files: ['src/auth/jwt.js'],
      task: 'Modify JWT authentication signing check',
      diff: '+ function signJwt(token) { return token; }',
      provider: lowBallProvider,
    });
    expect(authPlan.tier).toBe(3);
    expect(authPlan.human_gate.required).toBe(true);
    expect(validateDecisionPlan(authPlan).valid).toBe(true);

    // Failing provider degrades cleanly without throwing
    const brokenProvider = {
      isAvailable: () => true,
      classifyImpact: async () => {
        throw new Error('CORRUPT_ONNX_SESSION');
      },
    };
    const fallbackPlan = await buildDecisionPlanAsync({
      files: ['src/index.js'],
      task: 'Minor helper refactor',
      provider: brokenProvider,
    });
    expect(fallbackPlan.source).toBe('deterministic_fallback');
    expect(fallbackPlan.decision_source.fallback_used).toBe(true);
    expect(fallbackPlan.decision_source.fallback_reason).toContain('CORRUPT_ONNX_SESSION');
    expect(validateDecisionPlan(fallbackPlan).valid).toBe(true);
  });
});
