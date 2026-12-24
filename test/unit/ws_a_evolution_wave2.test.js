'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { cmdRsi } = require('../../src/commands/rsi');
const {
  createEvolutionProposal,
  saveEvolutionProposal,
  loadEvolutionProposals,
  approveEvolutionProposal,
  applyEvolutionProposal,
  markProposalApplied,
  rejectEvolutionProposal,
  buildEvolutionApprovalPayload,
} = require('../../src/evolution/engine');
const {
  createCandidateFromOutcome,
  validateCandidateAgainstCorpus,
  buildCandidateApprovalPayload,
  approveCandidate,
  acquireEvolutionLock,
  releaseEvolutionLock,
} = require('../../src/system1/evolution_pipeline');
const { CoEvolutionOrchestrator } = require('../../src/evolution/coevolution_orchestrator');
const { applyBoundedSkillEdits } = require('../../src/commands/native');

function makeTempWs(prefix = 'tk-wsa-w2-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeEd25519Keypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKey,
  };
}

function signProposal(proposal, approver, agentDir, privateKey, overrides = {}) {
  const issuedAt = overrides.issuedAt !== undefined ? overrides.issuedAt : Date.now();
  const expiresAt = overrides.expiresAt !== undefined ? overrides.expiresAt : issuedAt + 60000;
  const approvalId = overrides.approvalId || `apr_${crypto.randomBytes(6).toString('hex')}`;
  const payload = buildEvolutionApprovalPayload(proposal, approver, agentDir, {
    approvalId,
    issuedAt,
    expiresAt,
  });
  return {
    approvalId,
    issuedAt,
    expiresAt,
    signature: crypto.sign(null, payload, privateKey).toString('base64'),
  };
}

function signCandidate(candidate, approver, agentDir, privateKey, overrides = {}) {
  const issuedAt = overrides.issuedAt !== undefined ? overrides.issuedAt : Date.now();
  const expiresAt = overrides.expiresAt !== undefined ? overrides.expiresAt : issuedAt + 60000;
  const approvalId = overrides.approvalId || `apr_${crypto.randomBytes(6).toString('hex')}`;
  const payload = buildCandidateApprovalPayload(candidate, approver, agentDir, {
    approvalId,
    issuedAt,
    expiresAt,
  });
  return {
    approvalId,
    issuedAt,
    expiresAt,
    signature: crypto.sign(null, payload, privateKey).toString('base64'),
  };
}

describe('WS-A Wave 2 — Evolution Authority, Candidate Gate & Co-Evolution Certification', () => {
  const cleanupDirs = [];
  afterEach(() => {
    jest.restoreAllMocks();
    while (cleanupDirs.length > 0) {
      fs.rmSync(cleanupDirs.pop(), { recursive: true, force: true });
    }
  });

  test('DEF-020.1: cmdRsi status filters PROPOSED proposals instead of nonexistent PENDING status', async () => {
    const ws = makeTempWs('tk-w2-0201-');
    cleanupDirs.push(ws);
    const agentDir = path.join(ws, '.agent');
    fs.mkdirSync(agentDir, { recursive: true });

    const proposal = createEvolutionProposal({
      target: 'reviewer-routing',
      currentBehavior: 'Full suite on markdown',
      observedEvidence: 'Verified 0 findings over 40 runs',
      proposedChange: { markdownFastPass: true },
      expectedEffect: 'Lower latency',
      testsRequired: ['t.js'],
      regressionRequirements: ['None'],
      evidenceType: 'VERIFIED_TEST_RESULT',
    });
    saveEvolutionProposal(proposal, agentDir);

    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const status = await cmdRsi({ path: ws, json: true }, ['node', 'tk', 'rsi', 'status'], true);
    logSpy.mockRestore();

    expect(status.proposals.total).toBe(1);
    expect(status.proposals.pendingHumanGate).toBe(1);
  });

  test('DEF-020.2: markProposalApplied and rejectEvolutionProposal enforce valid state guards and Human Gate provenance', () => {
    const ws = makeTempWs('tk-w2-0202-');
    cleanupDirs.push(ws);
    const agentDir = path.join(ws, '.agent');
    const skillDir = path.join(agentDir, 'skills', 'demo');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '# Demo\nOld\n', 'utf8');

    const { publicKeyPem, privateKey } = makeEd25519Keypair();
    const proposal = createEvolutionProposal({
      target: 'skill-instructions',
      targetFile: 'skills/demo/SKILL.md',
      currentBehavior: 'Old',
      observedEvidence: 'Verified failure across 10 runs',
      proposedChange: '# Demo\nNew\n',
      expectedEffect: 'Safer instructions',
      testsRequired: ['t.js'],
      regressionRequirements: ['None'],
      evidenceType: 'VERIFIED_TEST_RESULT',
    });
    saveEvolutionProposal(proposal, agentDir);

    // Bypass attempt on PROPOSED fails closed
    expect(() => markProposalApplied(proposal.proposal_id, agentDir)).toThrow(/Invalid State Transition|APPLYING/);

    // Approve & apply legally via signed EVO_APPROVAL_V2
    const sig = signProposal(proposal, 'alice', agentDir, privateKey);
    approveEvolutionProposal(proposal.proposal_id, 'alice', agentDir, {
      ...sig,
      approvalPublicKey: publicKeyPem,
      authorizedApprovers: ['alice'],
    });

    // Even from APPROVED, direct markProposalApplied without APPLYING is rejected
    expect(() => markProposalApplied(proposal.proposal_id, agentDir)).toThrow(/Invalid State Transition|APPLYING/);

    applyEvolutionProposal(proposal.proposal_id, agentDir, {
      approvalPublicKey: publicKeyPem,
      authorizedApprovers: ['alice'],
      disableLedger: true,
    });

    // Terminal APPLIED -> REJECTED must fail closed
    expect(() => rejectEvolutionProposal(proposal.proposal_id, 'late reject', agentDir)).toThrow(
      /Invalid State Transition/,
    );
  });

  test('DEF-020.3: applyEvolutionProposal applies non-skill allowed targets cleanly and rejects unsupported targets', () => {
    const ws = makeTempWs('tk-w2-0203-');
    cleanupDirs.push(ws);
    const agentDir = path.join(ws, '.agent');
    fs.mkdirSync(agentDir, { recursive: true });

    const { publicKeyPem, privateKey } = makeEd25519Keypair();
    const proposal = createEvolutionProposal({
      target: 'reviewer-routing',
      currentBehavior: 'Default 7 reviewers',
      observedEvidence: 'Verified routing precision',
      proposedChange: { skipAccessibilityOnSql: true },
      expectedEffect: 'Faster SQL verification',
      testsRequired: ['t.js'],
      regressionRequirements: ['None'],
      evidenceType: 'VERIFIED_TEST_RESULT',
    });
    saveEvolutionProposal(proposal, agentDir);

    const sig = signProposal(proposal, 'alice', agentDir, privateKey);
    approveEvolutionProposal(proposal.proposal_id, 'alice', agentDir, {
      ...sig,
      approvalPublicKey: publicKeyPem,
      authorizedApprovers: ['alice'],
    });

    const res = applyEvolutionProposal(proposal.proposal_id, agentDir, {
      approvalPublicKey: publicKeyPem,
      authorizedApprovers: ['alice'],
      disableLedger: true,
    });
    expect(res.proposal.status).toBe('APPLIED');
    expect(res.dest).toContain('active_config.json');
    const savedConfig = JSON.parse(fs.readFileSync(res.dest, 'utf8'));
    expect(savedConfig['reviewer-routing'].proposed_change).toEqual({ skipAccessibilityOnSql: true });
    expect(loadEvolutionProposals(agentDir)[0].status).toBe('APPLIED');

    // Unsupported target fails closed cleanly
    const badProp = createEvolutionProposal({
      target: 'nonexistent-target',
      currentBehavior: 'Old',
      observedEvidence: 'Obs',
      proposedChange: 'New',
      expectedEffect: 'None',
      testsRequired: ['t.js'],
      regressionRequirements: ['None'],
      evidenceType: 'VERIFIED_TEST_RESULT',
    });
    badProp.status = 'APPROVED';
    badProp.approval = {
      ...signProposal(badProp, 'alice', agentDir, privateKey),
      approved_by: 'alice',
      human_gate_cleared: true,
      cryptographic_verified: true,
      workspace_id: require('../../src/evolution/engine').resolveWorkspaceIdentity(agentDir),
      policy_digest: require('../../src/evolution/engine').computeEvolutionPolicyDigest(),
      candidate_digest: require('../../src/evolution/engine').computeProposalCandidateDigest(badProp),
    };
    const badPropPath = path.join(agentDir, 'evolution', 'proposals', `${badProp.proposal_id}.json`);
    fs.mkdirSync(path.dirname(badPropPath), { recursive: true });
    fs.writeFileSync(badPropPath, JSON.stringify(badProp, null, 2), 'utf8');
    expect(() =>
      applyEvolutionProposal(badProp.proposal_id, agentDir, {
        approvalPublicKey: publicKeyPem,
        authorizedApprovers: ['alice'],
        disableLedger: true,
      }),
    ).toThrow(/ErrUnsupportedEvolutionTarget|not an allowed evolution target|target/i);
  });

  test('DEF-021.2: approveCandidate rejects string-only and agent identities, enforces crypto signature & replay, and preserves live lock', async () => {
    const ws = makeTempWs('tk-w2-0212-');
    cleanupDirs.push(ws);
    const agentDir = path.join(ws, '.agent');

    const cand = createCandidateFromOutcome({
      source: 'FP_CORRECTION',
      target: 'context-weights',
      current_behavior: '0.25',
      proposed_change: { doc_weight: 0.1 },
      evidence: 'Verified 25 runs',
      evidence_type: 'VERIFIED_TEST_RESULT',
    });
    await validateCandidateAgainstCorpus(cand, [{ name: 'ok', run: async () => true }]);

    // String-only caller fails closed
    expect(() => approveCandidate(cand, 'Lead Architect', agentDir)).toThrow(
      /ERR_HUMAN_AUTHORIZATION_UNAVAILABLE/,
    );

    const { publicKeyPem, privateKey } = makeEd25519Keypair();
    expect(() =>
      approveCandidate(cand, 'agent-bot', agentDir, {
        approvalId: 'apr_agent_block',
        issuedAt: Date.now(),
        expiresAt: Date.now() + 60000,
        signature: 'A'.repeat(86) + '==',
        approvalPublicKey: publicKeyPem,
        authorizedApprovers: ['agent-bot', 'alice'],
      }),
    ).toThrow(/Automated\/agent identity/i);

    const aliceSig = signCandidate(cand, 'alice', agentDir, privateKey);
    const approved = approveCandidate(cand, 'alice', agentDir, {
      ...aliceSig,
      approvalPublicKey: publicKeyPem,
      authorizedApprovers: ['alice'],
    });
    expect(approved.status).toBe('APPROVED');
    expect(approved.approval.cryptographic_verified).toBe(true);

    // Replay same approvalId fails on fresh candidate
    const cand2 = createCandidateFromOutcome({
      source: 'FP_CORRECTION',
      target: 'context-weights',
      current_behavior: '0.25',
      proposed_change: { doc_weight: 0.1 },
      evidence: 'Verified 25 runs',
      evidence_type: 'VERIFIED_TEST_RESULT',
    });
    await validateCandidateAgainstCorpus(cand2, [{ name: 'ok', run: async () => true }]);
    const replaySig = signCandidate(cand2, 'alice', agentDir, privateKey, { approvalId: aliceSig.approvalId });
    expect(() =>
      approveCandidate(cand2, 'alice', agentDir, {
        ...replaySig,
        approvalPublicKey: publicKeyPem,
        authorizedApprovers: ['alice'],
      }),
    ).toThrow(/Replay Violation/);

    // Live PID evolution lock aged >15s cannot be stolen
    const lockPath = acquireEvolutionLock(agentDir);
    const pastSec = (Date.now() - 20000) / 1000;
    fs.utimesSync(lockPath, pastSec, pastSec);
    expect(() => acquireEvolutionLock(agentDir)).toThrow(/concurrency lock/);
    releaseEvolutionLock(lockPath);
  });

  test('DEF-035.2: coevolution restores host SKILL.md pre-gate under sandbox:false and native.js computes real fitness', async () => {
    const ws = makeTempWs('tk-w2-0352-');
    cleanupDirs.push(ws);
    const agentDir = path.join(ws, '.agent');
    const skillDir = path.join(agentDir, 'skills', 'demo-skill');
    fs.mkdirSync(skillDir, { recursive: true });
    const skillPath = path.join(skillDir, 'SKILL.md');
    const baselineText = '# Demo Skill\nBaseline rule 1\nBaseline rule 2\n';
    fs.writeFileSync(skillPath, baselineText, 'utf8');

    // native.js: 0 applied edits must produce final_fitness 0.0, not hardcoded 1.0
    const noOpReport = applyBoundedSkillEdits(
      path.join('demo-skill', 'SKILL.md'),
      [{ op: 'replace', target: 'MISSING_TARGET', content: 'x' }],
      4,
      ws,
    );
    expect(noOpReport.applied_count).toBe(0);
    expect(noOpReport.final_fitness).toBe(0.0);

    // Partial edits (<100% applied) produce fitness < 1.0
    const partialReport = applyBoundedSkillEdits(
      path.join('demo-skill', 'SKILL.md'),
      [
        { op: 'append', content: 'Added rule 3' },
        { op: 'replace', target: 'NONEXISTENT', content: 'skip' },
      ],
      4,
      ws,
    );
    expect(partialReport.applied_count).toBe(1);
    expect(partialReport.final_fitness).toBeGreaterThan(0);
    expect(partialReport.final_fitness).toBeLessThan(1.0);
    fs.writeFileSync(skillPath, baselineText, 'utf8');

    // CoEvolutionOrchestrator sandbox:false restores host SKILL.md after staging proposal
    const orch = new CoEvolutionOrchestrator({
      repoRoot: ws,
      targetSkill: 'demo-skill',
      maxRounds: 1,
      sandbox: false,
      harnessCmd: 'node -e "process.exit(0)"',
    });
    orch._executeRedTeamWave = jest.fn().mockResolvedValue({
      totalTested: 2,
      certifiedCount: 2,
      vulnerabilities: [],
      resilienceRate: 100.0,
    });
    const runRes = await orch.run();
    expect(runRes.stagedProposals).toHaveLength(1);
    expect(fs.readFileSync(skillPath, 'utf8')).toBe(baselineText);
  });
});
