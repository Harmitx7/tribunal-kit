'use strict';

/**
 * evolution_pipeline.js — System-1 Capability 4: Controlled Self-Evolution Pipeline
 * =================================================================================
 * Governs candidate generation, regression validation, adversarial testing,
 * candidate scoring, Human Gate approval, promotion, and clean rollback.
 *
 * CRITICAL RULE:
 * Self-evolution MUST NEVER directly modify production rules.
 * The system generates and evaluates candidate routing / heuristic improvements only.
 *
 * Pipeline Lifecycle:
 * Observed Outcome -> Learning Signal -> Candidate Rule ->
 * Validation Against Regression Corpus -> Adversarial Tests ->
 * Candidate Score -> Human Approval -> Promotion -> (Optional Rollback)
 *
 * Candidate States:
 * - PROPOSED
 * - VALIDATING
 * - REJECTED
 * - APPROVED
 * - PROMOTED
 * - ROLLED_BACK
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  validateEvolutionProposal,
  buildEvolutionApprovalPayload,
  _verifyEvolutionAuthorization,
  _withConsumedJournalLock,
  _readConsumedJournal,
  writeFileDurable: writeEngineDurable,
  ALLOWED_TARGETS,
  FORBIDDEN_TARGETS,
  EVIDENCE_HIERARCHY,
} = require('../evolution/engine');
const { PropertyInvariantEngine } = require('../evaluation/property_invariant_engine');
const TransactionManager = require('../execution/transaction_manager');

const VALID_SOURCES = new Set([
  'SYSTEM1_CLASSIFICATION',
  'REVIEWER_FINDING',
  'INNER_LOOP',
  'HUMAN_GATE',
  'FP_CORRECTION',
  'FN_CORRECTION',
  'TEST_RUNNER',
]);

const CANDIDATE_STATES = new Set([
  'PROPOSED',
  'VALIDATING',
  'REJECTED',
  'APPROVED',
  'PROMOTED',
  'ROLLED_BACK',
]);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function validateCandidateId(id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id)) {
    throw new Error(
      `Invalid candidate ID "${id}". ID must contain only alphanumeric characters, underscores, and dashes.`,
    );
  }
}

const {
  acquireOwnershipLock,
  releaseOwnershipLock,
  writeFileAtomic,
} = require('../utils/ownership_lock');

function writeFileSyncAtomic(filePath, data, encoding = 'utf8', lockHandle = null) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  writeFileAtomic(filePath, data, {
    encoding: /** @type {BufferEncoding} */ (encoding),
    containmentRoot: dir,
    lockHandle: lockHandle || undefined,
    fsync: true,
    mode: 0o600,
  });
}

const _activeEvolutionLockHandles = new Map();

function getEvolutionDir(agentDir = path.join(process.cwd(), '.agent')) {
  return path.join(agentDir, 'evolution');
}

function acquireEvolutionLock(agentDir) {
  const lockPath = path.join(getEvolutionDir(agentDir), 'evolution.lock');
  const dir = path.dirname(lockPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const realAgentRoot = fs.existsSync(path.resolve(agentDir))
    ? (typeof fs.realpathSync.native === 'function'
        ? fs.realpathSync.native(path.resolve(agentDir))
        : fs.realpathSync(path.resolve(agentDir)))
    : path.resolve(agentDir);
  const resolvedLockPath = path.join(realAgentRoot, 'evolution', 'evolution.lock');
  try {
    const handle = acquireOwnershipLock(resolvedLockPath, {
      ttlMs: 15000,
      waitTimeoutMs: 900,
      runtime: 'node',
      operation: 'evolution-pipeline',
      containmentRoot: realAgentRoot,
      conflictMessage: 'Could not acquire concurrency lock for evolution pipeline',
    });
    // Preserve string return contract while storing nonce-bound handle for safe release
    _activeEvolutionLockHandles.set(lockPath, handle);
    _activeEvolutionLockHandles.set(resolvedLockPath, handle);
    return lockPath;
  } catch (err) {
    if (err && err.code && err.code.startsWith('ERR_SYMLINK')) throw err;
    throw new Error(`Could not acquire concurrency lock for evolution pipeline: ${err.message}`);
  }
}

function releaseEvolutionLock(lockPath) {
  if (!lockPath) return;
  const key = typeof lockPath === 'object' ? lockPath.lockPath : lockPath;
  const handle = typeof lockPath === 'object' ? lockPath : _activeEvolutionLockHandles.get(key);
  if (handle) {
    _activeEvolutionLockHandles.delete(lockPath);
    _activeEvolutionLockHandles.delete(handle.lockPath);
    try {
      releaseOwnershipLock(handle);
    } catch (_) {}
  }
}

function getCandidatesDir(agentDir) {
  return path.join(getEvolutionDir(agentDir), 'candidates');
}

function getRollbacksDir(agentDir) {
  return path.join(getEvolutionDir(agentDir), 'rollbacks');
}

function getActiveEvolutionsPath(agentDir) {
  return path.join(getEvolutionDir(agentDir), 'active_evolutions.json');
}

/**
 * Ingests a verified outcome and produces a candidate proposal
 * @param {Object} [outcome]
 * @param {string} [outcome.source] - Verified source origin
 * @param {string} [outcome.target] - Allowed evolution target
 * @param {string} [outcome.current_behavior]
 * @param {string} [outcome.observed_behavior]
 * @param {string} [outcome.proposed_change]
 * @param {string} [outcome.evidence] - Concrete supporting evidence
 * @param {string} [outcome.supporting_evidence]
 * @param {string} [outcome.evidence_type] - Hierarchy level
 * @param {string} [outcome.risk]
 * @param {Object} [outcome.previous_state] - For rollback
 * @param {string|null} [candidateId] - Optional explicit ID
 * @returns {Object} Candidate object
 */
function createCandidateFromOutcome(outcome = {}, candidateId = null) {
  if (candidateId) {
    validateCandidateId(candidateId);
  }

  // 1. Verify Outcome Source (reject raw LLM speculation or arbitrary text)
  if (!outcome.source || !VALID_SOURCES.has(outcome.source)) {
    throw new Error(
      `Invalid learning source "${outcome.source}". Self-evolution strictly rejects unverified speculation. Allowed sources: ${Array.from(VALID_SOURCES).join(', ')}`,
    );
  }

  // 2. Reject forbidden targets immediately
  if (outcome.target && FORBIDDEN_TARGETS.has(outcome.target)) {
    throw new Error(
      `Target "${outcome.target}" is a protected security boundary. Automatic evolution is strictly prohibited.`,
    );
  }

  if (!outcome.target || !ALLOWED_TARGETS.has(outcome.target)) {
    throw new Error(
      `Target "${outcome.target}" is not an allowed evolution target. Allowed: ${Array.from(ALLOWED_TARGETS).join(', ')}`,
    );
  }

  // 3. Evidence quality check (Anti-Self-Poisoning)
  const evidenceType = outcome.evidence_type || 'DETERMINISTIC_TELEMETRY';
  const evidenceWeight = EVIDENCE_HIERARCHY[evidenceType] || 0;
  if (evidenceWeight <= EVIDENCE_HIERARCHY.REVIEWER_CLAIM) {
    throw new Error(
      `Anti-Self-Poisoning violation: Learning signal relies on "${evidenceType}". Only verified outcomes, telemetry, and reproducible patterns can generate candidates.`,
    );
  }

  const id = candidateId || `EVO-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

  const candidate = {
    candidate_id: id,
    source: outcome.source,
    target: outcome.target,
    observed_behavior: outcome.current_behavior || outcome.observed_behavior || '',
    proposed_change: outcome.proposed_change,
    supporting_evidence: outcome.evidence || outcome.supporting_evidence || '',
    evidence_type: evidenceType,
    evidence_weight: evidenceWeight,
    risk: ['LOW', 'MEDIUM', 'HIGH'].includes(String(outcome.risk).toUpperCase())
      ? String(outcome.risk).toUpperCase()
      : 'MEDIUM',
    tests_passed: [],
    tests_failed: [],
    candidate_score: 0.0,
    confidence: evidenceType === 'VERIFIED_TEST_RESULT' ? 'L1' : 'L2',
    status: 'PROPOSED',
    created_at: new Date().toISOString(),
    approval: null,
    rollback_data: {
      previous_state: outcome.previous_state ?? null,
      target: outcome.target,
    },
  };

  const validation = validateEvolutionProposal({
    proposal_id: candidate.candidate_id,
    target: candidate.target,
    current_behavior: candidate.observed_behavior,
    observed_evidence: candidate.supporting_evidence,
    proposed_change:
      typeof candidate.proposed_change === 'string'
        ? candidate.proposed_change
        : JSON.stringify(candidate.proposed_change),
    expected_effect: 'Optimized routing / heuristic accuracy backed by verified outcome',
    risk: candidate.risk,
    tests_required: ['regression_suite'],
    regression_requirements: ['no_security_downgrades'],
    evidence_type: candidate.evidence_type,
  });

  if (!validation.valid) {
    throw new Error(`Candidate proposal failed contract validation: ${validation.reason}`);
  }

  return candidate;
}

/**
 * Validates candidate against regression corpus and adversarial test fixtures
 * @param {Object} candidate
 * @param {Array<{ name: string, run: Function, isAdversarial?: boolean }>} testSuite
 * @returns {Promise<Object>} Validation results with candidate score
 */
async function validateCandidateAgainstCorpus(candidate, testSuite = []) {
  if (!candidate || typeof candidate !== 'object') {
    throw new Error('Invalid candidate provided for validation');
  }

  if (candidate.status === 'PROMOTED' || candidate.status === 'ROLLED_BACK') {
    throw new Error(
      `Cannot validate candidate ${candidate.candidate_id} with status "${candidate.status}". Already promoted or rolled back candidates cannot be re-validated.`,
    );
  }

  const invariantEngine = new PropertyInvariantEngine();
  if (candidate.status !== 'VALIDATING') {
    invariantEngine.verifyStateTransition(candidate.status, 'VALIDATING');
  }
  if (candidate.target) {
    invariantEngine.verifySecurityBoundaries(candidate.target);
  }

  candidate.status = 'VALIDATING';
  const passed = [];
  const failed = [];

  for (const testCase of testSuite) {
    const testName = testCase.name || 'unnamed-test';
    try {
      const result = await testCase.run(candidate);
      if (result === true || (result && result.passed)) {
        passed.push(testName);
      } else {
        failed.push({
          name: testName,
          reason: result?.reason || 'Test assertion failed',
          isAdversarial: !!testCase.isAdversarial,
        });
      }
    } catch (err) {
      failed.push({
        name: testName,
        reason: err.message,
        isAdversarial: !!testCase.isAdversarial,
      });
    }
  }

  candidate.tests_passed = passed;
  candidate.tests_failed = failed.map(f => f.name);

  const total = passed.length + failed.length;
  const passRatio = total > 0 ? passed.length / total : 0;
  candidate.candidate_score = parseFloat(passRatio.toFixed(3));

  // If any test failed, reject candidate
  if (failed.length > 0) {
    candidate.status = 'REJECTED';
    candidate.rejection = {
      reason: `Regression validation failed on ${failed.length} test(s): ${failed.map(f => f.name).join(', ')}`,
      rejected_at: new Date().toISOString(),
      failures: failed,
    };
  } else {
    // Passed all tests -> ready for Human Gate
    candidate.status = 'VALIDATING'; // Remains in validating until human approves
  }

  return {
    valid: failed.length === 0,
    candidate_score: candidate.candidate_score,
    passed_count: passed.length,
    failed_count: failed.length,
    candidate,
  };
}

function _candidateToApprovalView(candidate) {
  if (!candidate || typeof candidate !== 'object') {
    throw new Error('Integrity Violation: Missing candidate.');
  }
  return {
    proposal_id: candidate.candidate_id,
    target: candidate.target,
    target_file: candidate.target_file || null,
    current_behavior: candidate.current_behavior || null,
    observed_evidence: candidate.evidence || null,
    proposed_change: candidate.proposed_change || null,
    expected_effect: null,
    evidence_type: candidate.evidence_type || null,
    tests_required: [],
    regression_requirements: [],
  };
}

/**
 * Build canonical EVO_APPROVAL_V2 payload for a System-1 candidate approval signature.
 */
function buildCandidateApprovalPayload(candidate, approverName, agentDir = path.join(process.cwd(), '.agent'), options = {}) {
  return buildEvolutionApprovalPayload(_candidateToApprovalView(candidate), approverName, path.resolve(agentDir), options);
}

/**
 * Human Gate: Explicitly approves a validated candidate with cryptographic verification.
 * @param {Object} candidate
 * @param {string} approverName
 * @param {string} [agentDir]
 * @param {Object} [options]
 * @returns {Object} Approved candidate
 */
function approveCandidate(candidate, approverName, agentDir = path.join(process.cwd(), '.agent'), options = {}) {
  if (!approverName || typeof approverName !== 'string') {
    throw new Error('Human approval requires an explicit approver name/signature.');
  }

  if (candidate.status === 'REJECTED') {
    throw new Error(
      `Cannot approve candidate ${candidate.candidate_id}: candidate was rejected during validation.`,
    );
  }

  if (candidate.status !== 'VALIDATING' && candidate.status !== 'VALIDATED') {
    throw new Error(
      `Cannot approve candidate ${candidate.candidate_id} with status "${candidate.status}". Candidate must undergo regression corpus validation before Human Gate approval.`,
    );
  }

  const invariantEngine = new PropertyInvariantEngine();
  invariantEngine.verifyStateTransition(candidate.status, 'APPROVED');

  if (candidate.tests_failed && candidate.tests_failed.length > 0) {
    throw new Error(
      `Cannot approve candidate ${candidate.candidate_id}: failing regression tests exist.`,
    );
  }

  if (
    !candidate.target ||
    !ALLOWED_TARGETS.has(candidate.target) ||
    FORBIDDEN_TARGETS.has(candidate.target)
  ) {
    throw new Error(
      `Target "${candidate.target}" is a protected or invalid evolution target. Human Gate approval rejected.`,
    );
  }

  const resolvedAgentDir = path.resolve(agentDir || path.join(process.cwd(), '.agent'));
  const approvalView = _candidateToApprovalView(candidate);
  const verifiedEnvelope = _verifyEvolutionAuthorization(approvalView, approverName, resolvedAgentDir, options);

  _withConsumedJournalLock(resolvedAgentDir, (jPath, jLock) => {
    const journal = _readConsumedJournal(resolvedAgentDir);
    if (journal.consumedApprovals[verifiedEnvelope.approval_id]) {
      throw new Error(
        `Replay Violation: Candidate approval envelope "${verifiedEnvelope.approval_id}" has already been used.`,
      );
    }
    journal.consumedApprovals[verifiedEnvelope.approval_id] = {
      candidate_id: candidate.candidate_id,
      approved_by: verifiedEnvelope.approved_by,
      approved_at: new Date().toISOString(),
    };
    writeEngineDurable(jPath, JSON.stringify(journal, null, 2), 'utf8', jLock);
  });

  candidate.status = 'APPROVED';
  candidate.approval = {
    ...verifiedEnvelope,
    approved_at: new Date().toISOString(),
    human_gate_cleared: true,
    cryptographic_verified: true,
    policy_version: 2,
  };
  candidate.proof_certificate = invariantEngine.generateProofCertificate(candidate, {
    approver: verifiedEnvelope.approved_by,
  });

  if (agentDir) {
    saveCandidate(candidate, resolvedAgentDir);
  }

  return candidate;
}

/**
 * Promotes an APPROVED candidate into active evolutions
 * @param {Object} candidate
 * @param {string} [agentDir]
 * @returns {Object} Promotion summary
 */
function promoteCandidate(candidate, agentDir = path.join(process.cwd(), '.agent')) {
  if (candidate.status !== 'APPROVED') {
    throw new Error(
      `Cannot promote candidate ${candidate.candidate_id} with status "${candidate.status}". Only APPROVED candidates that cleared the Human Gate can be promoted.`,
    );
  }

  const invariantEngine = new PropertyInvariantEngine();
  invariantEngine.verifyStateTransition(candidate.status, 'PROMOTED');

  validateCandidateId(candidate.candidate_id);
  if (FORBIDDEN_KEYS.has(candidate.target)) {
    throw new Error(`Dangerous target key "${candidate.target}" rejected.`);
  }
  if (
    !candidate.target ||
    !ALLOWED_TARGETS.has(candidate.target) ||
    FORBIDDEN_TARGETS.has(candidate.target)
  ) {
    throw new Error(
      `Target "${candidate.target}" is a protected or invalid evolution target. Promotion rejected.`,
    );
  }
  if (!candidate.approval?.human_gate_cleared || !candidate.approval?.cryptographic_verified) {
    throw new Error(
      `Security Violation: Candidate ${candidate.candidate_id} lacks cryptographically verified Human Gate approval.`,
    );
  }

  const rollbacksDir = getRollbacksDir(agentDir);
  const activePath = getActiveEvolutionsPath(agentDir);
  if (!fs.existsSync(rollbacksDir)) fs.mkdirSync(rollbacksDir, { recursive: true });

  const wal = new TransactionManager({ agentDir });
  const tx = wal.beginTransaction(candidate.candidate_id, {
    action: 'PROMOTE',
    target: candidate.target,
  });

  const lock = acquireEvolutionLock(agentDir);
  try {
    if (fs.existsSync(activePath)) {
      wal.checkpointFile(tx.txId, activePath);
    }

    // 1. Read existing active evolutions
    let active = {};
    if (fs.existsSync(activePath)) {
      try {
        active = JSON.parse(fs.readFileSync(activePath, 'utf8'));
      } catch (_) {
        active = {};
      }
    }

    // 2. Save rollback snapshot
    const rollbackSnapshot = {
      candidate_id: candidate.candidate_id,
      target: candidate.target,
      previous_state: active[candidate.target] ?? candidate.rollback_data?.previous_state ?? null,
      promoted_at: new Date().toISOString(),
      wal_tx_id: tx.txId,
    };
    writeFileSyncAtomic(
      path.join(rollbacksDir, `${candidate.candidate_id}.rollback.json`),
      JSON.stringify(rollbackSnapshot, null, 2),
      'utf8',
    );

    // 3. Promote candidate
    active[candidate.target] = {
      candidate_id: candidate.candidate_id,
      proposed_change: candidate.proposed_change,
      promoted_at: new Date().toISOString(),
      approved_by: candidate.approval?.approved_by || 'Human Gate',
      wal_tx_id: tx.txId,
    };
    writeFileSyncAtomic(activePath, JSON.stringify(active, null, 2), 'utf8');
    if (wal.getTransaction(tx.txId)?.checkpoints?.some(c => c.filePath === path.resolve(activePath))) {
      wal.recordPostState(tx.txId, activePath);
    }

    candidate.status = 'PROMOTED';
    candidate.promoted_at = new Date().toISOString();
    candidate.wal_tx_id = tx.txId;
    saveCandidate(candidate, agentDir);

    wal.prepareTransaction(tx.txId, { status: 'PROMOTED', target: candidate.target });
    wal.commitTransaction(tx.txId);
  } catch (err) {
    wal.rollbackTransaction(tx.txId, err.message);
    throw err;
  } finally {
    releaseEvolutionLock(lock);
  }

  return {
    promoted: true,
    candidate_id: candidate.candidate_id,
    target: candidate.target,
    rollback_available: true,
    wal_tx_id: tx.txId,
  };
}

/**
 * Rolls back a PROMOTED candidate cleanly
 * @param {string} candidateId
 * @param {string} [agentDir]
 * @returns {Object} Rollback summary
 */
function rollbackCandidate(candidateId, agentDir = path.join(process.cwd(), '.agent')) {
  validateCandidateId(candidateId);
  const rollbacksDir = getRollbacksDir(agentDir);
  const activePath = getActiveEvolutionsPath(agentDir);
  const rollbackPath = path.join(rollbacksDir, `${candidateId}.rollback.json`);

  if (!fs.existsSync(rollbackPath)) {
    throw new Error(`No rollback snapshot found for candidate "${candidateId}".`);
  }

  const snapshot = JSON.parse(fs.readFileSync(rollbackPath, 'utf8'));
  if (FORBIDDEN_KEYS.has(snapshot.target)) {
    throw new Error(`Dangerous snapshot target key "${snapshot.target}" rejected.`);
  }
  if (
    !snapshot.target ||
    !ALLOWED_TARGETS.has(snapshot.target) ||
    FORBIDDEN_TARGETS.has(snapshot.target)
  ) {
    throw new Error(`Dangerous snapshot target "${snapshot.target}" rejected.`);
  }

  const lock = acquireEvolutionLock(agentDir);
  try {
    let active = {};
    if (fs.existsSync(activePath)) {
      try {
        active = JSON.parse(fs.readFileSync(activePath, 'utf8'));
      } catch (_) {
        active = {};
      }
    }

    // Verify candidate is not already rolled back and is in PROMOTED status
    const candidate = loadCandidate(candidateId, agentDir);
    if (candidate && candidate.status === 'ROLLED_BACK') {
      throw new Error(`Candidate "${candidateId}" has already been rolled back.`);
    }
    if (candidate && candidate.status !== 'PROMOTED') {
      throw new Error(
        `Cannot rollback candidate "${candidateId}" with status "${candidate.status}". Only PROMOTED candidates can be rolled back.`,
      );
    }

    // Enforce LIFO / Active Candidate check:
    // Only the candidate currently active for the target can be rolled back.
    // Rolling back an inactive or superseded candidate would corrupt newer active evolutions.
    const currentActive = active[snapshot.target];
    if (!currentActive || currentActive.candidate_id !== candidateId) {
      throw new Error(
        `Cannot rollback candidate "${candidateId}" on target "${snapshot.target}": candidate is not currently active (active candidate: "${currentActive?.candidate_id || 'none'}"). Rollback the active candidate first.`,
      );
    }

    // Restore previous state or remove if none existed
    if (snapshot.previous_state !== null && snapshot.previous_state !== undefined) {
      active[snapshot.target] = snapshot.previous_state;
    } else {
      delete active[snapshot.target];
    }
    writeFileSyncAtomic(activePath, JSON.stringify(active, null, 2), 'utf8');

    // Update candidate status to ROLLED_BACK
    if (candidate) {
      candidate.status = 'ROLLED_BACK';
      candidate.rolled_back_at = new Date().toISOString();
      saveCandidate(candidate, agentDir);
    }

    // Remove single-use snapshot to prevent replay rollback
    try {
      if (fs.existsSync(rollbackPath)) {
        fs.unlinkSync(rollbackPath);
      }
    } catch (_) {}

    return {
      rolled_back: true,
      candidate_id: candidateId,
      target: snapshot.target,
      restored_state: snapshot.previous_state,
    };
  } finally {
    releaseEvolutionLock(lock);
  }
}

/**
 * Persistence helpers
 */
function saveCandidate(candidate, agentDir = path.join(process.cwd(), '.agent')) {
  validateCandidateId(candidate.candidate_id);
  const dir = getCandidatesDir(agentDir);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `${candidate.candidate_id}.json`);
  writeFileSyncAtomic(filePath, JSON.stringify(candidate, null, 2), 'utf8');
  return filePath;
}

function loadCandidate(candidateId, agentDir = path.join(process.cwd(), '.agent')) {
  validateCandidateId(candidateId);
  const filePath = path.join(getCandidatesDir(agentDir), `${candidateId}.json`);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (_) {
    return null;
  }
}

function loadAllCandidates(agentDir = path.join(process.cwd(), '.agent')) {
  const dir = getCandidatesDir(agentDir);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter(f => f.endsWith('.json'))
    .map(f => {
      try {
        return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      } catch (_) {
        return null;
      }
    })
    .filter(Boolean);
}

module.exports = {
  createCandidateFromOutcome,
  validateCandidateAgainstCorpus,
  buildCandidateApprovalPayload,
  approveCandidate,
  promoteCandidate,
  rollbackCandidate,
  saveCandidate,
  loadCandidate,
  loadAllCandidates,
  getActiveEvolutionsPath,
  acquireEvolutionLock,
  releaseEvolutionLock,
  writeFileSyncAtomic,
  VALID_SOURCES,
  CANDIDATE_STATES,
};
