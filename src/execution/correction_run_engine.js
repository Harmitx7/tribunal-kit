'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { AgentCorrectionEngine } = require('./agent_correction_engine');
const { ControlledWriteService } = require('./controlled_write_service');
const { FindingDiffEngine } = require('./finding_diff_engine');
const { CorrectionVerifier } = require('./correction_verifier');
const { ResolutionPolicy } = require('./resolution_policy');
const { ResolutionCertificate } = require('./resolution_certificate');
const { fingerprintWorkspace } = require('./workspace_provenance');
const { acquireOwnershipLock, releaseOwnershipLock, writeFileAtomic } = require('../utils/ownership_lock');
const { TribunalLedger } = require('../evidence');

function computeFingerprint(obj) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(obj || {}))
    .digest('hex');
}

/**
 * Phase 5B: Correction Run Engine
 * Orchestrates the closed-loop verification and adaptive governance pipeline.
 */
class CorrectionRunEngine {
  constructor(options = {}) {
    this.workspace =
      options.workspace || options.controlledWriteService?.workspaceRoot || process.cwd();
    const hasExplicitScope = Boolean(
      options.workspace ||
        options.controlledWriteService?.durableEnabled ||
        options.ledger ||
        options.ledgerDir ||
        options.durable,
    );
    this.durableEnabled = options.disablePersistence !== true && hasExplicitScope;
    this.runsDir = path.join(this.workspace, '.agent', 'correction-runs');
    this.ledger =
      options.ledger ||
      (!options.disableLedger && this.durableEnabled
        ? new TribunalLedger({ workspaceRoot: this.workspace, ledgerDir: options.ledgerDir })
        : null);
    this.controlledWriteService =
      options.controlledWriteService ||
      new ControlledWriteService({
        workspaceRoot: this.workspace,
        ledger: this.ledger,
        disableLedger: !this.durableEnabled,
      });
    this.correctionEngine = options.correctionEngine || new AgentCorrectionEngine();
    this.findingDiffEngine = options.findingDiffEngine || new FindingDiffEngine();
    this.fingerprintWorkspace = options.fingerprintWorkspace || fingerprintWorkspace;
    this.correctionVerifier =
      options.correctionVerifier ||
      new CorrectionVerifier({
        workspace: this.workspace,
        reviewExecutor: this.controlledWriteService.reviewExecutor,
        fingerprintWorkspace: this.fingerprintWorkspace,
        reproductionChecks: options.reproductionChecks,
        trustedReproductionCode: options.trustedReproductionCode,
      });

    // Limits
    this.maxIterations = options.maxIterations || 3;
    this.activeRuns = new Map();
  }

  _persistRun(runState) {
    if (!this.durableEnabled || !runState || !runState.runId) return;
    fs.mkdirSync(this.runsDir, { recursive: true });
    const runPath = path.join(this.runsDir, `${path.basename(String(runState.runId))}.json`);
    const lockHandle = acquireOwnershipLock(`${runPath}.lock`, {
      ttlMs: 10000,
      waitTimeoutMs: 5000,
      runtime: 'node',
      operation: 'correction-run-persist',
      containmentRoot: this.runsDir,
    });
    try {
      const serializable = {
        ...runState,
        fingerprints: {
          proposals: Array.from(runState.fingerprints?.proposals || []),
        },
      };
      writeFileAtomic(runPath, JSON.stringify(serializable, null, 2), {
        lockHandle,
        containmentRoot: this.runsDir,
        mode: 0o600,
      });
    } finally {
      releaseOwnershipLock(lockHandle);
    }
  }

  _getRunState(runId) {
    let runState = this.activeRuns.get(runId);
    if (!runState && this.durableEnabled && typeof runId === 'string') {
      const p = path.join(this.runsDir, `${path.basename(runId)}.json`);
      if (fs.existsSync(p)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
          parsed.fingerprints = {
            proposals: new Set(Array.isArray(parsed.fingerprints?.proposals) ? parsed.fingerprints.proposals : []),
          };
          this.activeRuns.set(runId, parsed);
          runState = parsed;
        } catch (_) {}
      }
    }
    return runState;
  }

  createRun(finding, initialRequest, originalVerdict) {
    const runId = `CR-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const runState = {
      runId,
      finding,
      initialRequest,
      originalVerdict,
      state: 'INITIALIZED',
      iteration: 0,
      history: [],
      // Loop control fingerprints
      fingerprints: {
        proposals: new Set(),
      },
      budget: {
        maxIterations: this.maxIterations,
      },
    };
    this.activeRuns.set(runId, runState);
    this._persistRun(runState);
    return runId;
  }

  _transition(runState, nextState) {
    const validTransitions = {
      INITIALIZED: ['ANALYZING', 'ABORTED'],
      ANALYZING: ['PLAN_READY', 'ESCALATED', 'ABORTED'],
      PLAN_READY: ['GOVERNANCE_PENDING', 'ESCALATED', 'ABORTED'],
      GOVERNANCE_PENDING: ['CORRECTION_APPLIED', 'ESCALATED', 'ABORTED'],
      CORRECTION_APPLIED: ['VERIFYING', 'ABORTED'],
      VERIFYING: ['RE_REVIEWING', 'ESCALATED', 'ABORTED'],
      RE_REVIEWING: ['COMPARING', 'ABORTED'],
      COMPARING: ['RESOLVED', 'PARTIALLY_RESOLVED', 'UNRESOLVED', 'ANALYZING', 'ESCALATED'],
      RESOLVED: [],
      PARTIALLY_RESOLVED: ['ANALYZING', 'ESCALATED'],
      UNRESOLVED: ['ANALYZING', 'ABORTED', 'ESCALATED'],
      ESCALATED: [],
      ABORTED: [],
    };

    if (!validTransitions[runState.state].includes(nextState)) {
      throw new Error(`Invalid state transition: ${runState.state} -> ${nextState}`);
    }
    runState.state = nextState;
    this._persistRun(runState);
  }

  /**
   * Plans the correction for a specific finding. (Phase 5C & 5E)
   */
  async planCorrection(runId, proposalContext) {
    const runState = this._getRunState(runId);
    if (!runState) throw new Error('Invalid runId');

    this._transition(runState, 'ANALYZING');

    if (runState.iteration >= runState.budget.maxIterations) {
      runState.escalationReason = 'Correction budget exhausted.';
      this._transition(runState, 'ESCALATED');
      return { status: runState.state, reason: runState.escalationReason };
    }

    runState.iteration++;

    // Call the AgentCorrectionEngine to build the enhanced plan
    const plan = this.correctionEngine.generateEnhancedPlan(runState.finding, proposalContext);

    const proposalFingerprint = computeFingerprint(plan);
    if (runState.fingerprints.proposals.has(proposalFingerprint)) {
      runState.escalationReason = 'LOOP_DETECTED: Identical correction proposal generated.';
      this._transition(runState, 'ESCALATED');
      return { status: runState.state, reason: runState.escalationReason };
    }
    runState.fingerprints.proposals.add(proposalFingerprint);

    runState.currentPlan = plan;
    this._transition(runState, 'PLAN_READY');
    return { status: runState.state, plan };
  }

  /**
   * Submits a planned correction via the ControlledWriteService (Phase 5B, 5T).
   */
  async executeCorrection(runId, proposedFiles) {
    const runState = this._getRunState(runId);
    if (!runState) throw new Error('Invalid runId');
    if (runState.state !== 'PLAN_READY')
      throw new Error(`Cannot execute in state: ${runState.state}`);

    this._transition(runState, 'GOVERNANCE_PENDING');

    // Hash binding for STALE_CORRECTION check (Phase 5P, 5Q)
    runState.proposalHash = computeFingerprint(proposedFiles);
    try {
      runState.originalRepositoryFingerprint = this.fingerprintWorkspace(this.workspace);
    } catch (error) {
      runState.escalationReason = `Cannot snapshot original workspace: ${error.message}`;
      this._transition(runState, 'ESCALATED');
      return { status: runState.state, reason: runState.escalationReason };
    }

    if (runState.finding.category === 'Security' && this.correctionVerifier.securityReproduction) {
      runState.reproductionBaseline =
        await this.correctionVerifier.securityReproduction.captureBaseline(
          runState.finding,
          runState.originalRepositoryFingerprint,
        );
    }

    const writeReq = {
      workspaceId: runState.initialRequest.workspaceId || 'ws_1',
      requestId: `REQ-${runId}-ITER-${runState.iteration}`,
      files: proposedFiles,
      reason: `Correction run ${runId} - ${runState.currentPlan.objective}`,
    };

    const writeResponse = await this.controlledWriteService.requestWrite(writeReq);

    if (writeResponse.status === 'REJECTED') {
      runState.escalationReason = 'Correction write request was REJECTED by governance.';
      this._transition(runState, 'ESCALATED');
      return {
        status: runState.state,
        reason: runState.escalationReason,
        feedback: writeResponse.correction,
      };
    }

    if (writeResponse.status === 'HUMAN_APPROVAL_REQUIRED') {
      runState.pendingWriteToken = writeResponse.token;
      runState.transactionId = writeResponse.transactionId;
      runState.affectedFiles = proposedFiles.map(file => file.path);
      if (
        this.controlledWriteService &&
        typeof this.controlledWriteService._computeProposalHash === 'function'
      ) {
        runState.writeProposalHash = this.controlledWriteService._computeProposalHash(proposedFiles);
      }
      this._persistRun(runState);
      return {
        status: runState.state,
        token: writeResponse.token,
        transactionId: writeResponse.transactionId,
        requiresHumanApproval: true,
        reason: 'Human Gate approval required before committing correction.',
      };
    }

    // Automatically commit if approved for the correction loop
    if (writeResponse.status === 'PENDING_COMMIT') {
      try {
        if (this.fingerprintWorkspace(this.workspace) !== runState.originalRepositoryFingerprint)
          throw new Error('Workspace changed after proposal review');
      } catch (error) {
        runState.escalationReason = `Cannot commit correction: ${error.message}`;
        this._transition(runState, 'ESCALATED');
        return { status: runState.state, reason: runState.escalationReason };
      }
      await this.controlledWriteService.commitWrite(writeResponse.token);
      runState.transactionId = writeResponse.transactionId;
      runState.affectedFiles = proposedFiles.map(file => file.path);
      try {
        runState.correctedRepositoryFingerprint = this.fingerprintWorkspace(this.workspace);
      } catch (error) {
        runState.snapshotError = error.message;
      }
      this._transition(runState, 'CORRECTION_APPLIED');
      return { status: runState.state, transactionId: writeResponse.transactionId };
    }

    runState.escalationReason = `Unexpected write status: ${writeResponse.status}`;
    this._transition(runState, 'ESCALATED');
    return { status: runState.state, reason: runState.escalationReason };
  }

  /**
   * Authorizes a suspended GOVERNANCE_PENDING correction via cryptographic Human Gate
   * approval and commits the pending write transaction.
   */
  async resumeAfterApproval(runId, approverId, signature, options = {}) {
    const runState = this._getRunState(runId);
    if (!runState) throw new Error('Invalid runId');
    if (runState.state !== 'GOVERNANCE_PENDING' || !runState.pendingWriteToken) {
      throw new Error(`Cannot resume correction in state: ${runState.state}`);
    }
    this.controlledWriteService.approveWrite(
      runState.pendingWriteToken,
      approverId,
      signature,
      options,
    );
    return this.commitApprovedCorrection(runId);
  }

  /**
   * Completes a correction suspended in GOVERNANCE_PENDING after human approval.
   */
  async commitApprovedCorrection(runId) {
    const runState = this._getRunState(runId);
    if (!runState) throw new Error('Invalid runId');
    if (runState.state !== 'GOVERNANCE_PENDING' || !runState.pendingWriteToken) {
      throw new Error(`Cannot commit approved correction in state: ${runState.state}`);
    }
    if (
      runState.writeProposalHash &&
      typeof this.controlledWriteService._getTokenState === 'function'
    ) {
      const tokState = this.controlledWriteService._getTokenState(runState.pendingWriteToken);
      if (tokState?.proposalHash && tokState.proposalHash !== runState.writeProposalHash) {
        runState.escalationReason = 'STALE_CORRECTION: Proposal hash mismatch detected before commit';
        this._transition(runState, 'ESCALATED');
        return { status: runState.state, reason: runState.escalationReason };
      }
    }
    if (this.fingerprintWorkspace(this.workspace) !== runState.originalRepositoryFingerprint) {
      runState.escalationReason = 'Workspace changed after proposal review';
      this._transition(runState, 'ESCALATED');
      return { status: runState.state, reason: runState.escalationReason };
    }
    const commitRes = await this.controlledWriteService.commitWrite(runState.pendingWriteToken);
    runState.transactionId = commitRes.transactionId || runState.transactionId;
    try {
      runState.correctedRepositoryFingerprint = this.fingerprintWorkspace(this.workspace);
    } catch (error) {
      runState.snapshotError = error.message;
    }
    this._transition(runState, 'CORRECTION_APPLIED');
    return { status: runState.state, transactionId: runState.transactionId };
  }

  /**
   * Verifies the correction (Phase 5F, 5G, 5I) and checks for regressions (Phase 5M).
   */
  async verifyCorrection(runId) {
    const runState = this._getRunState(runId);
    if (!runState) throw new Error('Invalid runId');
    if (runState.state !== 'CORRECTION_APPLIED')
      throw new Error(`Cannot verify in state: ${runState.state}`);

    this._transition(runState, 'VERIFYING');

    // 1. Run Verification Plan and targeted reviews (Phase 6F, 6G)
    // Now returns an EvidenceAggregator instance
    const aggregator = await this.correctionVerifier.verify(
      runState.finding,
      { ...runState.currentPlan, affectedFiles: runState.affectedFiles },
      runState.correctedRepositoryFingerprint,
      runState.reproductionBaseline,
    );

    this._transition(runState, 'RE_REVIEWING');

    this._transition(runState, 'COMPARING');

    const review = aggregator
      .getAllEvidence()
      .find(
        item =>
          item.type === 'REVIEW' &&
          item.status === 'PASSED' &&
          Array.isArray(item.details?.findings),
      );
    const diff = review
      ? this.findingDiffEngine.compare([runState.finding], review.details.findings)
      : null;
    runState.diff = diff;
    runState.reviewHash = review?.details?.reviewHash;

    // Add regression evidence
    if (!diff) {
      aggregator.addEvidence({
        type: 'REGRESSION',
        source: 'FindingDiffEngine',
        status: 'FAILED',
        details: { reason: 'Fresh review findings unavailable.' },
      });
    } else if (diff.regressed.length > 0 || diff.unresolved.length > 0) {
      aggregator.addEvidence({
        type: 'REGRESSION',
        source: 'FindingDiffEngine',
        status: 'FAILED',
        details: { regressed: diff.regressed, newCritical: diff.new },
      });
    } else {
      aggregator.addEvidence({
        type: 'REGRESSION',
        source: 'FindingDiffEngine',
        status: 'PASSED',
        details: { resolved: diff.resolved },
      });
    }

    // 2. Evaluate Resolution Policy (Phase 6K, 6L)
    let policyResult = ResolutionPolicy.evaluate(runState.finding.category, aggregator);
    let currentFingerprint;
    try {
      currentFingerprint = this.fingerprintWorkspace(this.workspace);
    } catch (_) {
      currentFingerprint = null;
    }
    if (
      (policyResult.status === 'RESOLVED' &&
        [
          runState.originalRepositoryFingerprint,
          runState.correctedRepositoryFingerprint,
          runState.reviewHash,
        ].some(value => typeof value !== 'string' || !/^[a-f0-9]{64}$/i.test(value))) ||
      (policyResult.status === 'RESOLVED' &&
        (currentFingerprint !== runState.correctedRepositoryFingerprint ||
          !review ||
          review.repositoryFingerprint !== runState.correctedRepositoryFingerprint ||
          aggregator
            .getAllEvidence()
            .filter(
              item =>
                item.type === 'EXECUTION' || item.type === 'STATIC' || item.type === 'REPRODUCTION',
            )
            .some(item => item.repositoryFingerprint !== runState.correctedRepositoryFingerprint)))
    ) {
      policyResult = {
        status: 'ESCALATED',
        reason: 'Verified repository and review provenance is unavailable.',
      };
    }

    if (policyResult.status === 'RESOLVED') {
      this._transition(runState, 'RESOLVED');
    } else if (policyResult.status === 'UNRESOLVED' || policyResult.status === 'ESCALATED') {
      runState.escalationReason = policyResult.reason;
      this._transition(runState, 'ESCALATED');
    }

    // 3. Generate Resolution Certificate (Phase 6N, 6O)
    const certificate = ResolutionCertificate.generate({
      runId,
      findingFingerprint: runState.finding.id,
      originalRepositoryFingerprint: runState.originalRepositoryFingerprint,
      correctedRepositoryFingerprint: runState.correctedRepositoryFingerprint,
      proposalHash: runState.proposalHash,
      reviewHash: runState.reviewHash,
      transactionHash: runState.transactionId,
      aggregator,
      diff,
      finalVerdict: runState.state,
    });

    runState.certificate = certificate;
    this._persistRun(runState);

    if (this.ledger) {
      const certDigest =
        certificate.certificateHash ||
        crypto.createHash('sha256').update(JSON.stringify(certificate)).digest('hex');
      const isResolved = runState.state === 'RESOLVED' && certificate.certificateHash;
      this.ledger.appendEvent(
        {
          evidenceClass: 'GOVERNED',
          domain: 'RESOLUTION',
          evidenceType: isResolved ? 'RESOLUTION_CERTIFIED' : 'RESOLUTION_ESCALATED',
          idempotencyKey: `cr:resolution:${runId}:${runState.iteration}`,
          workspace: { workspaceId: this.ledger.workspaceId },
          context: { runId, txId: runState.transactionId || null },
          execution: {
            executionMode: 'DETERMINISTIC_LOCAL',
            executionEnvironment: 'PRODUCTION_WORKSPACE',
            executionMethod: 'SYSTEM_TX',
            authoritative: Boolean(isResolved),
          },
          producer: { producerId: 'correction-run-engine', producerKind: 'SYSTEM' },
          verification: {
            verificationStatus: isResolved ? 'VERIFIED' : 'FAILED',
            verificationMethod: 'SYSTEM_2PC',
            checkOutcome: isResolved ? 'PASSED' : 'FAILED',
            oracleDigest: certDigest,
          },
          payload: {
            runId,
            status: runState.state,
            certificateId: certificate.certificateId || null,
            certificateHash: certificate.certificateHash || null,
            reason: runState.escalationReason || null,
          },
        },
        { trustedHandles: { system2pcProof: { verified: Boolean(isResolved) } } },
      );
    }

    return {
      status: runState.state,
      diff,
      evidence: aggregator.getAllEvidence(),
      certificate,
      reason: runState.escalationReason,
    };
  }
}

module.exports = { CorrectionRunEngine, computeFingerprint };
