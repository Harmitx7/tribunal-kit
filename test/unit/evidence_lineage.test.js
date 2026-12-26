'use strict';

const valEngine = require('../../.agent/scripts/corpus_validation_engine');
const { trustApprovers, skillFolder, verifiedClaim } = require('../helpers/signed_approvals');

describe('Phase 26 — Evidence Lineage Validation Unit Tests', () => {
  let people;
  let folder;
  let baseRecord;

  beforeAll(() => {
    people = trustApprovers('Tribunal Senior QA Reviewer');
    folder = skillFolder('target-skill');
    const claim = verifiedClaim(people, folder, 'target-skill', 'CLM-101');
    baseRecord = {
      evidence: claim.state.evidence[0],
      testSpec: claim.test,
      reviewPkg: claim.review,
      execResult: claim.run,
    };
  });

  afterAll(() => {
    people.restore();
    folder.remove();
  });

  test('validateEvidenceLineage passes when all lineage identifiers resolve', () => {
    const res = valEngine.validateEvidenceLineage(
      baseRecord.evidence,
      baseRecord.testSpec,
      baseRecord.reviewPkg,
      baseRecord.execResult,
    );
    expect(res.valid).toBe(true);
  });

  test('validateEvidenceLineage fails when claim_id does not match test specification', () => {
    const corruptedEvidence = { ...baseRecord.evidence, claim_id: 'CLM-MISMATCH' };
    const res = valEngine.validateEvidenceLineage(
      corruptedEvidence,
      baseRecord.testSpec,
      baseRecord.reviewPkg,
      baseRecord.execResult,
    );
    expect(res.valid).toBe(false);
    expect(res.reason).toContain('claim_id mismatch');
  });

  test('validateEvidenceLineage fails when reviewer does not match approved review package', () => {
    const corruptedEvidence = { ...baseRecord.evidence, reviewer: 'Different Reviewer' };
    const res = valEngine.validateEvidenceLineage(
      corruptedEvidence,
      baseRecord.testSpec,
      baseRecord.reviewPkg,
      baseRecord.execResult,
    );
    expect(res.valid).toBe(false);
    expect(res.reason).toContain('reviewer mismatch');
  });

  test('validateEvidenceLineage fails when execution hash differs from empirical run hash', () => {
    const corruptedEvidence = { ...baseRecord.evidence, execution_hash: 'TAMPERED-HASH' };
    const res = valEngine.validateEvidenceLineage(
      corruptedEvidence,
      baseRecord.testSpec,
      baseRecord.reviewPkg,
      baseRecord.execResult,
    );
    expect(res.valid).toBe(false);
    expect(res.reason).toContain('execution_hash mismatch');
  });
});
