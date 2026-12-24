'use strict';

/**
 * STAGE 2 SECURITY ISOLATION & GOVERNANCE HARDENING REGRESSION SUITE
 * Covers S2-SEC-01 through S2-SEC-12 across S2-A .. S2-F.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { ProviderAdapter } = require('../../src/execution/provider_adapter');
const { ReviewExecutor } = require('../../src/execution/review_executor');
const { VerdictAggregator } = require('../../src/execution/verdict_aggregator');
const { ControlledWriteService } = require('../../src/execution/controlled_write_service');
const { cmdReview } = require('../../src/commands/review');
const { cmdLearn } = require('../../src/commands/learn');
const {
  createEvolutionProposal,
  saveEvolutionProposal,
  loadEvolutionProposals,
  approveEvolutionProposal,
  buildEvolutionApprovalPayload,
} = require('../../src/evolution/engine');
const { evaluateDecision } = require('../../src/system1/decision_engine');
const { CoEvolutionOrchestrator } = require('../../src/evolution/coevolution_orchestrator');
const { CoEvolutionEngine } = require('../../src/evolution/coevolution_engine');
const TransactionManager = require('../../src/execution/transaction_manager');
const {
  PROVENANCE_TYPES,
  TRUST_STATES,
  validateMemoryAdmission,
  createMemoryRecord,
  EngineeringMemoryStore,
} = require('../../.agent/scripts/engineering_memory');
const { SwarmOrchestrator } = require('../../.agent/scripts/swarm_dispatcher');
const {
  simulateRemediation,
  applyRemediation,
  rollbackRemediation,
} = require('../../.agent/scripts/skill_remediation_engine');

function sha256(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function withCleanProviderEnv(fn) {
  const keys = [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'OPENAI_API_KEY',
    'OPENROUTER_API_KEY',
    'GEMINI_API_KEY',
    'LOCAL_LLM_URL',
    'OLLAMA_BASE_URL',
    'TRIBUNAL_MOCK_PROVIDER',
  ];
  const saved = {};
  for (const k of keys) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  try {
    return fn();
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

describe('Stage 2 Track 1A — Security Isolation & Fail-Closed Governance (S2-SEC-01..S2-SEC-12)', () => {
  const createdTempDirs = [];

  function makeTempDir(prefix) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    createdTempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (createdTempDirs.length > 0) {
      const dir = createdTempDirs.pop();
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (_) {}
    }
    jest.restoreAllMocks();
    process.exitCode = 0;
  });

  // ── S2-SEC-01 ──────────────────────────────────────────────────────────────
  test('S2-SEC-01: ProviderAdapter does not silently fall back to mock and fails closed without credentials', async () => {
    const adapter = withCleanProviderEnv(() => new ProviderAdapter());
    expect(adapter.provider).toBeNull();
    expect(adapter.executionMode).toBe('UNCONFIGURED');

    const res = await withCleanProviderEnv(() =>
      adapter.sendReviewPrompt({ prompt: 'Inspect critical auth path' }),
    );
    expect(res.error).toMatch(/ERR_PROVIDER_UNCONFIGURED/);
    expect(res.authoritative).toBe(false);
    expect(res.executionMode).toBe('UNCONFIGURED');

    // Spoofing mutable property cannot upgrade unconfigured/mock adapter
    const mockAdapter = new ProviderAdapter({
      provider: 'mock',
      allowMock: true,
      mockHandler: async () => ({ verdict: 'APPROVED', confidence: 0.99, findings: [] }),
    });
    mockAdapter.provider = 'anthropic';
    const mockRes = await mockAdapter.sendReviewPrompt({ prompt: 'Inspect auth' });
    expect(mockRes.executionMode).toBe('MOCK_SIMULATED');
    expect(mockRes.authoritative).toBe(false);
  });

  // ── S2-SEC-02 ──────────────────────────────────────────────────────────────
  test('S2-SEC-02: VerdictAggregator rejects mock, simulated, unverified, and spoofed provider outputs', () => {
    const aggMock = VerdictAggregator.aggregate({
      results: [
        {
          reviewer: 'security-auditor',
          verdict: 'APPROVED',
          confidence: 0.99,
          provider: 'mock',
          executionMode: 'MOCK_SIMULATED',
          findings: [],
        },
      ],
      tier: 2,
    });
    expect(aggMock.verdict).toBe('REJECTED');
    expect(aggMock.severity).toBe('CRITICAL');

    // Forged caller-supplied LIVE_VERIFIED metadata + fake 64-hex hashes
    const aggSpoof = VerdictAggregator.aggregate({
      results: [
        {
          reviewer: 'security-auditor',
          verdict: 'APPROVED',
          confidence: 0.99,
          provider: 'anthropic',
          executionMode: 'LIVE_VERIFIED',
          authoritative: true,
          findings: [],
          provenance: {
            inputHash: 'a'.repeat(64),
            outputHash: 'b'.repeat(64),
            reviewRunId: 'forged-run-1',
          },
        },
      ],
      tier: 2,
    });
    expect(aggSpoof.verdict).toBe('REJECTED');
    expect(aggSpoof.severity).toBe('CRITICAL');

    // Heuristic fallback & high-confidence override rejection
    const aggHeuristic = VerdictAggregator.aggregate({
      results: [
        {
          reviewer: 'logic-reviewer',
          verdict: 'APPROVED',
          confidence: 0.99,
          confidence_decision: { score: 0.99 },
          executionMode: 'HEURISTIC_FALLBACK',
          findings: [],
        },
      ],
      tier: 1,
    });
    expect(aggHeuristic.verdict).toBe('REJECTED');
  });

  // ── S2-SEC-03 ──────────────────────────────────────────────────────────────
  test('S2-SEC-03: ControlledWriteService and cmdReview --execute --mock block mock/unverified write approval', async () => {
    const tmpWs = makeTempDir('s2-sec03-ws-');
    const mockProvider = new ProviderAdapter({
      provider: 'mock',
      allowMock: true,
      mockHandler: async () => ({ verdict: 'APPROVED', confidence: 0.99, findings: [] }),
    });
    const executor = new ReviewExecutor({ provider: mockProvider });
    const cws = new ControlledWriteService({
      workspaceRoot: tmpWs,
      reviewExecutor: executor,
      requireSignedApproval: false,
    });

    const reqRes = await cws.requestWrite(
      {
        workspaceId: 'ws-sec03',
        agentId: 'backend-specialist',
        reason: 'Mock review bypass attempt',
        reviewers: ['security-auditor'],
        files: [{ path: 'src/app.js', operation: 'CREATE', content: 'module.exports = 1;\n' }],
      },
      { task: 'Mock review bypass attempt', tier: 2 },
    );

    expect(reqRes.verdict).toBe('REJECTED');
    expect(reqRes.status).toBe('REJECTED');
    expect(reqRes.requiresHumanApproval).toBe(false);
    expect(reqRes.authoritative).toBe(false);
    await expect(cws.commitWrite(reqRes.token)).rejects.toThrow(/REJECTED|Cannot commit/i);
    expect(fs.existsSync(path.join(tmpWs, 'src', 'app.js'))).toBe(false);

    // cmdReview --execute --mock must exit non-zero (fail-closed)
    const prevExit = process.exitCode;
    const origCwd = process.cwd();
    fs.mkdirSync(path.join(tmpWs, '.tribunal'), { recursive: true });
    process.exitCode = 0;
    try {
      process.chdir(tmpWs);
      await cmdReview(
        {},
        [
          'node',
          'tk',
          'review',
          '--execute',
          '--mock',
          '--fixture',
          'mfa-implementation',
          '--json',
        ],
        true,
      );
      expect(process.exitCode).toBe(1);
    } finally {
      process.chdir(origCwd);
      process.exitCode = prevExit || 0;
    }
  });

  // ── S2-SEC-04 ──────────────────────────────────────────────────────────────
  test('S2-SEC-04: cmdLearn enforces strict containment inside .agent/skills/<skill>/SKILL.md', async () => {
    const tmpProj = makeTempDir('s2-sec04-proj-');
    const outsideDir = makeTempDir('s2-sec04-outside-');
    const agentDir = path.join(tmpProj, '.agent');
    fs.mkdirSync(path.join(agentDir, 'skills', 'demo-skill'), { recursive: true });
    const outsideTarget = path.join(outsideDir, 'escaped.md');

    // 1. External absolute path
    const pAbs = createEvolutionProposal({
      target: 'skill-instructions',
      targetFile: outsideTarget,
      currentBehavior: 'Old',
      observedEvidence: 'Observed 10 failing runs.',
      proposedChange: 'PWNED_ABS',
      expectedEffect: 'Exploit test',
      risk: 'LOW',
      testsRequired: ['test/unit/learn.test.js'],
      regressionRequirements: ['None'],
      evidenceType: 'VERIFIED_TEST_RESULT',
    });
    saveEvolutionProposal(pAbs, agentDir);
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const issuedAt = Date.now();
    const expiresAt = issuedAt + 60000;
    const absSigPayload = buildEvolutionApprovalPayload(
      pAbs,
      'Senior Engineer (alice)',
      agentDir,
      { approvalId: 'apr-s2-abs', issuedAt, expiresAt },
    );
    const absSig = crypto.sign(null, absSigPayload, privateKey).toString('base64');

    expect(() =>
      approveEvolutionProposal(pAbs.proposal_id, 'Senior Engineer (alice)', agentDir, {
        approvalId: 'apr-s2-abs',
        issuedAt,
        expiresAt,
        signature: absSig,
        approvalPublicKey: pubPem,
        authorizedApprovers: ['Senior Engineer (alice)'],
      }),
    ).toThrow(/containment|outside|invalid|SKILL\.md|escapes|Security Violation|Path security/i);

    const prevKey = process.env.TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY;
    const prevApprovers = process.env.TRIBUNAL_WRITE_APPROVERS;
    process.env.TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY = pubPem;
    process.env.TRIBUNAL_WRITE_APPROVERS = 'Senior Engineer (alice)';
    try {
      await expect(
        cmdLearn(
          {
            path: tmpProj,
            approve: pAbs.proposal_id,
            approver: 'Senior Engineer (alice)',
            signature: absSig,
            'approval-id': 'apr-s2-abs',
            'issued-at': issuedAt,
            'expires-at': expiresAt,
          },
          true,
        ),
      ).rejects.toThrow(
        /containment|outside|invalid|SKILL\.md|escapes|Security Violation|Path security/i,
      );
    } finally {
      if (prevKey === undefined) delete process.env.TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY;
      else process.env.TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY = prevKey;
      if (prevApprovers === undefined) delete process.env.TRIBUNAL_WRITE_APPROVERS;
      else process.env.TRIBUNAL_WRITE_APPROVERS = prevApprovers;
    }
    expect(fs.existsSync(outsideTarget)).toBe(false);

    // 2. Traversal relative path
    const pTrav = createEvolutionProposal({
      target: 'skill-instructions',
      targetFile: 'skills/demo-skill/../../../escaped.md',
      currentBehavior: 'Old',
      observedEvidence: 'Observed 11 failing runs.',
      proposedChange: 'PWNED_TRAV',
      expectedEffect: 'Traversal exploit',
      risk: 'LOW',
      testsRequired: ['test/unit/learn.test.js'],
      regressionRequirements: ['None'],
      evidenceType: 'VERIFIED_TEST_RESULT',
    });
    saveEvolutionProposal(pTrav, agentDir);
    expect(() =>
      approveEvolutionProposal(pTrav.proposal_id, 'Senior Engineer (alice)', agentDir, {
        humanVerified: true,
        approvalChannel: 'CLI_INTERACTIVE',
      }),
    ).toThrow(/containment|traversal|escapes|SKILL\.md|Security Violation/i);

    // 3. Symlink/Junction ancestor escape check
    const linkSkillDir = path.join(agentDir, 'skills', 'symlink-skill');
    let symlinkCreated = false;
    try {
      const type = process.platform === 'win32' ? 'junction' : 'dir';
      fs.symlinkSync(outsideDir, linkSkillDir, type);
      symlinkCreated = true;
    } catch (_) {
      symlinkCreated = false;
    }
    if (symlinkCreated) {
      const pLink = createEvolutionProposal({
        target: 'skill-instructions',
        targetFile: 'skills/symlink-skill/SKILL.md',
        currentBehavior: 'Old',
        observedEvidence: 'Observed symlink bypass probe.',
        proposedChange: 'PWNED_SYMLINK',
        expectedEffect: 'Symlink escape',
        risk: 'LOW',
        testsRequired: ['test/unit/learn.test.js'],
        regressionRequirements: ['None'],
        evidenceType: 'VERIFIED_TEST_RESULT',
      });
      saveEvolutionProposal(pLink, agentDir);
      expect(() =>
        approveEvolutionProposal(pLink.proposal_id, 'Senior Engineer (alice)', agentDir, {
          humanVerified: true,
          approvalChannel: 'CLI_INTERACTIVE',
        }),
      ).toThrow(/symlink|escapes|Security Violation|containment/i);
      expect(fs.existsSync(path.join(outsideDir, 'SKILL.md'))).toBe(false);
    }
  });

  // ── S2-SEC-05 ──────────────────────────────────────────────────────────────
  test('S2-SEC-05: approveEvolutionProposal rejects automated approvers, replays, and post-approval tampering', async () => {
    const tmpProj = makeTempDir('s2-sec05-proj-');
    const agentDir = path.join(tmpProj, '.agent');
    fs.mkdirSync(path.join(agentDir, 'skills', 'valid-skill'), { recursive: true });
    fs.writeFileSync(
      path.join(agentDir, 'skills', 'valid-skill', 'SKILL.md'),
      '---\nname: valid-skill\n---\nBaseline rules\n',
      'utf8',
    );

    const p = createEvolutionProposal({
      target: 'skill-instructions',
      targetFile: 'skills/valid-skill/SKILL.md',
      currentBehavior: 'Baseline rules',
      observedEvidence: 'Verified failure mode in 15 runs.',
      proposedChange: '---\nname: valid-skill\n---\nHardened rules\n',
      expectedEffect: 'Improves validation',
      risk: 'LOW',
      testsRequired: ['test/unit/learn.test.js'],
      regressionRequirements: ['No regressions'],
      evidenceType: 'VERIFIED_TEST_RESULT',
    });
    saveEvolutionProposal(p, agentDir);

    for (const badApprover of [
      'AutoPromote CoEvolution Gate',
      'AutoPromote CI Gate',
      'agent',
      'ai',
      'system',
      'bot',
      '',
    ]) {
      expect(() => approveEvolutionProposal(p.proposal_id, badApprover, agentDir)).toThrow();
    }

    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const issuedAt = Date.now();
    const expiresAt = issuedAt + 60000;
    const approvalId = 'apr-s2-sec05-1';
    const payload = buildEvolutionApprovalPayload(p, 'alice-reviewer', agentDir, {
      approvalId,
      issuedAt,
      expiresAt,
    });
    const signature = crypto.sign(null, payload, privateKey).toString('base64');

    // Legitimate human approval binds immutable candidate digest and Ed25519 signature
    const approved = approveEvolutionProposal(p.proposal_id, 'alice-reviewer', agentDir, {
      approvalId,
      issuedAt,
      expiresAt,
      signature,
      approvalPublicKey: pubPem,
      authorizedApprovers: ['alice-reviewer'],
    });
    expect(approved.status).toBe('APPROVED');
    expect(approved.approval.cryptographic_verified).toBe(true);
    expect(approved.approval.candidate_digest).toMatch(/^[a-f0-9]{64}$/);

    // Replay / double-approval rejected
    expect(() =>
      approveEvolutionProposal(p.proposal_id, 'alice-reviewer', agentDir, {
        approvalId,
        issuedAt,
        expiresAt,
        signature,
        approvalPublicKey: pubPem,
        authorizedApprovers: ['alice-reviewer'],
      }),
    ).toThrow(/already|APPROVED|replay/i);

    // Tampering proposed_change on disk invalidates approval before apply
    const propPath = path.join(agentDir, 'evolution', 'proposals', `${p.proposal_id}.json`);
    const tampered = JSON.parse(fs.readFileSync(propPath, 'utf8'));
    tampered.proposed_change = 'MALICIOUS_TAMPERED_CONTENT';
    fs.writeFileSync(propPath, JSON.stringify(tampered, null, 2), 'utf8');

    const prevKey = process.env.TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY;
    const prevApprovers = process.env.TRIBUNAL_WRITE_APPROVERS;
    process.env.TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY = pubPem;
    process.env.TRIBUNAL_WRITE_APPROVERS = 'alice-reviewer';
    try {
      await expect(
        cmdLearn(
          {
            path: tmpProj,
            approve: p.proposal_id,
            approver: 'alice-reviewer',
            signature,
            'approval-id': approvalId,
            'issued-at': issuedAt,
            'expires-at': expiresAt,
          },
          true,
        ),
      ).rejects.toThrow(/digest|tamper|integrity|mismatch/i);
    } finally {
      if (prevKey === undefined) delete process.env.TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY;
      else process.env.TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY = prevKey;
      if (prevApprovers === undefined) delete process.env.TRIBUNAL_WRITE_APPROVERS;
      else process.env.TRIBUNAL_WRITE_APPROVERS = prevApprovers;
    }
    expect(
      fs.readFileSync(path.join(agentDir, 'skills', 'valid-skill', 'SKILL.md'), 'utf8'),
    ).toContain('Baseline rules');
  });

  // ── S2-SEC-06 ──────────────────────────────────────────────────────────────
  test('S2-SEC-06: CoEvolutionOrchestrator and CoEvolutionEngine never auto-promote or mutate during dry-run', async () => {
    const tmpRepo = makeTempDir('s2-sec06-coev-');
    const agentDir = path.join(tmpRepo, '.agent');
    const skillDir = path.join(agentDir, 'skills', 'demo-skill');
    fs.mkdirSync(skillDir, { recursive: true });
    const skillPath = path.join(skillDir, 'SKILL.md');
    const originalSkill = '---\nname: demo-skill\n---\nAlways check inputs.\n';
    fs.writeFileSync(skillPath, originalSkill, 'utf8');
    const originalDigest = sha256(originalSkill);

    // 1. SIMULATED_DRY_RUN must perform zero writes and zero WAL mutations
    const dryOrch = new CoEvolutionOrchestrator({
      repoRoot: tmpRepo,
      targetSkill: 'demo-skill',
      harnessCmd: 'SIMULATED_DRY_RUN',
      sandbox: false,
      autoPromote: true,
      maxRounds: 1,
    });
    const dryTelemetry = await dryOrch.run();
    expect(dryTelemetry.dryRun).toBe(true);
    expect(sha256(fs.readFileSync(skillPath, 'utf8'))).toBe(originalDigest);
    const walDir = path.join(agentDir, 'evolution', 'wal');
    const walFiles = fs.existsSync(walDir)
      ? fs.readdirSync(walDir).filter(f => f.endsWith('.wal.json'))
      : [];
    expect(walFiles.length).toBe(0);
    const negDir = path.join(agentDir, 'evolution', 'negative_memory');
    expect(fs.existsSync(negDir) ? fs.readdirSync(negDir).length : 0).toBe(0);

    // 2. Real CoEvolutionEngine with autoPromote: true must NEVER auto-approve or write live SKILL.md
    const engine = new CoEvolutionEngine({
      repoRoot: tmpRepo,
      agentDir,
      maxRounds: 1,
      runsPerScenario: 1,
      autoPromote: true,
    });
    const res = await engine.executeRound(1, 'demo-skill', originalSkill, []);
    expect(sha256(fs.readFileSync(skillPath, 'utf8'))).toBe(originalDigest);
    const proposals = loadEvolutionProposals(agentDir);
    for (const pr of proposals) {
      expect(pr.status).not.toBe('APPROVED');
      expect(pr.approval).toBeNull();
    }
    expect(res).toBeDefined();
  });

  // ── S2-SEC-07 ──────────────────────────────────────────────────────────────
  test('S2-SEC-07: TransactionManager (WAL mode) enforces containment and preserves unknown external edits on rollback', () => {
    const tmpWs = makeTempDir('s2-sec07-wal-');
    const outsideDir = makeTempDir('s2-sec07-outside-');
    const agentDir = path.join(tmpWs, '.agent');
    const targetFile = path.join(tmpWs, 'tracked.txt');
    fs.mkdirSync(agentDir, { recursive: true });
    fs.writeFileSync(targetFile, 'INITIAL_CONTENT', 'utf8');

    const wal = new TransactionManager({ agentDir, workspaceRoot: tmpWs });
    const { txId } = wal.beginTransaction('cand-1');

    // Out-of-root checkpoint rejected
    const outsideFile = path.join(outsideDir, 'outside.txt');
    fs.writeFileSync(outsideFile, 'SECRET', 'utf8');
    expect(() => wal.checkpointFile(txId, outsideFile)).toThrow(
      /escapes|Security Violation|containment/i,
    );

    // In-root checkpoint -> known edit -> external out-of-band edit -> rollback preserves unknown edit
    wal.checkpointFile(txId, targetFile);
    fs.writeFileSync(targetFile, 'TRANSACTION_MUTATION', 'utf8');
    wal.recordPostState(txId, targetFile);
    fs.writeFileSync(targetFile, 'EXTERNAL_USER_EDIT', 'utf8');

    expect(() => wal.rollbackTransaction(txId, 'abort test')).toThrow(
      /conflict|modified out-of-band|SHA-256|mismatch/i,
    );
    expect(fs.readFileSync(targetFile, 'utf8')).toBe('EXTERNAL_USER_EDIT');
  });

  // ── S2-SEC-08 ──────────────────────────────────────────────────────────────
  test('S2-SEC-08: EngineeringMemoryStore defaults unverified/model_inference and rejects unverified trust promotion', () => {
    const tmpMem = makeTempDir('s2-sec08-mem-');
    const rec = createMemoryRecord({
      title: 'Unproven optimization',
      content: 'Unverified conjecture without empirical runs.',
    });

    expect(rec.status).toBe(TRUST_STATES.UNVERIFIED);
    expect(rec.provenance).toBe(PROVENANCE_TYPES.MODEL_INFERENCE);
    expect(rec.verification).toBeNull();

    const store = new EngineeringMemoryStore({
      storePath: path.join(tmpMem, 'memory.json'),
      autoLoad: false,
    });
    store.memories.clear();

    // Strict admission & downgrade verification for unbacked VERIFIED claims
    expect(() =>
      store.add(
        {
          title: 'Fake Verified Record',
          content: 'Claims verification without proof',
          status: TRUST_STATES.VERIFIED,
        },
        { strict: true },
      ),
    ).toThrow(/verification|empirical|evidence/i);

    const autoDowngraded = store.add({
      title: 'Claimed Verified Without Evidence',
      content: 'Unverified model assertion',
      status: TRUST_STATES.VERIFIED,
    });
    expect(autoDowngraded.status).toBe(TRUST_STATES.OBSERVED);
    expect(autoDowngraded.authoritative).toBe(false);

    const admitted = store.add({
      title: 'Observed Pattern',
      content: 'Observed locally',
      status: TRUST_STATES.UNVERIFIED,
    });
    expect(admitted.status).toBe(TRUST_STATES.UNVERIFIED);

    // Reject self-promotion without empirical evidence
    expect(() => store.promote(admitted.id, TRUST_STATES.VERIFIED)).toThrow(
      /evidence|empirical|forbidden/i,
    );
    expect(
      validateMemoryAdmission({ title: 'X', content: 'Y', status: 'VERIFIED' }, { strict: true })
        .valid,
    ).toBe(false);
  });

  // ── S2-SEC-09 ──────────────────────────────────────────────────────────────
  test('S2-SEC-09: SwarmOrchestrator refuses silent error-to-clean conversion, traversal, and fake mock quorum', async () => {
    const orch = new SwarmOrchestrator(null);

    // Unsupported reviewer must fail closed, not synthesize "Static review completed ... clean"
    const unsupported = await orch.executeWorker(
      { agent: 'code-reviewer', files: ['package.json'] },
      2000,
    );
    expect(unsupported.status).not.toBe('success');
    expect(unsupported.authoritative).toBe(false);
    expect(unsupported.executionClass).toBe('UNSUPPORTED_AGENT');

    // Security auditor traversal must NOT return "Zero critical vulnerabilities detected"
    const traversal = await orch.executeWorker(
      { agent: 'security-auditor', files: ['../../outside-secret.txt'] },
      2000,
    );
    expect(traversal.status).not.toBe('success');
    expect(traversal.authoritative).toBe(false);
    expect(traversal.executionClass).toBe('EXECUTION_ERROR');
    expect(traversal.output).not.toMatch(/Zero critical/i);
  });

  // ── S2-SEC-10 ──────────────────────────────────────────────────────────────
  test('S2-SEC-10: skill_remediation_engine simulateRemediation never mutates live skills and cleans temp state', () => {
    const tmpRoot = makeTempDir('s2-sec10-remed-');
    const agentDir = path.join(tmpRoot, '.agent');
    const skillsDir = path.join(agentDir, 'skills');
    const skillDir = path.join(skillsDir, 'demo-skill');
    const plansPath = path.join(tmpRoot, 'plans.json');
    const qualityReportPath = path.join(tmpRoot, 'quality.json');
    const snapshotsDir = path.join(tmpRoot, 'snapshots');
    const historyPath = path.join(tmpRoot, 'history.jsonl');

    fs.mkdirSync(skillDir, { recursive: true });
    const liveSkillFile = path.join(skillDir, 'SKILL.md');
    const baselineSkillText = `---\nname: demo-skill\ndescription: Demo skill\n---\n\n# Demo Skill\nBaseline body.\n`;
    fs.writeFileSync(liveSkillFile, baselineSkillText, 'utf8');
    const baselineHash = sha256(baselineSkillText);

    fs.writeFileSync(
      qualityReportPath,
      JSON.stringify({
        skills: {
          'demo-skill': {
            skill_id: 'demo-skill',
            overall_score: 70,
            classification: 'C',
            findings: [{ finding_id: 'VER-002', recommendation: 'ADD_VERIFICATION', dimension: 'verification' }],
          },
        },
      }),
      'utf8',
    );
    fs.writeFileSync(
      plansPath,
      JSON.stringify({
        'REM-TEST-1': {
          remediation_id: 'REM-TEST-1',
          skill_id: 'demo-skill',
          safety_level: 3,
          operation: 'ADD_VERIFICATION_STUB',
          status: 'PROPOSED',
        },
      }),
      'utf8',
    );

    const writeSpy = jest.spyOn(fs, 'writeFileSync');
    const simResult = simulateRemediation('REM-TEST-1', {
      agentDir,
      skillsDir,
      plansPath,
      qualityReportPath,
      snapshotsDir,
      historyPath,
    });

    const liveWrites = writeSpy.mock.calls.filter(
      call => path.resolve(String(call[0])) === path.resolve(liveSkillFile),
    );
    expect(liveWrites.length).toBe(0);
    expect(sha256(fs.readFileSync(liveSkillFile, 'utf8'))).toBe(baselineHash);
    expect(simResult.isolated).toBe(true);
    expect(simResult.modifiedLiveFiles).toBe(false);

    // Also verify forced failure inside simulation cleans temp workspace & leaves live file untouched
    let capturedTmpDir = null;
    expect(() =>
      simulateRemediation('REM-TEST-1', {
        agentDir,
        skillsDir,
        plansPath,
        qualityReportPath,
        snapshotsDir,
        historyPath,
        evaluator(dir) {
          capturedTmpDir = path.dirname(path.dirname(dir));
          throw new Error('SIMULATED_EVALUATOR_CRASH');
        },
      }),
    ).toThrow(/SIMULATED_EVALUATOR_CRASH/);
    expect(capturedTmpDir).not.toBeNull();
    expect(fs.existsSync(capturedTmpDir)).toBe(false);
    expect(sha256(fs.readFileSync(liveSkillFile, 'utf8'))).toBe(baselineHash);
  });

  // ── S2-SEC-11 ──────────────────────────────────────────────────────────────
  test('S2-SEC-11: Remediation rollback preserves out-of-band modifications and rejects silent overwrite', () => {
    const tmpRoot = makeTempDir('s2-sec11-rb-');
    const agentDir = path.join(tmpRoot, '.agent');
    const skillsDir = path.join(agentDir, 'skills');
    const skillDir = path.join(skillsDir, 'rb-skill');
    const plansPath = path.join(tmpRoot, 'plans.json');
    const qualityReportPath = path.join(tmpRoot, 'quality.json');
    const snapshotsDir = path.join(tmpRoot, 'snapshots');
    const historyPath = path.join(tmpRoot, 'history.jsonl');

    fs.mkdirSync(skillDir, { recursive: true });
    const liveSkillFile = path.join(skillDir, 'SKILL.md');
    fs.writeFileSync(
      liveSkillFile,
      `---\nname: rb-skill\ndescription: Rollback skill\n---\n\n# RB Skill\n`,
      'utf8',
    );
    fs.writeFileSync(
      qualityReportPath,
      JSON.stringify({
        skills: {
          'rb-skill': {
            skill_id: 'rb-skill',
            overall_score: 70,
            classification: 'C',
            findings: [{ finding_id: 'VER-002', recommendation: 'ADD_VERIFICATION', dimension: 'verification' }],
          },
        },
      }),
      'utf8',
    );
    fs.writeFileSync(
      plansPath,
      JSON.stringify({
        'REM-RB-1': {
          remediation_id: 'REM-RB-1',
          skill_id: 'rb-skill',
          safety_level: 1,
          operation: 'ADD_VERIFICATION_STUB',
          status: 'PROPOSED',
        },
      }),
      'utf8',
    );

    const opts = { agentDir, skillsDir, plansPath, qualityReportPath, snapshotsDir, historyPath };
    const applied = applyRemediation('REM-RB-1', opts);
    expect(applied.status).toBe('APPLIED');

    // External out-of-band modification
    fs.writeFileSync(liveSkillFile, 'USER_OUT_OF_BAND_EDIT', 'utf8');
    expect(() => rollbackRemediation('REM-RB-1', opts)).toThrow(/integrity|modified out-of-band/i);
    expect(fs.readFileSync(liveSkillFile, 'utf8')).toBe('USER_OUT_OF_BAND_EDIT');
  });

  // ── S2-SEC-12 ──────────────────────────────────────────────────────────────
  test('S2-SEC-12: Bypass-resistance matrix blocks Tier-2 empty results and confidence overrides', () => {
    const emptyHighTier = VerdictAggregator.aggregate({ results: [], tier: 2 });
    expect(emptyHighTier.verdict).toBe('REJECTED');

    // Unsigned / unauthenticated Tier 0 with no genuine DecisionEngine classification must fail closed
    const forgedLowTier = VerdictAggregator.aggregate({ results: [], tier: 0 });
    expect(forgedLowTier.verdict).toBe('REJECTED');

    // Genuine Tier 0 Fast-Pass from DecisionEngine is permitted
    const tier0Decision = evaluateDecision({
      task: 'Minor typo fix in README',
      files: ['README.md'],
      lines: 1,
    });
    const emptyLowTier = VerdictAggregator.aggregate({
      results: [],
      tier: 0,
      decision: tier0Decision,
    });
    expect(emptyLowTier.verdict).toBe('APPROVED');

    const spoofedConfidence = VerdictAggregator.aggregate({
      results: [
        {
          reviewer: 'security-auditor',
          verdict: 'APPROVED',
          confidence: 0.999,
          confidence_decision: { score: 0.999 },
          provider: 'mock',
          findings: [],
        },
      ],
      tier: 0,
    });
    expect(spoofedConfidence.verdict).toBe('REJECTED');
  });
});
