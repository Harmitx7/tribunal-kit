'use strict';

const { requireKit } = require('./_kit');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadSkills: _loadSkills } = require('./context_broker');
const { classifySkill: _classifySkill } = require('./skill_behavior_classifier');
const { parseContract: _parseContract } = require('./skill_contract_engine');
const { verifyHumanRemediationApproval } = require('./skill_remediation_engine');

// ─── Constants & State Enums ────────────────────────────────────────────────
const EVIDENCE_TRUST_LEVELS = {
  E0: { name: 'NO_EVIDENCE', rank: 0, certifiable: false, independent: false },
  E1: { name: 'STRUCTURAL', rank: 1, certifiable: false, independent: false },
  E2: { name: 'EXISTING_TEST', rank: 2, certifiable: true, independent: true },
  E3: { name: 'IMPLEMENTATION', rank: 3, certifiable: false, independent: false },
  E4: { name: 'HUMAN_APPROVED', rank: 4, certifiable: true, independent: true },
  E5: { name: 'REPEATED_EMPIRICAL', rank: 5, certifiable: true, independent: true },
};

const CLAIM_STATUS = {
  UNTESTED: 'UNTESTED',
  TEST_PENDING: 'TEST_PENDING',
  TEST_REJECTED: 'TEST_REJECTED',
  TEST_APPROVED: 'TEST_APPROVED',
  UNVERIFIED: 'UNVERIFIED',
  EXECUTION_FAILED: 'EXECUTION_FAILED',
  NONDETERMINISTIC: 'NONDETERMINISTIC',
  VERIFIED: 'VERIFIED',
  STALE: 'STALE',
  REVOKED: 'REVOKED',
};

const CERTIFICATION_LEVELS = {
  UNPROVABLE: 'UNPROVABLE',
  STRUCTURAL_ONLY: 'STRUCTURAL_ONLY',
  PARTIAL: 'PARTIAL',
  HIGH_CONFIDENCE: 'HIGH_CONFIDENCE',
  BEHAVIORALLY_CERTIFIED: 'BEHAVIORALLY_CERTIFIED',
};

const REPEATABILITY = {
  DETERMINISTIC: 'DETERMINISTIC',
  STABLE: 'STABLE',
  NONDETERMINISTIC: 'NONDETERMINISTIC',
  UNSTABLE: 'UNSTABLE',
  FAILED: 'FAILED',
};

const ownershipLockLib = requireKit('src/utils/ownership_lock');

const LEDGER_PATH = path.resolve(__dirname, '..', 'data', 'skill_certification_ledger.jsonl');
const DISTRUST_EVENTS = ['CERTIFICATION_REVOKED', 'HUMAN_APPROVAL_USED'];

function resolveLedgerPath(customLedgerPath = null) {
  if (customLedgerPath) return path.resolve(customLedgerPath);
  if (process.env.TRIBUNAL_SKILL_CERT_LEDGER_PATH) {
    return path.resolve(process.env.TRIBUNAL_SKILL_CERT_LEDGER_PATH);
  }
  return LEDGER_PATH;
}

const inMemoryTestEvents = [];

/** Unit tests must not write into the ledger that is part of the package. */
function isKeptInMemory(ledgerPath) {
  return (
    process.env.NODE_ENV === 'test' &&
    !process.env.TRIBUNAL_WRITE_TEST_LEDGER &&
    ledgerPath === LEDGER_PATH
  );
}

// ─── Immutable Certification Ledger (Section 15) ───────────────────────────
function appendLedgerEvent(event, customLedgerPath = null) {
  const fullEvent = {
    ...event,
    event_id: `EVT-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
    timestamp: new Date().toISOString(),
  };
  const targetPath = resolveLedgerPath(customLedgerPath);
  // Entries that take trust away go to the default ledger too: another path must not hide them.
  const targets = DISTRUST_EVENTS.includes(event.event) ? [LEDGER_PATH, targetPath] : [targetPath];
  const errors = [];
  for (const target of new Set(targets)) {
    try {
      writeLedgerLine(fullEvent, target);
    } catch (error) {
      errors.push(error); // still write to the other one, where the entry counts as well
    }
  }
  if (errors.length > 0) throw errors[0];
  return fullEvent;
}

function writeLedgerLine(fullEvent, targetPath) {
  if (isKeptInMemory(targetPath)) {
    inMemoryTestEvents.push(fullEvent);
    return;
  }
  const line = JSON.stringify(fullEvent) + '\n';
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  if (ownershipLockLib && typeof ownershipLockLib.acquireOwnershipLock === 'function') {
    const lockHandle = ownershipLockLib.acquireOwnershipLock(`${targetPath}.lock`, {
      ttlMs: 10000,
      waitTimeoutMs: 5000,
      runtime: 'node',
      operation: 'skill-cert-ledger-append',
      containmentRoot: dir,
    });
    try {
      const isTorn = endsWithinLine(targetPath);
      const fd = fs.openSync(
        targetPath,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW || 0),
        0o644,
      );
      try {
        fs.writeSync(fd, isTorn ? `\n${line}` : line, null, 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
    } finally {
      ownershipLockLib.releaseOwnershipLock(lockHandle);
    }
  } else {
    fs.appendFileSync(targetPath, line, 'utf8');
  }
}

/** True if an earlier write stopped halfway. The next entry must not become part of that line. */
function endsWithinLine(file) {
  const size = fs.statSync(file, { throwIfNoEntry: false })?.size || 0;
  if (size === 0) return false;
  const fd = fs.openSync(file, 'r');
  try {
    const last = Buffer.alloc(1);
    fs.readSync(fd, last, 0, 1, size - 1);
    return last[0] !== 10;
  } finally {
    fs.closeSync(fd);
  }
}

function readLedgerEvents(filterSkillId = null, customLedgerPath = null) {
  const targetPath = resolveLedgerPath(customLedgerPath);
  let events = [];
  if (fs.existsSync(targetPath)) {
    const lines = fs.readFileSync(targetPath, 'utf8').trim().split('\n').filter(Boolean);
    events = lines.map(l => JSON.parse(l));
  }
  if (isKeptInMemory(targetPath)) events = [...events, ...inMemoryTestEvents];
  if (filterSkillId) return events.filter(e => e.skill_id === filterSkillId);
  return events;
}

// ─── Source Freshness Check (Section 12) ────────────────────────────────────
function checkSourceFreshness(testSpecification, agentDir = null) {
  const baseDir = agentDir || path.resolve(__dirname, '..');
  const skillId = testSpecification.skill_id;
  const skillFile = path.join(baseDir, 'skills', skillId, 'SKILL.md');

  if (!fs.existsSync(skillFile)) {
    return {
      fresh: false,
      reason: 'SOURCE_NOT_FOUND: SKILL.md does not exist on disk',
    };
  }

  const currentContent = fs.readFileSync(skillFile, 'utf8');
  const currentSourceHash = crypto.createHash('sha256').update(currentContent).digest('hex');
  const recordedSourceHash = testSpecification.evidence_sources?.[0]?.source_hash;

  if (recordedSourceHash && recordedSourceHash !== currentSourceHash) {
    return {
      fresh: false,
      reason: `SOURCE_STALE: recorded source_hash (${recordedSourceHash.slice(0, 8)}) !== current (${currentSourceHash.slice(0, 8)})`,
      current_hash: currentSourceHash,
      recorded_hash: recordedSourceHash,
    };
  }

  return {
    fresh: true,
    current_hash: currentSourceHash,
    recorded_hash: recordedSourceHash,
  };
}

// ─── Human Approval ─────────────────────────────────────────────────────────
// Names, role labels and status fields prove nothing: anyone can write them. A person approves
// by signing a digest of exactly what they approve. The key and the approvers come only from the
// settings that controlled writes use.
const REVIEW_OPERATION = 'skill-test-review';
const EVIDENCE_OPERATION = 'skill-evidence-promotion';

function digestOf(content) {
  return crypto.createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

function approvalRequest(operation, id, skillId, content) {
  return {
    remediation_id: `${operation}:${id}`,
    skill_id: skillId,
    candidate_digest: digestOf({ operation, ...content }),
  };
}

/** Reads a value once. Checking an object that can change between two reads proves nothing. */
function plainCopy(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function verifySkillApproval(approval, request) {
  const refuse = reason => ({ valid: false, reason });
  if (approval && typeof approval === 'object') {
    if (typeof approval.nonce !== 'string' || !approval.nonce.trim()) {
      return refuse('The approval has no nonce');
    }
    if (typeof approval.expires_at !== 'string' || !approval.expires_at) {
      return refuse('The approval has no expiry');
    }
  }
  return verifyHumanRemediationApproval(
    approval,
    request.remediation_id,
    request.skill_id,
    request.candidate_digest,
  );
}

/**
 * Ledger entries that take trust away. The default ledger always counts, so that another
 * ledger path cannot hide them. The ledger is not signed: deleting entries is not noticed.
 */
function readDistrustEvents(skillId) {
  const events = [
    ...readLedgerEvents(skillId, LEDGER_PATH),
    ...(resolveLedgerPath() === LEDGER_PATH ? [] : readLedgerEvents(skillId)),
  ].filter(e => DISTRUST_EVENTS.includes(e.event));
  // The same entry is in both ledgers when it was written with another ledger path.
  return [...new Map(events.map(e => [JSON.stringify([e.event_id, e.timestamp]), e])).values()];
}

/** Runs a check that needs the ledger. If the ledger cannot be read, nothing is verified. */
function withLedger(check, refuse) {
  try {
    return check();
  } catch (error) {
    return refuse(`Cannot use the certification ledger: ${error.message}`);
  }
}

/** Like withLedger, but only one process at a time: looking up a nonce and using it is one step. */
function withApprovalLock(check, refuse) {
  return withLedger(() => {
    const ledger = isKeptInMemory(LEDGER_PATH) ? resolveLedgerPath() : LEDGER_PATH;
    if (isKeptInMemory(ledger)) return check();
    const dir = path.dirname(ledger);
    fs.mkdirSync(dir, { recursive: true });
    const lock = ownershipLockLib.acquireOwnershipLock(`${ledger}.approvals.lock`, {
      ttlMs: 30000,
      waitTimeoutMs: 10000,
      runtime: 'node',
      operation: 'skill-cert-approval',
      containmentRoot: dir,
    });
    try {
      return check();
    } finally {
      ownershipLockLib.releaseOwnershipLock(lock);
    }
  }, refuse);
}

/** The ledger entry for this nonce, or undefined if it was never used. */
function findUsedApproval(approval, skillId) {
  return readDistrustEvents(skillId).find(
    e => e.event === 'HUMAN_APPROVAL_USED' && e.nonce === approval.nonce,
  );
}

function recordUsedApproval(approval, request) {
  appendLedgerEvent({
    event: 'HUMAN_APPROVAL_USED',
    skill_id: request.skill_id,
    remediation_id: request.remediation_id,
    candidate_digest: request.candidate_digest,
    approver: approval.approver.trim(),
    nonce: approval.nonce,
  });
}

/** Everything a reviewer sees in a test. The review state itself is not part of it. */
function reviewedContent(test) {
  const { review: _review, ...content } = test;
  return JSON.parse(JSON.stringify(content));
}

function testReviewRequest(test) {
  return approvalRequest(REVIEW_OPERATION, test.id, test.skill_id, {
    decision: 'APPROVED',
    test: reviewedContent(test),
  });
}

/** The parts of a review package that the review approval is checked against later. */
function approvedReviewFields(test) {
  return {
    test_id: test.id,
    skill_id: test.skill_id,
    source_evidence: test.evidence_sources,
    independence_analysis: test.independence,
    reviewed_test: reviewedContent(test),
  };
}

/** Uses up an approval. Returns the approver, or why nothing was approved. */
function useApproval(givenApproval, request, personName) {
  const approval = plainCopy(givenApproval);
  const refuse = reason => ({ valid: false, reason, request });
  // Uses are looked up by skill, and only text can be compared.
  if (typeof request.skill_id !== 'string') return refuse('The skill id is not text');
  const checked = verifySkillApproval(approval, request);
  if (!checked.valid) return refuse(checked.reason);
  if (personName && String(personName).trim().toLowerCase() !== checked.approver.toLowerCase()) {
    return refuse('The approval was signed by somebody else');
  }
  return withApprovalLock(() => {
    if (findUsedApproval(approval, request.skill_id)) {
      return refuse('The approval was already used');
    }
    recordUsedApproval(approval, request);
    return { ...checked, approval, request };
  }, refuse);
}

function approveTestReview(test, approval, reviewerName) {
  return useApproval(approval, testReviewRequest(test), reviewerName);
}

/** What a person signs to accept or reject a package of observations. */
function humanValidationRequest(reviewPackage, decision, reason) {
  const skillId = reviewPackage.skill_id;
  return approvalRequest('skill-human-validation', skillId, skillId, {
    decision,
    reason,
    package: reviewPackage,
    after_revocation: revocationState(skillId),
  });
}

/** Throws unless the test still is what a person signed. */
function assertTestApproved(test) {
  const checked = verifySkillApproval(test.review?.approval, testReviewRequest(test));
  if (!checked.valid) {
    throw new Error(`The test has no verified human approval: ${checked.reason}`);
  }
}

function executionSummary(executionResult) {
  return {
    digest: digestOf(executionResult),
    status: executionResult.status,
    provenance: executionResult.provenance,
    failed_assertions: (executionResult.assertions?.failed || []).length,
    hash: executionResult.evidence?.hash || 'NO_HASH',
    classification: executionResult.repeatability?.classification,
    runs: executionResult.repeatability?.runs,
    passed_runs: executionResult.repeatability?.passed_runs,
  };
}

/**
 * Every revocation changes this value, so approvals that were signed before it no longer match.
 * It covers all of them: one more entry can never bring an earlier value back.
 */
function revocationState(skillId) {
  const revocations = readDistrustEvents(skillId).filter(
    e => e.event === 'CERTIFICATION_REVOKED',
  );
  return revocations.length > 0 ? digestOf(revocations.map(e => [e.event_id, e.timestamp])) : null;
}

function requiredRunsFor(skillId) {
  return isSecuritySkill(skillId) ? 5 : 3;
}

/** Why a signed run is still no evidence, or null. Signing does not make a failed run pass. */
function executionProblem(execution, skillId) {
  if (execution.provenance === 'SIMULATED') return 'the execution was simulated';
  if (execution.status !== 'PASS') return `the execution status is ${execution.status}`;
  if (execution.failed_assertions !== 0) return 'the execution has failed assertions';
  if (![REPEATABILITY.DETERMINISTIC, REPEATABILITY.STABLE].includes(execution.classification)) {
    return `the execution is ${execution.classification}`;
  }
  if (!(execution.runs >= requiredRunsFor(skillId))) return 'the execution has too few runs';
  if (execution.passed_runs !== execution.runs) return 'not every execution run passed';
  return null;
}

/** The id follows from the approval: looking at evidence twice does not make it two pieces. */
function evidenceIdFor({ evidence_approval: approval }) {
  return `EVD-${digestOf([approval.candidate_digest, approval.nonce]).slice(0, 20)}`;
}

function evidenceRequestFor(reviewedTest, execution) {
  return approvalRequest(EVIDENCE_OPERATION, reviewedTest.id, reviewedTest.skill_id, {
    review_digest: testReviewRequest(reviewedTest).candidate_digest,
    execution,
    after_revocation: revocationState(reviewedTest.skill_id),
  });
}

function evidenceApprovalRequest(testSpecification, reviewPackage, executionResult) {
  return evidenceRequestFor(
    reviewPackage?.reviewed_test || reviewedContent(testSpecification),
    executionSummary(executionResult),
  );
}

function isSecuritySkill(skillId) {
  return ['security', 'red-team', 'vulnerability', 'audit-and-fix', 'zero-trust'].some(word =>
    skillId.includes(word),
  );
}

/** Why a test proves nothing about the skill, or null. */
function independenceProblem(test) {
  if (!test.independence || test.independence.verified !== true) {
    return 'CIRCULAR_OR_DEPENDENT: Expectation is not independently verified from implementation';
  }
  const expSrc = String(test.independence.expectation_source || '').toLowerCase();
  const impSrc = String(test.independence.implementation_source || '').toLowerCase();
  if (expSrc === impSrc || expSrc.includes('runtime') || expSrc.includes('observed_output')) {
    return 'CIRCULAR_EVIDENCE: Expectation derives from runtime implementation output';
  }
  return null;
}

/** Why the test being promoted is not the one that was reviewed, or null. */
function reviewMismatch(testSpecification, reviewedTest) {
  const parts = {
    id: t => t.id,
    skill: t => t.skill_id,
    claim: t => [t.claim?.id, t.claim?.statement],
    'test type': t => t.test_type,
    source: t => (t.evidence_sources || []).map(s => s.source_hash),
    independence: t => [
      t.independence?.verified,
      t.independence?.expectation_source,
      t.independence?.implementation_source,
    ],
  };
  const changed = Object.keys(parts).filter(
    name =>
      JSON.stringify(parts[name](testSpecification)) !== JSON.stringify(parts[name](reviewedTest)),
  );
  return changed.length > 0 ? `Differs from the reviewed test in: ${changed.join(', ')}` : null;
}

/**
 * Checks the signatures behind an evidence record again, and that the record says what was signed.
 * Whether the source file changed since then is for checkSourceFreshness.
 */
function verifyEvidenceRecord(record) {
  const refuse = reason => ({ verified: false, reason });
  return withLedger(() => checkEvidenceRecord(plainCopy(record), refuse), refuse);
}

function checkEvidenceRecord(record, refuse) {
  const { reviewed_test: test, execution, review_approval, evidence_approval } =
    record?.authorization || {};
  if (!test || !execution) return refuse('The evidence carries no signed approval');

  const review = verifySkillApproval(review_approval, testReviewRequest(test));
  if (!review.valid) return refuse(`Test review: ${review.reason}`);
  const evidence = verifySkillApproval(evidence_approval, evidenceRequestFor(test, execution));
  if (!evidence.valid) return refuse(`Evidence: ${evidence.reason}`);
  const problem = executionProblem(execution, test.skill_id);
  if (problem) return refuse(`Evidence: ${problem}`);
  const dependent = independenceProblem(test);
  if (dependent) return refuse(`Test: ${dependent}`);
  if (!test.evidence_sources?.[0]?.source_hash) return refuse('Test: it names no source version');

  const trustLevel = isSecuritySkill(test.skill_id) ? 'E5' : 'E2';
  const signed = {
    evidence_id: evidenceIdFor(record.authorization),
    test_id: test.id,
    skill_id: test.skill_id,
    claim_id: test.claim?.id,
    claim_statement: test.claim?.statement,
    test_type: test.test_type,
    trust_level: trustLevel,
    trust_rank: EVIDENCE_TRUST_LEVELS[trustLevel].rank,
    source_hash: test.evidence_sources?.[0]?.source_hash,
    reviewer: review.approver,
    evidence_approver: evidence.approver,
    execution_hash: execution.hash,
    repeatability: [execution.classification, execution.runs, execution.passed_runs],
  };
  const { classification, runs, passed_runs } = record.repeatability || {};
  const stated = {
    ...record,
    source_hash: record.source_freshness?.source_hash,
    repeatability: [classification, runs, passed_runs],
  };
  const changed = Object.keys(signed).filter(
    name => JSON.stringify(signed[name]) !== JSON.stringify(stated[name]),
  );
  if (changed.length > 0) return refuse(`Differs from what was signed: ${changed.join(', ')}`);
  return { verified: true, reviewer: review.approver, approver: evidence.approver };
}

// ─── Evidence Promotion Gate (Section 13) ───────────────────────────────────
function promoteEvidence(
  testSpecification,
  reviewPackage,
  executionResult,
  _skillRaw = {},
  options = {},
) {
  const skillId = testSpecification.skill_id;
  const isSecurity = isSecuritySkill(skillId);

  // Gate 1: Test Review Validation
  if (
    testSpecification.review?.status !== 'APPROVED' ||
    reviewPackage?.review_decision !== 'APPROVED'
  ) {
    return {
      promoted: false,
      code: 'PROMOTION_REJECTED',
      reason: 'UNAPPROVED_TEST: Test specification has not been approved by reviewer gate',
    };
  }

  // Gate 2: Security Human Approval Gate
  if (isSecurity) {
    const reviewer = String(reviewPackage.reviewer || '');
    if (
      !reviewer ||
      reviewer.toLowerCase().includes('auto') ||
      reviewer.toLowerCase().includes('bot')
    ) {
      return {
        promoted: false,
        code: 'PROMOTION_REJECTED',
        reason:
          'SECURITY_GATE_FAILED: Security-classified skills require verified human reviewer approval',
      };
    }
  }

  // Gate 3: Test Independence & Circularity
  const dependent = independenceProblem(testSpecification);
  if (dependent) return { promoted: false, code: 'PROMOTION_REJECTED', reason: dependent };

  // Gate 4: Source Freshness
  const freshness = checkSourceFreshness(testSpecification, options.agentDir);
  if (!freshness.fresh) {
    // Refused with or without this entry.
    withLedger(
      () =>
        appendLedgerEvent({
          event: 'SOURCE_STALE',
          skill_id: skillId,
          test_id: testSpecification.id,
          reason: freshness.reason,
        }),
      () => null,
    );
    return {
      promoted: false,
      code: 'PROMOTION_REJECTED',
      reason: freshness.reason,
    };
  }

  // Gate 5: Execution Result Validation
  if (executionResult?.provenance === 'SIMULATED' || executionResult?.status === 'UNVERIFIED') {
    return {
      promoted: false,
      code: 'UNVERIFIED',
      status: 'UNVERIFIED',
      reason: 'SIMULATED_EXECUTION: The skill was not run, so there is no result to approve',
    };
  }
  if (!executionResult || executionResult.status !== 'PASS') {
    return {
      promoted: false,
      code: 'PROMOTION_REJECTED',
      reason: `EXECUTION_FAILED: Test execution resulted in ${executionResult?.status || 'NO_RESULT'}`,
    };
  }

  // Gate 6: Repeatability Validation
  const rep = executionResult.repeatability?.classification;
  const isDeterministic = rep === REPEATABILITY.DETERMINISTIC;
  const isStable = rep === REPEATABILITY.STABLE;

  if (!isDeterministic && !isStable) {
    return {
      promoted: false,
      code: 'PROMOTION_REJECTED',
      reason: `REPEATABILITY_FAILED: Classification is ${rep || 'UNKNOWN'}; must be DETERMINISTIC`,
    };
  }

  // Gate 7: Repetition Count Requirements
  const requiredRuns = requiredRunsFor(skillId);
  if ((executionResult.repeatability?.runs || 0) < requiredRuns) {
    return {
      promoted: false,
      code: 'PROMOTION_REJECTED',
      reason: `INSUFFICIENT_REPETITIONS: Expected >= ${requiredRuns} runs, found ${executionResult.repeatability?.runs || 0}`,
    };
  }

  if (executionResult.repeatability.passed_runs !== executionResult.repeatability.runs) {
    return {
      promoted: false,
      code: 'PROMOTION_REJECTED',
      reason: `REPETITIONS_FAILED: ${executionResult.repeatability.passed_runs ?? 'Unknown number'} of ${executionResult.repeatability.runs} runs passed`,
    };
  }

  // Gate 8: Side Effects and Forbidden Violations
  const failedAssertions = executionResult.assertions?.failed || [];
  if (failedAssertions.length > 0) {
    return {
      promoted: false,
      code: 'PROMOTION_REJECTED',
      reason: `ASSERTION_FAILURES: Execution failed assertions: ${failedAssertions.join('; ')}`,
    };
  }

  // Gate 9: Signed human approval of the reviewed test and of this exact result
  let request;
  const unverified = reason => ({
    promoted: false,
    code: 'UNVERIFIED',
    status: 'UNVERIFIED',
    reason,
    approval_request: request,
  });
  const failed = withLedger(() => {
    request = evidenceApprovalRequest(testSpecification, reviewPackage, executionResult);
    return null;
  }, unverified);
  if (failed) return failed;
  return withApprovalLock(() => {
    // Again: a revocation may have been recorded while waiting for the lock.
    request = evidenceApprovalRequest(testSpecification, reviewPackage, executionResult);
    return recordApprovedEvidence();
  }, unverified);

  function recordApprovedEvidence() {
    const reviewedTest = plainCopy(reviewPackage.reviewed_test);
    const reviewApproval = plainCopy(reviewPackage.review_approval);
    if (!reviewedTest) return unverified('Test review: The review package has no reviewed test');
    const reviewed = verifySkillApproval(reviewApproval, testReviewRequest(reviewedTest));
    if (!reviewed.valid) return unverified(`Test review: ${reviewed.reason}`);
    if (
      String(reviewPackage.reviewer || '').trim().toLowerCase() !== reviewed.approver.toLowerCase()
    ) {
      return unverified('Test review: The approval was signed by somebody else than the reviewer');
    }
    const mismatch = reviewMismatch(testSpecification, reviewedTest);
    if (mismatch) return unverified(mismatch);
    if (!freshness.recorded_hash) return unverified('The evidence names no source version');

    const evidenceApproval = plainCopy(options.evidenceApprovals?.[testSpecification.id]);
    const approved = verifySkillApproval(evidenceApproval, request);
    if (!approved.valid) return unverified(`Evidence: ${approved.reason}`);
    const used = findUsedApproval(evidenceApproval, skillId);
    if (used && used.candidate_digest !== request.candidate_digest) {
      return unverified('Evidence: The approval was already used for something else');
    }

    // All Gates Passed -> Construct Promoted Evidence Record
    const evidenceId = evidenceIdFor({ evidence_approval: evidenceApproval });
    const trustLevel = isSecurity ? 'E5' : 'E2';

    const promotedRecord = {
      evidence_id: evidenceId,
      test_id: testSpecification.id,
      skill_id: skillId,
      claim_id: testSpecification.claim?.id,
      claim_statement: testSpecification.claim?.statement,
      test_type: testSpecification.test_type,
      trust_level: trustLevel,
      trust_rank: EVIDENCE_TRUST_LEVELS[trustLevel].rank,
      independent: true,
      certifying: true,
      source_freshness: {
        verified: true,
        source_hash: freshness.current_hash,
      },
      repeatability: {
        classification: rep,
        runs: executionResult.repeatability?.runs,
        passed_runs: executionResult.repeatability?.passed_runs,
      },
      reviewer: reviewed.approver,
      evidence_approver: approved.approver,
      review_date: reviewPackage.review_date,
      execution_hash: executionResult.evidence?.hash || 'NO_HASH',
      promoted_at: new Date().toISOString(),
      status: 'PROMOTED',
      authorization: {
        reviewed_test: reviewedTest,
        review_approval: reviewApproval,
        execution: executionSummary(executionResult),
        evidence_approval: evidenceApproval,
      },
    };

    // Record to Ledger
    if (!used) {
      recordUsedApproval(evidenceApproval, request);
      appendLedgerEvent({
        event: 'EVIDENCE_PROMOTED',
        skill_id: skillId,
        test_id: testSpecification.id,
        claim_id: testSpecification.claim?.id,
        evidence_id: evidenceId,
        trust_level: trustLevel,
        repeatability: rep,
      });
    }

    return {
      promoted: true,
      evidence: promotedRecord,
    };
  }
}

// ─── Certification Revocation (Section 14) ──────────────────────────────────
function revokeCertification(skillId, reason, reviewerName = 'Tribunal Security Gate') {
  const previousStatus = withLedger(
    () => (readLedgerEvents(skillId).length > 0 ? 'ACTIVE' : 'NONE'),
    () => 'UNKNOWN', // a damaged ledger must not stop a revocation
  );

  const revocationRecord = {
    skill_id: skillId,
    event: 'CERTIFICATION_REVOKED',
    previous_status: previousStatus,
    reason,
    revoked_by: reviewerName,
    timestamp: new Date().toISOString(),
  };

  appendLedgerEvent(revocationRecord);

  return {
    success: true,
    revocation: revocationRecord,
  };
}

// ─── Claim-Level Evaluation & Aggregation (Sections 6-8) ────────────────────
function evaluateClaimStates(
  claims,
  testInventory,
  reviewPackages,
  executionResults,
  options = {},
) {
  const claimStates = {};

  for (const claim of claims) {
    if (claim.testability === 'UNTESTABLE') {
      claimStates[claim.id] = {
        claim_id: claim.id,
        statement: claim.statement,
        status: CLAIM_STATUS.UNTESTED,
        reason: 'Reference-only or non-mechanical behavioral claim',
        evidence_ids: [],
        certifying: false,
      };
      continue;
    }

    // Find tests for this claim
    const matchingTests = testInventory.filter(t => t.claim_id === claim.id);

    if (matchingTests.length === 0) {
      claimStates[claim.id] = {
        claim_id: claim.id,
        statement: claim.statement,
        status: CLAIM_STATUS.UNTESTED,
        evidence_ids: [],
        certifying: false,
      };
      continue;
    }

    let claimStatus = CLAIM_STATUS.TEST_PENDING;
    const promotedEvidence = [];
    const failureReasons = [];
    const outcomes = [];

    for (const testItem of matchingTests) {
      outcomes.push(claimStatus);
      const review = reviewPackages[testItem.test_id];
      const result = executionResults[testItem.test_id];

      if (!review) {
        claimStatus = CLAIM_STATUS.TEST_PENDING;
        continue;
      }

      if (review.review_decision === 'REJECTED') {
        claimStatus = CLAIM_STATUS.TEST_REJECTED;
        failureReasons.push(`Reviewer rejected test: ${review.review_reason || 'Unknown'}`);
        continue;
      }

      if (review.review_decision !== 'APPROVED') {
        claimStatus =
          review.review_decision === 'UNVERIFIED'
            ? CLAIM_STATUS.UNVERIFIED
            : CLAIM_STATUS.TEST_PENDING;
        continue;
      }

      // Check result
      if (!result) {
        claimStatus = CLAIM_STATUS.TEST_APPROVED;
        continue;
      }

      if (result.status !== 'PASS' && result.status !== 'UNVERIFIED') {
        claimStatus = CLAIM_STATUS.EXECUTION_FAILED;
        failureReasons.push(`Execution status ${result.status}`);
        continue;
      }

      if (result.repeatability?.classification === REPEATABILITY.NONDETERMINISTIC) {
        claimStatus = CLAIM_STATUS.NONDETERMINISTIC;
        failureReasons.push('Execution showed non-deterministic output across runs');
        continue;
      }

      // Promote evidence
      const testSpec = {
        id: testItem.test_id,
        skill_id: testItem.skill_id,
        claim,
        test_type: testItem.test_type,
        review: { status: review.review_decision },
        evidence_sources: review.source_evidence,
        independence: review.independence_analysis,
      };

      const promotion = promoteEvidence(testSpec, review, result, {}, options);

      if (promotion.promoted) {
        promotedEvidence.push(promotion.evidence);
        claimStatus = CLAIM_STATUS.VERIFIED;
      } else {
        if (promotion.reason.includes('SOURCE_STALE')) {
          claimStatus = CLAIM_STATUS.STALE;
        } else if (promotion.code === 'UNVERIFIED') {
          claimStatus = CLAIM_STATUS.UNVERIFIED;
        } else {
          claimStatus = CLAIM_STATUS.EXECUTION_FAILED;
        }
        failureReasons.push(promotion.reason);
      }
    }

    outcomes.push(claimStatus);
    // One passing test does not hide a failed, rejected or outdated one, whatever their order.
    // Tests that are not finished yet say nothing against the claim.
    claimStatus =
      [
        CLAIM_STATUS.EXECUTION_FAILED,
        CLAIM_STATUS.NONDETERMINISTIC,
        CLAIM_STATUS.TEST_REJECTED,
        CLAIM_STATUS.STALE,
        CLAIM_STATUS.VERIFIED,
      ].find(status => outcomes.includes(status)) || claimStatus;

    claimStates[claim.id] = {
      claim_id: claim.id,
      statement: claim.statement,
      status: claimStatus,
      evidence_ids: promotedEvidence.map(e => e.evidence_id),
      evidence: promotedEvidence,
      certifying: claimStatus === CLAIM_STATUS.VERIFIED,
      failure_reasons: failureReasons,
    };
  }

  return claimStates;
}

// ─── Skill Certification Evaluation (Sections 7-8) ──────────────────────────
/** A claim counts as verified only when its state carries evidence that still checks out. */
function hasVerifiedEvidence(skillName, claim, records, options) {
  return (records || []).some(
    record =>
      record?.skill_id === skillName &&
      record.claim_id === claim.id &&
      (claim.statement === undefined || record.claim_statement === claim.statement) &&
      verifyEvidenceRecord(record).verified &&
      checkSourceFreshness(record.authorization.reviewed_test, options.agentDir).fresh,
  );
}

function evaluateSkillCertification(skillName, claims, claimStates, options = {}) {
  const isReferenceOnly =
    skillName.includes('principles') ||
    skillName === 'apple-design' ||
    skillName === 'database-design' ||
    skillName === 'frontend-design' ||
    skillName === 'system-design-pro';

  if (isReferenceOnly) {
    return {
      skill_id: skillName,
      status: CERTIFICATION_LEVELS.UNPROVABLE,
      structural_certified: true,
      behavioral_certified: false,
      coverage: 0,
      claims_summary: {
        total: claims.length,
        verified: 0,
        failed: 0,
        stale: 0,
        unprovable: claims.length,
      },
      reason: 'Reference-only skill is excluded from behavioral certification (STD-100 invariant)',
    };
  }

  // A claim that is listed twice counts once. Another statement is another claim.
  const applicableClaims = [
    ...new Map(
      claims
        .filter(c => c.testability !== 'UNTESTABLE')
        .map(c => [JSON.stringify([c.id, c.statement]), c]),
    ).values(),
  ];

  if (applicableClaims.length === 0) {
    return {
      skill_id: skillName,
      status: CERTIFICATION_LEVELS.UNPROVABLE,
      structural_certified: true,
      behavioral_certified: false,
      coverage: 0,
      claims_summary: {
        total: claims.length,
        verified: 0,
        failed: 0,
        stale: 0,
        unprovable: claims.length,
      },
      reason: 'Zero applicable testable claims',
    };
  }

  let verifiedCount = 0;
  let failedCount = 0;
  let staleCount = 0;
  let unprovableCount = 0;
  let unverifiedCount = 0;

  for (const claim of applicableClaims) {
    const cs = claimStates[claim.id];
    if (!cs) {
      unprovableCount++;
      continue;
    }

    if (cs.status === CLAIM_STATUS.VERIFIED || cs.status === CLAIM_STATUS.UNVERIFIED) {
      if (
        cs.status === CLAIM_STATUS.VERIFIED &&
        hasVerifiedEvidence(skillName, claim, cs.evidence, options)
      )
        verifiedCount++;
      else unverifiedCount++;
    } else if (
      cs.status === CLAIM_STATUS.EXECUTION_FAILED ||
      cs.status === CLAIM_STATUS.TEST_REJECTED
    )
      failedCount++;
    else if (cs.status === CLAIM_STATUS.STALE) staleCount++;
    else unprovableCount++;
  }

  const coverage = Math.round((verifiedCount / applicableClaims.length) * 100);

  let status = CERTIFICATION_LEVELS.PARTIAL;

  if (verifiedCount === 0) {
    status = CERTIFICATION_LEVELS.UNPROVABLE;
  } else if (coverage >= 95 && failedCount === 0 && staleCount === 0) {
    status = CERTIFICATION_LEVELS.BEHAVIORALLY_CERTIFIED;
  } else if (coverage >= 75 && failedCount === 0 && staleCount === 0) {
    status = CERTIFICATION_LEVELS.HIGH_CONFIDENCE;
  } else {
    status = CERTIFICATION_LEVELS.PARTIAL;
  }

  return {
    skill_id: skillName,
    status,
    structural_certified: true,
    behavioral_certified: status === CERTIFICATION_LEVELS.BEHAVIORALLY_CERTIFIED,
    coverage,
    claims_summary: {
      total: applicableClaims.length,
      verified: verifiedCount,
      failed: failedCount,
      stale: staleCount,
      unprovable: unprovableCount,
      unverified: unverifiedCount,
    },
    ...(unverifiedCount > 0 && {
      reason: `${unverifiedCount} claim(s) are UNVERIFIED: no valid signed human approval of their evidence`,
    }),
  };
}

// ─── Certification Diff & Regression Detection (Sections 19-20) ─────────────
function compareCertificationSnapshots(previousSnapshot, currentSnapshot) {
  const diff = {
    timestamp: new Date().toISOString(),
    NEWLY_CERTIFIED: [],
    UPGRADED: [],
    UNCHANGED: [],
    DEGRADED: [],
    REVOKED: [],
    STALE: [],
    NEW_FAILURE: [],
  };

  const regressions = [];

  const prevSkills = previousSnapshot?.skills || {};
  const currSkills = currentSnapshot?.skills || {};

  const rank = {
    [CERTIFICATION_LEVELS.UNPROVABLE]: 0,
    [CERTIFICATION_LEVELS.STRUCTURAL_ONLY]: 1,
    [CERTIFICATION_LEVELS.PARTIAL]: 2,
    [CERTIFICATION_LEVELS.HIGH_CONFIDENCE]: 3,
    [CERTIFICATION_LEVELS.BEHAVIORALLY_CERTIFIED]: 4,
  };

  for (const [skillId, currentProfile] of Object.entries(currSkills)) {
    const prevProfile = prevSkills[skillId];

    if (!prevProfile) {
      if (currentProfile.status === CERTIFICATION_LEVELS.BEHAVIORALLY_CERTIFIED) {
        diff.NEWLY_CERTIFIED.push(skillId);
      } else {
        diff.UNCHANGED.push(skillId);
      }
      continue;
    }

    const prevRank = rank[prevProfile.status] ?? 0;
    const currRank = rank[currentProfile.status] ?? 0;

    if (currentProfile.status === 'REVOKED') {
      diff.REVOKED.push(skillId);
      regressions.push({
        skill: skillId,
        previous_state: prevProfile.status,
        current_state: 'REVOKED',
        cause: currentProfile.reason || 'Certification revoked',
        timestamp: new Date().toISOString(),
      });
    } else if (currentProfile.status === 'STALE') {
      diff.STALE.push(skillId);
      regressions.push({
        skill: skillId,
        previous_state: prevProfile.status,
        current_state: 'STALE',
        cause: 'Source hash changed after certification',
        timestamp: new Date().toISOString(),
      });
    } else if (currRank > prevRank) {
      if (currentProfile.status === CERTIFICATION_LEVELS.BEHAVIORALLY_CERTIFIED) {
        diff.NEWLY_CERTIFIED.push(skillId);
      } else {
        diff.UPGRADED.push(skillId);
      }
    } else if (currRank < prevRank) {
      diff.DEGRADED.push(skillId);
      regressions.push({
        skill: skillId,
        previous_state: prevProfile.status,
        current_state: currentProfile.status,
        cause: 'Coverage or repeatability degradation',
        timestamp: new Date().toISOString(),
      });
    } else {
      diff.UNCHANGED.push(skillId);
    }
  }

  return { diff, regressions };
}

module.exports = {
  EVIDENCE_TRUST_LEVELS,
  CLAIM_STATUS,
  CERTIFICATION_LEVELS,
  REPEATABILITY,
  LEDGER_PATH,
  appendLedgerEvent,
  readLedgerEvents,
  checkSourceFreshness,
  testReviewRequest,
  approvedReviewFields,
  approveTestReview,
  assertTestApproved,
  evidenceApprovalRequest,
  executionSummary,
  evidenceIdFor,
  humanValidationRequest,
  revocationState,
  useApproval,
  withLedger,
  hasVerifiedEvidence,
  verifyEvidenceRecord,
  promoteEvidence,
  revokeCertification,
  evaluateClaimStates,
  evaluateSkillCertification,
  compareCertificationSnapshots,
};
