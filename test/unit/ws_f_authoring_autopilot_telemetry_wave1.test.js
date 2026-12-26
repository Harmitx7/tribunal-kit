'use strict';

const path = require('path');

const {
  extractTestableClaims,
  generateTestSpecification,
  prepareReviewPackage,
  approveSpecification,
  REVIEW_STATES,
  TEST_TYPES,
} = require('../../.agent/scripts/skill_test_authoring_engine');
const { testReviewRequest } = require('../../.agent/scripts/skill_certification_engine');
const { trustApprovers } = require('../helpers/signed_approvals');
const {
  createEvidenceClaim,
  synthesizeReviewResults,
} = require('../../src/synthesis/claim_check_separator');
const { createAutopilotService } = require('../../src/autopilot/service');
const {
  ActivityTracker,
  ParallelProgressAggregator,
  PROGRESS_STATES,
  EVENT_TYPES,
} = require('../../src/activity');

const REPO_ROOT = path.resolve(__dirname, '../..');

describe('WS-F — Authoring Engine, Claim Separator, Autopilot & Activity Telemetry', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  describe('DEF-013.1 & DEF-013.2 — skill_test_authoring_engine state & source-hash binding', () => {
    function makeDraftSpec() {
      const claims = extractTestableClaims('api-patterns', { name: 'api-patterns' });
      const claim = claims.find(c => c.type === 'OUTPUT_CONFORMANCE') || claims[0];
      return generateTestSpecification(
        'api-patterns',
        { name: 'api-patterns' },
        claim,
        TEST_TYPES.POSITIVE,
      );
    }

    test('DEF-013.1: prepareReviewPackage rejects specs not in DRAFT or HOLD state', () => {
      const testSpec = makeDraftSpec();
      const pkg = prepareReviewPackage(testSpec);
      expect(testSpec.review.status).toBe(REVIEW_STATES.REVIEW_REQUIRED);

      // Re-preparing an already REVIEW_REQUIRED / APPROVED / REJECTED spec must fail
      expect(() => prepareReviewPackage(testSpec)).toThrow(/DRAFT or HOLD/i);

      const people = trustApprovers('SeniorQA');
      approveSpecification(pkg, testSpec, REVIEW_STATES.APPROVED, 'SeniorQA', 'Looks solid', {
        approval: people.approve(testReviewRequest(testSpec)),
      });
      people.restore();
      expect(testSpec.review.status).toBe(REVIEW_STATES.APPROVED);
      expect(() => prepareReviewPackage(testSpec)).toThrow(/DRAFT or HOLD/i);

      // HOLD -> REVIEW_REQUIRED is legal
      testSpec.review.status = REVIEW_STATES.HOLD;
      const rePkg = prepareReviewPackage(testSpec);
      expect(rePkg.review_status).toBe(REVIEW_STATES.REVIEW_REQUIRED);
    });

    test('DEF-013.2: approveSpecification requires REVIEW_REQUIRED state and matching source_hash', () => {
      const draftSpec = makeDraftSpec();
      const fakePkg = {
        review_status: REVIEW_STATES.REVIEW_REQUIRED,
        hashes: { source_hash: draftSpec.evidence_sources?.[0]?.source_hash || 'NO_HASH' },
      };

      // DRAFT spec cannot be approved without prepareReviewPackage
      expect(() =>
        approveSpecification(fakePkg, draftSpec, REVIEW_STATES.APPROVED, 'SeniorQA', 'Bypass'),
      ).toThrow(/REVIEW_REQUIRED/i);

      // Mismatched source_hash between review package and spec evidence MUST reject
      const preparedSpec = makeDraftSpec();
      const pkg = prepareReviewPackage(preparedSpec);
      preparedSpec.evidence_sources[0].source_hash = 'tampered_or_stale_hash';

      expect(() =>
        approveSpecification(pkg, preparedSpec, REVIEW_STATES.APPROVED, 'SeniorQA', 'Stale'),
      ).toThrow(/source_hash mismatch|stale/i);
    });
  });

  describe('DEF-014.1 — claim_check_separator pairwise opposite-claim detection', () => {
    test('detects conflicting reviewer claims separated by an unrelated intervening claim at the same location', () => {
      const claimUnsafe = createEvidenceClaim({
        reviewer: 'security-auditor',
        assertion: 'SQL injection vulnerability found in query builder',
        category: 'security',
        file: 'src/repo.js',
        line: 55,
      });
      const claimNeutral = createEvidenceClaim({
        reviewer: 'style-reviewer',
        assertion: 'Function parameter destructuring could be simplified',
        category: 'maintainability',
        file: 'src/repo.js',
        line: 55,
      });
      const claimSafe = createEvidenceClaim({
        reviewer: 'database-architect',
        assertion: 'Query is safe from SQL injection because parameters are bound',
        category: 'security',
        file: 'src/repo.js',
        line: 55,
      });

      const synthesis = synthesizeReviewResults({
        checks: [],
        claims: [claimUnsafe, claimNeutral, claimSafe],
      });

      expect(synthesis.summary.verdict).toBe('CONFLICT');
      const oppConflict = synthesis.conflicts.find(c => c.type === 'REVIEWER_OPPOSITE_CLAIMS');
      expect(oppConflict).toBeDefined();
      expect(oppConflict.claim_ids).toEqual(
        expect.arrayContaining([claimUnsafe.claim_id, claimSafe.claim_id]),
      );

      const synthA = synthesis.claimed_items.find(c => c.claim_id === claimUnsafe.claim_id);
      const synthB = synthesis.claimed_items.find(c => c.claim_id === claimSafe.claim_id);
      const synthNeutral = synthesis.claimed_items.find(c => c.claim_id === claimNeutral.claim_id);
      expect(synthA.status).toBe('CLAIM_CONFLICT');
      expect(synthB.status).toBe('CLAIM_CONFLICT');
      expect(synthNeutral.status).not.toBe('CLAIM_CONFLICT');
    });
  });

  describe('DEF-015.1 & DEF-015.2 — AutopilotService expiry ordering, concurrency & cascading cancel', () => {
    const snap = {
      root: REPO_ROOT,
      fresh: true,
      baseDigest: 'a'.repeat(40),
      workingTreeDigest: 'b'.repeat(64),
      observedPaths: ['src/auth.js'],
    };

    test('DEF-015.1: active running or already-settled plans ignore TTL expiration on execute()', async () => {
      const inspectScope = jest.fn(
        () =>
          new Promise(resolve => {
            setTimeout(() => resolve([{ tier: 'HIGH' }]), 40);
          }),
      );
      const runtime = createAutopilotService({
        root: REPO_ROOT,
        collectEvidence: () => snap,
        inspectScope,
      });
      const { planId } = runtime.plan({
        task: 'Build JWT authentication',
        targets: ['src/auth.js'],
      });
      expect(planId).toBeTruthy();

      const now = Date.now();
      const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(now);

      // Start execution near plan TTL edge (119s < 120s), then advance past 120s TTL while running
      // and inside the 30s execution budget (125s < 149s deadline).
      dateSpy.mockReturnValue(now + 119000);
      const execPromise = runtime.execute({ planId });

      // Advance clock past 120s TTL WHILE plan is running
      dateSpy.mockReturnValue(now + 125000);
      const whileRunning = await runtime.execute({ planId });
      expect(whileRunning).toMatchObject({ status: 'blocked', reason: 'already-running' });

      const completedResult = await execPromise;
      expect(completedResult.status).toBe('awaiting-evidence');

      // After settlement past TTL, execute still returns stored redacted result
      const afterSettlement = await runtime.execute({ planId });
      expect(afterSettlement).toEqual(completedResult);
    });

    test('DEF-015.2: cancel() respects TTL for idle plans, cascades cancellation, and is idempotent', async () => {
      const now = Date.now();
      const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(now);

      // 1. Unstarted idle expired plan rejects/blocks cancel cleanly
      const runtimeIdle = createAutopilotService({
        root: REPO_ROOT,
        collectEvidence: () => snap,
        inspectScope: jest.fn().mockResolvedValue([{ tier: 'HIGH' }]),
      });
      const idlePlan = runtimeIdle.plan({
        task: 'Build JWT authentication',
        targets: ['src/auth.js'],
      });
      expect(idlePlan.planId).toBeTruthy();
      dateSpy.mockReturnValue(now + 200000);
      expect(runtimeIdle.cancel({ planId: idlePlan.planId })).toEqual({
        status: 'denied',
        reason: 'unknown-or-expired-plan',
      });

      // 2. Active plan cascades cancel and double cancel is idempotent
      dateSpy.mockReturnValue(now);
      const events = [];
      let enteredInspect;
      const inspectStarted = new Promise(r => {
        enteredInspect = r;
      });
      const runtimeActive = createAutopilotService({
        root: REPO_ROOT,
        collectEvidence: () => snap,
        onEvent: evt => events.push(evt),
        inspectScope: jest.fn(
          (_r, _t, signal) =>
            new Promise((_res, rej) => {
              signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true });
              enteredInspect();
            }),
        ),
      });
      const activePlan = runtimeActive.plan({
        task: 'Build JWT authentication',
        targets: ['src/auth.js'],
      });
      expect(activePlan.planId).toBeTruthy();
      const running = runtimeActive.execute({ planId: activePlan.planId });
      await inspectStarted;

      const c1 = runtimeActive.cancel({ planId: activePlan.planId });
      const c2 = runtimeActive.cancel({ planId: activePlan.planId });
      expect(c1).toEqual({ status: 'cancelled' });
      expect(c2).toEqual({ status: 'cancelled' });
      expect(await running).toEqual({ status: 'cancelled' });
      expect(events.some(e => e.eventType === EVENT_TYPES.OPERATION_CANCELLED)).toBe(true);
    });
  });

  describe('DEF-032.1, DEF-032.2 & DEF-032.3 — Activity stall feedback, terminal overwrite & sequence/cleanup', () => {
    test('DEF-032.1: stallSuspected does not invoke stallDetector.recordActivity', () => {
      const tracker = new ActivityTracker({
        title: 'Stall Loop Check',
        enableStallDetection: true,
        stallOptions: { warnThresholdMs: 5000 },
      });
      const spy = jest.spyOn(tracker.stallDetector, 'recordActivity');

      tracker.analyzing('Scanning', 'Checking modules');
      expect(spy).toHaveBeenCalledTimes(1);

      tracker.stallSuspected('Worker stalled 60s', 'Restart worker');
      expect(spy).toHaveBeenCalledTimes(1); // Must NOT call recordActivity on STALL_SUSPECTED!
      tracker.dispose();
    });

    test('DEF-032.2: ParallelProgressAggregator refuses overwriting COMPLETED child with FAILED', () => {
      const agg = new ParallelProgressAggregator();
      agg.registerChild('w1');
      agg.updateChildState('w1', PROGRESS_STATES.COMPLETED);
      agg.updateChildState('w1', PROGRESS_STATES.FAILED);
      agg.updateChildState('w1', PROGRESS_STATES.CANCELLED);

      const child = agg.children.get('w1');
      expect(child.state).toBe(PROGRESS_STATES.COMPLETED);
      expect(child.isTerminal).toBe(true);
      agg.dispose();
    });

    test('DEF-032.3: ActivityTracker forwards sequenceNum to AnnouncementIntelligence and cleans up on dispose()', () => {
      const tracker = new ActivityTracker({ title: 'Sequence & Cleanup Check' });
      const evalSpy = jest.spyOn(tracker.announcementIntelligence, 'evaluate');
      const cleanupSpy = jest.spyOn(tracker.announcementIntelligence, 'cleanup');

      tracker.analyzing('Step 1', 'Scanning files', { sequenceNum: 42 });
      expect(evalSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ sequenceNum: 42 }),
      );

      tracker.dispose();
      expect(cleanupSpy).toHaveBeenCalledWith(tracker.operationId);
    });
  });
});
