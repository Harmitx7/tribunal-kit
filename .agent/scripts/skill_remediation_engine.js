const { requireKit } = require('./_kit');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { evaluateAllSkills } = require('./skill_quality_engine');
const { parseContract: _parseContract } = require('./skill_contract_engine');
const { assertWithinRoot } = require('./_utils');

const {
  writeFileAtomic,
  acquireOwnershipLock,
  releaseOwnershipLock,
} = requireKit('src/utils/ownership_lock');

function writeTargetAtomically(targetPath, content, rootDir) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const root = rootDir ? path.resolve(rootDir) : path.dirname(path.resolve(targetPath));
  if (acquireOwnershipLock) {
    const lockHandle = acquireOwnershipLock(`${path.resolve(targetPath)}.lock`, {
      ttlMs: 10000,
      waitTimeoutMs: 5000,
      runtime: 'node',
      operation: 'skill-remediation-write',
      containmentRoot: path.dirname(path.resolve(targetPath)),
    });
    try {
      writeFileAtomic(path.resolve(targetPath), content, {
        lockHandle,
        containmentRoot: root,
        fsync: true,
      });
    } finally {
      releaseOwnershipLock(lockHandle);
    }
  } else {
    writeFileAtomic(path.resolve(targetPath), content);
  }
}

/**
 * The trusted key and the allowed approvers come only from the same settings as controlled
 * writes. A key inside the approval itself proves nothing, because anyone can make one.
 */
function verifyHumanRemediationApproval(humanApproval, planId, skillId, candidateDigest) {
  if (!humanApproval || typeof humanApproval !== 'object') {
    return { valid: false, reason: 'Missing humanApproval payload' };
  }
  const approver = typeof humanApproval.approver === 'string' ? humanApproval.approver.trim() : '';
  if (!approver || /^(agent|ai|llm|auto|bot|system|subagent)\b/i.test(approver)) {
    return { valid: false, reason: 'Automated or agent-supplied approval cannot satisfy Human Gate' };
  }
  if (humanApproval.remediation_id && humanApproval.remediation_id !== planId) {
    return { valid: false, reason: 'Approval remediation_id mismatch' };
  }
  if (humanApproval.candidate_digest !== candidateDigest) {
    return { valid: false, reason: 'Approval candidate_digest mismatch' };
  }
  if (humanApproval.expires_at) {
    const exp = Date.parse(humanApproval.expires_at);
    if (!Number.isFinite(exp) || exp <= Date.now()) {
      return { valid: false, reason: 'Human approval expired' };
    }
  }
  if (!humanApproval.signature) {
    return { valid: false, reason: 'A cryptographic signature is required' };
  }
  const trustedKey = process.env.TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY;
  const approvers = (process.env.TRIBUNAL_WRITE_APPROVERS || '')
    .split(',')
    .map(name => name.trim().toLowerCase())
    .filter(Boolean);
  if (!trustedKey || approvers.length === 0) {
    return {
      valid: false,
      reason:
        'Human approval is not configured: set TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY and TRIBUNAL_WRITE_APPROVERS',
    };
  }
  if (!approvers.includes(approver.toLowerCase())) {
    return { valid: false, reason: 'Approver is not in TRIBUNAL_WRITE_APPROVERS' };
  }
  try {
    const payload = JSON.stringify({
      remediation_id: planId,
      skill_id: skillId,
      candidate_digest: candidateDigest,
      approver,
      nonce: humanApproval.nonce || '',
      expires_at: humanApproval.expires_at || '',
    });
    const key = crypto.createPublicKey(trustedKey);
    if (key.asymmetricKeyType !== 'ed25519') {
      return { valid: false, reason: 'TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY is not an Ed25519 key' };
    }
    const ok = crypto.verify(
      null,
      Buffer.from(payload, 'utf8'),
      key,
      Buffer.from(String(humanApproval.signature), 'base64'),
    );
    if (!ok) {
      return { valid: false, reason: 'Invalid Ed25519 Human Gate signature' };
    }
  } catch (err) {
    return { valid: false, reason: `Human Gate verification error: ${err.message}` };
  }
  return { valid: true, approver };
}

const { validateResourceId } = requireKit('src/security/boundary');

const AGENT_DIR = path.join(__dirname, '..');
const QUALITY_REPORT_PATH = path.join(AGENT_DIR, '../phase17/skill_quality_report.json');
const SNAPSHOTS_DIR = path.join(AGENT_DIR, '../phase18/snapshots');
const HISTORY_PATH = path.join(AGENT_DIR, 'data/remediation_history.jsonl');
const PLANS_PATH = path.join(AGENT_DIR, '../phase18/remediation_plans.json');

function resolvePaths(options = {}) {
  const agentDir = options.agentDir ? path.resolve(options.agentDir) : AGENT_DIR;
  const skillsDir = options.skillsDir ? path.resolve(options.skillsDir) : path.join(agentDir, 'skills');
  return {
    agentDir,
    skillsDir,
    qualityReportPath: options.qualityReportPath ? path.resolve(options.qualityReportPath) : QUALITY_REPORT_PATH,
    snapshotsDir: options.snapshotsDir ? path.resolve(options.snapshotsDir) : SNAPSHOTS_DIR,
    historyPath: options.historyPath ? path.resolve(options.historyPath) : HISTORY_PATH,
    plansPath: options.plansPath ? path.resolve(options.plansPath) : PLANS_PATH,
  };
}

function assertNoSymlinkTarget(rootDir, targetPath) {
  const absRoot = path.resolve(rootDir);
  const absTarget = path.resolve(targetPath);
  const rel = path.relative(absRoot, absTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Security Violation: "${targetPath}" escapes "${absRoot}".`);
  }
  let curr = absRoot;
  for (const part of rel.split(path.sep).filter(Boolean)) {
    curr = path.join(curr, part);
    if (fs.existsSync(curr) && fs.lstatSync(curr).isSymbolicLink()) {
      throw new Error(`Security Violation: Symlink detected along remediation path "${curr}".`);
    }
  }
}

function generateHash(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function loadQualityReport(options = {}) {
  const { qualityReportPath } = resolvePaths(options);
  if (!fs.existsSync(qualityReportPath)) return null;
  return JSON.parse(fs.readFileSync(qualityReportPath, 'utf8'));
}

function loadPlans(options = {}) {
  const { plansPath } = resolvePaths(options);
  if (!fs.existsSync(plansPath)) return {};
  return JSON.parse(fs.readFileSync(plansPath, 'utf8'));
}

function savePlans(plans, options = {}) {
  const { plansPath } = resolvePaths(options);
  writeTargetAtomically(plansPath, JSON.stringify(plans, null, 2), path.dirname(path.resolve(plansPath)));
}

function appendHistory(record, options = {}) {
  const { historyPath } = resolvePaths(options);
  fs.mkdirSync(path.dirname(historyPath), { recursive: true });
  fs.appendFileSync(
    historyPath,
    JSON.stringify({ timestamp: new Date().toISOString(), ...record }) + '\n',
  );
}

function classifyRemediationSafety(finding) {
  if (finding.recommendation === 'ADD_VERIFICATION') return 3; // VERIFICATION AUGMENTATION
  if (finding.finding_id === 'CON-001') return 1; // SAFE STRUCTURAL (fix basic validity if we can, else manual)
  if (finding.dimension === 'ontology') return 0; // OBSERVE
  if (finding.dimension === 'routing') return 0; // OBSERVE
  if (finding.dimension === 'context') return 4; // CONTEXT RESTRUCTURING
  return 0; // Default observe
}

function planRemediations(options = {}) {
  const report = loadQualityReport(options);
  if (!report) throw new Error('Phase 17 report not found');

  const plans = {};
  for (const skill of Object.values(report.skills)) {
    for (const finding of skill.findings) {
      const safetyLevel = classifyRemediationSafety(finding);
      const planId = `REM-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

      let op = 'OBSERVE';
      if (safetyLevel === 3) op = 'ADD_VERIFICATION_STUB';
      else if (safetyLevel === 1) op = 'FIX_STRUCTURE';

      plans[planId] = {
        remediation_id: planId,
        skill_id: skill.skill_id,
        finding_ids: [finding.finding_id],
        safety_level: safetyLevel,
        operation: op,
        reason: finding.recommendation,
        files: [`skills/${skill.skill_id}/SKILL.md`],
        preconditions: ['contract_valid'],
        expected_effects: ['quality_score_increase'],
        risk: safetyLevel <= 2 ? 'LOW' : 'MEDIUM',
        rollback_strategy: 'RESTORE_FILE',
        status: 'PROPOSED',
      };
    }
  }

  savePlans(plans, options);
  return plans;
}

function createPreChangeSnapshot(plan, options = {}) {
  validateResourceId(plan.remediation_id);
  validateResourceId(plan.skill_id);

  const { skillsDir, snapshotsDir } = resolvePaths(options);
  const skillDir = path.join(skillsDir, plan.skill_id);
  const skillFile = path.join(skillDir, 'SKILL.md');
  assertWithinRoot(skillsDir, skillFile);
  assertNoSymlinkTarget(skillsDir, skillFile);
  if (!fs.existsSync(skillFile)) throw new Error('Skill file missing');

  const content = fs.readFileSync(skillFile, 'utf8');
  const hash = generateHash(content);

  const snapshotDir = path.join(snapshotsDir, plan.remediation_id);
  assertWithinRoot(snapshotsDir, snapshotDir);
  fs.mkdirSync(snapshotDir, { recursive: true });

  fs.writeFileSync(path.join(snapshotDir, 'SKILL.md'), content);
  fs.writeFileSync(
    path.join(snapshotDir, 'meta.json'),
    JSON.stringify(
      {
        hash,
        skill_id: plan.skill_id,
      },
      null,
      2,
    ),
  );

  return hash;
}

function applyOperationToMemory(content, operation) {
  if (operation === 'ADD_VERIFICATION_STUB') {
    if (!content.includes('verification:')) {
      if (/^(---\r?\n[\s\S]*?\r?\n)(---\r?\n?)/.test(content)) {
        return content.replace(
          /^(---\r?\n[\s\S]*?\r?\n)(---\r?\n?)/,
          '$1verification:\n  declared: true\n  assertions:\n    - "Output format is correct"\n$2',
        );
      }
      return content.replace(
        /---\r?\n$/,
        'verification:\n  declared: true\n  assertions:\n    - "Output format is correct"\n---\n',
      );
    }
  }
  return content; // NO-OP
}

function simulateRemediation(planIdOrObj, options = {}) {
  const isObjInput = Boolean(planIdOrObj && typeof planIdOrObj === 'object');
  const rawPlanId = isObjInput ? planIdOrObj.remediation_id : planIdOrObj;
  validateResourceId(rawPlanId);
  const { skillsDir } = resolvePaths(options);

  let plans = null;
  let sourcePlan = null;
  if (isObjInput) {
    sourcePlan = planIdOrObj;
  } else {
    plans = loadPlans(options);
    sourcePlan = plans[rawPlanId];
  }
  if (!sourcePlan) throw new Error('Plan not found');

  // Deep clone so caller-supplied or frozen plan objects are never mutated
  const plan = JSON.parse(JSON.stringify(sourcePlan));

  validateResourceId(plan.skill_id);
  const skillDir = path.join(skillsDir, plan.skill_id);
  const skillFile = assertWithinRoot(skillsDir, path.join(skillDir, 'SKILL.md'));
  assertNoSymlinkTarget(skillsDir, skillFile);
  if (!fs.existsSync(skillFile)) throw new Error('Skill file missing');

  const originalContent = fs.readFileSync(skillFile, 'utf8');
  const beforeHash = generateHash(originalContent);
  const newContent = applyOperationToMemory(originalContent, plan.operation);
  const candidateDigest = generateHash(newContent);
  plan.simulated_at = new Date().toISOString();

  if (newContent === originalContent) {
    plan.status = 'SIMULATED';
    if (!isObjInput && plans) {
      plans[rawPlanId] = plan;
      savePlans(plans, options);
    }
    return {
      verdict: 'NO_EFFECT',
      before_hash: beforeHash,
      candidate_digest: candidateDigest,
      isolated: true,
      modifiedLiveFiles: false,
      plan,
    };
  }

  // Strictly isolated temporary evaluation workspace: NEVER touch live .agent/skills/
  const tmpSimRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-skill-sim-'));
  let beforeReport;
  let afterReport;
  try {
    const beforeAgentDir = path.join(tmpSimRoot, 'before', '.agent');
    const beforeSkillDir = path.join(beforeAgentDir, 'skills', plan.skill_id);
    fs.mkdirSync(beforeSkillDir, { recursive: true });
    fs.writeFileSync(path.join(beforeSkillDir, 'SKILL.md'), originalContent, 'utf8');

    const afterAgentDir = path.join(tmpSimRoot, 'after', '.agent');
    const afterSkillDir = path.join(afterAgentDir, 'skills', plan.skill_id);
    fs.mkdirSync(afterSkillDir, { recursive: true });
    fs.writeFileSync(path.join(afterSkillDir, 'SKILL.md'), newContent, 'utf8');

    if (typeof options.evaluator === 'function') {
      beforeReport = options.evaluator(beforeAgentDir, 'before');
      afterReport = options.evaluator(afterAgentDir, 'after');
    } else {
      beforeReport = evaluateAllSkills(beforeAgentDir, { noCache: true });
      afterReport = evaluateAllSkills(afterAgentDir, { noCache: true });
    }
  } finally {
    fs.rmSync(tmpSimRoot, { recursive: true, force: true });
  }

  const beforeSkill = beforeReport.skills[plan.skill_id];
  const afterSkill = afterReport.skills[plan.skill_id];

  let verdict = 'SAFE';
  if (plan.safety_level > 2) verdict = 'SAFE_WITH_REVIEW';
  if (afterSkill.overall_score < beforeSkill.overall_score) verdict = 'UNSAFE';

  plan.status = 'SIMULATED';
  if (!isObjInput && plans) {
    plans[rawPlanId] = plan;
    savePlans(plans, options);
  }

  return {
    verdict,
    before_score: beforeSkill.overall_score,
    after_score: afterSkill.overall_score,
    delta: afterSkill.overall_score - beforeSkill.overall_score,
    before_hash: beforeHash,
    candidate_digest: candidateDigest,
    isolated: true,
    modifiedLiveFiles: false,
    plan,
  };
}

function applyRemediation(planId, options = {}) {
  validateResourceId(planId);
  const { skillsDir, snapshotsDir } = resolvePaths(options);
  const plans = loadPlans(options);
  const plan = plans[planId];
  if (!plan) throw new Error('Plan not found');

  validateResourceId(plan.skill_id);

  if (
    plan.status !== 'SIMULATED' &&
    plan.status !== 'PROPOSED' &&
    plan.status !== 'AWAITING_HUMAN_APPROVAL'
  ) {
    throw new Error('Plan must be SIMULATED/PROPOSED/AWAITING_HUMAN_APPROVAL before application');
  }

  const previousBaselineHash = plan.baseline_hash || null;
  const simResult = simulateRemediation(planId, options);
  const reloadedPlans = loadPlans(options);
  const updatedPlan = reloadedPlans[planId];
  if (simResult.verdict === 'UNSAFE' || simResult.verdict === 'NO_EFFECT') {
    updatedPlan.status = 'REJECTED';
    savePlans(reloadedPlans, options);
    return { status: 'REJECTED', reason: simResult.verdict };
  }

  const skillFile = assertWithinRoot(skillsDir, path.join(skillsDir, updatedPlan.skill_id, 'SKILL.md'));
  assertNoSymlinkTarget(skillsDir, skillFile);
  const originalContent = fs.readFileSync(skillFile, 'utf8');
  const currentBaselineHash = generateHash(originalContent);
  const newContent = applyOperationToMemory(originalContent, updatedPlan.operation);
  const candidateDigest = generateHash(newContent);

  if (previousBaselineHash && previousBaselineHash !== currentBaselineHash) {
    updatedPlan.status = 'REJECTED';
    savePlans(reloadedPlans, options);
    return { status: 'REJECTED', reason: 'STALE_CANDIDATE_BASELINE' };
  }

  // Evaluate candidate in isolated temp workspace BEFORE any live SKILL.md mutation
  const tmpApplyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-remed-apply-'));
  let afterReport;
  try {
    const isolatedAgentDir = path.join(tmpApplyRoot, '.agent');
    const isolatedSkillDir = path.join(isolatedAgentDir, 'skills', updatedPlan.skill_id);
    fs.mkdirSync(isolatedSkillDir, { recursive: true });
    fs.writeFileSync(path.join(isolatedSkillDir, 'SKILL.md'), newContent, 'utf8');
    if (typeof options.applyEvaluator === 'function') {
      afterReport = options.applyEvaluator(isolatedAgentDir, { planId, newContent });
    } else if (typeof options.evaluator === 'function') {
      afterReport = options.evaluator(isolatedAgentDir, 'apply');
    } else {
      afterReport = evaluateAllSkills(isolatedAgentDir, { noCache: true });
    }
  } finally {
    fs.rmSync(tmpApplyRoot, { recursive: true, force: true });
  }

  const afterSkill = afterReport.skills[updatedPlan.skill_id];
  let regression = false;
  if (!afterSkill || afterSkill.overall_score < simResult.before_score) regression = true;
  if (afterSkill && afterSkill.classification === 'BLOCK') regression = true;

  if (regression) {
    updatedPlan.status = 'REJECTED';
    savePlans(reloadedPlans, options);
    appendHistory(
      {
        remediation_id: planId,
        skill_id: updatedPlan.skill_id,
        status: 'REJECTED',
        reason: 'REGRESSION_DETECTED',
      },
      options,
    );
    return { status: 'REJECTED', reason: 'REGRESSION_DETECTED' };
  }

  let approvedBy = 'SYSTEM';
  if (updatedPlan.safety_level > 2) {
    if (!options.humanApproval) {
      updatedPlan.status = 'AWAITING_HUMAN_APPROVAL';
      updatedPlan.candidate_digest = candidateDigest;
      updatedPlan.baseline_hash = currentBaselineHash;
      savePlans(reloadedPlans, options);
      appendHistory(
        {
          remediation_id: planId,
          skill_id: updatedPlan.skill_id,
          candidate_digest: candidateDigest,
          status: 'AWAITING_HUMAN_APPROVAL',
        },
        options,
      );
      return {
        status: 'AWAITING_HUMAN_APPROVAL',
        reason: 'HUMAN_GATE_REQUIRED',
        candidate_digest: candidateDigest,
        baseline_hash: currentBaselineHash,
      };
    }
    const authCheck = verifyHumanRemediationApproval(
      options.humanApproval,
      planId,
      updatedPlan.skill_id,
      candidateDigest,
    );
    if (!authCheck.valid) {
      return {
        status: 'REJECTED',
        reason: 'INVALID_HUMAN_APPROVAL',
        error: authCheck.reason,
      };
    }
    approvedBy = authCheck.approver;
  }

  // Re-verify target freshness before atomic commit
  const preCommitContent = fs.readFileSync(skillFile, 'utf8');
  if (generateHash(preCommitContent) !== currentBaselineHash) {
    return { status: 'REJECTED', reason: 'STALE_CANDIDATE_BASELINE' };
  }

  const beforeHash = createPreChangeSnapshot(updatedPlan, options);
  writeTargetAtomically(skillFile, newContent, skillsDir);
  const afterHash = candidateDigest;

  updatedPlan.status = 'APPLIED';
  updatedPlan.candidate_digest = afterHash;
  updatedPlan.baseline_hash = currentBaselineHash;
  savePlans(reloadedPlans, options);

  const snapshotMetaFile = path.join(snapshotsDir, planId, 'meta.json');
  if (fs.existsSync(snapshotMetaFile)) {
    try {
      const metaObj = JSON.parse(fs.readFileSync(snapshotMetaFile, 'utf8'));
      metaObj.after_hash = afterHash;
      writeTargetAtomically(snapshotMetaFile, JSON.stringify(metaObj, null, 2), snapshotsDir);
    } catch {}
  }

  appendHistory(
    {
      remediation_id: planId,
      skill_id: updatedPlan.skill_id,
      finding_ids: updatedPlan.finding_ids,
      operator: approvedBy,
      safety_level: updatedPlan.safety_level,
      before_hash: beforeHash,
      after_hash: afterHash,
      before_score: simResult.before_score,
      after_score: afterSkill.overall_score,
      delta: afterSkill.overall_score - simResult.before_score,
      status: 'APPLIED',
    },
    options,
  );

  return { status: 'APPLIED', candidate_digest: afterHash };
}

function rollbackRemediation(planId, options = {}) {
  validateResourceId(planId);
  const { skillsDir, snapshotsDir } = resolvePaths(options);
  const plans = loadPlans(options);
  const plan = plans[planId];
  if (!plan) throw new Error('Plan not found');

  validateResourceId(plan.skill_id);

  if (plan.status !== 'APPLIED') throw new Error('Only APPLIED plans can be rolled back');

  const snapshotMetaFile = path.join(snapshotsDir, planId, 'meta.json');
  const snapshotSkillFile = path.join(snapshotsDir, planId, 'SKILL.md');
  assertWithinRoot(snapshotsDir, snapshotMetaFile);
  assertWithinRoot(snapshotsDir, snapshotSkillFile);

  if (!fs.existsSync(snapshotMetaFile) || !fs.existsSync(snapshotSkillFile)) {
    throw new Error('Snapshot missing');
  }

  const meta = JSON.parse(fs.readFileSync(snapshotMetaFile, 'utf8'));
  const currentSkillFile = path.join(skillsDir, plan.skill_id, 'SKILL.md');
  assertWithinRoot(skillsDir, currentSkillFile);
  assertNoSymlinkTarget(skillsDir, currentSkillFile);

  const currentContent = fs.readFileSync(currentSkillFile, 'utf8');
  const currentHash = generateHash(currentContent);

  // Verify SHA-256 hash comparison during rollback
  if (meta.after_hash && currentHash !== meta.after_hash) {
    throw new Error(
      `Rollback integrity violation: Current file SHA-256 (${currentHash}) does not match expected post-remediation SHA-256 (${meta.after_hash}). File was modified out-of-band.`,
    );
  }

  const snapshotContent = fs.readFileSync(snapshotSkillFile, 'utf8');
  const snapshotHash = generateHash(snapshotContent);
  if (meta.hash && snapshotHash !== meta.hash) {
    throw new Error(
      `Rollback integrity violation: Snapshot file SHA-256 (${snapshotHash}) does not match metadata hash (${meta.hash}). Snapshot corrupted.`,
    );
  }

  writeTargetAtomically(currentSkillFile, snapshotContent, skillsDir);

  plan.status = 'ROLLED_BACK';
  savePlans(plans, options);
  appendHistory(
    {
      remediation_id: planId,
      skill_id: plan.skill_id,
      status: 'ROLLED_BACK',
      reason: 'MANUAL_ROLLBACK',
    },
    options,
  );

  return { status: 'ROLLED_BACK' };
}

function auditRemediations(options = {}) {
  const { historyPath } = resolvePaths(options);
  if (!fs.existsSync(historyPath)) return [];
  const lines = fs.readFileSync(historyPath, 'utf8').trim().split('\n');
  return lines.map(l => JSON.parse(l));
}

function planBatchRemediation(options = {}) {
  const plans = loadPlans(options);
  const batches = {};
  for (const plan of Object.values(plans)) {
    if (plan.status === 'PROPOSED') {
      const key = `${plan.operation}_${plan.safety_level}`;
      if (!batches[key]) batches[key] = [];
      batches[key].push(plan.remediation_id);
    }
  }
  return batches;
}

// CLI
if (require.main === module) {
  const cmd = process.argv[2];
  if (cmd === 'plan') {
    const plans = planRemediations();
    console.log(`Generated ${Object.keys(plans).length} proposed plans.`);
  } else if (cmd === 'simulate') {
    const res = simulateRemediation(process.argv[3]);
    console.log(JSON.stringify(res, null, 2));
  } else if (cmd === 'apply') {
    const res = applyRemediation(process.argv[3]);
    console.log(JSON.stringify(res, null, 2));
  } else if (cmd === 'rollback') {
    const res = rollbackRemediation(process.argv[3]);
    console.log(JSON.stringify(res, null, 2));
  } else if (cmd === 'audit') {
    const history = auditRemediations();
    console.log(JSON.stringify(history, null, 2));
  } else if (cmd === 'batch') {
    const b = planBatchRemediation();
    console.log(JSON.stringify(b, null, 2));
  }
}

module.exports = {
  verifyHumanRemediationApproval,
  planRemediations,
  simulateRemediation,
  applyRemediation,
  rollbackRemediation,
  auditRemediations,
  planBatchRemediation,
  generateHash,
};
