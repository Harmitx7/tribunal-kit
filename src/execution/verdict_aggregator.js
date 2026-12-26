// @ts-nocheck
'use strict';

/**
 * verdict_aggregator.js — Deterministic Governance Verdict Aggregator
 * ====================================================================
 * Phase 1I: Deterministic Verdict Aggregator & Monotonic Safety Invariants
 *
 * Core Directives:
 * 1. LLMs provide evidence and individual opinions; this deterministic engine decides the final state.
 * 2. Monotonic Safety: Uncertainty or errors can maintain or increase scrutiny, never silently decrease it.
 * 3. Fail-Closed: Unknown states or failures never become APPROVED.
 * 4. Deterministic checks always overrule conflicting LLM claims.
 */

const {
  AUTHORITATIVE_EXECUTION_MODES,
  EXECUTION_MODES,
  getTrustedReviewResult,
  getTrustedReviewRun,
} = require('./provider_adapter');
const { getTrustedDecision } = require('../system1/decision_engine');

const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/i;
const PROVENANCE_MODES = new Set([
  EXECUTION_MODES.LIVE_VERIFIED,
  EXECUTION_MODES.LOCAL_TRANSPORT,
]);

function isValidProvenanceForResult(result, trusted) {
  const prov = result?.provenance;
  if (!prov || typeof prov !== 'object') return false;
  if (typeof prov.reviewRunId !== 'string' || !prov.reviewRunId.trim()) return false;
  if (typeof prov.inputHash !== 'string' || !SHA256_HEX_REGEX.test(prov.inputHash)) return false;
  if (typeof prov.outputHash !== 'string' || !SHA256_HEX_REGEX.test(prov.outputHash)) return false;
  if (!trusted) return false;
  if (trusted.reviewRunId && trusted.reviewRunId !== prov.reviewRunId) return false;
  if (trusted.inputHash && trusted.inputHash !== prov.inputHash) return false;
  if (trusted.outputHash && trusted.outputHash !== prov.outputHash) return false;
  return true;
}

class VerdictAggregator {
  /**
   * Aggregates multiple ReviewerResult objects and optional deterministic checks
   * into an authoritative governance verdict.
   *
   * @param {Object} params
   * @param {Array<Object>} params.results - ReviewerResult[] from ReviewExecutor
   * @param {Array<Object>} [params.checks] - ImplementationCheck[] (deterministic facts)
   * @param {number} [params.tier=1] - Impact tier (0..3)
   * @param {Object} [params.decision] - DecisionPayload from evaluateDecision
   * @param {string} [params.reviewRunId] - Provenance ID
   * @param {Object} [params.reviewRun] - ReviewExecutor run object for runtime trust verification
   * @param {string} [params.candidateDigest] - Expected candidate digest binding
   * @param {boolean} [params.requireAuthoritativeGovernance=false] - Reject transport-only local HTTP runs
   * @param {Object} [params.confidence_decision] - Confidence decision
   * @returns {Object} AggregatedVerdictPayload
   */
  static aggregate(params = {}) {
    const results = Array.isArray(params.results) ? params.results : [];
    const checks = Array.isArray(params.checks) ? params.checks : [];
    const tier = typeof params.tier === 'number' ? params.tier : 1;
    const reviewRunId = params.reviewRunId || `agg_${Date.now()}`;
    const decision = params.decision || null;
    const expectedCandidateDigest = params.candidateDigest || null;
    const trustedRun = params.reviewRun ? getTrustedReviewRun(params.reviewRun) : null;

    const allFindings = [];
    const conflicts = [];
    const reviewersExecuted = [];
    const nonAuthoritativeReasons = [];
    let hasCritical = false;
    let hasHigh = false;
    let hasMedium = false;
    let hasLow = false;
    let hasError = false;
    let hasRejected = false;
    let hasWarning = false;
    let hasApproved = false;
    let hasUnverifiedProvenance = false;
    let hasTransportOnlyEndpoint = false;
    let allResultsLiveAuthoritative = results.length > 0;
    let allResultsProvenanceVerified = results.length > 0;
    let allResultsTransportVerified = results.length > 0;
    let providerIdentity = trustedRun ? trustedRun.provider : null;
    let endpointTrust = trustedRun ? trustedRun.endpointTrust : 'NONE';

    if (params.reviewRun && (!trustedRun || !PROVENANCE_MODES.has(trustedRun.executionMode))) {
      hasUnverifiedProvenance = true;
      allResultsLiveAuthoritative = false;
      allResultsProvenanceVerified = false;
      nonAuthoritativeReasons.push(
        `Review run ${reviewRunId} carries non-authoritative or untrusted execution mode (${trustedRun ? trustedRun.executionMode : 'UNVERIFIED'}).`,
      );
    }

    if (expectedCandidateDigest && trustedRun && trustedRun.candidateDigest !== expectedCandidateDigest) {
      hasUnverifiedProvenance = true;
      allResultsLiveAuthoritative = false;
      allResultsProvenanceVerified = false;
      nonAuthoritativeReasons.push(
        `CANDIDATE_CHANGED: Review run ${reviewRunId} was issued for a different candidate digest.`,
      );
    }

    if (trustedRun && trustedRun.executionMode === EXECUTION_MODES.LOCAL_TRANSPORT) {
      hasTransportOnlyEndpoint = true;
      allResultsLiveAuthoritative = false;
    }

    // 1. Ingest all reviewer results with unforgeable runtime trust & provenance validation
    for (const r of results) {
      if (!r || typeof r !== 'object') {
        hasUnverifiedProvenance = true;
        allResultsLiveAuthoritative = false;
        allResultsProvenanceVerified = false;
        allResultsTransportVerified = false;
        nonAuthoritativeReasons.push('Malformed or null reviewer result entry.');
        continue;
      }
      const revId = r.reviewerId || r.reviewer || 'unknown';

      const trusted = getTrustedReviewResult(r);
      const effectiveMode = trusted ? trusted.executionMode : r.executionMode || 'UNVERIFIED';
      // Without a provider there was nobody to ask, so this reviewer did not run.
      if (effectiveMode !== EXECUTION_MODES.UNCONFIGURED) reviewersExecuted.push(revId);
      if (!providerIdentity && trusted?.provider) providerIdentity = trusted.provider;
      if (endpointTrust === 'NONE' && trusted?.endpointTrust) endpointTrust = trusted.endpointTrust;

      const hasMockSignals =
        r.provider === 'mock' ||
        r.mock === true ||
        r.mockMode === true ||
        r.simulated === true ||
        effectiveMode === EXECUTION_MODES.MOCK_SIMULATED ||
        effectiveMode === EXECUTION_MODES.DRY_RUN ||
        effectiveMode === EXECUTION_MODES.FIXTURE_REPLAY ||
        effectiveMode === EXECUTION_MODES.SANDBOX_EVALUATION ||
        effectiveMode === EXECUTION_MODES.UNCONFIGURED ||
        effectiveMode === EXECUTION_MODES.HEURISTIC_FALLBACK;

      const provenanceValid = Boolean(
        !hasMockSignals &&
          trusted &&
          trusted.executionProvenanceAuthenticated &&
          PROVENANCE_MODES.has(trusted.executionMode) &&
          isValidProvenanceForResult(r, trusted) &&
          (!expectedCandidateDigest || trusted.candidateDigest === expectedCandidateDigest),
      );

      if (!provenanceValid) {
        hasUnverifiedProvenance = true;
        allResultsLiveAuthoritative = false;
        allResultsProvenanceVerified = false;
        allResultsTransportVerified = false;
        const mismatchReason =
          expectedCandidateDigest && trusted && trusted.candidateDigest !== expectedCandidateDigest
            ? 'candidateDigest mismatch'
            : `mode=${effectiveMode}, trusted=${Boolean(trusted)}`;
        nonAuthoritativeReasons.push(
          `Reviewer "${revId}" output lacks verified non-mock execution provenance (${mismatchReason}).`,
        );
      } else {
        if (!trusted.transportVerified) allResultsTransportVerified = false;
        if (trusted.executionMode === EXECUTION_MODES.LOCAL_TRANSPORT) {
          hasTransportOnlyEndpoint = true;
          allResultsLiveAuthoritative = false;
        } else if (!trusted.authoritative || !AUTHORITATIVE_EXECUTION_MODES.has(trusted.executionMode) || r.authoritative === false) {
          allResultsLiveAuthoritative = false;
        }
      }

      if (r.verdict === 'ERROR') hasError = true;
      if (r.verdict === 'REJECTED') hasRejected = true;
      if (r.verdict === 'WARNING') hasWarning = true;
      if (r.verdict === 'APPROVED') hasApproved = true;

      if (Array.isArray(r.findings)) {
        for (const f of r.findings) {
          const findingWithRev = { ...f, reviewer: revId };
          allFindings.push(findingWithRev);

          if (f.severity === 'CRITICAL') hasCritical = true;
          if (f.severity === 'HIGH') hasHigh = true;
          if (f.severity === 'MEDIUM') hasMedium = true;
          if (f.severity === 'LOW') hasLow = true;
        }
      }
    }

    // 2. Cross-check against deterministic execution facts
    for (const c of checks) {
      if (c && c.result === 'FAILED') {
        conflicts.push({
          type: 'DETERMINISTIC_CHECK_FAILED',
          description: `Deterministic check "${c.check || 'check'}" FAILED. Reviewer opinions cannot overrule deterministic failure.`,
          resolution: 'CHECK_FAILURE_ENFORCED',
        });
        hasCritical = true;
      }
    }

    // A check that was skipped, timed out or ran nothing proves nothing.
    const claimCorrectnessVerified =
      checks.length > 0 &&
      checks.every(
        c =>
          c &&
          c.passed !== false &&
          (c.result === 'PASSED' || (c.result === undefined && c.passed === true)),
      );

    // Verify Tier 0 Fast-Pass decision authenticity when 0 reviewers ran
    const trustedDecision = decision ? getTrustedDecision(decision) : null;
    const validTier0Decision = Boolean(
      results.length === 0 &&
        tier === 0 &&
        decision &&
        typeof decision === 'object' &&
        !Array.isArray(decision) &&
        trustedDecision &&
        trustedDecision.tier === 0 &&
        trustedDecision.tier_name === 'Fast-Pass' &&
        trustedDecision.escalated !== true &&
        decision.escalation !== true &&
        decision.authoritative !== false &&
        !hasCritical,
    );

    // 3. Detect non-authoritative / mock / unverified provenance conflict (cannot be masked by confidence)
    const governanceBlockedTransportOnly = Boolean(
      params.requireAuthoritativeGovernance === true && hasTransportOnlyEndpoint && !claimCorrectnessVerified,
    );

    if (hasUnverifiedProvenance || governanceBlockedTransportOnly) {
      const reasons = [...nonAuthoritativeReasons];
      if (governanceBlockedTransportOnly) {
        reasons.push(
          `Transport-only local endpoint (${endpointTrust}) cannot independently authorize governed writes without deterministic verification or human authority.`,
        );
      }
      conflicts.push({
        type: 'NON_AUTHORITATIVE_REVIEW_EXECUTION',
        description: reasons.join(' '),
        resolution: 'FAIL_CLOSED_REJECTED',
      });
    }

    // 4. Detect reviewer-to-reviewer conflicts
    if (hasApproved && (hasRejected || hasCritical || hasHigh)) {
      conflicts.push({
        type: 'REVIEWER_CONTRADICTION',
        description:
          'One or more reviewers approved the change while others flagged Critical/High severity risks or rejected it.',
        resolution: 'RESOLVED_TOWARD_GREATER_SCRUTINY',
      });
    }

    // 5. Determine verdict & explicit 5-layer trust separation
    let finalVerdict = 'APPROVED';
    let finalSeverity = 'INFO';
    let reason = '';

    if (hasUnverifiedProvenance) {
      finalVerdict = 'REJECTED';
      finalSeverity = 'CRITICAL';
      reason = `Fail-Closed Rejection: Mock, simulated, unconfigured, or unverified review execution cannot grant approval (${nonAuthoritativeReasons[0] || 'unverified execution'}).`;
    } else if (governanceBlockedTransportOnly) {
      finalVerdict = 'REJECTED';
      finalSeverity = 'CRITICAL';
      reason =
        'Fail-Closed Rejection: Local HTTP transport success without authoritative verification checks or human governance approval cannot grant authoritative approval.';
    } else if (results.length === 0) {
      if (validTier0Decision) {
        finalVerdict = 'APPROVED';
        finalSeverity = 'INFO';
        reason =
          'Fast-Pass (Tier 0) verified: Low-risk documentation/styling change with zero risk signals.';
      } else {
        finalVerdict = 'REJECTED';
        finalSeverity = 'CRITICAL';
        reason =
          tier === 0
            ? 'Fail-Closed Invariant: Missing, malformed, or forged Tier 0 Fast-Pass decision cannot bypass review.'
            : 'Fail-Closed Invariant: Zero reviewers executed for a change requiring audit.';
      }
    } else if (hasError) {
      finalVerdict = 'REJECTED';
      finalSeverity = 'CRITICAL';
      reason =
        'Fail-Closed Rejection: Reviewer execution encountered errors, timeouts, or schema failures.';
    } else if (hasCritical) {
      finalVerdict = 'REJECTED';
      finalSeverity = 'CRITICAL';
      reason = 'Rejected due to one or more CRITICAL security or logic findings.';
    } else if (hasHigh) {
      finalVerdict = 'REJECTED';
      finalSeverity = 'HIGH';
      reason = 'Rejected due to unmitigated HIGH severity findings.';
    } else if (hasRejected) {
      finalVerdict = 'REJECTED';
      finalSeverity = 'HIGH';
      reason = 'Rejected due to explicit reviewer rejection verdict.';
    } else if (hasMedium || hasWarning) {
      finalVerdict = 'WARNING';
      finalSeverity = 'MEDIUM';
      reason = 'Approved with warnings: Medium severity findings require developer review.';
    } else if (hasLow) {
      finalVerdict = 'WARNING';
      finalSeverity = 'LOW';
      reason = 'Approved with minor suggestions: Low severity improvements recommended.';
    } else {
      finalVerdict = 'APPROVED';
      finalSeverity = 'INFO';
      reason = `All ${reviewersExecuted.length} specialist reviewer(s) approved with zero findings.`;
    }

    const governanceAuthorized = Boolean(
      !hasUnverifiedProvenance &&
        !hasError &&
        !hasCritical &&
        !hasHigh &&
        !hasRejected &&
        (results.length > 0
          ? allResultsLiveAuthoritative && !hasTransportOnlyEndpoint && claimCorrectnessVerified
          : validTier0Decision),
    );

    const authoritative = Boolean(
      !hasUnverifiedProvenance &&
        !hasError &&
        (results.length > 0 ? allResultsLiveAuthoritative && !hasTransportOnlyEndpoint : validTier0Decision),
    );

    // 6. Epistemic Confidence Calculation (never overrides fail-closed rejection)
    let confidence = 'L1';
    if (hasUnverifiedProvenance || hasError || hasTransportOnlyEndpoint) {
      confidence = 'L3';
    } else if (params.confidence_decision) {
      if (params.confidence_decision.score >= 0.8) confidence = 'L1';
      else if (params.confidence_decision.score >= 0.5) confidence = 'L2';
      else confidence = 'L3';
    } else if (hasCritical || hasHigh) {
      confidence = 'L1';
    } else if (decision?.confidence) {
      confidence = decision.confidence;
    }

    return {
      verdict: finalVerdict,
      severity: finalSeverity,
      confidence,
      authoritative,
      executionMode: trustedRun
        ? trustedRun.executionMode
        : results.length === 0
          ? validTier0Decision
            ? 'DETERMINISTIC_TIER0'
            : EXECUTION_MODES.UNCONFIGURED
          : hasUnverifiedProvenance
            ? EXECUTION_MODES.MOCK_SIMULATED
            : hasTransportOnlyEndpoint
              ? EXECUTION_MODES.LOCAL_TRANSPORT
              : EXECUTION_MODES.LIVE_VERIFIED,
      trustSummary: {
        configuredProviderIdentity: providerIdentity,
        endpointTrust: results.length === 0 ? (validTier0Decision ? 'DETERMINISTIC_TIER0' : 'NONE') : endpointTrust,
        transportVerified: results.length > 0 ? allResultsTransportVerified : false,
        executionProvenanceAuthenticated:
          results.length > 0 ? allResultsProvenanceVerified && !hasUnverifiedProvenance : validTier0Decision,
        claimCorrectnessVerified: results.length > 0 ? claimCorrectnessVerified : validTier0Decision,
        governanceAuthorized,
      },
      reviewersExecuted,
      findingsCount: {
        total: allFindings.length,
        critical: allFindings.filter(f => f.severity === 'CRITICAL').length,
        high: allFindings.filter(f => f.severity === 'HIGH').length,
        medium: allFindings.filter(f => f.severity === 'MEDIUM').length,
        low: allFindings.filter(f => f.severity === 'LOW').length,
        info: allFindings.filter(f => f.severity === 'INFO').length,
      },
      findings: allFindings,
      conflicts,
      reason,
      provenance: {
        reviewRunId,
        decisionId: decision?.decision_id || null,
        candidateDigest: trustedRun?.candidateDigest || expectedCandidateDigest || null,
        tier,
        authoritative,
        timestamp: new Date().toISOString(),
      },
    };
  }
}

module.exports = {
  VerdictAggregator,
};
