'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  CheckpointRecoveryEngine,
  computeCheckpointHash,
} = require('../../src/runtime_reliability/checkpoint_recovery_engine');
const { ExecutionStateStore, STATE_STATUS } = require('../../.agent/scripts/engineering_memory');

describe('WS-E — Checkpoint Integrity, Atomic Save & ExecutionStateStore Terminal Discipline', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-wse-')));
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {}
  });

  describe('DEF-011.1 & DEF-011.2 — CheckpointRecoveryEngine partialResults hash & collision-free saveCheckpoint', () => {
    test('DEF-011.1: computeCheckpointHash includes partialResults canonically and detects tampering', () => {
      const engine = new CheckpointRecoveryEngine({ storageDir: tmpDir });
      const ckptA = engine.createCheckpoint({
        executionId: 'exec-partial-1',
        completedTasks: ['t1'],
        pendingTasks: ['t2'],
        partialResults: { alpha: 1, nested: { b: 2, a: 1 } },
      });

      // Deterministic key order across equivalent objects
      const hashPermuted = computeCheckpointHash({
        ...ckptA,
        partialResults: { nested: { a: 1, b: 2 }, alpha: 1 },
      });
      expect(hashPermuted).toBe(ckptA.integrityHash);

      // Tampering partialResults MUST invalidate integrityHash
      const tampered = {
        ...ckptA,
        partialResults: { alpha: 999, nested: { b: 2, a: 1 } },
      };
      const verification = engine.verifyCheckpoint(tampered);
      expect(verification.isValid).toBe(false);
      expect(verification.findings[0].category).toBe('CORRUPT_CHECKPOINT');
    });

    test('DEF-011.2: saveCheckpoint handles same-millisecond concurrent saves cleanly without temp file collision or leaks', async () => {
      const engine = new CheckpointRecoveryEngine({ storageDir: tmpDir });
      const ckpt = engine.createCheckpoint({
        executionId: 'exec-concurrent-save',
        completedTasks: ['t1'],
        pendingTasks: ['t2'],
      });

      const writes = Array.from({ length: 12 }, () =>
        Promise.resolve().then(() => engine.saveCheckpoint(ckpt)),
      );
      const savedPaths = await Promise.all(writes);
      expect(savedPaths.every(p => fs.existsSync(p))).toBe(true);

      const files = fs.readdirSync(tmpDir);
      const tempLeftovers = files.filter(f => f.includes('.tmp'));
      expect(tempLeftovers).toEqual([]);

      const loaded = engine.loadCheckpoint(savedPaths[0]);
      expect(engine.verifyCheckpoint(loaded).isValid).toBe(true);
    });
  });

  describe('DEF-017.1 & DEF-017.2 — ExecutionStateStore terminal immutability & strict pause-only resume', () => {
    test('DEF-017.1: checkpoint rejects overwriting COMPLETED, FAILED, or ROLLED_BACK tasks', () => {
      const storePath = path.join(tmpDir, 'exec_states.json');
      const store = new ExecutionStateStore(storePath);

      store.checkpoint('task-done', 'step-1', { ok: 1 });
      store.complete('task-done', { done: true });
      expect(() => store.checkpoint('task-done', 'step-2', { hacked: true })).toThrow(
        /terminal state/i,
      );
      expect(store.states.get('task-done').status).toBe(STATE_STATUS.COMPLETED);

      store.checkpoint('task-fail', 'step-1', { ok: 1 });
      store.fail('task-fail', 'fatal validation error');
      expect(store.states.get('task-fail').status).toBe(STATE_STATUS.FAILED);
      expect(() => store.checkpoint('task-fail', 'step-2', { hacked: true })).toThrow(
        /terminal state/i,
      );

      store.checkpoint('task-rb', 'step-1', { ok: 1 });
      store.rollback('task-rb', 'manual rollback');
      expect(store.states.get('task-rb').status).toBe(STATE_STATUS.ROLLED_BACK);
      expect(() => store.checkpoint('task-rb', 'step-2', { hacked: true })).toThrow(
        /terminal state/i,
      );
    });

    test('DEF-017.2: fail() transitions to FAILED and resume() requires PAUSED status while preserving completed error message', () => {
      const storePath = path.join(tmpDir, 'exec_resume.json');
      const store = new ExecutionStateStore(storePath);

      // Completed preserves /already completed/ wording (state_recovery.test.js compat)
      store.checkpoint('t-comp', 's1', {});
      store.complete('t-comp', {});
      expect(() => store.resume('t-comp')).toThrow(/already completed/i);

      // Failed and rolled back cannot be resumed
      store.checkpoint('t-fail', 's1', {});
      store.fail('t-fail', 'irrecoverable error');
      expect(() => store.resume('t-fail')).toThrow(/PAUSED/i);

      store.checkpoint('t-rb', 's1', {});
      store.rollback('t-rb', 'aborted');
      expect(() => store.resume('t-rb')).toThrow(/PAUSED/i);

      // Non-paused active checkpoint (IN_PROGRESS / RUNNING) also requires PAUSED before resume
      store.checkpoint('t-active', 's1', {});
      expect(() => store.resume('t-active')).toThrow(/PAUSED/i);

      // Only explicit pause -> resume transitions cleanly
      store.pause('t-active', 'waiting user confirmation');
      expect(store.states.get('t-active').status).toBe(STATE_STATUS.PAUSED);
      const resumed = store.resume('t-active');
      expect(resumed.status).toBe(STATE_STATUS.RUNNING);
    });
  });
});
