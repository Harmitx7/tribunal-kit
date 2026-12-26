// @ts-nocheck
'use strict';

/**
 * evolution/engine.js — Controlled Self-Evolution Engine for Tribunal Kit
 * =======================================================================
 * System-1 Capability 4:
 * Governs the proposal-driven evolution of reviewer routing, context weights,
 * heuristics, skill idioms, and regression fixtures while strictly enforcing:
 *
 * 1. The Human Gate: No evolution can silently deploy without human approval.
 * 2. Trust Boundaries: Protected security boundaries, execution policies, and
 *    package integrity validation can NEVER automatically evolve.
 * 3. Anti-Self-Poisoning: Follows strict evidence hierarchy:
 *    VERIFIED_TEST_RESULT > DETERMINISTIC_TELEMETRY > REPRODUCIBLE_PATTERN > REVIEWER_CLAIM
 *    Proposals based solely on unverified LLM claims are rejected.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { validateResourceId, assertWithinRoot } = require('../security/boundary');
const { validateLexicalPath } = require('../utils/path_containment');
const { computeRepositoryId } = require('../system1/repository_cache_contract');
const { TribunalLedger, buildCanonicalEnvelope } = require('../evidence');

function _resolveEvolutionLedger(agentDir, options = {}) {
  if (options.ledger) return options.ledger;
  if (options.disableLedger) return null;
  const resolvedAgentDir = path.resolve(agentDir);
  const wsRoot =
    options.workspaceRoot ||
    (path.basename(resolvedAgentDir) === '.agent'
      ? path.dirname(resolvedAgentDir)
      : resolvedAgentDir);
  try {
    return new TribunalLedger({
      workspaceRoot: wsRoot,
      ledgerDir: options.ledgerDir,
    });
  } catch (error) {
    if (options.requireLedger) {
      throw new Error(`The evidence ledger cannot be opened, so this run changed nothing: ${error.message}`);
    }
    return null;
  }
}

const DEFAULT_MAX_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

const AUTOMATED_APPROVER_EXACT = new Set([
  'ai',
  'agent',
  'system',
  'bot',
  'automated',
  'unknown',
  'script',
  'ci',
  'mcp',
  'mcp_client',
  'codex',
  'claude',
  'gemini',
  'autopromote',
  'auto-promote',
]);

const AUTOMATED_APPROVER_SUBSTRINGS = [
  'autopromote',
  'auto-promote',
  'auto_promote',
  'coevolution gate',
  'ci gate',
  'automated',
  'autonomous',
  'mcp_',
  'agent-',
  'ai-',
  '-agent',
];

const SKILL_TARGET_REGEX = /^skills\/([a-zA-Z0-9_-]+)\/SKILL\.md$/;

function computeProposalCandidateDigest(proposal) {
  if (!proposal || typeof proposal !== 'object') {
    throw new Error('Cannot compute digest of invalid proposal.');
  }
  const canonical = {
    proposal_id: proposal.proposal_id || null,
    target: proposal.target || null,
    target_file: proposal.target_file || null,
    current_behavior: proposal.current_behavior || null,
    observed_evidence: proposal.observed_evidence || null,
    proposed_change: proposal.proposed_change || null,
    expected_effect: proposal.expected_effect || null,
    evidence_type: proposal.evidence_type || null,
    tests_required: Array.isArray(proposal.tests_required) ? proposal.tests_required : [],
    regression_requirements: Array.isArray(proposal.regression_requirements)
      ? proposal.regression_requirements
      : [],
    policy_version: 2,
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

function resolveContainedSkillTarget(targetFile, agentDir = path.join(process.cwd(), '.agent')) {
  if (!targetFile || typeof targetFile !== 'string') {
    throw new Error('Security Violation: Skill evolution proposal missing target_file.');
  }
  const trimmed = targetFile.trim();
  const normalized = trimmed.replace(/\\/g, '/');

  // Strict lexical & containment checks before any filesystem access
  validateLexicalPath(normalized);
  const match = normalized.match(SKILL_TARGET_REGEX);
  if (!match) {
    throw new Error(
      `Security Violation: Skill evolution target_file "${targetFile}" must strictly match skills/<skill-id>/SKILL.md inside .agent/.`,
    );
  }
  const skillId = validateResourceId(match[1]);

  const resolvedAgentDir = path.resolve(agentDir);
  const skillsRoot = path.join(resolvedAgentDir, 'skills');
  const resolvedTarget = path.resolve(skillsRoot, skillId, 'SKILL.md');

  // Check ancestor symlinks/junctions before touching or creating directories
  const ancestors = [
    resolvedAgentDir,
    skillsRoot,
    path.join(skillsRoot, skillId),
    resolvedTarget,
  ];
  for (const seg of ancestors) {
    if (fs.existsSync(seg)) {
      const lst = fs.lstatSync(seg);
      if (lst.isSymbolicLink()) {
        throw new Error(
          `Security Violation: Symlink detected along skill evolution path "${seg}". Symlink targets are forbidden.`,
        );
      }
    }
  }

  return assertWithinRoot(skillsRoot, resolvedTarget);
}

function resolveAgentWorkspaceRoot(agentDir = path.join(process.cwd(), '.agent')) {
  const resolvedAgentDir = path.resolve(agentDir);
  return path.dirname(resolvedAgentDir);
}

function resolveWorkspaceIdentity(agentDir = path.join(process.cwd(), '.agent')) {
  const workspaceRoot = resolveAgentWorkspaceRoot(agentDir);
  let realWorkspace = workspaceRoot;
  try {
    if (fs.existsSync(workspaceRoot)) realWorkspace = fs.realpathSync(workspaceRoot);
  } catch (_) {}
  try {
    const repoId = computeRepositoryId(realWorkspace);
    return crypto
      .createHash('sha256')
      .update(`${repoId}:${realWorkspace}`, 'utf8')
      .digest('hex');
  } catch (_) {
    return crypto.createHash('sha256').update(realWorkspace, 'utf8').digest('hex');
  }
}

function computeEvolutionPolicyDigest() {
  const canonicalPolicy = {
    policy_version: 2,
    skill_target_regex: SKILL_TARGET_REGEX.source,
    allowed_targets: Array.from(ALLOWED_TARGETS).sort(),
    forbidden_targets: Array.from(FORBIDDEN_TARGETS).sort(),
    evidence_hierarchy: EVIDENCE_HIERARCHY,
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonicalPolicy), 'utf8').digest('hex');
}

function normalizeTargetRelPath(targetFile) {
  if (!targetFile || typeof targetFile !== 'string') return null;
  return targetFile.trim().replace(/\\/g, '/');
}

function _isProhibitedAgentIdentity(approverName) {
  if (!approverName || typeof approverName !== 'string') return true;
  const trimmed = approverName.trim();
  if (trimmed.length < 2 || /[\r\n\0]/.test(trimmed)) return true;
  const lower = trimmed.toLowerCase();
  if (
    AUTOMATED_APPROVER_EXACT.has(lower) ||
    AUTOMATED_APPROVER_SUBSTRINGS.some(sub => lower.includes(sub))
  ) {
    return true;
  }
  const agentsDir = path.resolve(__dirname, '..', '..', '.agent', 'agents');
  if (/^[a-z0-9-]+$/.test(lower) && fs.existsSync(path.join(agentsDir, `${lower}.md`))) {
    return true;
  }
  return false;
}

function assertAuthorizedHumanApprover(approverName, options = {}) {
  if (options.automated === true || options.humanVerified === false) {
    throw new Error(
      'Security Violation: Automated or unverified callers cannot approve evolution proposals.',
    );
  }
  if (!approverName || typeof approverName !== 'string' || !approverName.trim()) {
    throw new Error('Human approval requires an explicit approver identifier.');
  }
  const trimmed = approverName.trim();
  if (trimmed.length < 2 || /[\r\n\0]/.test(trimmed)) {
    throw new Error('Security Violation: Invalid human approver identifier.');
  }
  if (_isProhibitedAgentIdentity(trimmed)) {
    throw new Error(
      `Security Violation: Automated/agent identity "${approverName}" cannot approve evolution proposals. Explicit Human Gate approval required.`,
    );
  }
  return trimmed;
}

function resolveHumanApprovalAuthority(options = {}) {
  const approvalPublicKey =
    options.approvalPublicKey || process.env.TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY || null;
  const approvalSecret = options.approvalSecret || null;
  const rawApprovers = Array.isArray(options.authorizedApprovers)
    ? options.authorizedApprovers
    : options.authorizedApprovers instanceof Set
      ? Array.from(options.authorizedApprovers)
      : process.env.TRIBUNAL_WRITE_APPROVERS
        ? process.env.TRIBUNAL_WRITE_APPROVERS.split(',')
        : [];
  const authorizedApprovers = new Set(
    rawApprovers.map(a => String(a).trim().toLowerCase()).filter(Boolean),
  );
  const controlledWriteService = options.controlledWriteService || null;
  const writeToken = options.writeToken || null;
  return {
    approvalPublicKey,
    approvalSecret,
    authorizedApprovers,
    controlledWriteService,
    writeToken,
    hasAsymmetric: Boolean(approvalPublicKey && authorizedApprovers.size > 0),
    hasHmac: Boolean(approvalSecret && authorizedApprovers.size > 0),
    hasWriteBridge: Boolean(
      controlledWriteService &&
        writeToken &&
        controlledWriteService.requireSignedApproval === true &&
        typeof controlledWriteService.previewWrite === 'function',
    ),
  };
}

function buildEvolutionApprovalPayload(proposal, approverId, agentDir, options = {}) {
  if (!proposal || typeof proposal !== 'object') {
    throw new Error('Integrity Violation: Missing evolution proposal.');
  }
  validateResourceId(proposal.proposal_id);
  const approvalId = validateResourceId(String(options.approvalId || ''));
  const normalizedApprover = assertAuthorizedHumanApprover(approverId, options).toLowerCase();
  const candidateDigest = computeProposalCandidateDigest(proposal);
  const targetRel = normalizeTargetRelPath(proposal.target_file);
  const workspaceId = resolveWorkspaceIdentity(agentDir);
  const policyDigest = computeEvolutionPolicyDigest();
  const issuedAtMs = Number(options.issuedAt);
  const expiresAtMs = Number(options.expiresAt);
  if (!Number.isFinite(issuedAtMs) || !Number.isFinite(expiresAtMs)) {
    throw new Error('Security Violation: Approval envelope requires numeric issuedAt and expiresAt timestamps.');
  }
  return Buffer.from(
    JSON.stringify([
      'EVO_APPROVAL_V2',
      approvalId,
      proposal.proposal_id,
      candidateDigest,
      proposal.target,
      targetRel,
      workspaceId,
      policyDigest,
      normalizedApprover,
      issuedAtMs,
      expiresAtMs,
    ]),
    'utf8',
  );
}

function _getLocksDir(agentDir = path.join(process.cwd(), '.agent')) {
  return path.join(path.resolve(agentDir), 'evolution', 'locks');
}

function _getTxDir(agentDir = path.join(process.cwd(), '.agent')) {
  return path.join(path.resolve(agentDir), 'evolution', 'tx');
}

function _getConsumedJournalPath(agentDir) {
  const dir = _getLocksDir(agentDir);
  return assertWithinRoot(dir, path.join(dir, 'consumed_approvals.json'));
}

function _assertNoSymlinkSegments(segments) {
  for (const seg of segments) {
    if (fs.existsSync(seg)) {
      const st = fs.lstatSync(seg);
      if (st.isSymbolicLink()) {
        throw new Error(`Security Violation: Symlink detected along evolution path "${seg}".`);
      }
    }
  }
}

function _readConsumedJournal(agentDir) {
  const journalPath = _getConsumedJournalPath(agentDir);
  if (!fs.existsSync(journalPath)) {
    return { consumedApprovals: {}, appliedProposals: {} };
  }
  const raw = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Integrity Violation: Corrupted evolution approval journal.');
  }
  return {
    consumedApprovals: raw.consumedApprovals && typeof raw.consumedApprovals === 'object' ? raw.consumedApprovals : {},
    appliedProposals: raw.appliedProposals && typeof raw.appliedProposals === 'object' ? raw.appliedProposals : {},
  };
}

const {
  acquireOwnershipLock,
  releaseOwnershipLock,
  writeFileAtomic,
} = require('../utils/ownership_lock');

function _withConsumedJournalLock(agentDir, fn) {
  const resolvedAgentDir = path.resolve(agentDir);
  const journalPath = _getConsumedJournalPath(resolvedAgentDir);
  const locksDir = _getLocksDir(resolvedAgentDir);
  _assertNoSymlinkSegments([resolvedAgentDir, path.join(resolvedAgentDir, 'evolution'), locksDir]);
  if (!fs.existsSync(locksDir)) {
    fs.mkdirSync(locksDir, { recursive: true });
  }
  const lockPath = assertWithinRoot(locksDir, path.join(locksDir, 'consumed_approvals.lock'));
  const handle = acquireOwnershipLock(lockPath, {
    ttlMs: 10000,
    waitTimeoutMs: 5000,
    runtime: 'node',
    operation: 'evolution-consumed-journal',
    containmentRoot: locksDir,
  });
  try {
    return fn(journalPath, handle);
  } finally {
    releaseOwnershipLock(handle);
  }
}

function _acquireEvolutionLock(agentDir, proposalId) {
  validateResourceId(proposalId);
  const resolvedAgentDir = path.resolve(agentDir);
  const evoDir = path.join(resolvedAgentDir, 'evolution');
  const locksDir = _getLocksDir(resolvedAgentDir);
  _assertNoSymlinkSegments([resolvedAgentDir, evoDir, locksDir]);
  if (!fs.existsSync(locksDir)) {
    fs.mkdirSync(locksDir, { recursive: true });
  }
  const lockPath = assertWithinRoot(locksDir, path.join(locksDir, `${proposalId}.lock`));
  _assertNoSymlinkSegments([lockPath]);
  try {
    const handle = acquireOwnershipLock(lockPath, {
      ttlMs: 15000,
      waitTimeoutMs: 0,
      runtime: 'node',
      operation: 'evolution-proposal',
      containmentRoot: locksDir,
      metadata: { proposalId },
    });
    return {
      ...handle,
      ownerNonce: handle.owner.nonce,
    };
  } catch (err) {
    if (
      err &&
      err.code &&
      (err.code === 'ERR_LOCK_TIMEOUT' ||
        err.code === 'ERR_LOCK_HELD_BY_LIVE_PROCESS' ||
        err.code === 'ERR_LOCK_LIVENESS_UNVERIFIED' ||
        err.code === 'ERR_LOCK_HELD_REMOTE_HOST')
    ) {
      throw new Error(
        `Concurrent Approval Conflict: Evolution proposal "${proposalId}" is already locked by an active operation.`,
      );
    }
    throw err;
  }
}

function _releaseEvolutionLock(lockHandle) {
  if (!lockHandle || !lockHandle.lockPath) return;
  try {
    if (lockHandle.owner) {
      releaseOwnershipLock(lockHandle);
    }
  } catch (_) {}
}

function _verifyEvolutionAuthorization(proposal, approverName, agentDir, options = {}, existingApproval = null) {
  const authority = resolveHumanApprovalAuthority(options);

  if (authority.hasWriteBridge && !options.signature) {
    const cws = authority.controlledWriteService;
    const state = cws.activeRequests?.get(authority.writeToken) || cws._getTokenState?.(authority.writeToken);
    if (
      !state ||
      state.status !== 'PENDING_COMMIT' ||
      !state.humanApproval?.cryptographicVerified ||
      state.humanApproval.workspaceRoot !== resolveAgentWorkspaceRoot(agentDir)
    ) {
      throw new Error(
        'Security Violation: ControlledWriteService approval bridge failed verification.',
      );
    }
    const bridgeApprover = assertAuthorizedHumanApprover(state.humanApproval.approverId, options);
    if (!authority.authorizedApprovers.size || !authority.authorizedApprovers.has(bridgeApprover.toLowerCase())) {
      if (!cws.authorizedApprovers?.has(bridgeApprover.toLowerCase())) {
        throw new Error(`Security Violation: Bridge approver "${bridgeApprover}" not authorized.`);
      }
    }
    return {
      approval_id: existingApproval?.approval_id || `APR-${crypto.randomBytes(8).toString('hex')}`,
      approved_by: bridgeApprover,
      approval_channel: 'CONTROLLED_WRITE_SERVICE_BRIDGE',
      auth_scheme: 'CONTROLLED_WRITE_ED25519',
      workspace_id: resolveWorkspaceIdentity(agentDir),
      policy_digest: computeEvolutionPolicyDigest(),
      candidate_digest: computeProposalCandidateDigest(proposal),
      issued_at: state.humanApproval.timestamp,
      expires_at: state.humanApproval.timestamp + (cws.tokenTtlMs || DEFAULT_MAX_APPROVAL_TTL_MS),
      signature: state.humanApproval.signature,
    };
  }

  if (!authority.hasAsymmetric && !authority.hasHmac) {
    throw new Error(
      'ERR_HUMAN_AUTHORIZATION_UNAVAILABLE: Cryptographic human approval authority (approvalPublicKey/approvalSecret and authorizedApprovers) is not configured; refusing to simulate approval.',
    );
  }

  const effectiveApprover = assertAuthorizedHumanApprover(
    existingApproval?.approved_by || approverName,
    options,
  );
  const lowerApprover = effectiveApprover.toLowerCase();
  if (!authority.authorizedApprovers.has(lowerApprover)) {
    throw new Error(
      `Security Violation: Approver "${effectiveApprover}" is not in the authorizedApprovers allowlist.`,
    );
  }

  const signature = existingApproval?.signature || options.signature;
  if (!signature || typeof signature !== 'string' || !signature.trim()) {
    throw new Error(
      'Security Violation: Evolution approval requires a valid cryptographic signature; identity strings alone are rejected.',
    );
  }

  const approvalId = existingApproval?.approval_id || options.approvalId;
  const issuedAtRaw = existingApproval?.issued_at ?? options.issuedAt;
  const expiresAtRaw = existingApproval?.expires_at ?? options.expiresAt;
  const issuedAtMs = typeof issuedAtRaw === 'number' ? issuedAtRaw : Date.parse(String(issuedAtRaw));
  const expiresAtMs = typeof expiresAtRaw === 'number' ? expiresAtRaw : Date.parse(String(expiresAtRaw));
  const now = Date.now();
  const maxTtl = options.maxApprovalTtlMs || DEFAULT_MAX_APPROVAL_TTL_MS;

  if (!approvalId) {
    throw new Error('Security Violation: Approval envelope missing approvalId.');
  }
  if (!Number.isFinite(issuedAtMs) || !Number.isFinite(expiresAtMs)) {
    throw new Error('Security Violation: Approval envelope missing valid issuedAt / expiresAt.');
  }
  if (issuedAtMs > now + 5000) {
    throw new Error('Security Violation: Approval envelope issuedAt is in the future.');
  }
  if (expiresAtMs <= now) {
    throw new Error('Security Violation: Approval envelope has expired.');
  }
  if (expiresAtMs - issuedAtMs > maxTtl || expiresAtMs <= issuedAtMs) {
    throw new Error('Security Violation: Approval envelope expiry exceeds policy bounds.');
  }

  const expectedWorkspaceId = resolveWorkspaceIdentity(agentDir);
  const expectedPolicyDigest = computeEvolutionPolicyDigest();
  if (existingApproval) {
    if (existingApproval.workspace_id !== expectedWorkspaceId) {
      throw new Error('Security Violation: Approval workspace identity mismatch.');
    }
    if (existingApproval.policy_digest !== expectedPolicyDigest) {
      throw new Error('Security Violation: Approval policy digest mismatch.');
    }
  }

  const payloadBuf = buildEvolutionApprovalPayload(proposal, effectiveApprover, agentDir, {
    ...options,
    approvalId,
    issuedAt: issuedAtMs,
    expiresAt: expiresAtMs,
  });

  const sigTrimmed = signature.trim();
  let authScheme = null;

  if (authority.hasAsymmetric) {
    let keyObj;
    try {
      keyObj = crypto.createPublicKey(authority.approvalPublicKey);
    } catch (e) {
      throw new Error(`Security Violation: Invalid approvalPublicKey: ${e.message}`);
    }
    if (
      keyObj.asymmetricKeyType !== 'ed25519' ||
      !/^[A-Za-z0-9+/]{86}==$/.test(sigTrimmed) ||
      !crypto.verify(null, payloadBuf, keyObj, Buffer.from(sigTrimmed, 'base64'))
    ) {
      throw new Error(
        'Security Violation: Cryptographic Ed25519 signature verification failed for evolution approval.',
      );
    }
    authScheme = 'ED25519';
  } else if (authority.hasHmac) {
    const expectedHmac = crypto
      .createHmac('sha256', authority.approvalSecret)
      .update(payloadBuf)
      .digest('hex');
    if (
      !/^[0-9a-f]{64}$/i.test(sigTrimmed) ||
      !crypto.timingSafeEqual(Buffer.from(sigTrimmed, 'hex'), Buffer.from(expectedHmac, 'hex'))
    ) {
      throw new Error(
        'Security Violation: Cryptographic HMAC signature verification failed for evolution approval.',
      );
    }
    authScheme = 'HMAC_SHA256';
  }

  return {
    approval_id: validateResourceId(String(approvalId)),
    approved_by: effectiveApprover,
    approval_channel: existingApproval?.approval_channel || options.approvalChannel || 'HUMAN_GATE_SIGNED',
    auth_scheme: authScheme,
    workspace_id: expectedWorkspaceId,
    policy_digest: expectedPolicyDigest,
    candidate_digest: computeProposalCandidateDigest(proposal),
    issued_at: issuedAtMs,
    expires_at: expiresAtMs,
    signature: sigTrimmed,
  };
}

function writeFileDurable(filePath, content, encoding = 'utf8', lockHandle = null) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, encoding);
  writeFileAtomic(filePath, buf, {
    mode: 0o666,
    lockHandle: lockHandle || undefined,
  });
}

const ALLOWED_TARGETS = new Set([
  'reviewer-routing',
  'context-weights',
  'skill-instructions',
  'reviewer-selection',
  'deterministic-heuristics',
  'known-failure-patterns',
  'workflow-guidance',
  'regression-fixtures',
]);

const FORBIDDEN_TARGETS = new Set([
  'security-boundaries',
  'shell-execution-policy',
  'package-integrity',
  'dependency-pinning',
  'human-gate',
  'system1-trust-boundary',
  'production-security',
  'arbitrary-executable-code',
]);

const EVIDENCE_HIERARCHY = {
  VERIFIED_TEST_RESULT: 4,
  DETERMINISTIC_TELEMETRY: 3,
  REPRODUCIBLE_PATTERN: 2,
  REVIEWER_CLAIM: 1,
};

/**
 * Creates and formats a new Evolution Proposal.
 */
function createEvolutionProposal({
  target,
  currentBehavior,
  observedEvidence,
  proposedChange,
  expectedEffect,
  risk = 'MEDIUM',
  testsRequired = [],
  regressionRequirements = [],
  evidenceType = 'DETERMINISTIC_TELEMETRY',
  proposalId = null,
  targetFile = null,
  metadata = {},
}) {
  if (proposalId) {
    validateResourceId(proposalId);
  }
  const id = proposalId || `EVO-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

  const proposal = {
    proposal_id: id,
    target,
    current_behavior: currentBehavior,
    observed_evidence: observedEvidence,
    proposed_change: proposedChange,
    expected_effect: expectedEffect,
    risk: ['LOW', 'MEDIUM', 'HIGH'].includes(String(risk).toUpperCase())
      ? String(risk).toUpperCase()
      : 'MEDIUM',
    tests_required: Array.isArray(testsRequired) ? testsRequired : [testsRequired],
    regression_requirements: Array.isArray(regressionRequirements)
      ? regressionRequirements
      : [regressionRequirements],
    evidence_type: EVIDENCE_HIERARCHY[evidenceType] ? evidenceType : 'REVIEWER_CLAIM',
    evidence_weight: EVIDENCE_HIERARCHY[evidenceType] || 1,
    status: 'PROPOSED',
    created_at: new Date().toISOString(),
    approval: null,
    target_file: targetFile || null,
    metadata: metadata || {},
  };
  proposal.candidate_digest = computeProposalCandidateDigest(proposal);

  return proposal;
}

/**
 * Validates an evolution proposal against Anti-Self-Poisoning & Security Rules.
 */
function validateEvolutionProposal(proposal) {
  if (!proposal || typeof proposal !== 'object') {
    return { valid: false, reason: 'Proposal must be an object.' };
  }

  // 1. Check required fields
  const requiredFields = [
    'proposal_id',
    'target',
    'current_behavior',
    'observed_evidence',
    'proposed_change',
    'expected_effect',
    'risk',
    'tests_required',
    'regression_requirements',
  ];

  for (const field of requiredFields) {
    if (!proposal[field] || (Array.isArray(proposal[field]) && proposal[field].length === 0)) {
      return {
        valid: false,
        reason: `Missing required proposal field: "${field}". Every proposal must be backed by evidence.`,
      };
    }
  }

  try {
    validateResourceId(proposal.proposal_id);
  } catch (err) {
    return { valid: false, reason: `Security Violation: Invalid proposal_id: ${err.message}` };
  }

  // 2. Security boundary enforcement: Forbidden targets cannot evolve automatically
  if (FORBIDDEN_TARGETS.has(proposal.target)) {
    return {
      valid: false,
      reason: `Target "${proposal.target}" is a protected security boundary. Automatic evolution of security boundaries, shell policies, and package integrity is strictly forbidden.`,
    };
  }

  // 3. Allowed target check
  if (!ALLOWED_TARGETS.has(proposal.target)) {
    return {
      valid: false,
      reason: `Target "${proposal.target}" is not an allowed evolution target. Allowed: ${Array.from(ALLOWED_TARGETS).join(', ')}`,
    };
  }

  // 4. Anti-Self-Poisoning Rule: Reject proposals backed solely by unverified claims
  const evidenceType = proposal.evidence_type || 'REVIEWER_CLAIM';
  const evidenceWeight = EVIDENCE_HIERARCHY[evidenceType] || 0;

  if (evidenceWeight <= EVIDENCE_HIERARCHY.REVIEWER_CLAIM) {
    return {
      valid: false,
      reason: `Anti-Self-Poisoning violation: Proposal relies solely on "${evidenceType}". Proposals must be backed by reproducible execution patterns, deterministic telemetry, or verified test results.`,
    };
  }

  // 5. Evidence content check
  if (
    typeof proposal.observed_evidence !== 'string' ||
    proposal.observed_evidence.trim().length < 10
  ) {
    return {
      valid: false,
      reason:
        'Observed evidence is too short or vacuous. Measurable, concrete evidence is required.',
    };
  }

  return { valid: true, reason: 'Proposal meets all verification and safety criteria.' };
}

/**
 * Storage helpers for proposal persistence.
 */
function getProposalsDir(agentDir = path.join(process.cwd(), '.agent')) {
  return path.join(agentDir, 'evolution', 'proposals');
}

function findDuplicateProposal(proposal, agentDir) {
  const existingProposals = loadEvolutionProposals(agentDir);
  return (
    existingProposals.find(
      p =>
        p.target === proposal.target &&
        (p.proposed_change === proposal.proposed_change ||
          JSON.stringify(p.proposed_change) === JSON.stringify(proposal.proposed_change)) &&
        p.status !== 'REJECTED',
    ) || null
  );
}

function saveEvolutionProposal(proposal, agentDir, options = {}) {
  const validation = validateEvolutionProposal(proposal);
  if (!validation.valid) {
    throw new Error(`Cannot save invalid evolution proposal: ${validation.reason}`);
  }

  const dir = getProposalsDir(agentDir);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  // Phase 5 Case D: Duplicate proposal detection
  const duplicate = findDuplicateProposal(proposal, agentDir);
  if (duplicate) {
    if (options.throwOnDuplicate !== false) {
      const err = new Error(
        `Duplicate evolution proposal detected: matches existing proposal ${duplicate.proposal_id}`,
      );
      err.code = 'DUPLICATE_PROPOSAL';
      err.duplicate = true;
      err.existing_proposal_id = duplicate.proposal_id;
      throw err;
    }
    return {
      saved: false,
      duplicate: true,
      existing_proposal_id: duplicate.proposal_id,
      filePath: path.join(dir, `${duplicate.proposal_id}.json`),
      message: `Duplicate proposal detected: matches existing proposal ${duplicate.proposal_id}`,
    };
  }

  validateResourceId(proposal.proposal_id);
  const filePath = assertWithinRoot(dir, path.join(dir, `${proposal.proposal_id}.json`));
  const saveLock = _acquireEvolutionLock(agentDir || path.join(process.cwd(), '.agent'), proposal.proposal_id);
  try {
    writeFileDurable(filePath, JSON.stringify(proposal, null, 2), 'utf8', saveLock);
  } finally {
    _releaseEvolutionLock(saveLock);
  }
  return filePath;
}

function loadEvolutionProposals(agentDir) {
  const dir = getProposalsDir(agentDir);
  if (!fs.existsSync(dir)) return [];

  const files = fs.readdirSync(dir).filter(f => f.endsWith('.json'));
  const proposals = [];

  for (const f of files) {
    try {
      const p = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      proposals.push(p);
    } catch (_) {}
  }

  return proposals;
}

/** Windows also finds a file by another spelling, but the ledger would count that as another one. */
function _assertExactProposalId(proposal, proposalId) {
  if (proposal.proposal_id !== proposalId) {
    throw new Error(`Evolution proposal not found: ${proposalId}`);
  }
}

/** Everything about a proposal that has to be right before a person's approval is used up. */
function _assertProposalCanBeApproved(proposal, agentDir) {
  const validation = validateEvolutionProposal(proposal);
  if (!validation.valid) {
    throw new Error(`Security Violation: ${validation.reason}`);
  }
  if (proposal.target === 'skill-instructions' && proposal.target_file) {
    resolveContainedSkillTarget(proposal.target_file, agentDir);
  }
  const candidateDigest = computeProposalCandidateDigest(proposal);
  if (proposal.candidate_digest && proposal.candidate_digest !== candidateDigest) {
    throw new Error(
      `Integrity Violation: Proposal "${proposal.proposal_id}" candidate_digest mismatch before approval.`,
    );
  }
  return candidateDigest;
}

/**
 * Human Gate: Explicitly approve an evolution proposal with cryptographic binding
 * and exclusive lock / replay protection.
 */
function approveEvolutionProposal(proposalId, approverName, agentDir = path.join(process.cwd(), '.agent'), options = {}) {
  assertAuthorizedHumanApprover(approverName, options);
  validateResourceId(proposalId);

  const dir = getProposalsDir(agentDir);
  const filePath = assertWithinRoot(dir, path.join(dir, `${proposalId}.json`));

  if (!fs.existsSync(filePath)) {
    throw new Error(`Evolution proposal not found: ${proposalId}`);
  }

  const lock = _acquireEvolutionLock(agentDir, proposalId);
  try {
    const proposal = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    _assertExactProposalId(proposal, proposalId);

    if (proposal.status === 'APPROVED' || proposal.status === 'APPLYING' || proposal.status === 'APPLIED') {
      throw new Error(
        `Replay Violation: Evolution proposal "${proposalId}" is already ${proposal.status} and cannot be re-approved.`,
      );
    }
    if (proposal.status === 'REJECTED') {
      throw new Error(`Cannot approve REJECTED evolution proposal: ${proposalId}`);
    }

    const candidateDigest = _assertProposalCanBeApproved(proposal, agentDir);

    const verifiedEnvelope = _verifyEvolutionAuthorization(proposal, approverName, agentDir, options);

    _withConsumedJournalLock(agentDir, (jPath, jLock) => {
      const journal = _readConsumedJournal(agentDir);
      if (journal.consumedApprovals[verifiedEnvelope.approval_id]) {
        throw new Error(
          `Replay Violation: Approval envelope "${verifiedEnvelope.approval_id}" has already been used.`,
        );
      }

      journal.consumedApprovals[verifiedEnvelope.approval_id] = {
        proposal_id: proposalId,
        approved_by: verifiedEnvelope.approved_by,
        approved_at: new Date().toISOString(),
      };
      writeFileDurable(jPath, JSON.stringify(journal, null, 2), 'utf8', jLock);
    });

    proposal.candidate_digest = candidateDigest;
    proposal.status = 'APPROVED';
    proposal.approval = {
      ...verifiedEnvelope,
      approved_at: new Date().toISOString(),
      human_gate_cleared: true,
      cryptographic_verified: true,
      policy_version: 2,
    };

    writeFileDurable(filePath, JSON.stringify(proposal, null, 2), 'utf8', lock);
    return proposal;
  } finally {
    _releaseEvolutionLock(lock);
  }
}

/**
 * Verifies an already-approved proposal's cryptographic approval envelope, digest,
 * target containment, workspace identity, policy digest, expiry, and replay status.
 */
function _resolveProposalApplyTarget(proposal, resolvedAgentDir) {
  if (!proposal || !ALLOWED_TARGETS.has(proposal.target) || FORBIDDEN_TARGETS.has(proposal.target)) {
    throw new Error(
      `ErrUnsupportedEvolutionTarget: Evolution target "${proposal ? proposal.target : 'unknown'}" is not supported.`,
    );
  }
  if (proposal.target === 'skill-instructions') {
    if (!proposal.proposed_change || typeof proposal.proposed_change !== 'string') {
      throw new Error('Security Violation: Proposal missing proposed_change string.');
    }
    const dest = resolveContainedSkillTarget(proposal.target_file, resolvedAgentDir);
    const base = proposal.metadata?.base_sha256;
    if (base) {
      // The proposal is a whole file. Applying it would undo a change made in the meantime.
      const current = fs.existsSync(dest) ? fs.readFileSync(dest) : Buffer.alloc(0);
      if (
        !current.equals(Buffer.from(proposal.proposed_change)) &&
        crypto.createHash('sha256').update(current).digest('hex') !== base
      ) {
        throw new Error(
          `"${proposal.target_file}" has changed since the proposal was made. Make a new proposal.`,
        );
      }
    }
    return { dest, nextContent: proposal.proposed_change };
  }
  if (proposal.proposed_change === undefined || proposal.proposed_change === null) {
    throw new Error('Security Violation: Proposal missing proposed_change.');
  }
  const evoDir = path.join(resolvedAgentDir, 'evolution');
  _assertNoSymlinkSegments([resolvedAgentDir, evoDir]);
  if (!fs.existsSync(evoDir)) fs.mkdirSync(evoDir, { recursive: true });
  const dest = assertWithinRoot(evoDir, path.join(evoDir, 'active_config.json'));
  _assertNoSymlinkSegments([dest]);
  let currentConfig = {};
  if (fs.existsSync(dest)) {
    const parsed = JSON.parse(fs.readFileSync(dest, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      currentConfig = parsed;
    }
  }
  const nextConfig = {
    ...currentConfig,
    [proposal.target]: {
      proposal_id: proposal.proposal_id,
      target_file: proposal.target_file || null,
      proposed_change: proposal.proposed_change,
      updated_at: new Date().toISOString(),
    },
  };
  return { dest, nextContent: JSON.stringify(nextConfig, null, 2) };
}

function verifyApprovedProposalIntegrity(proposal, agentDir = path.join(process.cwd(), '.agent'), options = {}) {
  if (!proposal || typeof proposal !== 'object') {
    throw new Error('Integrity Violation: Missing proposal.');
  }
  if (proposal.status === 'APPLIED') {
    throw new Error(
      `Replay Violation: Evolution proposal "${proposal.proposal_id}" has already been APPLIED.`,
    );
  }
  if (
    (proposal.status !== 'APPROVED' && proposal.status !== 'APPLYING') ||
    !proposal.approval ||
    !proposal.approval.human_gate_cleared ||
    !proposal.approval.cryptographic_verified
  ) {
    throw new Error(
      `Security Violation: Evolution proposal "${proposal.proposal_id}" lacks cryptographically verified Human Gate approval.`,
    );
  }

  const validation = validateEvolutionProposal(proposal);
  if (!validation.valid) {
    throw new Error(`Security Violation: ${validation.reason}`);
  }

  const liveDigest = computeProposalCandidateDigest(proposal);
  if (!proposal.approval.candidate_digest || proposal.approval.candidate_digest !== liveDigest) {
    throw new Error(
      `Integrity Violation: Proposal "${proposal.proposal_id}" content changed after approval (digest mismatch).`,
    );
  }

  _verifyEvolutionAuthorization(
    proposal,
    proposal.approval.approved_by,
    agentDir,
    options,
    proposal.approval,
  );

  const journal = _readConsumedJournal(agentDir);
  if (
    journal.appliedProposals[proposal.proposal_id] &&
    !(options.allowRecoveryJournalMatch && proposal.status === 'APPLYING')
  ) {
    throw new Error(
      `Replay Violation: Evolution proposal "${proposal.proposal_id}" is recorded as already applied in the approval journal.`,
    );
  }

  if (proposal.target === 'skill-instructions') {
    return resolveContainedSkillTarget(proposal.target_file, agentDir);
  }
  const resolvedAgentDir = path.resolve(agentDir);
  const evoDir = path.join(resolvedAgentDir, 'evolution');
  return assertWithinRoot(evoDir, path.join(evoDir, 'active_config.json'));
}

/** The ledger entry for a change that was applied with an approval. */
function _buildCommitEvent(ledger, proposal, approval, postSha) {
  const proposalId = proposal.proposal_id;
  const txId = `tx_${proposalId}`;
  const event = {
    evidenceClass: 'GOVERNED',
    domain: 'WRITE_TX',
    evidenceType: 'WRITE_COMMIT',
    idempotencyKey: `evo:commit:${proposalId}`,
    workspace: { workspaceId: ledger.workspaceId },
    context: { proposalId, txId },
    execution: {
      executionMode: 'DETERMINISTIC_LOCAL',
      executionEnvironment: 'PRODUCTION_WORKSPACE',
      executionMethod: 'SYSTEM_TX',
      authoritative: true,
    },
    producer: { producerId: 'evolution-engine', producerKind: 'SYSTEM' },
    verification: {
      verificationStatus: 'VERIFIED',
      verificationMethod: 'SYSTEM_2PC',
      checkOutcome: 'PASSED',
      oracleDigest: postSha,
    },
    authorization: {
      required: true,
      granted: true,
      authorityType: 'HUMAN_SIGNED',
      approverId: approval.approved_by || null,
      approvalId: approval.approval_id || null,
      candidateDigest: approval.candidate_digest || null,
      targetPath: proposal.target_file || null,
    },
    payload: { proposalId, txId, postSha, target: proposal.target, targetFile: proposal.target_file },
  };
  const trustedHandles = {
    system2pcProof: { verified: true },
    humanApprovalProof: { verified: Boolean(approval.approval_id) },
  };
  return { event, trustedHandles };
}

/** Refuses an approval whose use the ledger would not accept, before anything is changed. */
function _assertCommitCanBeRecorded(ledger, proposal, approval, postSha) {
  if (!ledger) return;
  const { event, trustedHandles } = _buildCommitEvent(ledger, proposal, approval, postSha);
  try {
    buildCanonicalEnvelope(event, {
      workspaceRoot: ledger.workspaceRoot,
      workspaceId: ledger.workspaceId,
      writerId: ledger.writerId,
      trustedHandles,
    });
  } catch (error) {
    throw new Error(
      `This approval cannot be recorded in the evidence ledger, so nothing was changed: ${error.message}`,
    );
  }
}

function _computeApplyDigest(proposal, postSha) {
  return crypto
    .createHash('sha256')
    .update(`${proposal.proposal_id}:${proposal.approval.candidate_digest}:${postSha}`)
    .digest('hex');
}

/** Reserves the one application of a proposal. Throws if the ledger already has it. */
function _reserveApply(ledger, proposal, postSha) {
  const proposalId = proposal.proposal_id;
  const logicalDigest = _computeApplyDigest(proposal, postSha);
  const reservation = ledger.reserveIdempotency({
    idempotencyKey: `evo:apply:${proposalId}`,
    logicalDigest,
    domain: 'WRITE_TX',
    evidenceType: 'WRITE_INTENT',
    producerId: 'evolution-engine',
    allowRetryAfterAbort: true,
  });
  if (reservation.status === 'DUPLICATE_COMMITTED') {
    throw new Error(
      `Replay Violation: Evolution proposal "${proposalId}" commit already finalized in ledger.`,
    );
  }
  return logicalDigest;
}

/** The change is already on disk, so a failure is returned for the caller to report. */
function _recordCommit(ledger, proposalId, { event, trustedHandles }, applyLogicalDigest) {
  let commitEv;
  try {
    commitEv = ledger.appendEvent(event, { trustedHandles });
  } catch (error) {
    return error;
  }
  try {
    ledger.completeIdempotency(`evo:apply:${proposalId}`, applyLogicalDigest, {
      status: 'COMMITTED',
      eventId: commitEv.eventId,
      segmentId: commitEv.segmentId,
      writerSeq: commitEv.writerSeq,
    });
  } catch (_) {}
  return null;
}

function recoverInterruptedEvolutionProposal(proposalId, agentDir = path.join(process.cwd(), '.agent'), options = {}) {
  validateResourceId(proposalId);
  const resolvedAgentDir = path.resolve(agentDir);
  const dir = getProposalsDir(resolvedAgentDir);
  const filePath = assertWithinRoot(dir, path.join(dir, `${proposalId}.json`));
  const txDir = _getTxDir(resolvedAgentDir);
  const txPath = assertWithinRoot(txDir, path.join(txDir, `${proposalId}.tx.json`));

  if (!fs.existsSync(txPath)) {
    return { recovered: false, state: 'NO_ACTIVE_TX' };
  }

  const tx = JSON.parse(fs.readFileSync(txPath, 'utf8'));
  const proposal = fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) : null;
  if (!proposal) {
    throw new Error(`Recovery Error: Proposal file missing for interrupted tx "${proposalId}".`);
  }

  let liveDest = null;
  if (proposal.target === 'skill-instructions') {
    liveDest = resolveContainedSkillTarget(proposal.target_file, resolvedAgentDir);
  } else if (ALLOWED_TARGETS.has(proposal.target)) {
    const evoDir = path.join(resolvedAgentDir, 'evolution');
    _assertNoSymlinkSegments([resolvedAgentDir, evoDir]);
    liveDest = assertWithinRoot(evoDir, path.join(evoDir, 'active_config.json'));
    _assertNoSymlinkSegments([liveDest]);
  }

  const liveExists = liveDest ? fs.existsSync(liveDest) : false;
  const liveHash = liveExists
    ? crypto.createHash('sha256').update(fs.readFileSync(liveDest)).digest('hex')
    : null;

  if (tx.phase === 'COMPLETED' || proposal.status === 'APPLIED') {
    // An apply marks the proposal before the journal, so a genuine one is APPLIED here.
    if (proposal.status !== 'APPLIED') {
      verifyApprovedProposalIntegrity(proposal, resolvedAgentDir, {
        ...options,
        allowRecoveryJournalMatch: true,
      });
    }
    return { recovered: true, state: 'ALREADY_COMPLETED', proposal };
  }

  if (liveDest && liveHash === tx.post_sha256) {
    verifyApprovedProposalIntegrity(proposal, resolvedAgentDir, {
      ...options,
      allowRecoveryJournalMatch: true,
    });
    _withConsumedJournalLock(resolvedAgentDir, (jPath, jLock) => {
      const journal = _readConsumedJournal(resolvedAgentDir);
      if (!journal.appliedProposals[proposalId]) {
        journal.appliedProposals[proposalId] = {
          approval_id: proposal.approval.approval_id,
          applied_at: new Date().toISOString(),
          recovered: true,
        };
        writeFileDurable(jPath, JSON.stringify(journal, null, 2), 'utf8', jLock);
      }
    });
    proposal.status = 'APPLIED';
    proposal.applied_at = proposal.applied_at || new Date().toISOString();
    writeFileDurable(filePath, JSON.stringify(proposal, null, 2), 'utf8', options.lockHandle || null);
    tx.phase = 'COMPLETED';
    tx.recovered_at = new Date().toISOString();
    writeFileDurable(txPath, JSON.stringify(tx, null, 2), 'utf8', options.lockHandle || null);
    const evoLedgerRec = _resolveEvolutionLedger(resolvedAgentDir, options);
    let ledgerError = null;
    if (evoLedgerRec) {
      const commit = _buildCommitEvent(evoLedgerRec, proposal, proposal.approval, tx.post_sha256);
      commit.event.payload.recovered = true;
      const applyLogical = _computeApplyDigest(proposal, tx.post_sha256);
      ledgerError = _recordCommit(evoLedgerRec, proposalId, commit, applyLogical);
    }
    return { recovered: true, state: 'FINALIZED_INTERRUPTED_APPLY', proposal, ledgerError };
  }

  const matchesPreState =
    (tx.pre_exists === false && !liveExists) ||
    (tx.pre_exists === true && liveExists && liveHash === tx.pre_sha256);

  if (matchesPreState) {
    const evoLedgerRec = _resolveEvolutionLedger(resolvedAgentDir, options);
    if (evoLedgerRec && proposal.approval?.candidate_digest && tx.post_sha256) {
      try {
        const applyLogical = _computeApplyDigest(proposal, tx.post_sha256);
        // Refused if the ledger already has this change. Applying it then ends as a replay.
        evoLedgerRec.completeIdempotency(`evo:apply:${proposalId}`, applyLogical, {
          status: 'ABORTED',
          error: 'Rolled back interrupted evolution apply before target write',
        });
      } catch (_) {}
    }
    if (proposal.status === 'APPLYING') {
      proposal.status = 'APPROVED';
      writeFileDurable(filePath, JSON.stringify(proposal, null, 2), 'utf8', options.lockHandle || null);
    }
    tx.phase = 'ROLLED_BACK_TO_APPROVED';
    tx.recovered_at = new Date().toISOString();
    writeFileDurable(txPath, JSON.stringify(tx, null, 2), 'utf8', options.lockHandle || null);
    return { recovered: true, state: 'RESTORED_APPROVED_PREIMAGE', proposal };
  }

  throw new Error(
    `ERR_UNKNOWN_FS_STATE: Target for interrupted proposal "${proposalId}" was modified out-of-band; preserving live file and recoverable tx journal.`,
  );
}

/**
 * Atomically and safely applies a Human-Gate approved evolution proposal with concurrency lock,
 * crash-recoverable transaction journaling, and replay protection.
 */
function applyEvolutionProposal(proposalId, agentDir = path.join(process.cwd(), '.agent'), options = {}) {
  validateResourceId(proposalId);
  const resolvedAgentDir = path.resolve(agentDir);
  const dir = getProposalsDir(resolvedAgentDir);
  const filePath = assertWithinRoot(dir, path.join(dir, `${proposalId}.json`));

  if (!fs.existsSync(filePath)) {
    throw new Error(`Evolution proposal not found: ${proposalId}`);
  }

  const lock = _acquireEvolutionLock(resolvedAgentDir, proposalId);
  try {
    let proposal = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    _assertExactProposalId(proposal, proposalId);

    if (proposal.status === 'APPLIED') {
      throw new Error(
        `Replay Violation: Evolution proposal "${proposalId}" has already been APPLIED.`,
      );
    }

    // Also before an interrupted change is finished, because that adds an entry too.
    const evoLedger = _resolveEvolutionLedger(resolvedAgentDir, { ...options, requireLedger: true });

    if (proposal.status === 'APPLYING') {
      const rec = recoverInterruptedEvolutionProposal(proposalId, resolvedAgentDir, {
        ...options,
        lockHandle: lock,
      });
      if (rec.state === 'FINALIZED_INTERRUPTED_APPLY' || rec.state === 'ALREADY_COMPLETED') {
        return { proposal: rec.proposal, dest: null, recovered: true, ledgerError: rec.ledgerError };
      }
      proposal = rec.proposal;
    }

    const sha256 = text => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

    if (proposal.status === 'PROPOSED') {
      // Must supply genuine cryptographic approval options; fails closed otherwise leaving status PROPOSED
      const approverName = options.approverName || options.approver;
      const inlineVerified = _verifyEvolutionAuthorization(proposal, approverName, resolvedAgentDir, options);
      // Everything that can refuse the change comes before the approval is used up.
      _assertProposalCanBeApproved(proposal, resolvedAgentDir);
      const { nextContent: approvedContent } = _resolveProposalApplyTarget(proposal, resolvedAgentDir);
      _assertCommitCanBeRecorded(evoLedger, proposal, inlineVerified, sha256(approvedContent));
      _withConsumedJournalLock(resolvedAgentDir, (jPath, jLock) => {
        const journal = _readConsumedJournal(resolvedAgentDir);
        if (journal.consumedApprovals[inlineVerified.approval_id]) {
          throw new Error(
            `Replay Violation: Approval envelope "${inlineVerified.approval_id}" has already been used.`,
          );
        }
        journal.consumedApprovals[inlineVerified.approval_id] = {
          proposal_id: proposalId,
          approved_by: inlineVerified.approved_by,
          approved_at: new Date().toISOString(),
        };
        writeFileDurable(jPath, JSON.stringify(journal, null, 2), 'utf8', jLock);
      });
      proposal.status = 'APPROVED';
      proposal.approval = {
        ...inlineVerified,
        approved_at: new Date().toISOString(),
        human_gate_cleared: true,
        cryptographic_verified: true,
        policy_version: 2,
      };
      writeFileDurable(filePath, JSON.stringify(proposal, null, 2), 'utf8', lock);
    }

    verifyApprovedProposalIntegrity(proposal, resolvedAgentDir, options);

    const { dest, nextContent } = _resolveProposalApplyTarget(proposal, resolvedAgentDir);
    const txDir = _getTxDir(resolvedAgentDir);
    _assertNoSymlinkSegments([resolvedAgentDir, path.join(resolvedAgentDir, 'evolution'), txDir]);
    if (!fs.existsSync(txDir)) fs.mkdirSync(txDir, { recursive: true });
    const txPath = assertWithinRoot(txDir, path.join(txDir, `${proposalId}.tx.json`));

    const preExists = fs.existsSync(dest);
    const preContent = preExists ? fs.readFileSync(dest, 'utf8') : null;
    const preSha = preContent !== null ? sha256(preContent) : null;
    const postSha = sha256(nextContent);

    _assertCommitCanBeRecorded(evoLedger, proposal, proposal.approval, postSha);

    const txRecord = {
      tx_id: `tx_${proposalId}`,
      proposal_id: proposalId,
      approval_id: proposal.approval.approval_id,
      target: proposal.target,
      target_file: proposal.target_file,
      target_path: dest,
      pre_exists: preExists,
      pre_sha256: preSha,
      pre_content: preContent,
      post_sha256: postSha,
      phase: 'STAGED',
      started_at: new Date().toISOString(),
    };
    writeFileDurable(txPath, JSON.stringify(txRecord, null, 2), 'utf8', lock);

    proposal.status = 'APPLYING';
    writeFileDurable(filePath, JSON.stringify(proposal, null, 2), 'utf8', lock);

    const applyLogicalDigest = evoLedger ? _reserveApply(evoLedger, proposal, postSha) : null;

    if (typeof options.onPhaseForTest === 'function') {
      options.onPhaseForTest('BEFORE_TARGET_WRITE', { proposal, txRecord, txPath, filePath, dest });
    }

    writeFileDurable(dest, nextContent, 'utf8', lock);
    txRecord.phase = 'TARGET_WRITTEN';
    writeFileDurable(txPath, JSON.stringify(txRecord, null, 2), 'utf8', lock);

    if (typeof options.onPhaseForTest === 'function') {
      options.onPhaseForTest('AFTER_TARGET_WRITE_BEFORE_MARK_APPLIED', { proposal, txRecord, txPath, filePath, dest });
    }

    _withConsumedJournalLock(resolvedAgentDir, (jPath, jLock) => {
      const journal = _readConsumedJournal(resolvedAgentDir);
      journal.appliedProposals[proposalId] = {
        approval_id: proposal.approval.approval_id,
        applied_at: new Date().toISOString(),
      };
      writeFileDurable(jPath, JSON.stringify(journal, null, 2), 'utf8', jLock);
    });

    proposal.status = 'APPLIED';
    proposal.applied_at = new Date().toISOString();
    writeFileDurable(filePath, JSON.stringify(proposal, null, 2), 'utf8', lock);

    txRecord.phase = 'COMPLETED';
    txRecord.completed_at = proposal.applied_at;
    writeFileDurable(txPath, JSON.stringify(txRecord, null, 2), 'utf8', lock);

    const ledgerError = evoLedger
      ? _recordCommit(
          evoLedger,
          proposalId,
          _buildCommitEvent(evoLedger, proposal, proposal.approval, postSha),
          applyLogicalDigest,
        )
      : null;
    return { proposal, dest, recovered: false, ledgerError };
  } finally {
    _releaseEvolutionLock(lock);
  }
}

/**
 * Marks an approved proposal as APPLIED after verified write completion.
 */
function markProposalApplied(proposalId, agentDir = path.join(process.cwd(), '.agent')) {
  validateResourceId(proposalId);
  const dir = getProposalsDir(agentDir);
  const filePath = assertWithinRoot(dir, path.join(dir, `${proposalId}.json`));
  if (!fs.existsSync(filePath)) {
    throw new Error(`Evolution proposal not found: ${proposalId}`);
  }
  const lock = _acquireEvolutionLock(agentDir, proposalId);
  try {
    const proposal = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (proposal.status !== 'APPLYING') {
      throw new Error(
        `Invalid State Transition: Cannot mark proposal "${proposalId}" APPLIED from status "${proposal.status}". Proposal must be in APPLYING status after Human Gate verification.`,
      );
    }
    if (
      !proposal.approval ||
      !proposal.approval.human_gate_cleared ||
      !proposal.approval.cryptographic_verified
    ) {
      throw new Error(
        `Security Violation: Cannot mark proposal "${proposalId}" APPLIED without cryptographically verified Human Gate approval.`,
      );
    }
    if (proposal.approval?.approval_id) {
      _withConsumedJournalLock(agentDir, (jPath, jLock) => {
        const journal = _readConsumedJournal(agentDir);
        journal.appliedProposals[proposalId] = {
          approval_id: proposal.approval.approval_id,
          applied_at: new Date().toISOString(),
        };
        writeFileDurable(jPath, JSON.stringify(journal, null, 2), 'utf8', jLock);
      });
    }
    proposal.status = 'APPLIED';
    proposal.applied_at = new Date().toISOString();
    writeFileDurable(filePath, JSON.stringify(proposal, null, 2), 'utf8', lock);
    return proposal;
  } finally {
    _releaseEvolutionLock(lock);
  }
}

/**
 * Reject an evolution proposal.
 */
function rejectEvolutionProposal(proposalId, reason, agentDir = path.join(process.cwd(), '.agent')) {
  validateResourceId(proposalId);
  const dir = getProposalsDir(agentDir);
  const filePath = assertWithinRoot(dir, path.join(dir, `${proposalId}.json`));

  if (!fs.existsSync(filePath)) {
    throw new Error(`Evolution proposal not found: ${proposalId}`);
  }

  const lock = _acquireEvolutionLock(agentDir, proposalId);
  try {
    const proposal = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (proposal.status !== 'PROPOSED' && proposal.status !== 'APPROVED') {
      throw new Error(
        `Invalid State Transition: Cannot reject proposal "${proposalId}" from status "${proposal.status}". Only PROPOSED or APPROVED proposals may be rejected.`,
      );
    }
    proposal.status = 'REJECTED';
    proposal.rejection = {
      reason: reason || 'Rejected by developer',
      rejected_at: new Date().toISOString(),
    };

    writeFileDurable(filePath, JSON.stringify(proposal, null, 2), 'utf8', lock);
    return proposal;
  } finally {
    _releaseEvolutionLock(lock);
  }
}

module.exports = {
  createEvolutionProposal,
  validateEvolutionProposal,
  saveEvolutionProposal,
  findDuplicateProposal,
  loadEvolutionProposals,
  approveEvolutionProposal,
  applyEvolutionProposal,
  recoverInterruptedEvolutionProposal,
  verifyApprovedProposalIntegrity,
  buildEvolutionApprovalPayload,
  resolveWorkspaceIdentity,
  computeEvolutionPolicyDigest,
  markProposalApplied,
  rejectEvolutionProposal,
  resolveContainedSkillTarget,
  computeProposalCandidateDigest,
  assertAuthorizedHumanApprover,
  _verifyEvolutionAuthorization,
  _withConsumedJournalLock,
  _readConsumedJournal,
  writeFileDurable,
  ALLOWED_TARGETS,
  FORBIDDEN_TARGETS,
  EVIDENCE_HIERARCHY,
};
