'use strict';

const crypto = require('crypto');

/**
 * Phase 6N, 6O: Resolution Certificate
 * Cryptographically ties all evidence and provenance.
 */
class ResolutionCertificate {
  static generate(params) {
    const {
      runId,
      findingFingerprint,
      originalRepositoryFingerprint,
      correctedRepositoryFingerprint,
      proposalHash,
      reviewHash,
      transactionHash,
      aggregator,
      diff,
      finalVerdict,
    } = params;

    // Validate Provenance Chain (Phase 6O)
    if (!proposalHash || !transactionHash) {
      return { status: 'PROVENANCE_INVALID', reason: 'Missing link in provenance chain' };
    }
    if (
      finalVerdict === 'RESOLVED' &&
      [originalRepositoryFingerprint, correctedRepositoryFingerprint, reviewHash].some(
        value => typeof value !== 'string' || !/^[a-f0-9]{64}$/i.test(value),
      )
    ) {
      return {
        status: 'PROVENANCE_INVALID',
        reason: 'Missing or invalid repository or review fingerprint',
      };
    }

    const payload = {
      certificateId: `CERT-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
      runId,
      timestamp: new Date().toISOString(),
      findingFingerprint,
      originalRepositoryFingerprint,
      correctedRepositoryFingerprint,
      proposalHash,
      reviewHash,
      transactionHash,
      evidence: aggregator.getAllEvidence(),
      diff,
      finalVerdict,
      confidence: finalVerdict === 'RESOLVED' ? 'HIGH' : 'LOW',
    };

    payload.certificateHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(payload))
      .digest('hex');
    return payload;
  }
}

module.exports = { ResolutionCertificate };
