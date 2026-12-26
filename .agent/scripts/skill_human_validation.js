const crypto = require('crypto');
const { humanValidationRequest, useApproval, withLedger } = require('./skill_certification_engine');

function createReviewPackage(skillId, expectations, observations) {
  const pkg = {
    skill_id: skillId,
    timestamp: new Date().toISOString(),
    expectations,
    observations,
  };
  pkg.hash = crypto.createHash('sha256').update(JSON.stringify(pkg)).digest('hex');
  return pkg;
}

function processHumanValidation(reviewPackage, decision, reviewerName, reason, options = {}) {
  if (!['ACCEPT', 'REJECT', 'REQUEST_MORE_EVIDENCE'].includes(decision)) {
    throw new Error('Invalid decision');
  }

  // The signature covers the package as it is now, not the hash that it states.
  const checked = withLedger(
    () =>
      useApproval(
        options.approval,
        humanValidationRequest(reviewPackage, decision, reason),
        reviewerName,
      ),
    problem => ({ valid: false, reason: problem }),
  );
  const verified = checked.valid;

  return {
    status: verified ? 'VERIFIED' : 'UNVERIFIED',
    ...(!verified && {
      unverified_reason: checked.reason,
      approval_request: checked.request,
    }),
    reviewer: checked.approver || reviewerName,
    timestamp: new Date().toISOString(),
    scope: 'behavioral',
    decision,
    reason,
    hash_of_review_package: reviewPackage.hash,
  };
}

module.exports = {
  createReviewPackage,
  processHumanValidation,
};
