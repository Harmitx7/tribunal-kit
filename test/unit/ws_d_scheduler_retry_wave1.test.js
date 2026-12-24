'use strict';

const { KernelScheduler } = require('../../src/execution/kernel_scheduler');
const { RetryAndTimeoutEngine } = require('../../src/runtime_reliability/retry_and_timeout_engine');

describe('WS-D — KernelScheduler Reservation, Pure Comparator & Listener/Timer Cleanup', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  describe('DEF-010.1 — KernelScheduler proactive estimatedTokens reservation & release', () => {
    test('rejects concurrent oversubscription of maxTotalTokens using reservedTokens and releases reservation after settlement/error', async () => {
      const scheduler = new KernelScheduler({
        maxTotalTokens: 100,
        maxConcurrentTasks: 4,
      });

      let releaseT1;
      const t1Barrier = new Promise(r => {
        releaseT1 = r;
      });

      const p1 = scheduler.schedule(
        async () => {
          await t1Barrier;
          return { totalTokens: 60 };
        },
        { taskId: 't1', estimatedTokens: 70 },
      );

      expect(scheduler.getMetrics().reservedTokens).toBe(70);

      // Concurrent task requesting 50 estimatedTokens would exceed 100 (70 reserved + 50 > 100)
      await expect(
        scheduler.schedule(async () => ({ totalTokens: 50 }), {
          taskId: 't2-oversubscribe',
          estimatedTokens: 50,
        }),
      ).rejects.toThrow(/TOKEN_BUDGET_EXCEEDED/);

      // Task requesting 20 estimatedTokens fits inside remaining budget (70 + 20 <= 100)
      const p3 = scheduler.schedule(async () => ({ totalTokens: 15 }), {
        taskId: 't3-fits',
        estimatedTokens: 20,
      });

      releaseT1();
      await Promise.all([p1, p3]);

      const metrics = scheduler.getMetrics();
      expect(metrics.reservedTokens).toBe(0);
      expect(metrics.totalTokensConsumed).toBe(75); // actual consumed (60 + 15), not double-counted

      // Reservation also releases cleanly if task throws
      await expect(
        scheduler.schedule(
          async () => {
            throw new Error('boom task');
          },
          { taskId: 't4-fail', estimatedTokens: 25 },
        ),
      ).rejects.toThrow('boom task');
      expect(scheduler.getMetrics().reservedTokens).toBe(0);

      // Post-settlement new task with estimatedTokens 20 still fits under 100 (75 + 20 <= 100)
      const p5 = await scheduler.schedule(async () => ({ totalTokens: 20 }), {
        taskId: 't5-after-release',
        estimatedTokens: 20,
      });
      expect(p5.totalTokens).toBe(20);
      expect(scheduler.getMetrics().totalTokensConsumed).toBe(95);
    });
  });

  describe('DEF-010.2 — Pure priority comparator with O(N) single-pass aging boost accounting', () => {
    test('getEffectivePriorityWeight has zero side effects even across repeated comparator probes', () => {
      const scheduler = new KernelScheduler({
        maxConcurrentTasks: 1,
        agingBypassThreshold: 2,
        agingIntervalMs: 10000,
      });

      const task = {
        taskId: 'low-pure',
        priority: 'LOW',
        bypassCount: 5,
        enqueuedAt: Date.now(),
        lastBoostAt: Date.now(),
      };

      const w1 = scheduler.getEffectivePriorityWeight(task);
      const w2 = scheduler.getEffectivePriorityWeight(task);
      const w3 = scheduler.getEffectivePriorityWeight(task);

      expect(w1).toBe(w2);
      expect(w2).toBe(w3);
      expect(scheduler.totalAgingBoosts).toBe(0);
    });
  });

  describe('DEF-010.3 — KernelScheduler AbortSignal listener & timer cleanup', () => {
    test('detaches execute-time AbortSignal listener cleanly upon normal completion and timeout', async () => {
      const scheduler = new KernelScheduler({ maxConcurrentTasks: 2 });
      const ac = new AbortController();
      const removeSpy = jest.spyOn(ac.signal, 'removeEventListener');

      await scheduler.schedule(async () => 'ok', { taskId: 'abort-clean-1', signal: ac.signal });
      expect(removeSpy).toHaveBeenCalled();

      // Pre-check zero leaks via EventTarget listener count proxy: add/remove spy counts balance
      const ac2 = new AbortController();
      const addSpy2 = jest.spyOn(ac2.signal, 'addEventListener');
      const removeSpy2 = jest.spyOn(ac2.signal, 'removeEventListener');

      await expect(
        scheduler.schedule(() => new Promise(r => setTimeout(r, 200)), {
          taskId: 'abort-clean-timeout',
          timeoutMs: 20,
          signal: ac2.signal,
        }),
      ).rejects.toThrow('TASK_TIMEOUT');

      expect(addSpy2.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(removeSpy2.mock.calls.length).toBeGreaterThanOrEqual(addSpy2.mock.calls.length);
    });
  });

  describe('DEF-012.1 & DEF-012.2 — RetryAndTimeoutEngine in-flight idempotency coalescing & handle cleanup', () => {
    test('DEF-012.1: coalesces concurrent calls sharing the same idempotencyKey into one execution and cleans up in finally', async () => {
      const engine = new RetryAndTimeoutEngine({ policy: { maxAttempts: 2, initialDelayMs: 5 } });
      let invocations = 0;
      let releaseRun;
      const barrier = new Promise(r => {
        releaseRun = r;
      });

      const op = async () => {
        invocations++;
        await barrier;
        return { payload: 'shared-result' };
      };

      const p1 = engine.execute(op, { idempotencyKey: 'idem-concurrent-1' });
      const p2 = engine.execute(op, { idempotencyKey: 'idem-concurrent-1' });
      const p3 = engine.execute(op, { idempotencyKey: 'idem-concurrent-1' });

      expect(invocations).toBe(1);
      releaseRun();

      const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
      expect(invocations).toBe(1);
      expect(r1.result).toEqual({ payload: 'shared-result' });
      expect(r2.result).toEqual({ payload: 'shared-result' });
      expect(r3.result).toEqual({ payload: 'shared-result' });
      expect(engine.inFlightIdempotencyMap.size).toBe(0);

      // Failed execution clears in-flight entry in finally so retry on next call can proceed
      let failCalls = 0;
      const failOnce = async () => {
        failCalls++;
        if (failCalls === 1) {
          const authErr = new Error('fatal 401');
          authErr.status = 401;
          throw authErr;
        }
        return 'ok-after-fail';
      };

      const f1 = engine.execute(failOnce, { idempotencyKey: 'idem-fail-cleanup' });
      const f2 = engine.execute(failOnce, { idempotencyKey: 'idem-fail-cleanup' });
      await expect(Promise.allSettled([f1, f2])).resolves.toEqual([
        expect.objectContaining({ status: 'rejected' }),
        expect.objectContaining({ status: 'rejected' }),
      ]);
      expect(failCalls).toBe(1);
      expect(engine.inFlightIdempotencyMap.size).toBe(0);

      const recovered = await engine.execute(failOnce, { idempotencyKey: 'idem-fail-cleanup' });
      expect(recovered.result).toBe('ok-after-fail');
      expect(failCalls).toBe(2);
    });

    test('DEF-012.2: clears attempt timeout timer and AbortSignal listener cleanly inside finally', async () => {
      const engine = new RetryAndTimeoutEngine({
        policy: { maxAttempts: 1, retryDeadlineMs: 30000, jitter: false },
      });
      const ac = new AbortController();
      const addSpy = jest.spyOn(ac.signal, 'addEventListener');
      const removeSpy = jest.spyOn(ac.signal, 'removeEventListener');

      jest.useFakeTimers();
      const resPromise = engine.execute(async () => 'fast-ok', {
        taskTimeoutMs: 30000,
        signal: ac.signal,
      });
      const res = await resPromise;
      expect(res.result).toBe('fast-ok');
      expect(jest.getTimerCount()).toBe(0);
      expect(removeSpy).toHaveBeenCalledTimes(addSpy.mock.calls.length);
    });
  });
});
