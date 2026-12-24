const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { classifySkill } = require('./skill_behavior_classifier');
const { deriveScenarios } = require('./skill_scenario_engine');
const { runBehavioralTest } = require('./skill_behavior_harness');
const { evaluateAllSkills } = require('./skill_quality_engine');
const { loadSkills } = require('./context_broker');
const { assertWithinRoot } = require('./_utils');

let writeFileAtomic;
try {
  ({ writeFileAtomic } = require('../../src/utils/ownership_lock'));
} catch {
  writeFileAtomic = (targetPath, content) => {
    const tmp = `${targetPath}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, targetPath);
  };
}

let validateResourceId;
try {
  ({ validateResourceId } = require('../../src/security/boundary'));
} catch {
  validateResourceId = id => {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id)) {
      throw new Error(
        `Invalid resource identifier: "${id}". Only alphanumeric characters, dashes, and underscores are permitted.`,
      );
    }
    return id;
  };
}

const AGENT_DIR = path.join(__dirname, '..');
function getReconstructionQueuePath() {
  const defaultPath = path.join(AGENT_DIR, 'data/reconstruction_queue.json');
  const target = process.env.RECONSTRUCTION_QUEUE_PATH || defaultPath;
  const workspaceRoot = path.dirname(AGENT_DIR);
  return assertWithinRoot(workspaceRoot, target);
}
const RECONSTRUCTION_QUEUE_PATH = getReconstructionQueuePath();
const HISTORY_PATH = path.join(AGENT_DIR, 'data/reconstruction_history.jsonl');
const EVIDENCE_HISTORY_PATH = path.join(AGENT_DIR, 'data/skill_behavior_history.jsonl');

function generateQueue(writeToDisk = !process.env.JEST_WORKER_ID) {
  const skills = loadSkills(AGENT_DIR);
  const queue = {
    A: [], // High evidence, low risk (eligible for automated)
    B: [], // Medium evidence/risk (simulation + human approval)
    C: [], // Low evidence/high risk (proposal only)
  };

  const baselineQuality = evaluateAllSkills();

  for (const skill of skills) {
    const classification = classifySkill(skill.name, skill);
    const scenarios = deriveScenarios(skill, classification);
    const provable = scenarios.filter(s => s.status === 'PROVABLE');
    const qualityProfile = baselineQuality.skills[skill.name];

    // Evaluate behavioral risk
    let risk = 'high';
    if (classification.class === 'REFERENCE_ONLY' || classification.class === 'UNKNOWN')
      risk = 'low';
    if (classification.class === 'EXECUTABLE') risk = 'medium';
    if (classification.class === 'ROUTING') risk = 'low'; // Because it can be mocked safely
    if (provable.length > 0 && classification.class !== 'UNKNOWN') risk = 'low';

    const verificationGap = qualityProfile ? qualityProfile.dimensions.verification < 50 : true;

    if (provable.length > 0 && risk === 'low') {
      queue.A.push(skill.name);
    } else if (provable.length > 0) {
      queue.B.push(skill.name);
    } else if (verificationGap) {
      queue.C.push(skill.name);
    }
  }

  if (writeToDisk) {
    fs.mkdirSync(path.dirname(RECONSTRUCTION_QUEUE_PATH), { recursive: true });
    fs.writeFileSync(RECONSTRUCTION_QUEUE_PATH, JSON.stringify(queue, null, 2));
  }
  return queue;
}

function reconstructSkill(skillName, options = {}) {
  validateResourceId(skillName);
  const agentDir = options.agentDir ? path.resolve(options.agentDir) : AGENT_DIR;
  const skillsDir = options.skillsDir ? path.resolve(options.skillsDir) : path.join(agentDir, 'skills');
  const historyPath = options.historyPath ? path.resolve(options.historyPath) : HISTORY_PATH;
  const evidenceHistoryPath = options.evidenceHistoryPath
    ? path.resolve(options.evidenceHistoryPath)
    : EVIDENCE_HISTORY_PATH;

  const skills = loadSkills(agentDir);
  const skill = skills.find(s => s.name === skillName);
  if (!skill) throw new Error('Skill not found');

  const evaluator =
    typeof options.evaluator === 'function' ? options.evaluator : targetAgentDir => evaluateAllSkills(targetAgentDir, { noCache: true });

  const beforeReport = evaluator(agentDir, 'before');
  const beforeQuality = beforeReport.skills[skillName];

  const classification = classifySkill(skillName, skill);
  const scenarios = deriveScenarios(skill, classification);

  const testResults =
    typeof options.behavioralRunner === 'function'
      ? options.behavioralRunner(skill, classification, scenarios)
      : runBehavioralTest(skill, classification, scenarios);

  if (testResults.status === 'UNPROVABLE') {
    return {
      status: 'REJECTED',
      reason: 'UNPROVABLE',
      message: 'Cannot reconstruct without provable behavioral evidence',
    };
  }

  // Simulate reconstruction
  const skillFile = path.join(skillsDir, skillName, 'SKILL.md');
  assertWithinRoot(skillsDir, skillFile);
  const originalContent = fs.existsSync(skillFile) ? fs.readFileSync(skillFile, 'utf8') : '';

  // Extract assertions from evidence
  const newAssertions = [];
  for (const ev of testResults.evidence) {
    if (ev.observation && ev.observation.expected) {
      if (Array.isArray(ev.observation.expected)) {
        newAssertions.push(...ev.observation.expected);
      } else {
        newAssertions.push(JSON.stringify(ev.observation.expected));
      }
    }
  }

  if (newAssertions.length === 0) {
    return {
      status: 'REJECTED',
      reason: 'NO_EVIDENCE_FOR_ASSERTIONS',
      message: 'No concrete assertions could be extracted from behavioral tests',
    };
  }

  // Patch candidate in memory
  let newContent = originalContent;
  if (!originalContent.includes('verification:')) {
    if (/---\r?\n$/.test(originalContent)) {
      newContent = originalContent.replace(
        /---\r?\n$/,
        `verification:\n  declared: true\n  assertions:\n${newAssertions.map(a => `    - ${a}`).join('\n')}\n---\n`,
      );
    } else if (/^(---\r?\n[\s\S]*?\r?\n)(---\r?\n?)/.test(originalContent)) {
      newContent = originalContent.replace(
        /^(---\r?\n[\s\S]*?\r?\n)(---\r?\n?)/,
        `$1verification:\n  declared: true\n  assertions:\n${newAssertions.map(a => `    - ${a}`).join('\n')}\n$2`,
      );
    }
  }

  if (newContent === originalContent) {
    return { status: 'REJECTED', reason: 'NO_OP', message: 'AST unchanged' };
  }

  // Evaluate quality strictly inside an isolated temp workspace BEFORE touching live SKILL.md
  const tmpEvalRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-reconstruct-eval-'));
  let afterReport;
  let regression = false;
  try {
    const evalAgentDir = path.join(tmpEvalRoot, '.agent');
    const evalSkillDir = path.join(evalAgentDir, 'skills', skillName);
    fs.mkdirSync(evalSkillDir, { recursive: true });
    fs.writeFileSync(path.join(evalSkillDir, 'SKILL.md'), newContent, 'utf8');

    afterReport = evaluator(evalAgentDir, 'after');
    const afterQuality = afterReport.skills[skillName];
    if (!afterQuality || (beforeQuality && afterQuality.overall_score < beforeQuality.overall_score)) {
      regression = true;
    }
  } finally {
    fs.rmSync(tmpEvalRoot, { recursive: true, force: true });
  }

  if (regression) {
    return { status: 'REJECTED', reason: 'QUALITY_REGRESSION' };
  }

  // Commit live SKILL.md atomically ONLY after isolated quality gate passes
  const writer = typeof options.atomicWriter === 'function' ? options.atomicWriter : writeFileAtomic;
  writer(path.resolve(skillFile), newContent, {
    containmentRoot: path.resolve(skillsDir),
    fsync: true,
  });

  // Log history
  const evidenceRecord = {
    timestamp: new Date().toISOString(),
    reconstruction_id: `REC-${Date.now()}`,
    skill_id: skillName,
    source_evidence: testResults.evidence.map(e => e.id),
    behavioral_results: testResults.status,
    quality_delta:
      afterReport.skills[skillName].overall_score - (beforeQuality ? beforeQuality.overall_score : 0),
  };

  fs.mkdirSync(path.dirname(historyPath), { recursive: true });
  fs.appendFileSync(historyPath, JSON.stringify(evidenceRecord) + '\n');
  fs.mkdirSync(path.dirname(evidenceHistoryPath), { recursive: true });
  fs.appendFileSync(evidenceHistoryPath, JSON.stringify(testResults) + '\n');

  return { status: 'RECONSTRUCTED', record: evidenceRecord };
}

// CLI Integration
if (require.main === module) {
  const cmd = process.argv[2];
  if (cmd === 'queue') {
    const q = generateQueue();
    console.log(JSON.stringify(q, null, 2));
  } else if (cmd === 'reconstruct') {
    const skillName = process.argv[3];
    const res = reconstructSkill(skillName);
    console.log(JSON.stringify(res, null, 2));
  }
}

module.exports = {
  generateQueue,
  reconstructSkill,
};
