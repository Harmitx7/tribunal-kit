'use strict';

const engine = require('../../.agent/scripts/skill_coverage_expansion_engine');
const { trustApprovers, skillFolder, verifiedClaim } = require('../helpers/signed_approvals');

describe('Phase 24 — Coverage Recalculation Unit Tests', () => {
  const mockClaims = [
    { id: 'C1', testability: 'DIRECT' },
    { id: 'C2', testability: 'DIRECT' },
    { id: 'C3', testability: 'DIRECT' },
    { id: 'C4', testability: 'DIRECT' },
  ];

  test('coverage calculation reflects exact claim states without manual offsets', () => {
    const people = trustApprovers('Test Reviewer');
    const folder = skillFolder('dummy-skill');
    const options = { agentDir: folder.agentDir };
    const [C1, C2, C3, C4] = mockClaims.map(
      c => verifiedClaim(people, folder, 'dummy-skill', c.id).state,
    );

    // 2 verified claims out of 4 = 50% -> PARTIAL
    const claimStatesPartial = {
      C1,
      C2,
      C3: { status: 'UNTESTED' },
      C4: { status: 'UNTESTED' },
    };

    const resPartial = engine.recalculateCertification(
      'dummy-skill',
      mockClaims,
      claimStatesPartial,
      options,
    );
    expect(resPartial.coverage).toBe(50);
    expect(resPartial.status).toBe('PARTIAL');

    // 3 verified claims out of 4 = 75% -> HIGH_CONFIDENCE
    const claimStatesHigh = {
      C1,
      C2,
      C3,
      C4: { status: 'UNTESTED' },
    };

    const resHigh = engine.recalculateCertification(
      'dummy-skill',
      mockClaims,
      claimStatesHigh,
      options,
    );
    expect(resHigh.coverage).toBe(75);
    expect(resHigh.status).toBe('HIGH_CONFIDENCE');

    // 4 verified claims out of 4 = 100% -> BEHAVIORALLY_CERTIFIED
    const claimStatesFull = { C1, C2, C3, C4 };

    const resFull = engine.recalculateCertification(
      'dummy-skill',
      mockClaims,
      claimStatesFull,
      options,
    );
    people.restore();
    folder.remove();
    expect(resFull.coverage).toBe(100);
    expect(resFull.status).toBe('BEHAVIORALLY_CERTIFIED');
  });

  test('reference-only skills remain strictly UNPROVABLE at 0% coverage', () => {
    const resRef = engine.recalculateCertification('apple-design', mockClaims, {
      C1: { status: 'VERIFIED' },
    });
    expect(resRef.status).toBe('UNPROVABLE');
    expect(resRef.coverage).toBe(0);
  });
});
