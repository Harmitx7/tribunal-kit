'use strict';

const { CorrectionVerifier } = require('../../src/execution/correction_verifier');
const { EvidenceAggregator } = require('../../src/execution/evidence_aggregator');
const { ResolutionPolicy } = require('../../src/execution/resolution_policy');

describe('correction evidence boundaries', () => {
  const validationRunner = { run: jest.fn().mockResolvedValue({ status: 'PASSED' }) };
  const fingerprint = 'a'.repeat(64);

  it('does not manufacture review evidence when no reviewer is configured', async () => {
    const evidence = await new CorrectionVerifier({
      validationRunner,
      fingerprintWorkspace: () => fingerprint,
    }).verify({ id: 'finding', category: 'Correctness' }, { affectedFiles: [] }, fingerprint);
    expect(evidence.hasPassingEvidence('REVIEW')).toBe(false);
    expect(ResolutionPolicy.evaluate('Correctness', evidence).status).toBe('ESCALATED');
  });

  it('does not mistake a passing general test suite for a security reproduction', async () => {
    const evidence = await new CorrectionVerifier({ validationRunner }).verify(
      { id: 'finding', category: 'Security' },
      { affectedFiles: [] },
    );
    expect(evidence.hasPassingEvidence('REPRODUCTION')).toBe(false);
  });

  it('vetoes a regression even when the required checks pass', () => {
    const evidence = new EvidenceAggregator();
    evidence.addEvidence({ type: 'EXECUTION', source: 'tests', status: 'PASSED' });
    evidence.addEvidence({ type: 'REVIEW', source: 'reviewer', status: 'PASSED' });
    evidence.addEvidence({ type: 'REGRESSION', source: 'diff', status: 'FAILED' });
    expect(ResolutionPolicy.evaluate('Correctness', evidence).status).toBe('UNRESOLVED');
  });
});
