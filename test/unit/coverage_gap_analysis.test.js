'use strict';

const _fs = require('fs');
const _path = require('path');
const engine = require('../../.agent/scripts/skill_coverage_expansion_engine');
const { evidenceApprovalRequest } = require('../../.agent/scripts/skill_certification_engine');
const { extractTestableClaims } = require('../../.agent/scripts/skill_test_authoring_engine');
const { trustApprovers, approvedReview, passingRun } = require('../helpers/signed_approvals');

describe('Phase 24 — Coverage Gap Analysis Unit Tests', () => {
  test('analyzeCoverageGaps identifies untested applicable claims accurately', () => {
    const gapAnalysis = engine.analyzeCoverageGaps('api-patterns');

    expect(gapAnalysis.skill_id).toBe('api-patterns');
    expect(gapAnalysis.total_claims).toBe(7);
    expect(gapAnalysis.applicable_claims).toBe(7);
    expect(gapAnalysis.remaining_applicable_claims).toBeGreaterThan(0);
    expect(gapAnalysis.coverage).toBe(0); // with empty inventory
  });

  test('analyzeCoverageGaps calculates coverage strictly from verified claims, never test count', () => {
    const dummyInventory = [
      { skill_id: 'api-patterns', claim_id: 'CLM-api-patterns-INP-task', test_id: 'T1' },
      { skill_id: 'api-patterns', claim_id: 'CLM-api-patterns-INP-task', test_id: 'T2' },
      { skill_id: 'api-patterns', claim_id: 'CLM-api-patterns-INP-task', test_id: 'T3' },
    ];

    const people = trustApprovers('QA Reviewer');
    const claim = extractTestableClaims('api-patterns').find(
      c => c.id === 'CLM-api-patterns-INP-task',
    );
    const mockReviewPackages = Object.fromEntries(
      ['T1', 'T2', 'T3'].map(id => [
        id,
        approvedReview(people, {
          id,
          skill_id: 'api-patterns',
          claim,
          evidence_sources: [{ source: 'contract.inputs', source_hash: claim.source_hash }],
          independence: {
            verified: true,
            expectation_source: 'contract.inputs',
            implementation_source: 'skill.runtime_execution',
          },
        }),
      ]),
    );

    const mockExecutionResults = {
      T1: passingRun(),
      T2: passingRun(),
      T3: passingRun(),
    };

    const evidenceApprovals = Object.fromEntries(
      ['T1', 'T2', 'T3'].map(id => [
        id,
        people.approve(
          evidenceApprovalRequest({}, mockReviewPackages[id], mockExecutionResults[id]),
        ),
      ]),
    );
    const options = {
      reviewPackages: mockReviewPackages,
      executionResults: mockExecutionResults,
    };

    const unsigned = engine.analyzeCoverageGaps('api-patterns', dummyInventory, options);
    expect(unsigned.verified_claims).toBe(0);
    expect(unsigned.gaps.find(c => c.id === claim.id).status).toBe('UNVERIFIED');

    const analysis = engine.analyzeCoverageGaps('api-patterns', dummyInventory, {
      ...options,
      evidenceApprovals,
    });
    people.restore();

    // 3 tests targeting the same single claim must yield verified_claims === 1, not 3!
    expect(analysis.verified_claims).toBe(1);
    expect(analysis.applicable_claims).toBe(7);
    expect(analysis.coverage).toBe(Math.round((1 / 7) * 100)); // 14%
  });
});
