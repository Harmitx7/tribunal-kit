'use strict';

/**
 * verdict_aggregator.test.js — Verdict Aggregator & Monotonic Invariant Tests
 * ===========================================================================
 * Phase 1I: Deterministic Verdict Aggregation & Conflict Resolution Tests
 */

const path = require('path');
const { VerdictAggregator } = require('../../src/execution/verdict_aggregator');
const { evaluateDecision } = require('../../src/system1/decision_engine');
const { ReviewExecutor } = require('../../src/execution/review_executor');
const { startLocalReviewServer } = require('../helpers/local_review_server');

describe('Phase 1I: VerdictAggregator Safety Invariants & Aggregation', () => {
  let reviewServer;
  let routeResponse;
  let executor;

  beforeAll(async () => {
    routeResponse = () => ({ verdict: 'APPROVED', confidence: 0.95, findings: [] });
    reviewServer = await startLocalReviewServer(body => routeResponse(body));
    executor = new ReviewExecutor({
      provider: reviewServer.createProvider(),
      repoRoot: path.resolve(__dirname, '..', '..'),
    });
  });

  afterAll(async () => {
    if (reviewServer) await reviewServer.close();
  });

  test('returns APPROVED when all reviewers approve with zero findings', async () => {
    routeResponse = () => ({ verdict: 'APPROVED', confidence: 0.96, findings: [] });
    const run = await executor.executeReview({
      reviewers: ['security-auditor', 'logic-reviewer'],
      code: '+ const x = 1;',
      task: 'Clean change',
    });

    const agg = VerdictAggregator.aggregate({ results: run.results, reviewRun: run, tier: 1 });
    expect(agg.verdict).toBe('APPROVED');
    expect(agg.severity).toBe('INFO');
    expect(agg.conflicts).toHaveLength(0);
    expect(agg.findings).toHaveLength(0);
  });

  test('returns REJECTED when any reviewer flags a CRITICAL finding', async () => {
    let callIdx = 0;
    routeResponse = () => {
      if (callIdx++ === 0) {
        return {
          verdict: 'REJECTED',
          confidence: 0.95,
          findings: [
            {
              id: 'F1',
              severity: 'CRITICAL',
              title: 'SQL Injection',
              location: 'auth.js:14',
              recommendation: 'Use parameters',
            },
          ],
        };
      }
      return { verdict: 'APPROVED', confidence: 0.95, findings: [] };
    };
    const run = await executor.executeReview({
      reviewers: ['security-auditor', 'logic-reviewer'],
      code: '+ db.query(raw);',
      task: 'Auth query',
    });

    const agg = VerdictAggregator.aggregate({ results: run.results, reviewRun: run, tier: 2 });
    expect(agg.verdict).toBe('REJECTED');
    expect(agg.severity).toBe('CRITICAL');
    expect(agg.findingsCount.critical).toBe(1);
    expect(agg.conflicts.length).toBeGreaterThan(0);
    expect(agg.conflicts[0].type).toBe('REVIEWER_CONTRADICTION');
  });

  test('returns REJECTED when any reviewer flags a HIGH severity finding', async () => {
    routeResponse = body => {
      const text = JSON.stringify(body);
      if (text.includes('resilience-reviewer')) {
        return {
          verdict: 'WARNING',
          confidence: 0.9,
          findings: [
            {
              id: 'F2',
              severity: 'HIGH',
              title: 'Unhandled Promise Rejection',
              location: 'worker.js:40',
              recommendation: 'Wrap in try/catch',
            },
          ],
        };
      }
      return { verdict: 'APPROVED', confidence: 0.95, findings: [] };
    };
    const run = await executor.executeReview({
      reviewers: ['resilience-reviewer', 'logic-reviewer'],
      code: '+ worker.run();',
      task: 'Worker',
    });

    const agg = VerdictAggregator.aggregate({ results: run.results, reviewRun: run, tier: 2 });
    expect(agg.verdict).toBe('REJECTED');
    expect(agg.severity).toBe('HIGH');
  });

  test('returns REJECTED when reviewer returns REJECTED verdict even with empty findings', async () => {
    routeResponse = body => {
      const text = JSON.stringify(body);
      if (text.includes('schema-reviewer')) {
        return { verdict: 'REJECTED', confidence: 0.9, findings: [] };
      }
      return { verdict: 'APPROVED', confidence: 0.95, findings: [] };
    };
    const run = await executor.executeReview({
      reviewers: ['schema-reviewer', 'logic-reviewer'],
      code: '+ const s = 1;',
      task: 'Schema change',
    });

    const agg = VerdictAggregator.aggregate({ results: run.results, reviewRun: run, tier: 2 });
    expect(agg.verdict).toBe('REJECTED');
  });

  test('returns WARNING when only MEDIUM or LOW findings exist', async () => {
    routeResponse = () => ({
      verdict: 'WARNING',
      confidence: 0.92,
      findings: [
        {
          id: 'F3',
          severity: 'MEDIUM',
          title: 'Suboptimal loop complexity',
          location: 'util.js:10',
          recommendation: 'Use Map for O(1) lookup',
        },
      ],
    });
    const run = await executor.executeReview({
      reviewers: ['logic-reviewer'],
      code: '+ for(;;){}',
      task: 'Loop optimization',
    });

    const agg = VerdictAggregator.aggregate({ results: run.results, reviewRun: run, tier: 1 });
    expect(agg.verdict).toBe('WARNING');
    expect(agg.severity).toBe('MEDIUM');
  });

  test('enforces fail-closed monotonic safety: reviewer ERROR rejects rather than granting WARNING/APPROVED', async () => {
    let callIdx = 0;
    routeResponse = () => {
      if (callIdx++ === 0) {
        return 'MALFORMED_NOT_JSON_RESPONSE';
      }
      return { verdict: 'APPROVED', confidence: 0.95, findings: [] };
    };
    const errorExecutor = new ReviewExecutor({
      provider: reviewServer.createProvider({ maxRetries: 0 }),
      maxRetries: 0,
      repoRoot: path.resolve(__dirname, '..', '..'),
    });
    const run = await errorExecutor.executeReview({
      reviewers: ['security-auditor', 'logic-reviewer'],
      code: '+ const y = 1;',
      task: 'Error test',
    });

    const agg = VerdictAggregator.aggregate({ results: run.results, reviewRun: run, tier: 2 });
    expect(agg.verdict).toBe('REJECTED');
    expect(agg.verdict).not.toBe('APPROVED');
    expect(agg.reason).toContain('errors, timeouts, or schema failures');
  });

  test('enforces deterministic check precedence: failing check overrides approving reviewer claims', async () => {
    routeResponse = () => ({ verdict: 'APPROVED', confidence: 0.99, findings: [] });
    const run = await executor.executeReview({
      reviewers: ['security-auditor'],
      code: '+ const z = 1;',
      task: 'Audit test',
    });
    const checks = [
      { check: 'npm_audit', result: 'FAILED', details: 'Found 2 critical vulnerabilities' },
    ];

    const agg = VerdictAggregator.aggregate({ results: run.results, reviewRun: run, checks, tier: 1 });
    expect(agg.verdict).toBe('REJECTED');
    expect(agg.severity).toBe('CRITICAL');
    expect(agg.conflicts.some(c => c.type === 'DETERMINISTIC_CHECK_FAILED')).toBe(true);
  });

  test('approves Tier 0 Fast-Pass with 0 reviewers when zero risk checks fail', () => {
    const tier0Decision = evaluateDecision({
      task: 'Update CSS button margin',
      files: ['styles.css'],
      lines: 1,
    });
    const agg = VerdictAggregator.aggregate({ results: [], tier: 0, decision: tier0Decision });
    expect(agg.verdict).toBe('APPROVED');
    expect(agg.severity).toBe('INFO');

    const forged = VerdictAggregator.aggregate({ results: [], tier: 0 });
    expect(forged.verdict).toBe('REJECTED');
  });

  test('fails closed on 0 reviewers executed when tier requires review (Tier 2 or 3)', () => {
    const agg = VerdictAggregator.aggregate({ results: [], tier: 2 });
    expect(agg.verdict).toBe('REJECTED');
    expect(agg.reason).toContain('Fail-Closed Invariant');
  });
});
