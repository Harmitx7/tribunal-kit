'use strict';

const {
  StateMachineEngine,
  IllegalStateTransitionError,
  LEGAL_TRANSITIONS,
} = require('../../src/runtime_reliability/state_machine_engine');
const {
  ActivityTracker,
  OperationRegistry,
  OperationRecord,
  LIFECYCLE_STATES,
  IllegalStateTransitionError: ActivityIllegalTransitionError,
} = require('../../src/activity');
const {
  SkillExecutionCoordinator,
  SKILL_STATES,
  TERMINAL_STATES,
  LEGAL_TRANSITIONS: SKILL_LEGAL_TRANSITIONS,
} = require('../../src/execution/skill_execution_coordinator');

const makeRecord = (overrides = {}) => {
  const now = new Date().toISOString();
  return {
    id: 'task-w1-1',
    agentId: 'agent-w1',
    taskType: 'audit',
    createdAt: now,
    updatedAt: now,
    maxAttempts: 3,
    metadata: { initial: true },
    ...overrides,
  };
};

describe('WS-A — Runtime State Machines, Activity Tracker & Coordinator Certification', () => {
  describe('DEF-001.1 & DEF-001.2 — StateMachineEngine atomic transition guards', () => {
    test('complete() and finalizePartial() do not mutate metadata on illegal state transition', () => {
      const sm = new StateMachineEngine(makeRecord());
      expect(() => sm.complete({ poisoned: true }, 'too early')).toThrow(
        IllegalStateTransitionError,
      );
      expect(sm.getRecord().metadata).toEqual({ initial: true });

      sm.start();
      sm.complete({ verified: 1 }, 'done');
      expect(() => sm.complete({ overwrite: true }, 'duplicate')).toThrow(
        IllegalStateTransitionError,
      );
      expect(() => sm.finalizePartial({ overwritePartial: true }, 'partial')).toThrow(
        IllegalStateTransitionError,
      );
      expect(sm.getRecord().metadata).toEqual({ initial: true, verified: 1 });
    });

    test('retry() does not increment attempt when transition to RETRYING is illegal', () => {
      const smPending = new StateMachineEngine(makeRecord());
      expect(() => smPending.retry('illegal pending retry')).toThrow(IllegalStateTransitionError);
      expect(smPending.getRecord().attempt).toBe(1);

      const smBlocked = new StateMachineEngine(makeRecord());
      smBlocked.start();
      smBlocked.block('waiting gate');
      expect(() => smBlocked.retry('illegal blocked retry')).toThrow(IllegalStateTransitionError);
      expect(smBlocked.getRecord().attempt).toBe(1);

      const smDone = new StateMachineEngine(makeRecord());
      smDone.start();
      smDone.complete();
      expect(() => smDone.retry('illegal done retry')).toThrow(IllegalStateTransitionError);
      expect(smDone.getRecord().attempt).toBe(1);
    });

    test('retry() increments attempt cleanly on legal RUNNING -> RETRYING transition and exhausts budget on maxAttempts', () => {
      const sm = new StateMachineEngine(makeRecord({ maxAttempts: 2 }));
      sm.start();
      sm.retry('transient error', 'TRANSIENT');
      expect(sm.getState()).toBe('RETRYING');
      expect(sm.getRecord().attempt).toBe(2);

      // Illegal retry from RETRYING itself must leave attempt untouched
      expect(() => sm.retry('double retry without running')).toThrow(IllegalStateTransitionError);
      expect(sm.getRecord().attempt).toBe(2);

      sm.attemptNext();
      expect(sm.getState()).toBe('RUNNING');
      sm.retry('second failure exhausts budget', 'TRANSIENT');
      expect(sm.getState()).toBe('FAILED');
      expect(sm.isTerminal()).toBe(true);
    });
  });

  describe('DEF-002.1 & DEF-002.2 — LEGAL_TRANSITIONS timeout & cancellation parity', () => {
    test('permits RETRYING -> TIMED_OUT, BLOCKED -> TIMED_OUT, and INTERRUPTED -> TIMED_OUT/CANCELLED', () => {
      expect(LEGAL_TRANSITIONS.RETRYING.has('TIMED_OUT')).toBe(true);
      expect(LEGAL_TRANSITIONS.BLOCKED.has('TIMED_OUT')).toBe(true);
      expect(LEGAL_TRANSITIONS.INTERRUPTED.has('TIMED_OUT')).toBe(true);
      expect(LEGAL_TRANSITIONS.INTERRUPTED.has('CANCELLED')).toBe(true);

      const smRetryTimeout = new StateMachineEngine(makeRecord({ id: 'retry-to' }));
      smRetryTimeout.start();
      smRetryTimeout.retry('transient wait');
      smRetryTimeout.timeout('retry backoff deadline exceeded');
      expect(smRetryTimeout.getState()).toBe('TIMED_OUT');
      expect(smRetryTimeout.isTerminal()).toBe(true);

      const smBlockedTimeout = new StateMachineEngine(makeRecord({ id: 'blocked-to' }));
      smBlockedTimeout.start();
      smBlockedTimeout.block('approval wait');
      smBlockedTimeout.timeout('approval wait deadline exceeded');
      expect(smBlockedTimeout.getState()).toBe('TIMED_OUT');

      const smIntCancel = new StateMachineEngine(makeRecord({ id: 'int-cancel' }));
      smIntCancel.start();
      smIntCancel.interrupt('sigint');
      smIntCancel.cancel('user aborted interrupted job');
      expect(smIntCancel.getState()).toBe('CANCELLED');

      const smIntTimeout = new StateMachineEngine(makeRecord({ id: 'int-to' }));
      smIntTimeout.start();
      smIntTimeout.interrupt('sigint');
      smIntTimeout.timeout('interrupted cleanup timed out');
      expect(smIntTimeout.getState()).toBe('TIMED_OUT');
    });
  });

  describe('DEF-003.1 & DEF-003.2 — ActivityTracker & OperationRecord transition atomicity', () => {
    let registry;

    beforeEach(() => {
      registry = new OperationRegistry();
    });

    afterEach(() => {
      registry.reset();
    });

    test('allows resuming BLOCKED / RETRYING / WAITING operations via start() and rejects terminal start()', () => {
      const tracker = new ActivityTracker({
        operationId: 'op_resume_1',
        title: 'Resumable Job',
        registry,
      });

      tracker.blocked('Needs dependency', 'Wait for unlock');
      expect(tracker.getStatus()).toBe(LIFECYCLE_STATES.BLOCKED);

      tracker.start('Resumed Job', 'Dependency satisfied');
      expect(tracker.getStatus()).toBe(LIFECYCLE_STATES.RUNNING);

      tracker.retry(1, 3, 'Transient glitch');
      expect(tracker.getStatus()).toBe(LIFECYCLE_STATES.RETRYING);

      tracker.start('Retrying Attempt', 'Running attempt 2');
      expect(tracker.getStatus()).toBe(LIFECYCLE_STATES.RUNNING);

      tracker.complete('Finished cleanly');
      expect(tracker.getStatus()).toBe(LIFECYCLE_STATES.COMPLETED);

      expect(() => tracker.start('Cannot resurrect completed op')).toThrow(
        ActivityIllegalTransitionError,
      );
      expect(tracker.getStatus()).toBe(LIFECYCLE_STATES.COMPLETED);
      tracker.dispose();
    });

    test('complete(), cancel(), and failed() do not mutate state/fields when lifecycle transition is rejected', () => {
      const pendingOp = registry.register({
        operationId: 'op_pending_atomicity',
        status: LIFECYCLE_STATES.PENDING,
      });
      const pendingTracker = new ActivityTracker({
        operationId: 'op_pending_atomicity',
        title: 'Pending Op',
        registry,
        autoStart: false,
      });

      expect(() =>
        pendingTracker.complete('Illegal complete from pending', { ok: true }, ['bad.json']),
      ).toThrow(ActivityIllegalTransitionError);
      expect(pendingOp.status).toBe(LIFECYCLE_STATES.PENDING);
      expect(pendingTracker.completedAt).toBeNull();
      expect(pendingTracker.getExecutiveSummary().artifacts).toEqual([]);
      expect(pendingOp.evidence).toEqual([]);

      // Complete legitimately, then verify terminal immutability against cancel(), failed(), complete(), recordCancellation()
      const tracker = new ActivityTracker({
        operationId: 'op_term_atomicity',
        title: 'Terminal Op',
        registry,
      });
      tracker.complete('Verified ok', { check: true }, ['good.json']);
      const op = tracker.getOperation();
      const origCompletedAt = tracker.completedAt;
      expect(op.cancellation).toBeNull();

      expect(() => tracker.cancel('Illegal late cancel')).toThrow(ActivityIllegalTransitionError);
      expect(op.status).toBe(LIFECYCLE_STATES.COMPLETED);
      expect(op.cancellation).toBeNull();
      expect(tracker.completedAt).toBe(origCompletedAt);

      expect(() => tracker.failed('Illegal late fail', 'boom')).toThrow(
        ActivityIllegalTransitionError,
      );
      expect(op.status).toBe(LIFECYCLE_STATES.COMPLETED);

      const dupRes = tracker.complete('Duplicate complete', { second: true }, ['dup.json']);
      expect(dupRes.isDuplicate).toBe(true);
      expect(tracker.completedAt).toBe(origCompletedAt);
      expect(tracker.getExecutiveSummary().artifacts).toEqual(['good.json']);

      const cancelTracker = new ActivityTracker({
        operationId: 'op_term_cancel_atomicity',
        title: 'Cancel Terminal Op',
        registry,
      });
      cancelTracker.cancel('First cancel');
      expect(() => cancelTracker.complete('Cannot complete cancelled op')).toThrow(
        ActivityIllegalTransitionError,
      );
      expect(cancelTracker.getStatus()).toBe(LIFECYCLE_STATES.CANCELLED);
      cancelTracker.dispose();

      const standaloneOp = new OperationRecord({
        operationId: 'op_standalone_1',
        status: LIFECYCLE_STATES.RUNNING,
      });
      standaloneOp.transitionTo(LIFECYCLE_STATES.COMPLETED);
      expect(() => standaloneOp.recordCancellation('Late abort')).toThrow(
        ActivityIllegalTransitionError,
      );
      expect(standaloneOp.cancellation).toBeNull();

      tracker.dispose();
      pendingTracker.dispose();
    });
  });

  describe('DEF-004.1, DEF-004.2 & DEF-004.3 — SkillExecutionCoordinator terminal semantics, completedAt & audit log', () => {
    test('TERMINAL_STATES excludes retryable non-terminal FAILED/BLOCKED/TIMED_OUT', () => {
      expect(TERMINAL_STATES.has(SKILL_STATES.COMPLETED)).toBe(true);
      expect(TERMINAL_STATES.has(SKILL_STATES.CANCELLED)).toBe(true);
      expect(TERMINAL_STATES.has(SKILL_STATES.SKIPPED_OPTIONAL)).toBe(true);

      expect(TERMINAL_STATES.has(SKILL_STATES.FAILED)).toBe(false);
      expect(TERMINAL_STATES.has(SKILL_STATES.BLOCKED)).toBe(false);
      expect(TERMINAL_STATES.has(SKILL_STATES.TIMED_OUT)).toBe(false);

      // Legal retry edges stay intact
      expect(SKILL_LEGAL_TRANSITIONS[SKILL_STATES.FAILED].has(SKILL_STATES.READY)).toBe(true);
      expect(SKILL_LEGAL_TRANSITIONS[SKILL_STATES.TIMED_OUT].has(SKILL_STATES.READY)).toBe(true);
      expect(SKILL_LEGAL_TRANSITIONS[SKILL_STATES.BLOCKED].has(SKILL_STATES.READY)).toBe(true);
    });

    test('clears completedAt on FAILED/TIMED_OUT -> READY retry and does not mark FAILED as completedAt', () => {
      const coordinator = new SkillExecutionCoordinator();
      const rec = coordinator.createRecord('clean-code');
      coordinator.transition('clean-code', SKILL_STATES.READY);
      coordinator.transition('clean-code', SKILL_STATES.RUNNING);
      coordinator.transition('clean-code', SKILL_STATES.FAILED, 'transient fault');

      expect(rec.completedAt).toBeNull();
      expect(rec.lastFailedAt).toBeGreaterThan(0);

      coordinator.transition('clean-code', SKILL_STATES.READY, 'retrying');
      expect(rec.completedAt).toBeNull();

      coordinator.transition('clean-code', SKILL_STATES.RUNNING);
      coordinator.transition('clean-code', SKILL_STATES.TIMED_OUT, 'timeout fault');
      expect(rec.completedAt).toBeNull();
      expect(rec.lastTimedOutAt).toBeGreaterThan(0);

      coordinator.transition('clean-code', SKILL_STATES.READY, 'second retry');
      expect(rec.completedAt).toBeNull();

      coordinator.transition('clean-code', SKILL_STATES.RUNNING);
      coordinator.transition('clean-code', SKILL_STATES.COMPLETED, 'recovered');
      expect(rec.completedAt).toBeGreaterThan(0);
    });

    test('getAuditLog accounts for CANCELLED skills and distinguishes strict terminal vs settled outcomes', () => {
      const coordinator = new SkillExecutionCoordinator();
      coordinator.createRecord('skill-cancelled');
      coordinator.transition('skill-cancelled', SKILL_STATES.CANCELLED, 'cancelled cleanly');

      coordinator.createRecord('skill-optional', { isRequired: false }); // Left stuck in SELECTED!

      const audit = coordinator.getAuditLog();
      expect(audit.totalSkillsAccounted).toBe(2);
      expect(audit.cancelledCount).toBe(1);
      expect(audit.allReachedTerminalState).toBe(false);
      expect(audit.zeroSilentAbandonment).toBe(false);

      coordinator.transition('skill-optional', SKILL_STATES.SKIPPED_OPTIONAL, 'optional skip');
      const finalAudit = coordinator.getAuditLog();
      expect(finalAudit.allReachedTerminalState).toBe(true);
      expect(finalAudit.strictlyTerminal).toBe(true);
      expect(finalAudit.zeroSilentAbandonment).toBe(true);
    });
  });
});
