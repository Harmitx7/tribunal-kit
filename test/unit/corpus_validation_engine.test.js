'use strict';

const valEngine = require('../../.agent/scripts/corpus_validation_engine');
const { trustApprovers, skillFolder, verifiedClaim } = require('../helpers/signed_approvals');

describe('Phase 26 — Corpus Validation Engine Unit Tests', () => {
  test('validateWave approves clean wave data with valid lineage and fresh sources', () => {
    const people = trustApprovers('Tribunal Senior QA Reviewer');
    const folder = skillFolder('test-skill');
    const claim = verifiedClaim(people, folder, 'test-skill', 'C-01');
    const cleanWaveData = {
      lineageRecords: [
        {
          evidence: claim.state.evidence[0],
          testSpec: claim.test,
          reviewPkg: claim.review,
          execResult: claim.run,
        },
      ],
      promotedEvidence: [],
      currentSnapshot: { skills: {} },
    };

    const previousSnapshot = { skills: {} };
    // The skill file must be found: evidence for a file that is gone is not fresh.
    const result = valEngine.validateWave(cleanWaveData, previousSnapshot, {
      agentDir: folder.agentDir,
    });
    people.restore();
    folder.remove();

    expect(result.valid).toBe(true);
    expect(result.errors.length).toBe(0);
  });

  test('validateWave rejects wave containing broken lineage record', () => {
    const brokenWaveData = {
      lineageRecords: [
        {
          evidence: {
            evidence_id: 'EVD-02',
            test_id: 'T-02',
            claim_id: 'C-02',
            skill_id: 'test-skill',
            reviewer: 'Officer A',
            execution_hash: 'HASH-02',
            trust_level: 'E2',
          },
          testSpec: {
            id: 'T-MISMATCH',
            claim: { id: 'C-02' },
            skill_id: 'test-skill',
          },
          reviewPkg: { reviewer: 'Officer A' },
          execResult: { evidence: { hash: 'HASH-02' } },
        },
      ],
    };

    const result = valEngine.validateWave(brokenWaveData);
    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.includes('LINEAGE_ERROR'))).toBe(true);
  });
});
