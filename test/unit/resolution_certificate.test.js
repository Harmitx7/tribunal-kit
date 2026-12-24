'use strict';

const { ResolutionCertificate } = require('../../src/execution/resolution_certificate');
const { EvidenceAggregator } = require('../../src/execution/evidence_aggregator');

describe('ResolutionCertificate', () => {
  it('generates a valid certificate', () => {
    const aggregator = new EvidenceAggregator();
    aggregator.addEvidence({ type: 'EXECUTION', source: 'unit_tests', status: 'PASSED' });

    const params = {
      runId: 'run-1',
      findingFingerprint: 'f-123',
      originalRepositoryFingerprint: 'a'.repeat(64),
      correctedRepositoryFingerprint: 'b'.repeat(64),
      proposalHash: 'prop-1',
      reviewHash: 'c'.repeat(64),
      transactionHash: 'tx-1',
      aggregator,
      diff: {},
      finalVerdict: 'RESOLVED',
    };

    const cert = ResolutionCertificate.generate(params);

    expect(cert.certificateId).toMatch(/^CERT-/);
    expect(cert.certificateHash).toBeDefined();
    expect(cert.confidence).toBe('HIGH');
    expect(cert.evidence.length).toBe(1);
  });

  it('fails if provenance chain is broken', () => {
    const aggregator = new EvidenceAggregator();
    const params = {
      proposalHash: null, // broken chain
      transactionHash: 'tx-1',
      aggregator,
    };

    const cert = ResolutionCertificate.generate(params);
    expect(cert.status).toBe('PROVENANCE_INVALID');
  });

  it('rejects placeholder provenance for a resolved certificate', () => {
    const cert = ResolutionCertificate.generate({
      proposalHash: 'proposal',
      transactionHash: 'transaction',
      finalVerdict: 'RESOLVED',
      originalRepositoryFingerprint: 'mock-repo-hash',
      correctedRepositoryFingerprint: 'mock-repo-hash',
      reviewHash: 'review',
      aggregator: new EvidenceAggregator(),
    });
    expect(cert.status).toBe('PROVENANCE_INVALID');
  });
});
