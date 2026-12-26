const { requireKit } = require('./_kit');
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

const { createEvolutionProposal, saveEvolutionProposal, loadEvolutionProposals } =
  requireKit('src/evolution/engine');

const { validateResourceId } = requireKit('src/security/boundary');

const AGENT_DIR = path.join(__dirname, '..');
function getReconstructionQueuePath() {
  const defaultPath = path.join(AGENT_DIR, 'data/reconstruction_queue.json');
  const target = process.env.RECONSTRUCTION_QUEUE_PATH || defaultPath;
  // Not the whole project: the queue must not replace a skill.
  return assertWithinRoot(path.join(AGENT_DIR, 'data'), target);
}
const RECONSTRUCTION_QUEUE_PATH = getReconstructionQueuePath();
const ONE_LINE_TEXT = /^[^\s\p{Cc}][^\p{Cc}\u2028\u2029]*$/u;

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

/**
 * Builds a new SKILL.md text for one skill and returns it. The live skill is never written here.
 * With { propose: true } the text is saved as an evolution proposal. Only
 * "tribunal-kit learn --approve" with a trusted signature applies a proposal.
 */
function reconstructSkill(skillName, options = {}) {
  validateResourceId(skillName);
  const agentDir = options.agentDir ? path.resolve(options.agentDir) : AGENT_DIR;
  const skillsDir = path.join(agentDir, 'skills');

  const skills = loadSkills(agentDir, { noCache: true });
  const skill = skills.find(s => s.name === skillName);
  if (!skill) throw new Error('Skill not found');

  const evaluator =
    typeof options.evaluator === 'function'
      ? options.evaluator
      : targetAgentDir => evaluateAllSkills(targetAgentDir, { noCache: true });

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

  const skillFile = path.join(skillsDir, skillName, 'SKILL.md');
  assertWithinRoot(skillsDir, skillFile);
  const originalBytes = fs.existsSync(skillFile) ? fs.readFileSync(skillFile) : Buffer.alloc(0);
  const originalContent = originalBytes.toString('utf8');

  // The harness does not run a skill. For an existing unit test it returns "expected: true", which
  // says nothing about the skill. Only a one-line text can be an assertion.
  const newAssertions = testResults.evidence
    .flatMap(ev => (ev.observation && ev.observation.expected) || [])
    .filter(value => typeof value === 'string' && ONE_LINE_TEXT.test(value));

  if (newAssertions.length === 0) {
    return {
      status: 'REJECTED',
      reason: 'NO_EVIDENCE_FOR_ASSERTIONS',
      message: 'No concrete assertions could be extracted from behavioral tests',
    };
  }

  // Patch candidate in memory
  const verification = `verification:\n  declared: true\n  assertions:\n${newAssertions.map(a => `    - ${a}`).join('\n')}\n`;
  const newContent = originalContent.includes('verification:')
    ? originalContent
    : originalContent.replace(
        /^(---\r?\n[\s\S]*?\r?\n)(---\r?\n?)/,
        (_match, header, end) => header + verification + end,
      );

  if (newContent === originalContent) {
    return { status: 'REJECTED', reason: 'NO_OP', message: 'AST unchanged' };
  }

  // Evaluate the candidate in a temporary folder outside the project
  const tmpEvalRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-reconstruct-eval-'));
  let afterQuality;
  try {
    const evalAgentDir = path.join(tmpEvalRoot, '.agent');
    const evalSkillDir = path.join(evalAgentDir, 'skills', skillName);
    fs.mkdirSync(evalSkillDir, { recursive: true });
    fs.writeFileSync(path.join(evalSkillDir, 'SKILL.md'), newContent, 'utf8');
    afterQuality = evaluator(evalAgentDir, 'after').skills[skillName];
  } finally {
    fs.rmSync(tmpEvalRoot, { recursive: true, force: true });
  }

  if (
    !afterQuality ||
    (beforeQuality && afterQuality.overall_score < beforeQuality.overall_score)
  ) {
    return { status: 'REJECTED', reason: 'QUALITY_REGRESSION' };
  }

  const preview = {
    status: 'PREVIEW',
    skill_id: skillName,
    source_evidence: testResults.evidence.map(e => e.id),
    behavioral_results: testResults.status,
    quality_delta: afterQuality.overall_score - (beforeQuality ? beforeQuality.overall_score : 0),
    base_sha256: crypto.createHash('sha256').update(originalBytes).digest('hex'),
    proposed_change: newContent,
  };
  if (!options.propose) return preview;

  const proposal = createEvolutionProposal({
    target: 'skill-instructions',
    targetFile: `skills/${skillName}/SKILL.md`,
    currentBehavior: `"${skillName}" declares no verification (SKILL.md sha256 ${preview.base_sha256}).`,
    observedEvidence: `Behavior results ${testResults.status} (${preview.source_evidence.join(', ')}). Read the assertions before you sign: nothing here proves that the skill was run.`,
    proposedChange: newContent,
    expectedEffect: `The skill declares ${newAssertions.length} assertion(s). Quality score change: ${preview.quality_delta}.`,
    evidenceType: 'REPRODUCIBLE_PATTERN',
    testsRequired: ['npm test'],
    regressionRequirements: ['The quality score of the skill does not fall'],
    metadata: { skill: skillName, base_sha256: preview.base_sha256 },
  });
  const saved = saveEvolutionProposal(proposal, agentDir, { throwOnDuplicate: false });
  const { proposal_id, status, target_file } = saved.duplicate
    ? loadEvolutionProposals(agentDir).find(p => p.proposal_id === saved.existing_proposal_id)
    : proposal;
  if (status !== 'PROPOSED' || target_file !== proposal.target_file) {
    return {
      status: 'REJECTED',
      reason: 'DUPLICATE_PROPOSAL',
      message: `Proposal ${proposal_id} for ${target_file} has the same text. Its status is ${status}.`,
    };
  }
  return { ...preview, status, proposal_id };
}

// CLI Integration
if (require.main === module) {
  const [cmd, ...args] = process.argv.slice(2);
  const unknown = args.filter(arg => arg.startsWith('-') && arg !== '--propose');
  const names = args.filter(arg => !arg.startsWith('-'));
  if (cmd === 'queue' && args.length === 0) {
    console.log(JSON.stringify(generateQueue(), null, 2));
  } else if (cmd === 'reconstruct' && unknown.length === 0 && names.length === 1) {
    const res = reconstructSkill(names[0], { propose: args.includes('--propose') });
    console.log(JSON.stringify(res, null, 2));
  } else {
    if (unknown.length) console.error(`Unknown option: ${unknown.join(' ')}`);
    console.error(
      'Usage: skill_reconstruction_engine.js queue | reconstruct <skill> [--propose]\n' +
        'No command changes a skill. A proposal is applied with "tribunal-kit learn --approve".',
    );
    process.exitCode = 1;
  }
}

module.exports = {
  generateQueue,
  reconstructSkill,
};
