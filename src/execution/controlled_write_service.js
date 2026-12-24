'use strict';

const crypto = require('crypto');
const fs = require('fs');
const _path = require('path');
const { assertWithinRoot } = require('../security/boundary');
const {
  acquireOwnershipLock,
  releaseOwnershipLock,
  writeFileAtomic,
} = require('../utils/ownership_lock');
const { TribunalLedger } = require('../evidence');
const TransactionManager = require('./transaction_manager');
const { WritePolicyEngine } = require('./write_policy_engine');
const { evaluateDecision, getTrustedDecision } = require('../system1/decision_engine');
const { ReviewExecutor } = require('./review_executor');
const { VerdictAggregator } = require('./verdict_aggregator');
const {
  getTrustedReviewRun,
  getTrustedReviewResult,
  AUTHORITATIVE_EXECUTION_MODES,
  EXECUTION_MODES,
} = require('./provider_adapter');

function computeSha256(data) {
  return crypto
    .createHash('sha256')
    .update(data || '', 'utf8')
    .digest('hex');
}

const { AgentCorrectionEngine } = require('./agent_correction_engine');

class ControlledWriteService {
  constructor(options = {}) {
    this.workspaceRoot = options.workspaceRoot || process.cwd();
    const hasExplicitScope = Boolean(
      options.workspaceRoot || options.workspace || options.agentDir || options.ledger || options.ledgerDir || options.durable,
    );
    this.durableEnabled = options.disablePersistence !== true && hasExplicitScope;
    this.agentDir = options.agentDir || _path.join(this.workspaceRoot, '.agent');
    this.cwDir = _path.join(this.agentDir, 'controlled-writes');
    this.tokensDir = _path.join(this.cwDir, 'tokens');
    this.consumedPath = _path.join(this.cwDir, 'consumed_tokens.json');
    this.consumedLockPath = _path.join(this.cwDir, 'consumed_tokens.lock');

    this.txManager =
      options.txManager ||
      new TransactionManager({
        workspace: this.workspaceRoot,
        agentDir: this.agentDir,
        ledger: options.ledger,
        ledgerDir: options.ledgerDir,
        disableLedger: options.disableLedger || !this.durableEnabled,
      });
    this.ledger =
      options.ledger ||
      (!options.disableLedger && this.durableEnabled
        ? new TribunalLedger({
            workspaceRoot: this.workspaceRoot,
            ledgerDir: options.ledgerDir,
          })
        : null);
    this.policyEngine = options.policyEngine || new WritePolicyEngine();
    this.reviewExecutor =
      options.reviewExecutor ||
      new ReviewExecutor({ repoRoot: this.workspaceRoot });
    this.correctionEngine = options.correctionEngine || new AgentCorrectionEngine();
    this.tokenTtlMs = options.tokenTtlMs !== undefined ? options.tokenTtlMs : 15 * 60 * 1000;
    const rawApprovers = Array.isArray(options.authorizedApprovers)
      ? options.authorizedApprovers
      : options.authorizedApprovers instanceof Set
        ? Array.from(options.authorizedApprovers)
        : process.env.TRIBUNAL_WRITE_APPROVERS
          ? process.env.TRIBUNAL_WRITE_APPROVERS.split(',')
          : null;
    this.authorizedApprovers = rawApprovers
      ? new Set(rawApprovers.map(a => String(a).trim().toLowerCase()).filter(Boolean))
      : null;
    this.custodyPath = _path.join(this.cwDir, 'custody_state.json');
    this.custodyLockPath = _path.join(this.cwDir, 'custody_state.lock');
    this.approvalSecret = options.approvalSecret || null;
    this.approvalPublicKey =
      options.approvalPublicKey || process.env.TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY || null;
    this.historicalApprovalPublicKeys = Array.isArray(options.historicalApprovalPublicKeys)
      ? Array.from(new Set(options.historicalApprovalPublicKeys.filter(k => typeof k === 'string' && k.trim())))
      : [];
    this.keyEpoch = Number.isInteger(options.keyEpoch) && options.keyEpoch >= 1 ? options.keyEpoch : 1;
    this.minValidKeyEpoch =
      Number.isInteger(options.minValidKeyEpoch) && options.minValidKeyEpoch >= 1
        ? options.minValidKeyEpoch
        : 1;
    this.rotatedAtMs = null;
    this.requireSignedApproval =
      options.requireSignedApproval === true || Boolean(this.approvalPublicKey && !this.approvalSecret);

    // Cache + durable store for write requests and consumed tokens
    this.activeRequests = new Map();
    this.consumedApprovalTokens = new Set();
    if (this.durableEnabled) {
      this._hydrateCustodyState();
      this._hydrateConsumedTokens();
    }
    this.activeKeyId = this._computeKeyFingerprint(this.approvalPublicKey || this.approvalSecret);
  }

  _computeKeyFingerprint(keyMaterial) {
    if (!keyMaterial || typeof keyMaterial !== 'string') return null;
    return computeSha256(keyMaterial.trim()).slice(0, 16);
  }

  _hydrateCustodyState() {
    if (!this.durableEnabled || !fs.existsSync(this.custodyPath)) return;
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(this.custodyPath, 'utf8'));
    } catch (err) {
      throw new Error(`ERR_CUSTODY_STATE_CORRUPT: Failed to parse ${this.custodyPath}: ${err.message}`);
    }
    if (!parsed || typeof parsed !== 'object') {
      throw new Error(`ERR_CUSTODY_STATE_CORRUPT: Invalid schema in ${this.custodyPath}`);
    }
    if (Number.isInteger(parsed.keyEpoch) && parsed.keyEpoch > this.keyEpoch) {
      this.keyEpoch = parsed.keyEpoch;
    }
    if (Number.isInteger(parsed.minValidKeyEpoch) && parsed.minValidKeyEpoch > this.minValidKeyEpoch) {
      this.minValidKeyEpoch = parsed.minValidKeyEpoch;
    }
    if (Number.isFinite(parsed.rotatedAtMs)) {
      this.rotatedAtMs = parsed.rotatedAtMs;
    }
    if (Array.isArray(parsed.historicalApprovalPublicKeys)) {
      this.historicalApprovalPublicKeys = Array.from(
        new Set([
          ...this.historicalApprovalPublicKeys,
          ...parsed.historicalApprovalPublicKeys.filter(k => typeof k === 'string' && k.trim()),
        ]),
      );
    }
  }

  _tokenStoragePath(token) {
    const safeHash = computeSha256(String(token)).slice(0, 32);
    return _path.join(this.tokensDir, `${safeHash}.json`);
  }

  _computePersistedStateDigest(state) {
    const { persistedDigest: _ignored, _committing: _comm, ...rest } = state;
    return computeSha256(JSON.stringify(rest));
  }

  _persistTokenState(state, existingLockHandle = null) {
    if (!this.durableEnabled || !state || !state.token) return;
    fs.mkdirSync(this.tokensDir, { recursive: true });
    const tokenPath = this._tokenStoragePath(state.token);
    const ownedLock =
      existingLockHandle ||
      acquireOwnershipLock(`${tokenPath}.lock`, {
        ttlMs: 10000,
        waitTimeoutMs: 5000,
        runtime: 'node',
        operation: 'cw-token-persist',
        containmentRoot: this.tokensDir,
      });
    try {
      const record = {
        ...state,
        persistedDigest: this._computePersistedStateDigest(state),
      };
      writeFileAtomic(tokenPath, JSON.stringify(record, null, 2), {
        lockHandle: ownedLock,
        containmentRoot: this.tokensDir,
        mode: 0o600,
      });
    } finally {
      if (!existingLockHandle) {
        releaseOwnershipLock(ownedLock);
      }
    }
  }

  _loadPersistedTokenState(token) {
    if (!this.durableEnabled || !token) return null;
    const filePath = this._tokenStoragePath(token);
    if (!fs.existsSync(filePath)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!parsed || parsed.token !== token) return null;
      const expected = this._computePersistedStateDigest(parsed);
      if (parsed.persistedDigest !== expected) {
        throw new Error('ControlledWriteService persisted token integrity mismatch');
      }
      const { persistedDigest: _ignored, ...cleanState } = parsed;
      this.activeRequests.set(token, cleanState);
      return cleanState;
    } catch (err) {
      if (err && err.message.includes('integrity mismatch')) throw err;
      throw new Error(`ERR_TOKEN_STATE_CORRUPT: Failed to parse token state (${err.message})`);
    }
  }

  _hydrateConsumedTokens() {
    if (!fs.existsSync(this.consumedPath)) return;
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(this.consumedPath, 'utf8'));
    } catch (err) {
      throw new Error(
        `ERR_CONSUMED_TOKENS_CORRUPT: Failed to parse ${this.consumedPath}: ${err.message}`,
      );
    }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.tokens)) {
      throw new Error(
        `ERR_CONSUMED_TOKENS_CORRUPT: Invalid schema in ${this.consumedPath}`,
      );
    }
    for (const t of parsed.tokens) {
      this.consumedApprovalTokens.add(t);
    }
  }

  _isTokenConsumed(token) {
    if (this.consumedApprovalTokens.has(token)) return true;
    if (!this.durableEnabled) return false;
    if (!fs.existsSync(this.consumedPath)) return false;
    fs.mkdirSync(this.cwDir, { recursive: true });
    const handle = acquireOwnershipLock(this.consumedLockPath, {
      ttlMs: 10000,
      waitTimeoutMs: 5000,
      runtime: 'node',
      operation: 'cw-check-consumed',
      containmentRoot: this.cwDir,
    });
    try {
      this._hydrateConsumedTokens();
      return this.consumedApprovalTokens.has(token);
    } finally {
      releaseOwnershipLock(handle);
    }
  }

  _markTokenConsumed(token) {
    this.consumedApprovalTokens.add(token);
    if (!this.durableEnabled) return;
    fs.mkdirSync(this.cwDir, { recursive: true });
    const handle = acquireOwnershipLock(this.consumedLockPath, {
      ttlMs: 10000,
      waitTimeoutMs: 5000,
      runtime: 'node',
      operation: 'cw-consume-token',
      containmentRoot: this.cwDir,
    });
    try {
      let existing = [];
      if (fs.existsSync(this.consumedPath)) {
        let parsed;
        try {
          parsed = JSON.parse(fs.readFileSync(this.consumedPath, 'utf8'));
        } catch (err) {
          throw new Error(
            `ERR_CONSUMED_TOKENS_CORRUPT: Refusing to overwrite corrupt ${this.consumedPath}: ${err.message}`,
          );
        }
        if (!parsed || !Array.isArray(parsed.tokens)) {
          throw new Error(`ERR_CONSUMED_TOKENS_CORRUPT: Invalid consumed token store`);
        }
        existing = parsed.tokens;
      }
      const merged = Array.from(new Set([...existing, ...Array.from(this.consumedApprovalTokens)]));
      writeFileAtomic(this.consumedPath, JSON.stringify({ tokens: merged }, null, 2), {
        lockHandle: handle,
        containmentRoot: this.cwDir,
        mode: 0o600,
      });
    } finally {
      releaseOwnershipLock(handle);
    }
  }

  _hasCryptoApprovalAuthority() {
    if (this.approvalPublicKey) {
      return Boolean(this.authorizedApprovers && this.authorizedApprovers.size > 0);
    }
    if (this.approvalSecret) {
      return true;
    }
    return false;
  }

  _getTokenState(token, context = {}) {
    if (!token || typeof token !== 'string') {
      throw new Error('Invalid or expired token');
    }
    let state = this.activeRequests.get(token);
    if (!state && this.durableEnabled) {
      state = this._loadPersistedTokenState(token);
    }
    if (!state) {
      throw new Error('Invalid or expired token');
    }
    if (state.status === 'COMMITTED') {
      throw new Error('Invalid or expired token: Token has already been committed');
    }
    if (state.status === 'REVOKED_KEY_ROTATION') {
      throw new Error('Security Violation: Token invalidated by custody key rotation.');
    }
    if (this.minValidKeyEpoch > 1 && Number.isInteger(state.keyEpoch) && state.keyEpoch < this.minValidKeyEpoch) {
      throw new Error(
        `Security Violation: Token belongs to rotated custody key epoch ${state.keyEpoch} (< minValidKeyEpoch ${this.minValidKeyEpoch}).`,
      );
    }
    if (this.rotatedAtMs && Number.isFinite(state.timestamp) && state.timestamp <= this.rotatedAtMs && !Number.isInteger(state.keyEpoch)) {
      throw new Error('Security Violation: Legacy token predates custody key rotation and is invalidated.');
    }
    if (this.tokenTtlMs > 0 && Date.now() - state.timestamp > this.tokenTtlMs) {
      this.activeRequests.delete(token);
      throw new Error('Invalid or expired token: Token expired');
    }
    if (state.request && state.request.sessionId) {
      if (!context.sessionId || context.sessionId !== state.request.sessionId) {
        throw new Error(
          `Security Violation: Session mismatch. Token belongs to session "${state.request.sessionId}", but caller context provided "${context.sessionId || 'none'}".`,
        );
      }
    }
    return state;
  }

  _validateRequest(req) {
    if (!req.workspaceId) throw new Error('Missing workspaceId');
    if (!req.files || !Array.isArray(req.files) || req.files.length === 0)
      throw new Error('Missing files array');

    const seenPaths = new Set();
    // Normalize and validate paths
    for (const f of req.files) {
      if (!['CREATE', 'MODIFY', 'DELETE'].includes(f.operation)) {
        throw new Error(`Unknown operation: ${f.operation}`);
      }
      if (!f.path || typeof f.path !== 'string') throw new Error('File path missing');

      if ((f.operation === 'CREATE' || f.operation === 'MODIFY') && typeof f.content !== 'string') {
        throw new Error(`File content must be a string for operation ${f.operation} on ${f.path}`);
      }

      const fullPath = assertWithinRoot(this.workspaceRoot, f.path);
      const normalizedKey = process.platform === 'win32' ? fullPath.toLowerCase() : fullPath;
      if (seenPaths.has(normalizedKey)) {
        throw new Error(`Duplicate file path in write request: ${f.path}`);
      }
      seenPaths.add(normalizedKey);
      f.fullPath = fullPath;
    }
  }

  _computeProposalHash(files) {
    // Sort files by path for deterministic hash
    const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));
    return computeSha256(JSON.stringify(sorted.map(f => [
      f.path, f.operation, computeSha256(f.content || ''), f.expectedHash || null,
    ])));
  }

  async requestWrite(req, options = {}) {
    if (this.requireSignedApproval) {
      req = { ...req, files: req.files?.map(file => ({ ...file })) };
    }
    this._validateRequest(req);
    if (this.requireSignedApproval) {
      for (const file of req.files) {
        if (file.operation !== 'CREATE') {
          file.expectedHash = computeSha256(fs.readFileSync(file.fullPath));
        }
      }
    }
    const dryRun = options.dryRun || false;

    const filePaths = req.files.map(f => f.path);
    const lines = req.files.reduce(
      (acc, f) => acc + (f.content ? f.content.split('\n').length : 0),
      0,
    );
    const proposalHash = this._computeProposalHash(req.files);

    // 1. Path Validation & Evidence Collection (via evaluateDecision)
    // 2. Impact Classification & Reviewer Selection
    const decision = evaluateDecision({
      task: req.reason || 'Agent requested write',
      files: filePaths,
      lines,
      repoRoot: this.workspaceRoot,
    });

    // 3. Write Policy Engine
    const policyResult = this.policyEngine.evaluate(req, decision);

    // 4. Execute Review if needed
    let reviewResults = [];
    let reviewRun = null;
    let reviewRunId = null;
    let verdict = null;
    const checks = Array.isArray(options.checks) ? options.checks : Array.isArray(req.checks) ? req.checks : [];

    if (policyResult.action === 'REVIEW_REQUIRED' || policyResult.action === 'DENY') {
      const reviewReq = {
        decision,
        code: req.files.map(f => `// ${f.path}\n${f.content || ''}`).join('\n\n'),
        task: req.reason,
        candidateDigest: proposalHash,
      };

      const res = await this.reviewExecutor.executeReview(reviewReq);
      reviewRun = res;
      reviewResults = res.results;
      reviewRunId = res.reviewRunId;

      // 5. Deterministic Verdict with candidate digest binding
      const aggregated = VerdictAggregator.aggregate({
        results: reviewResults,
        checks,
        tier: decision.tier,
        decision,
        reviewRunId,
        reviewRun: res,
        candidateDigest: proposalHash,
      });
      verdict = aggregated;
    } else {
      // Tier 0 ALLOW (requires verified Tier 0 decision from DecisionEngine)
      verdict = VerdictAggregator.aggregate({
        results: [],
        checks,
        tier: decision.tier,
        decision,
      });
    }

    const trustedDecision = getTrustedDecision(decision);
    const trustedRun = reviewRun ? getTrustedReviewRun(reviewRun) : null;
    const allProvenanceVerified =
      policyResult.action === 'ALLOW'
        ? Boolean(trustedDecision && trustedDecision.tier === 0 && !trustedDecision.escalated)
        : Boolean(
            trustedRun &&
              trustedRun.executionProvenanceAuthenticated &&
              trustedRun.candidateDigest === proposalHash &&
              Array.isArray(reviewResults) &&
              reviewResults.length > 0 &&
              reviewResults.every(r => {
                const t = getTrustedReviewResult(r);
                return (
                  t &&
                  t.executionProvenanceAuthenticated &&
                  t.candidateDigest === proposalHash &&
                  (t.executionMode === EXECUTION_MODES.LIVE_VERIFIED ||
                    t.executionMode === EXECUTION_MODES.LOCAL_TRANSPORT)
                );
              }),
          );

    const hasAuthoritativeCloudAndChecks =
      policyResult.action === 'ALLOW'
        ? Boolean(trustedDecision && trustedDecision.tier === 0 && !trustedDecision.escalated)
        : Boolean(
            allProvenanceVerified &&
              verdict.trustSummary?.claimCorrectnessVerified &&
              trustedRun?.authoritative &&
              reviewResults.every(r => {
                const t = getTrustedReviewResult(r);
                return t && t.authoritative && AUTHORITATIVE_EXECUTION_MODES.has(t.executionMode);
              }),
          );

    const hasCryptoAuthority = this._hasCryptoApprovalAuthority();
    const verdictOpinionPassed = verdict.verdict === 'APPROVED' || verdict.verdict === 'WARNING';

    // Transport success & SHA-256 hashes from arbitrary local HTTP / unverified LLM CANNOT auto-authorize writes
    let status = 'REJECTED';
    let requiresHumanApproval = false;
    let isAuthoritative = false;

    if (policyResult.action === 'ALLOW') {
      if (hasAuthoritativeCloudAndChecks && verdict.verdict === 'APPROVED') {
        isAuthoritative = true;
        requiresHumanApproval = Boolean(this.requireSignedApproval || policyResult.requiresHumanApproval);
        status = requiresHumanApproval ? 'HUMAN_APPROVAL_REQUIRED' : 'PENDING_COMMIT';
      }
    } else if (allProvenanceVerified && verdictOpinionPassed) {
      if (hasAuthoritativeCloudAndChecks && !policyResult.requiresHumanApproval && !this.requireSignedApproval) {
        isAuthoritative = true;
        status = 'PENDING_COMMIT';
      } else if (hasCryptoAuthority) {
        requiresHumanApproval = true;
        status = 'HUMAN_APPROVAL_REQUIRED';
        isAuthoritative = Boolean(hasAuthoritativeCloudAndChecks);
      } else {
        // Unauthenticated local HTTP or model opinion without crypto human gate authority fails closed
        status = 'REJECTED';
        requiresHumanApproval = false;
        isAuthoritative = false;
      }
    }

    let correction = null;
    if (status === 'REJECTED') {
      correction = this.correctionEngine.generateCorrection(req, verdict, policyResult);
    }

    const token = `tok_${crypto.randomBytes(24).toString('hex')}`;
    const txId = `tx_${crypto.randomBytes(8).toString('hex')}`;

    const state = {
      token,
      transactionId: txId,
      request: req,
      decision,
      policyResult,
      verdict,
      proposalHash,
      status,
      correction,
      requiresHumanApproval,
      nonAuthoritative: !isAuthoritative,
      humanApproval: null,
      provenance: {
        requestHash: computeSha256(JSON.stringify(req)),
        proposalHash,
        decisionHash: computeSha256(JSON.stringify(decision)),
        reviewRunId,
      },
      keyEpoch: this.keyEpoch,
      keyId: this.activeKeyId,
      timestamp: Date.now(),
    };

    if (!dryRun) {
      this.activeRequests.set(token, state);
      this._persistTokenState(state);
      if (this.ledger) {
        try {
          this.ledger.appendEvent(
            {
              evidenceClass: 'GOVERNED',
              domain: 'WRITE_TX',
              evidenceType: 'WRITE_INTENT',
              idempotencyKey: `cw:intent:${token}`,
              workspace: { workspaceId: this.ledger.workspaceId },
              context: { txId, runId: reviewRunId || null },
              execution: {
                executionMode: state.nonAuthoritative ? 'UNCONFIGURED' : 'DETERMINISTIC_LOCAL',
                executionEnvironment: 'PRODUCTION_WORKSPACE',
                executionMethod: 'SYSTEM_TX',
                authoritative: false,
              },
              producer: { producerId: 'controlled-write-service', producerKind: 'RUNTIME' },
              verification: {
                verificationStatus: 'OBSERVED',
                verificationMethod: 'SYSTEM_2PC',
                checkOutcome: status === 'REJECTED' ? 'FAILED' : 'PASSED',
                oracleDigest: proposalHash,
              },
              payload: {
                requestId: req.requestId,
                txId,
                status,
                requiresHumanApproval,
                files: filePaths,
                proposalHash,
              },
            },
            { allowDowngradeAdvisory: true, trustedHandles: { system2pcProof: { verified: !state.nonAuthoritative } } },
          );
        } catch (_) {}
      }
    }

    if (dryRun) {
      return {
        requestId: req.requestId,
        status: 'NOT EXECUTED - DRY RUN',
        verdict: verdict.verdict,
        policy: policyResult.action,
        impact: decision.tier_name,
        files: filePaths,
        correction,
      };
    }

    // If APPROVED and no human approval needed, we can auto-commit if the API flow expects it,
    // but the prompt implies we might want to return the token for commit.
    // Let's just return the state so caller can commit.
    return {
      requestId: req.requestId,
      transactionId: txId,
      token,
      status,
      verdict: verdict.verdict,
      requiresHumanApproval,
      authoritative: isAuthoritative,
      files: filePaths,
      correction,
      provenance: state.provenance,
    };
  }

  previewWrite(token, context = {}) {
    const state = this._getTokenState(token, context);

    return {
      files: state.request.files.map(f => ({ path: f.path, operation: f.operation })),
      impactTier: state.decision.tier_name,
      policyDecision: state.policyResult.action,
      approvalRequirements: state.requiresHumanApproval ? 'HUMAN_APPROVAL_REQUIRED' : 'NONE',
      verdict: state.verdict.verdict,
      findings: state.verdict.findings || [],
      ...(this.requireSignedApproval && {
        approval: {
          algorithm: 'ed25519',
          proposalHash: state.proposalHash,
          requestHash: state.provenance.requestHash,
          files: state.request.files.map(file => ({
            path: file.path, operation: file.operation,
            contentHash: computeSha256(file.content || ''),
            preimageHash: file.expectedHash || null,
          })),
        },
      }),
    };
  }

  approveWrite(token, approverId, signature, options = {}) {
    if (this.requireSignedApproval && (!this.approvalPublicKey || !this.authorizedApprovers?.size)) {
      throw new Error('Authenticated human approval is unavailable.');
    }
    let tokenLock = null;
    if (this.durableEnabled && token) {
      fs.mkdirSync(this.tokensDir, { recursive: true });
      const tokenPath = this._tokenStoragePath(token);
      tokenLock = acquireOwnershipLock(`${tokenPath}.lock`, {
        ttlMs: 10000,
        waitTimeoutMs: 5000,
        runtime: 'node',
        operation: 'cw-approve',
        containmentRoot: this.tokensDir,
      });
    }
    try {
      return this._approveWriteLocked(token, approverId, signature, options, tokenLock);
    } finally {
      if (tokenLock) releaseOwnershipLock(tokenLock);
    }
  }

  _approveWriteLocked(token, approverId, signature, options = {}, tokenLock = null) {
    const state = this._getTokenState(token, options);

    if (this._isTokenConsumed(token)) {
      throw new Error('Replay Violation: Approval token has already been consumed.');
    }
    if (state.status !== 'HUMAN_APPROVAL_REQUIRED') {
      throw new Error('Approval not required or already approved/rejected');
    }
    if (state.nonAuthoritative && !this._hasCryptoApprovalAuthority()) {
      throw new Error('Cannot approve non-authoritative or rejected write request without cryptographic human gate.');
    }
    if (state.verdict?.verdict === 'REJECTED') {
      throw new Error('Cannot approve non-authoritative or rejected write request.');
    }
    if (options.expiresAt !== undefined) {
      const expMs = typeof options.expiresAt === 'number' ? options.expiresAt : Date.parse(options.expiresAt);
      if (!Number.isFinite(expMs) || expMs <= Date.now()) {
        throw new Error('Security Violation: Approval envelope has expired.');
      }
    }

    if (!approverId || typeof approverId !== 'string' || !approverId.trim()) {
      throw new Error('Invalid or missing approverId');
    }

    const trimmedApprover = approverId.trim().toLowerCase();
    // Anti-Self-Authorization Invariant (Domain E/B): AI agents and automated callers cannot self-approve writes requiring human approval
    let isAgentApprover =
      trimmedApprover === 'ai' ||
      trimmedApprover === 'agent' ||
      trimmedApprover === 'mcp_client' ||
      trimmedApprover === 'mcp' ||
      trimmedApprover === 'automated' ||
      trimmedApprover === 'bot' ||
      trimmedApprover === 'unknown' ||
      trimmedApprover.startsWith('agent-') ||
      trimmedApprover.startsWith('ai-');

    if (!isAgentApprover) {
      try {
        const { resolveAgent } = require('./canonical_registry');
        if (resolveAgent(trimmedApprover, {}, this.workspaceRoot)) {
          isAgentApprover = true;
        }
      } catch (_) {}
    }

    if (isAgentApprover) {
      throw new Error(
        'Security Violation: AI agents and automated callers cannot self-approve writes requiring human approval.',
      );
    }

    if (this.authorizedApprovers && this.authorizedApprovers.size > 0) {
      if (!this.authorizedApprovers.has(trimmedApprover)) {
        throw new Error(
          `Security Violation: Approver "${approverId}" is not in the authorized approvers allowlist.`,
        );
      }
    }

    if (state.requiresHumanApproval) {
      if (!signature || typeof signature !== 'string' || !signature.trim()) {
        throw new Error(
          'Security Violation: Human approval requires a valid, non-empty confirmation signature.',
        );
      }
      if (!this.approvalPublicKey && !this.approvalSecret) {
        throw new Error(
          'Security Violation: Cryptographic human approval authority (approvalPublicKey or approvalSecret) is not configured; caller-supplied identity strings cannot approve writes.',
        );
      }
      if (this.requireSignedApproval || this.approvalPublicKey) {
        if (!this.authorizedApprovers || this.authorizedApprovers.size === 0) {
          throw new Error('Authenticated human approval requires non-empty authorizedApprovers allowlist.');
        }
        const key = crypto.createPublicKey(this.approvalPublicKey);
        const message = Buffer.from(JSON.stringify([
          token, trimmedApprover, state.proposalHash, state.provenance.requestHash, state.policyResult.action,
        ]));
        if (key.asymmetricKeyType !== 'ed25519' || !/^[A-Za-z0-9+/]{86}==$/.test(signature.trim()) ||
            !crypto.verify(null, message, key, Buffer.from(signature.trim(), 'base64'))) {
          throw new Error('Security Violation: Cryptographic signature verification failed for human approval.');
        }
      } else if (this.approvalSecret) {
        const expectedSig = crypto
          .createHmac('sha256', this.approvalSecret)
          .update(`${token}:${trimmedApprover}:${state.proposalHash}`)
          .digest('hex');
        const provided = signature.trim();
        if (!/^[0-9a-f]{64}$/.test(provided) || !crypto.timingSafeEqual(
          Buffer.from(provided, 'hex'), Buffer.from(expectedSig, 'hex'),
        )) {
          throw new Error(
            'Security Violation: Cryptographic signature verification failed for human approval.',
          );
        }
      }
    }

    state.humanApproval = {
      approverId: approverId.trim(),
      signature: signature ? signature.trim() : null,
      cryptographicVerified: true,
      workspaceRoot: this.workspaceRoot,
      proposalHash: state.proposalHash,
      keyEpoch: this.keyEpoch,
      keyId: this.activeKeyId,
      scheme: (this.requireSignedApproval || this.approvalPublicKey) ? 'ED25519' : 'HMAC_SHA256',
      timestamp: Date.now(),
    };
    state.nonAuthoritative = false;
    state.status = 'PENDING_COMMIT';
    this._markTokenConsumed(token);
    this._persistTokenState(state, tokenLock);

    if (this.ledger) {
      this.ledger.appendEvent(
        {
          evidenceClass: 'GOVERNED',
          domain: 'APPROVAL',
          evidenceType: 'WRITE_APPROVAL',
          idempotencyKey: `cw:approval:${token}`,
          workspace: { workspaceId: this.ledger.workspaceId },
          context: { txId: state.transactionId, runId: state.provenance?.reviewRunId || null },
          execution: {
            executionMode: 'DETERMINISTIC_LOCAL',
            executionEnvironment: 'PRODUCTION_WORKSPACE',
            executionMethod: 'HUMAN_ACTION',
            authoritative: true,
          },
          producer: { producerId: state.humanApproval.approverId, producerKind: 'HUMAN' },
          verification: {
            verificationStatus: 'VERIFIED',
            verificationMethod: 'CRYPTOGRAPHIC_HUMAN_SIGNATURE',
            checkOutcome: 'PASSED',
            oracleDigest: state.proposalHash,
          },
          authorization: {
            required: true,
            granted: true,
            authorityType: this.requireSignedApproval ? 'HUMAN_SIGNED' : 'TOKEN_CAPABILITY',
            approverId: state.humanApproval.approverId,
            approvalId: token,
            candidateDigest: state.proposalHash,
            signatureVerified: true,
          },
          payload: {
            requestId: state.request.requestId,
            txId: state.transactionId,
            approverId: state.humanApproval.approverId,
            proposalHash: state.proposalHash,
            keyEpoch: state.humanApproval.keyEpoch,
            keyId: state.humanApproval.keyId,
            scheme: state.humanApproval.scheme,
            signatureDigest: state.humanApproval.signature
              ? computeSha256(state.humanApproval.signature)
              : null,
          },
        },
        { trustedHandles: { humanApprovalProof: { verified: true } } },
      );
    }
    return { status: state.status };
  }

  /**
   * Rotates approval signing/verification custody keys, revoking unconsumed pre-rotation tokens
   * while preserving public-key verification of historical asymmetric approvals and ledger chains.
   * @param {object} [options]
   */
  rotateApprovalAuthority(options = {}) {
    const hasNewPub = typeof options.approvalPublicKey === 'string' && options.approvalPublicKey.trim().length > 0;
    const hasNewSecret = typeof options.approvalSecret === 'string' && options.approvalSecret.trim().length > 0;
    if (!hasNewPub && !hasNewSecret) {
      throw new Error('rotateApprovalAuthority requires a non-empty approvalPublicKey or approvalSecret.');
    }
    const priorKeyId = this.activeKeyId;
    const priorKeyEpoch = this.keyEpoch;
    if (this.approvalPublicKey && (!hasNewPub || this.approvalPublicKey.trim() !== options.approvalPublicKey.trim())) {
      this.historicalApprovalPublicKeys = Array.from(
        new Set([...this.historicalApprovalPublicKeys, this.approvalPublicKey]),
      );
    }
    if (hasNewPub) {
      this.approvalPublicKey = options.approvalPublicKey;
    }
    if (hasNewSecret) {
      this.approvalSecret = options.approvalSecret;
      if (!hasNewPub) {
        this.requireSignedApproval = options.requireSignedApproval === true;
      }
    } else if (hasNewPub && options.clearSecret !== false) {
      this.approvalSecret = null;
      this.requireSignedApproval = true;
    }

    this.keyEpoch += 1;
    this.minValidKeyEpoch = this.keyEpoch;
    this.rotatedAtMs = Date.now();
    this.activeKeyId = this._computeKeyFingerprint(this.approvalPublicKey || this.approvalSecret);

    const revokedTokens = [];
    if (options.invalidateUnconsumedTokens !== false) {
      for (const [tok, st] of this.activeRequests.entries()) {
        if (st && st.status !== 'COMMITTED' && (!Number.isInteger(st.keyEpoch) || st.keyEpoch < this.minValidKeyEpoch)) {
          st.status = 'REVOKED_KEY_ROTATION';
          this._markTokenConsumed(tok);
          this._persistTokenState(st);
          revokedTokens.push(tok);
        }
      }
      if (this.durableEnabled && fs.existsSync(this.tokensDir)) {
        for (const fname of fs.readdirSync(this.tokensDir)) {
          if (!fname.endsWith('.json')) continue;
          const fpath = _path.join(this.tokensDir, fname);
          try {
            const parsed = JSON.parse(fs.readFileSync(fpath, 'utf8'));
            if (
              parsed &&
              parsed.token &&
              parsed.status !== 'COMMITTED' &&
              parsed.status !== 'REVOKED_KEY_ROTATION' &&
              (!Number.isInteger(parsed.keyEpoch) || parsed.keyEpoch < this.minValidKeyEpoch)
            ) {
              const { persistedDigest: _ignored, ...clean } = parsed;
              clean.status = 'REVOKED_KEY_ROTATION';
              this._markTokenConsumed(clean.token);
              this._persistTokenState(clean);
              if (!revokedTokens.includes(clean.token)) {
                revokedTokens.push(clean.token);
              }
            }
          } catch (_) {}
        }
      }
    }

    if (this.durableEnabled) {
      fs.mkdirSync(this.cwDir, { recursive: true });
      const lock = acquireOwnershipLock(this.custodyLockPath, {
        ttlMs: 10000,
        waitTimeoutMs: 5000,
        runtime: 'node',
        operation: 'cw-rotate-custody',
        containmentRoot: this.cwDir,
      });
      try {
        writeFileAtomic(
          this.custodyPath,
          JSON.stringify(
            {
              version: 1,
              keyEpoch: this.keyEpoch,
              minValidKeyEpoch: this.minValidKeyEpoch,
              activeKeyId: this.activeKeyId,
              rotatedAtMs: this.rotatedAtMs,
              reason: options.reason || 'key_rotation',
              historicalApprovalPublicKeys: this.historicalApprovalPublicKeys,
            },
            null,
            2,
          ),
          { lockHandle: lock, containmentRoot: this.cwDir, mode: 0o600 },
        );
      } finally {
        releaseOwnershipLock(lock);
      }
    }

    if (this.ledger) {
      const rotDigest = computeSha256(
        `${priorKeyId || 'none'}:${this.activeKeyId || 'none'}:${this.keyEpoch}:${this.rotatedAtMs}`,
      );
      this.ledger.appendEvent(
        {
          evidenceClass: 'GOVERNED',
          domain: 'WRITE_TX',
          evidenceType: 'CUSTODY_KEY_ROTATED',
          idempotencyKey: `cw:key-rotate:${this.keyEpoch}:${rotDigest.slice(0, 12)}`,
          workspace: { workspaceId: this.ledger.workspaceId },
          execution: {
            executionMode: 'DETERMINISTIC_LOCAL',
            executionEnvironment: 'PRODUCTION_WORKSPACE',
            executionMethod: 'SYSTEM_TX',
            authoritative: true,
          },
          producer: { producerId: 'controlled-write-service', producerKind: 'RUNTIME' },
          verification: {
            verificationStatus: 'VERIFIED',
            verificationMethod: 'SYSTEM_2PC',
            checkOutcome: 'PASSED',
            oracleDigest: rotDigest,
          },
          payload: {
            priorKeyEpoch,
            priorKeyId,
            newKeyEpoch: this.keyEpoch,
            newKeyId: this.activeKeyId,
            revokedTokenCount: revokedTokens.length,
            reason: options.reason || 'key_rotation',
          },
        },
        { trustedHandles: { system2pcProof: { verified: true } } },
      );
    }

    return {
      priorKeyEpoch,
      priorKeyId,
      newKeyEpoch: this.keyEpoch,
      newKeyId: this.activeKeyId,
      revokedTokensCount: revokedTokens.length,
    };
  }

  /**
   * Verifies historical approval records across key rotations using active or historical public keys
   * alongside intact ledger history.
   * @param {object} tokenStateOrRecord
   */
  verifyHistoricalApprovalProof(tokenStateOrRecord) {
    if (!tokenStateOrRecord || typeof tokenStateOrRecord !== 'object') {
      return { verified: false, reason: 'missing_record' };
    }
    const approval = tokenStateOrRecord.humanApproval;
    if (!approval || !approval.signature || !approval.approverId) {
      return { verified: false, reason: 'missing_signature_metadata' };
    }
    const sigBuf = Buffer.from(String(approval.signature).trim(), 'base64');
    const message = Buffer.from(
      JSON.stringify([
        tokenStateOrRecord.token,
        approval.approverId.trim().toLowerCase(),
        tokenStateOrRecord.proposalHash,
        tokenStateOrRecord.provenance?.requestHash,
        tokenStateOrRecord.policyResult?.action,
      ]),
    );
    const candidateKeys = Array.from(
      new Set([this.approvalPublicKey, ...this.historicalApprovalPublicKeys].filter(Boolean)),
    );
    for (const pem of candidateKeys) {
      try {
        const key = crypto.createPublicKey(pem);
        if (key.asymmetricKeyType === 'ed25519' && crypto.verify(null, message, key, sigBuf)) {
          const matchedKeyId = this._computeKeyFingerprint(pem);
          if (approval.keyId && matchedKeyId !== approval.keyId) continue;
          return {
            verified: true,
            keyId: matchedKeyId,
            keyEpoch: approval.keyEpoch || null,
            rotated: Boolean(approval.keyId && approval.keyId !== this.activeKeyId),
          };
        }
      } catch (_) {}
    }
    return { verified: false, reason: 'signature_or_key_unverified' };
  }

  generateApprovalSignature(token, approverId, context = {}) {
    if (this.requireSignedApproval || !this.approvalSecret) {
      throw new Error('No approvalSecret configured on ControlledWriteService.');
    }
    const state = this._getTokenState(token, context);
    const crypto = require('crypto');
    return crypto
      .createHmac('sha256', this.approvalSecret)
      .update(`${token}:${approverId.trim().toLowerCase()}:${state.proposalHash}`)
      .digest('hex');
  }

  async commitWrite(token, options = {}) {
    const state = this._getTokenState(token, options);

    if (state._committing || state.status === 'COMMITTING') {
      throw new Error('Replay Violation: Concurrent commit on same approval token rejected.');
    }
    if (state.status !== 'PENDING_COMMIT') {
      throw new Error(`Cannot commit write in status '${state.status}': must be PENDING_COMMIT`);
    }
    const hasHumanCryptoApproval = Boolean(state.humanApproval && state.humanApproval.cryptographicVerified);
    if (
      state.nonAuthoritative ||
      state.verdict?.verdict === 'REJECTED' ||
      (state.verdict?.authoritative === false && !hasHumanCryptoApproval)
    ) {
      throw new Error('Cannot commit non-authoritative or rejected write request.');
    }
    if (
      (this.requireSignedApproval || !state.verdict?.authoritative) &&
      (!hasHumanCryptoApproval ||
        this.policyEngine.evaluate(state.request, state.decision).action !== state.policyResult.action)
    ) {
      throw new Error('Authenticated approval is missing or write policy changed.');
    }

    // TOCTOU Protection
    // 1. Verify hash binds
    const currentProposalHash = this._computeProposalHash(state.request.files);
    if (currentProposalHash !== state.proposalHash) {
      state.status = 'STALE_REVIEW';
      this._persistTokenState(state);
      throw new Error('STALE_REVIEW: The requested files or content have changed since review.');
    }

    const commitIdemKey = `cw:commit:${token}`;
    const commitLogicalDigest = computeSha256(
      `${state.request.requestId}:${state.transactionId}:${state.proposalHash}`,
    );
    if (this.ledger) {
      let idemRes = this.ledger.reserveIdempotency({
        idempotencyKey: commitIdemKey,
        logicalDigest: commitLogicalDigest,
        domain: 'WRITE_TX',
        evidenceType: 'WRITE_COMMIT',
        producerId: 'controlled-write-service',
      });
      if (idemRes.status === 'DUPLICATE_COMMITTED') {
        throw new Error('Invalid or expired token: Replay Violation — commit already finalized in ledger.');
      }
      if (idemRes.status === 'DUPLICATE_RESERVED') {
        // Check if prior holder crashed before TX finalized (no live tx.lock and no WRITE_COMMIT in ledger)
        if (!this.txManager._isLocked() || this.txManager._isStaleLock()) {
          this.txManager.recover();
          idemRes = this.ledger.reserveIdempotency({
            idempotencyKey: commitIdemKey,
            logicalDigest: commitLogicalDigest,
            domain: 'WRITE_TX',
            evidenceType: 'WRITE_COMMIT',
            producerId: 'controlled-write-service',
            allowRetryAfterAbort: true,
          });
          // Re-reserve cleanly by updating stale reservation after recover() ONLY if prior attempt didn't commit
          if (idemRes.status === 'DUPLICATE_RESERVED') {
            this.ledger.completeIdempotency(commitIdemKey, commitLogicalDigest, {
              status: 'ABORTED',
              error: 'Recovered interrupted cw commit reservation',
            });
            idemRes = this.ledger.reserveIdempotency({
              idempotencyKey: commitIdemKey,
              logicalDigest: commitLogicalDigest,
              domain: 'WRITE_TX',
              evidenceType: 'WRITE_COMMIT',
              producerId: 'controlled-write-service',
              allowRetryAfterAbort: true,
            });
          }
        } else {
          throw new Error('Replay Violation: Concurrent commit on same approval token reserved in ledger.');
        }
      }
    }

    state._committing = true;
    state.status = 'COMMITTING';
    this._persistTokenState(state);
    // 2. Lock and Validate File existence & Original hashes if any
    try {
      this.txManager.begin();

      // Prepare
      for (const f of state.request.files) {
        const currentPath = assertWithinRoot(this.workspaceRoot, f.path);
        if (currentPath !== f.fullPath) throw new Error('Write target changed since preview.');
        if (f.operation !== 'CREATE' && f.expectedHash) {
          const actual = computeSha256(fs.readFileSync(currentPath));
          if (actual !== f.expectedHash) throw new Error(`CONFLICT: Hash mismatch for ${f.path}`);
        }
        if (f.operation === 'CREATE') {
          if (fs.existsSync(f.fullPath)) {
            throw new Error(`CONFLICT: File already exists: ${f.path}`);
          }
          this.txManager.prepareWrite(f.path, f.content);
        } else if (f.operation === 'MODIFY') {
          if (!fs.existsSync(f.fullPath)) {
            throw new Error(`CONFLICT: File does not exist: ${f.path}`);
          }
          this.txManager.prepareWrite(f.path, f.content);
        } else if (f.operation === 'DELETE') {
          if (!fs.existsSync(f.fullPath)) {
            throw new Error(`CONFLICT: File does not exist: ${f.path}`);
          }
          this.txManager.prepareDelete(f.path);
        }
      }

      // Validate & Commit
      const txId = this.txManager.activeTxId;
      this.txManager.validate();
      this.txManager.commit();

      state._committing = false;
      state.status = 'COMMITTED';
      state.committedAt = Date.now();
      state.committedTxId = txId;
      this._persistTokenState(state);
      this._markTokenConsumed(token);
      this.activeRequests.delete(token); // remove from active RAM cache

      if (this.ledger) {
        this.ledger.completeIdempotency(commitIdemKey, commitLogicalDigest, {
          status: 'COMMITTED',
          eventId: `evt_cw_${txId}`,
          segmentId: 'tx-delegated',
          writerSeq: 0,
        });
      }

      return {
        requestId: state.request.requestId,
        transactionId: txId,
        status: 'COMMITTED',
        verdict: state.verdict.verdict,
        files: state.request.files.map(f => f.path),
        provenance: state.provenance,
      };
    } catch (err) {
      let rollbackErr = null;
      if (this.txManager.state !== 'IDLE' && this.txManager.state !== 'ROLLED_BACK') {
        try {
          this.txManager.rollback();
        } catch (rErr) {
          rollbackErr = rErr;
        }
      }
      state._committing = false;
      state.status = rollbackErr ? 'ROLLBACK_CONFLICT' : 'ERROR';
      this._persistTokenState(state);
      if (this.ledger) {
        try {
          this.ledger.completeIdempotency(commitIdemKey, commitLogicalDigest, {
            status: 'ABORTED',
            error: rollbackErr ? rollbackErr.message : err.message,
          });
        } catch (compErr) {
          console.warn(`[controlled_write] Failed to record ABORTED idempotency state: ${compErr.message}`);
        }
      }
      if (rollbackErr) {
        throw rollbackErr;
      }
      throw err;
    } finally {
      state._committing = false;
    }
  }
}

module.exports = {
  ControlledWriteService,
  computeSha256,
};
