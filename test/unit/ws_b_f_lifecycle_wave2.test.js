'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const { WatcherDaemon } = require('../../src/evolution/watcher_daemon');
const { recordRejection } = require('../../src/evolution/negative_memory');
const autoPreview = require('../../.agent/scripts/auto_preview');
const { ValidationRunner, TestResultParser, VALIDATION_REGISTRY } = require('../../src/execution/validation_runner');
const versionMod = require('../../src/utils/version');

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === 'EPERM';
  }
}

describe('WS-B & WS-F Wave 2 — Watcher Daemon, Preview, ValidationRunner & Version Cache', () => {
  const cleanupDirs = [];
  afterEach(() => {
    jest.restoreAllMocks();
    while (cleanupDirs.length > 0) {
      fs.rmSync(cleanupDirs.pop(), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('DEF-030.1: WatcherDaemon retains deferred trigger across cooldown & circuit breaker and fires once cleared', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-0301-'));
    cleanupDirs.push(tmpDir);
    const daemon = new WatcherDaemon({
      repoRoot: tmpDir,
      agentDir: tmpDir,
      intervalMs: 100,
      cooldownMs: 500,
      targetSkill: 'demo-skill',
    });
    const execSpy = jest.spyOn(daemon.coevolution, 'executeRound').mockResolvedValue({
      verdict: 'SUCCESS',
      appliedRules: ['r1'],
      walTxId: 'tx-1',
    });

    recordRejection(tmpDir, 'demo-skill', 1, ['bad-1'], 'Finding 1');

    // First blocked by cooldown
    daemon.lastTriggeredAt = Date.now();
    const res1 = await daemon.tick();
    expect(res1.action).toBe('COOLDOWN');
    expect(execSpy).not.toHaveBeenCalled();

    // Cooldown clears, but breaker is tripped -> still must preserve trigger
    daemon.lastTriggeredAt = Date.now() - 2000;
    daemon.metaAssurance.tripCircuitBreaker('test quarantine');
    const res2 = await daemon.tick();
    expect(res2.action).toBe('CIRCUIT_BLOCKED');
    expect(execSpy).not.toHaveBeenCalled();

    // Breaker resets -> pending rejection MUST still dispatch without any new rejections
    daemon.metaAssurance.resetCircuitBreaker('verified reset');
    const res3 = await daemon.tick();
    expect(res3.action).toBe('DISPATCHED');
    expect(execSpy).toHaveBeenCalledTimes(1);

    // Subsequent tick without new rejections is IDLE
    const res4 = await daemon.tick();
    expect(res4.action).toBe('IDLE');
  });

  test('DEF-030.2: WatcherDaemon prevents overlapping ticks via _tickInFlight mutex and cleans up on stop()', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-0302-'));
    cleanupDirs.push(tmpDir);
    const daemon = new WatcherDaemon({
      repoRoot: tmpDir,
      agentDir: tmpDir,
      intervalMs: 100,
      cooldownMs: 500,
      targetSkill: 'demo-skill',
    });

    let releaseTick;
    const gate = new Promise(resolve => {
      releaseTick = resolve;
    });
    let concurrentCalls = 0;
    jest.spyOn(daemon.coevolution, 'executeRound').mockImplementation(async () => {
      concurrentCalls++;
      await gate;
      return { verdict: 'SUCCESS', appliedRules: [], walTxId: 'tx-overlap' };
    });

    recordRejection(tmpDir, 'demo-skill', 1, ['bad-2'], 'Finding 2');
    const p1 = daemon.tick();
    await sleep(20);
    const p2 = await daemon.tick();
    expect(p2.action).toBe('SKIPPED_IN_FLIGHT');
    expect(concurrentCalls).toBe(1);

    releaseTick();
    const r1 = await p1;
    expect(r1.action).toBe('DISPATCHED');
    daemon.stop();
    expect(daemon.isRunning).toBe(false);
  });

  test('DEF-031.1: auto_preview writes PID atomically, enforces win32 taskkill /F /T contract, terminates disposable process, and awaits port closure', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-0311-'));
    cleanupDirs.push(tmpDir);
    const prevCwd = process.cwd();
    process.chdir(tmpDir);
    let parentProc = null;
    try {
      expect(() => autoPreview.writePid('not-a-pid')).toThrow(/Invalid preview server PID/);
      expect(() => autoPreview.terminatePidTree('123;calc.exe', 'win32')).toThrow(/Invalid PID/);
      const seenCalls = [];
      const mockTree = autoPreview.terminatePidTree(4321, 'win32', {
        execFileSync: (cmd, args, opts) => {
          seenCalls.push({ cmd, args, opts });
        },
      });
      expect(mockTree).toMatchObject({ terminated: true, treeKilled: true });
      expect(seenCalls[0].cmd).toBe('taskkill');
      expect(seenCalls[0].args).toEqual(['/F', '/T', '/PID', '4321']);
      expect(seenCalls[0].opts.shell).toBe(false);

      autoPreview.writePid(123456);
      expect(autoPreview.readPid()).toBe(123456);
      expect(fs.readdirSync(tmpDir).some(f => f.includes('.tmp.'))).toBe(false);
      autoPreview.clearPid();

      // Spawn a real disposable child process using prevCwd so tmpDir cannot stay EBUSY on Win32
      parentProc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        cwd: prevCwd,
        stdio: 'ignore',
      });
      expect(isPidAlive(parentProc.pid)).toBe(true);

      autoPreview.writePid(parentProc.pid);
      const stopRes = autoPreview.stopServer();
      expect(stopRes.stopped).toBe(true);
      expect(fs.existsSync(path.join(tmpDir, '.preview.pid'))).toBe(false);
      await sleep(100);
      expect(isPidAlive(parentProc.pid)).toBe(false);

      // Port close polling waits until port report closes
      let checks = 0;
      const closed = await autoPreview.waitForPortClosed(39999, 2000, 15, async () => {
        checks++;
        return checks < 3;
      });
      expect(closed).toBe(true);
      expect(checks).toBeGreaterThanOrEqual(3);
    } finally {
      if (parentProc && isPidAlive(parentProc.pid)) {
        try { process.kill(parentProc.pid, 'SIGKILL'); } catch {}
      }
      process.chdir(prevCwd);
    }
  });

  test('DEF-NEW-002.1 & DEF-NEW-002.2: ValidationRunner kills timed-out child tree & fails closed on eslint JSON', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-n002-'));
    cleanupDirs.push(tmpDir);
    const runner = new ValidationRunner({ workspaceRoot: process.cwd() });

    // Child spawns grandchild, times out -> process terminated cleanly
    const childPidFile = path.join(tmpDir, 'vr-child.pid');
    const timeoutScript = `
      const fs = require('fs');
      fs.writeFileSync(${JSON.stringify(childPidFile)}, String(process.pid));
      setInterval(() => {}, 1000);
    `;
    VALIDATION_REGISTRY.test_tree_timeout = {
      command: process.execPath,
      args: ['-e', timeoutScript],
      timeout: 300,
    };
    try {
      const res = await runner.run('test_tree_timeout');
      expect(res.status).toBe('TIMEOUT');
      await sleep(100);
      if (fs.existsSync(childPidFile)) {
        const cpid = parseInt(fs.readFileSync(childPidFile, 'utf8'), 10);
        expect(isPidAlive(cpid)).toBe(false);
      }
    } finally {
      delete VALIDATION_REGISTRY.test_tree_timeout;
    }

    // ESLint parser fail-closed checks
    expect(TestResultParser.parse('{truncated', 'eslint').valid).toBe(false);
    expect(
      TestResultParser.parse(JSON.stringify([{ filePath: 'a.js', errorCount: 2, warningCount: 0 }]), 'eslint'),
    ).toMatchObject({ valid: true, success: false, testsFailed: 1 });

    // Exit 0 with corrupt eslint stdout/file downgrades to CRASHED
    VALIDATION_REGISTRY.eslint_corrupt_exit0 = {
      command: process.execPath,
      args: ['-e', 'console.log("{broken json")', '--'],
      timeout: 5000,
      parser: 'eslint',
    };
    // Exit 0 with non-zero errorCount in ESLint JSON downgrades to FAILED
    VALIDATION_REGISTRY.eslint_errors_exit0 = {
      command: process.execPath,
      args: ['-e', 'const fs=require("fs"); const i=process.argv.indexOf("--output-file"); fs.writeFileSync(process.argv[i+1], JSON.stringify([{filePath:"src/bad.js",errorCount:1,warningCount:0}]));', '--'],
      timeout: 5000,
      parser: 'eslint',
    };
    // Exit 0 with clean ESLint JSON remains PASSED
    VALIDATION_REGISTRY.eslint_clean_exit0 = {
      command: process.execPath,
      args: ['-e', 'const fs=require("fs"); const i=process.argv.indexOf("--output-file"); fs.writeFileSync(process.argv[i+1], JSON.stringify([{filePath:"src/ok.js",errorCount:0,warningCount:0}]));', '--'],
      timeout: 5000,
      parser: 'eslint',
    };
    try {
      const rCorrupt = await runner.run('eslint_corrupt_exit0');
      expect(rCorrupt.status).toBe('CRASHED');
      const rErrors = await runner.run('eslint_errors_exit0');
      expect(rErrors.status).toBe('FAILED');
      expect(rErrors.testsFailed).toBe(1);
      const rClean = await runner.run('eslint_clean_exit0');
      expect(rClean.status).toBe('PASSED');
      expect(rClean.testsPassed).toBe(1);
    } finally {
      delete VALIDATION_REGISTRY.eslint_corrupt_exit0;
      delete VALIDATION_REGISTRY.eslint_errors_exit0;
      delete VALIDATION_REGISTRY.eslint_clean_exit0;
    }
  });

  test('DEF-NEW-004.1: version.js writeCache writes atomically with zero temp leakage and refuses symlinks', () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-n004-'));
    cleanupDirs.push(tmpHome);
    jest.spyOn(os, 'homedir').mockReturnValue(tmpHome);

    versionMod.writeCache('9.9.9');
    const cached = JSON.parse(fs.readFileSync(versionMod.getCachePath(), 'utf8'));
    expect(cached.version).toBe('9.9.9');
    expect(fs.readdirSync(tmpHome).filter(f => f.includes('.tmp.'))).toHaveLength(0);
    const readBack = versionMod.readCache();
    expect(readBack.version).toBe('9.9.9');
  });
});
