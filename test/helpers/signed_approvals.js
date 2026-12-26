'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cert = require('../../.agent/scripts/skill_certification_engine');

const KEY = 'TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY';
const NAMES = 'TRIBUNAL_WRITE_APPROVERS';

/** Signs an approval request the way a person holding the private key would. */
function sign(privateKey, request, approver, overrides = {}) {
  const approval = {
    remediation_id: request.remediation_id,
    skill_id: request.skill_id,
    candidate_digest: request.candidate_digest,
    approver,
    nonce: crypto.randomUUID(),
    expires_at: new Date(Date.now() + 600000).toISOString(),
    ...overrides,
  };
  const payload = JSON.stringify({
    remediation_id: approval.remediation_id,
    skill_id: approval.skill_id,
    candidate_digest: approval.candidate_digest,
    approver: approval.approver,
    nonce: approval.nonce || '',
    expires_at: approval.expires_at || '',
  });
  approval.signature = crypto.sign(null, Buffer.from(payload), privateKey).toString('base64');
  return approval;
}

/** Makes the named people trusted approvers, with a key made for this test only. */
function trustApprovers(...names) {
  const before = { [KEY]: process.env[KEY], [NAMES]: process.env[NAMES] };
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  process.env[KEY] = publicKey.export({ type: 'spki', format: 'pem' });
  process.env[NAMES] = names.join(',');
  return {
    publicKey,
    approve: (request, approver = names[0], overrides) =>
      sign(privateKey, request, approver, overrides),
    restore() {
      for (const [name, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    },
  };
}

/** A temporary .agent folder that holds one skill, so evidence can be tied to a real file. */
function skillFolder(skillId) {
  const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-approval-'));
  const file = path.join(agentDir, 'skills', skillId, 'SKILL.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `# ${skillId}\n`);
  return {
    agentDir,
    file,
    sourceHash: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
    remove: () => fs.rmSync(agentDir, { recursive: true, force: true }),
  };
}

/** A review package for `test` that carries a real signed review approval. */
function approvedReview(people, test, reviewer) {
  return {
    ...cert.approvedReviewFields(test),
    review_decision: 'APPROVED',
    reviewer: reviewer || process.env[NAMES].split(',')[0],
    review_date: new Date().toISOString(),
    review_approval: people.approve(cert.testReviewRequest(test), reviewer),
  };
}

function passingRun(runs = 5) {
  return {
    status: 'PASS',
    repeatability: { classification: 'DETERMINISTIC', runs, passed_runs: runs },
    assertions: { failed: [] },
    evidence: { hash: crypto.randomUUID() },
  };
}

/** The claim state a claim gets after its evidence was really promoted. */
function verifiedClaim(people, folder, skillId, claimId) {
  const test = {
    id: `TEST-${claimId}`,
    skill_id: skillId,
    claim: { id: claimId, statement: `Statement of ${claimId}` },
    test_type: 'POSITIVE',
    review: { status: 'APPROVED' },
    independence: {
      verified: true,
      expectation_source: 'contract.outputs',
      implementation_source: 'skill.runtime_execution',
    },
    evidence_sources: [{ source_hash: folder.sourceHash }],
  };
  const review = approvedReview(people, test);
  const run = passingRun();
  const promotion = cert.promoteEvidence(
    test,
    review,
    run,
    {},
    {
      agentDir: folder.agentDir,
      evidenceApprovals: {
        [test.id]: people.approve(cert.evidenceApprovalRequest(test, review, run)),
      },
    },
  );
  if (!promotion.promoted) throw new Error(promotion.reason);
  return { test, review, run, state: { status: 'VERIFIED', evidence: [promotion.evidence] } };
}

module.exports = {
  sign,
  trustApprovers,
  skillFolder,
  approvedReview,
  passingRun,
  verifiedClaim,
};
