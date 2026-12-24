'use strict';

const { ValidationRunner } = require('./validation_runner');
const { EvidenceAggregator } = require('./evidence_aggregator');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { assertWithinRoot } = require('../utils/path_containment');
const { fingerprintWorkspace } = require('./workspace_provenance');
const { SecurityReproduction } = require('./security_reproduction');

/**
 * Phase 6F, 6G, 6H: Correction Verifier
 * Now acts as the Validation Selector and Executor.
 */
class CorrectionVerifier {
  constructor(options = {}) {
    this.workspace = options.workspace || process.cwd();
    this.validationRunner =
      options.validationRunner || new ValidationRunner({ workspaceRoot: this.workspace });
    this.reviewExecutor = options.reviewExecutor;
    this.fingerprintWorkspace = options.fingerprintWorkspace || fingerprintWorkspace;
    this.securityReproduction =
      options.securityReproduction ||
      new SecurityReproduction({
        workspace: this.workspace,
        fingerprintWorkspace: this.fingerprintWorkspace,
        validationRunner: this.validationRunner,
        checks: options.reproductionChecks,
        trustedCode: options.trustedReproductionCode,
      });
  }

  _buildValidationPlan(finding) {
    const checks = [];
    if (finding.category === 'Security' || finding.severity === 'CRITICAL') {
      checks.push({ type: 'STATIC', targetId: 'lint' });
      checks.push({ type: 'EXECUTION', targetId: 'unit_tests' });
    } else if (finding.category === 'Performance') {
      checks.push({ type: 'EXECUTION', targetId: 'unit_tests' });
    } else {
      checks.push({ type: 'EXECUTION', targetId: 'unit_tests' });
    }
    return checks;
  }

  async verify(finding, plan, expectedFingerprint, baseline) {
    const checks = this._buildValidationPlan(finding);
    const aggregator = new EvidenceAggregator();

    if (finding.category === 'Security') {
      const result = await this.securityReproduction.verifyCorrection(
        finding,
        baseline,
        expectedFingerprint,
      );
      aggregator.addEvidence({
        type: 'REPRODUCTION',
        source: 'SecurityReproduction',
        status: result.status,
        details: result,
        repositoryFingerprint: expectedFingerprint || 'UNKNOWN',
        findingFingerprint: finding.id || 'unknown',
      });
    }

    // 1. Run deterministic checks (Phase 6F, 6H)
    for (const check of checks) {
      if (check.type === 'EXECUTION' || check.type === 'STATIC' || check.type === 'REPRODUCTION') {
        let stable = false;
        let before = false;
        try {
          before =
            !!expectedFingerprint &&
            this.fingerprintWorkspace(this.workspace) === expectedFingerprint;
        } catch (_) {
          /* evidence without a readable snapshot cannot pass */
        }
        const result = await this.validationRunner.run(check.targetId);
        try {
          stable = before && this.fingerprintWorkspace(this.workspace) === expectedFingerprint;
        } catch (_) {
          /* evidence without a readable snapshot cannot pass */
        }

        let evidenceStatus = 'FAILED';
        if (result.status === 'PASSED' && stable) {
          evidenceStatus = 'PASSED';
        }

        aggregator.addEvidence({
          type: check.type,
          source: check.targetId,
          status: evidenceStatus,
          details: result,
          repositoryFingerprint: stable ? expectedFingerprint : 'UNKNOWN',
          findingFingerprint: finding.id || 'unknown',
        });
      }
    }

    // 2. Real Targeted Re-Review (Phase 6G)
    if (
      this.reviewExecutor &&
      expectedFingerprint &&
      Array.isArray(plan.affectedFiles) &&
      plan.affectedFiles.length
    ) {
      let reviewResult;
      try {
        if (this.fingerprintWorkspace(this.workspace) !== expectedFingerprint)
          throw new Error('Workspace changed before review');
        const code = plan.affectedFiles
          .map(file => {
            const target = assertWithinRoot(this.workspace, path.resolve(this.workspace, file));
            return `File: ${file}\n${fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '[deleted]'}`;
          })
          .join('\n\n');
        if (Buffer.byteLength(code) > 1024 * 1024) throw new Error('Review input exceeds limit');
        const response = await this.reviewExecutor.executeReview({
          task: `Re-review correction for finding: ${JSON.stringify(finding)}`,
          code,
        });
        const valid =
          Array.isArray(response.results) &&
          response.results.length > 0 &&
          response.results.every(
            result =>
              result.verdict === 'APPROVED' &&
              result.provider &&
              result.provider !== 'mock' &&
              Array.isArray(result.findings) &&
              /^[a-f0-9]{64}$/i.test(result.provenance?.inputHash || '') &&
              /^[a-f0-9]{64}$/i.test(result.provenance?.outputHash || ''),
          );
        const stable = this.fingerprintWorkspace(this.workspace) === expectedFingerprint;
        reviewResult = {
          status: valid && stable ? 'APPROVED' : 'REJECTED',
          findings: response.results.flatMap(result => result.findings || []),
          response,
          repositoryFingerprint: stable ? expectedFingerprint : 'UNKNOWN',
        };
        reviewResult.reviewHash = crypto
          .createHash('sha256')
          .update(
            JSON.stringify({ finding, code, repositoryFingerprint: expectedFingerprint, response }),
          )
          .digest('hex');
      } catch (error) {
        reviewResult = { status: 'REJECTED', findings: [], error: error.message };
      }
      aggregator.addEvidence({
        type: 'REVIEW',
        source: 'ReviewExecutor',
        status:
          reviewResult.status === 'APPROVED' && Array.isArray(reviewResult.findings)
            ? 'PASSED'
            : 'REJECTED',
        details: reviewResult,
        repositoryFingerprint: reviewResult.repositoryFingerprint,
        findingFingerprint: finding.id || 'unknown',
      });
    }

    return aggregator;
  }
}

module.exports = { CorrectionVerifier };
