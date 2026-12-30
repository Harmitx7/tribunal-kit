'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const evidenceEngine = require('../../.agent/scripts/skill_evidence_acquisition_engine');
const finalCorpusEngine = require('../../.agent/scripts/final_corpus_validation_engine');
const remediationEngine = require('../../.agent/scripts/skill_remediation_engine');
const skillEvolution = require('../../.agent/scripts/skill_evolution');
const reconstructionEngine = require('../../.agent/scripts/skill_reconstruction_engine');
const mutationRunner = require('../../.agent/scripts/mutation_runner');

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function signRemediationApproval({ privateKey, remediation_id, skill_id, candidate_digest, approver = 'alice-human', nonce = 'nonce-1', expires_at }) {
  const payload = JSON.stringify({
    remediation_id,
    skill_id,
    candidate_digest,
    approver,
    nonce,
    expires_at: expires_at || '',
  });
  const signature = crypto.sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('base64');
  return {
    remediation_id,
    candidate_digest,
    approver,
    nonce,
    expires_at,
    signature,
  };
}

describe('WS-C Wave 2 — Skill Staging, Human Gate, Corpus Consensus & Mutation Isolation', () => {
  const cleanupDirs = [];

  const approvalSettings = ['TRIBUNAL_WRITE_APPROVERS', 'TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY'];
  const savedSettings = approvalSettings.map(name => process.env[name]);

  beforeEach(() => approvalSettings.forEach(name => delete process.env[name]));

  afterEach(() => {
    approvalSettings.forEach((name, index) => {
      if (savedSettings[index] === undefined) delete process.env[name];
      else process.env[name] = savedSettings[index];
    });
    jest.restoreAllMocks();
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop();
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  });

  test('DEF-008.1: Partial repeatability routes to settled AWAITING_VALIDATION (HUMAN_REQUIRED) without FORBIDDEN_PARTIAL_STATE', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-0081-'));
    cleanupDirs.push(ws);
    const agentDir = path.join(ws, '.agent');
    const skillDir = path.join(agentDir, 'skills', 'partial-skill');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      `---
name: partial-skill
description: Deterministic partial test skill
triggers:
  - build widget
verification:
  assertions:
    - Exit code 0
behavior:
  scenarios:
    - s1
---
# Partial Skill
Use \`run_command\` cleanly.
`,
      'utf8',
    );

    let callIndex = 0;
    const certResult = evidenceEngine.acquireEvidenceForSkill('partial-skill', {
      agentDir,
      executor() {
        callIndex++;
        if (callIndex === 1) {
          return [
            { status: 'PASS', stdout_hash: 'det-hash', observation: { exit_code: 0, artifacts: [], assertions: ['Exit code 0'] } },
            { status: 'PASS', stdout_hash: 'det-hash', observation: { exit_code: 0, artifacts: [], assertions: ['Exit code 0'] } },
            { status: 'PASS', stdout_hash: 'det-hash', observation: { exit_code: 0, artifacts: [], assertions: ['Exit code 0'] } },
          ];
        }
        return [
          { status: 'FAIL', stdout_hash: 'err-hash', observation: { exit_code: 1, artifacts: [], assertions: [] } },
          { status: 'FAIL', stdout_hash: 'err-hash', observation: { exit_code: 1, artifacts: [], assertions: [] } },
          { status: 'FAIL', stdout_hash: 'err-hash', observation: { exit_code: 1, artifacts: [], assertions: [] } },
        ];
      },
    });

    expect(certResult.state).toBe('AWAITING_VALIDATION');
    expect(certResult.state).not.toBe('REPEATABILITY_PENDING');
    expect(certResult.certification.overall.status).toBe('HUMAN_REQUIRED');
    expect(certResult.certification.overall.status).not.toBe('PARTIAL');

    const validation = finalCorpusEngine.validateTerminalClassifications(
      [{ skill_id: 'partial-skill', terminal_state: certResult.certification.overall.status }],
      1,
    );
    expect(validation.valid).toBe(true);
    expect(validation.counts.PARTIAL).toBe(0);
    expect(validation.errors).toEqual([]);
  });

  test('DEF-022.1, DEF-022.2 & DEF-022.3: Isolated apply evaluation, Human Gate signed approval, and side-effect-free simulation', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-022-'));
    cleanupDirs.push(ws);
    const agentDir = path.join(ws, '.agent');
    const skillsDir = path.join(agentDir, 'skills');
    const skillDir = path.join(skillsDir, 'demo-remed');
    const plansPath = path.join(ws, 'plans.json');
    const snapshotsDir = path.join(ws, 'snapshots');
    const historyPath = path.join(ws, 'history.jsonl');
    fs.mkdirSync(skillDir, { recursive: true });

    const liveSkillFile = path.join(skillDir, 'SKILL.md');
    const originalText = '---\nname: demo-remed\ndescription: Remediation skill\n---\n\n# Demo\n';
    fs.writeFileSync(liveSkillFile, originalText, 'utf8');
    const originalHash = sha256(originalText);

    // DEF-022.3: Object.freeze(plan) passed directly to simulateRemediation must not mutate or throw
    const frozenPlan = Object.freeze({
      remediation_id: 'REM-FROZEN-1',
      skill_id: 'demo-remed',
      safety_level: 3,
      operation: 'ADD_VERIFICATION_STUB',
      status: 'PROPOSED',
      meta: Object.freeze({ note: 'immutable' }),
    });
    const simOut = remediationEngine.simulateRemediation(frozenPlan, {
      agentDir,
      skillsDir,
      plansPath,
      snapshotsDir,
      historyPath,
    });
    expect(simOut.verdict).toBe('SAFE_WITH_REVIEW');
    expect(simOut.modifiedLiveFiles).toBe(false);
    expect(simOut.plan.simulated_at).toBeDefined();
    expect(frozenPlan.status).toBe('PROPOSED');
    expect(frozenPlan.simulated_at).toBeUndefined();

    // Seed plans.json for DEF-022.1 & DEF-022.2
    fs.writeFileSync(
      plansPath,
      JSON.stringify({
        'REM-SAFE-1': {
          remediation_id: 'REM-SAFE-1',
          skill_id: 'demo-remed',
          safety_level: 1,
          operation: 'ADD_VERIFICATION_STUB',
          status: 'PROPOSED',
        },
        'REM-GATE-1': {
          remediation_id: 'REM-GATE-1',
          skill_id: 'demo-remed',
          safety_level: 3,
          operation: 'ADD_VERIFICATION_STUB',
          status: 'PROPOSED',
        },
      }),
      'utf8',
    );
    const opts = { agentDir, skillsDir, plansPath, snapshotsDir, historyPath };

    // DEF-022.1: Regression or thrown evaluator during apply never touches live SKILL.md
    const writeSpy = jest.spyOn(fs, 'writeFileSync');
    const crashedReg = () =>
      remediationEngine.applyRemediation('REM-SAFE-1', {
        ...opts,
        applyEvaluator() {
          throw new Error('INJECTED_APPLY_CRASH');
        },
      });
    expect(crashedReg).toThrow(/INJECTED_APPLY_CRASH/);
    const liveWritesOnCrash = writeSpy.mock.calls.filter(
      c => path.resolve(String(c[0])) === path.resolve(liveSkillFile),
    );
    expect(liveWritesOnCrash).toHaveLength(0);
    expect(sha256(fs.readFileSync(liveSkillFile, 'utf8'))).toBe(originalHash);
    writeSpy.mockRestore();

    // Regression drops score -> REJECTED with 0 live file writes
    const spy2 = jest.spyOn(fs, 'writeFileSync');
    const regResult = remediationEngine.applyRemediation('REM-SAFE-1', {
      ...opts,
      applyEvaluator() {
        return { skills: { 'demo-remed': { overall_score: 0, classification: 'C' } } };
      },
    });
    expect(regResult.status).toBe('REJECTED');
    expect(regResult.reason).toBe('REGRESSION_DETECTED');
    expect(
      spy2.mock.calls.filter(c => path.resolve(String(c[0])) === path.resolve(liveSkillFile)),
    ).toHaveLength(0);
    expect(sha256(fs.readFileSync(liveSkillFile, 'utf8'))).toBe(originalHash);
    spy2.mockRestore();

    // DEF-022.2: SAFE_WITH_REVIEW without approval pauses at AWAITING_HUMAN_APPROVAL
    const paused = remediationEngine.applyRemediation('REM-GATE-1', opts);
    expect(paused.status).toBe('AWAITING_HUMAN_APPROVAL');
    expect(paused.reason).toBe('HUMAN_GATE_REQUIRED');
    expect(paused.candidate_digest).toBeDefined();
    expect(sha256(fs.readFileSync(liveSkillFile, 'utf8'))).toBe(originalHash);

    // Agent-supplied approval & forged unsigned approval fail closed
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const agentSigned = signRemediationApproval({
      privateKey,
      remediation_id: 'REM-GATE-1',
      skill_id: 'demo-remed',
      candidate_digest: paused.candidate_digest,
      approver: 'agent-autonomous',
      expires_at: new Date(Date.now() + 60000).toISOString(),
    });
    const agentAttempt = remediationEngine.applyRemediation('REM-GATE-1', {
      ...opts,
      humanApproval: { ...agentSigned, publicKey },
    });
    expect(agentAttempt.status).toBe('REJECTED');
    expect(agentAttempt.reason).toBe('INVALID_HUMAN_APPROVAL');
    expect(sha256(fs.readFileSync(liveSkillFile, 'utf8'))).toBe(originalHash);

    const staleSigned = signRemediationApproval({
      privateKey,
      remediation_id: 'REM-GATE-1',
      skill_id: 'demo-remed',
      candidate_digest: '0'.repeat(64),
      approver: 'human-reviewer',
      expires_at: new Date(Date.now() + 60000).toISOString(),
    });
    const staleAttempt = remediationEngine.applyRemediation('REM-GATE-1', {
      ...opts,
      humanApproval: { ...staleSigned, publicKey },
    });
    expect(staleAttempt.status).toBe('REJECTED');
    expect(sha256(fs.readFileSync(liveSkillFile, 'utf8'))).toBe(originalHash);

    // The key inside an approval proves nothing: anyone can make one.
    const toPem = key => key.export({ type: 'spki', format: 'pem' });
    const attempt = (signed, key = publicKey) => {
      const result = remediationEngine.applyRemediation('REM-GATE-1', {
        ...opts,
        humanApproval: { ...signed, publicKey: toPem(key) },
      });
      expect(sha256(fs.readFileSync(liveSkillFile, 'utf8'))).toBe(originalHash);
      return result;
    };
    const sign = (key, approver) =>
      signRemediationApproval({
        privateKey: key,
        remediation_id: 'REM-GATE-1',
        skill_id: 'demo-remed',
        candidate_digest: paused.candidate_digest,
        approver,
        expires_at: new Date(Date.now() + 60000).toISOString(),
      });
    const refused = { status: 'REJECTED', reason: 'INVALID_HUMAN_APPROVAL' };
    expect(attempt(sign(privateKey, 'human-reviewer'))).toMatchObject(refused); // nothing configured
    process.env.TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY = toPem(publicKey);
    expect(attempt(sign(privateKey, 'human-reviewer'))).toMatchObject(refused); // no approvers
    process.env.TRIBUNAL_WRITE_APPROVERS = 'human-reviewer';
    const other = crypto.generateKeyPairSync('ed25519');
    expect(attempt(sign(other.privateKey, 'human-reviewer'), other.publicKey)).toMatchObject(refused);
    expect(attempt(sign(privateKey, 'someone-else'))).toMatchObject(refused);

    // Valid signed human approval applies atomically
    const validSigned = signRemediationApproval({
      privateKey,
      remediation_id: 'REM-GATE-1',
      skill_id: 'demo-remed',
      candidate_digest: paused.candidate_digest,
      approver: 'human-reviewer',
      expires_at: new Date(Date.now() + 60000).toISOString(),
    });
    const applied = remediationEngine.applyRemediation('REM-GATE-1', {
      ...opts,
      humanApproval: validSigned,
    });
    expect(applied.status).toBe('APPLIED');
    expect(fs.readFileSync(liveSkillFile, 'utf8')).toContain('verification:');
  });

  test('DEF-023.1: Unapproved skill_evolution commit leaves SKILL.md, Case Law, and digest-log.json untouched', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-0231-'));
    cleanupDirs.push(ws);
    fs.mkdirSync(path.join(ws, '.agent'), { recursive: true });

    const yamlPayload = `
idioms:
  - pattern: "Use parameterized SQL queries"
    reason: "Prevents SQL injection"
    domain: "security"
cases:
  - pattern: "db.query('SELECT * FROM u WHERE id=' + id)"
    reason: "SQL injection risk"
    domain: "security"
    verdict: "REJECTED"
`;
    const consoleSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const pendingRes = skillEvolution.applyEvolutionCommit(yamlPayload, {
      args: [],
      isLogMode: true,
      rawTokens: 100,
      deltaTokens: 20,
      savedTokens: 80,
      startDir: ws,
    });
    consoleSpy.mockRestore();

    expect(pendingRes.status).toBe('HUMAN_GATE_PENDING');
    expect(pendingRes.persisted).toBe(false);
    expect(fs.existsSync(path.join(ws, '.agent', 'skills', 'project-idioms', 'SKILL.md'))).toBe(false);
    expect(fs.existsSync(path.join(ws, '.agent', 'history', 'skill-evolution', 'digest-log.json'))).toBe(false);
    expect(fs.existsSync(path.join(ws, '.agent', 'history', 'case-law', 'index.json'))).toBe(false);

    // After a person confirms at the terminal, all three persist cleanly
    const consoleSpy2 = jest.spyOn(console, 'log').mockImplementation(() => {});
    const approvedRes = skillEvolution.applyEvolutionCommit(yamlPayload, {
      confirmedAtTerminal: true,
      isLogMode: true,
      rawTokens: 100,
      deltaTokens: 20,
      savedTokens: 80,
      startDir: ws,
    });
    consoleSpy2.mockRestore();

    expect(approvedRes.status).toBe('COMMITTED');
    expect(approvedRes.persisted).toBe(true);
    expect(fs.existsSync(path.join(ws, '.agent', 'skills', 'project-idioms', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(ws, '.agent', 'history', 'skill-evolution', 'digest-log.json'))).toBe(true);
    expect(fs.existsSync(path.join(ws, '.agent', 'history', 'case-law', 'index.json'))).toBe(true);
  });

  test('DEF-NEW-003.1: skill_reconstruction_engine evaluates candidate inside sandbox before touching live SKILL.md', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-new003-'));
    cleanupDirs.push(ws);
    const agentDir = path.join(ws, '.agent');
    const skillsDir = path.join(agentDir, 'skills');
    const skillDir = path.join(skillsDir, 'rec-skill');
    fs.mkdirSync(skillDir, { recursive: true });
    const liveSkillFile = path.join(skillDir, 'SKILL.md');
    const baseline = '---\nname: rec-skill\ndescription: Reconstruction test skill\n---\n\n# Rec\n';
    fs.writeFileSync(liveSkillFile, baseline, 'utf8');
    const baselineHash = sha256(baseline);

    const writeSpy = jest.spyOn(fs, 'writeFileSync');
    const res = reconstructionEngine.reconstructSkill('rec-skill', {
      agentDir,
      behavioralRunner() {
        return {
          status: 'PASS',
          evidence: [{ id: 'EV-1', observation: { expected: ['Exit code 0'] } }],
        };
      },
      evaluator(_evalAgentDir, stage) {
        if (stage === 'before') {
          return { skills: { 'rec-skill': { overall_score: 70 } } };
        }
        return { skills: { 'rec-skill': { overall_score: 40 } } };
      },
    });
    expect(res.status).toBe('REJECTED');
    expect(res.reason).toBe('QUALITY_REGRESSION');
    const liveWrites = writeSpy.mock.calls.filter(
      c => path.resolve(String(c[0])) === path.resolve(liveSkillFile),
    );
    expect(liveWrites).toHaveLength(0);
    expect(sha256(fs.readFileSync(liveSkillFile, 'utf8'))).toBe(baselineHash);
    writeSpy.mockRestore();

    // Passing evaluation gives a preview. Only a signed approval changes the live skill (U77).
    const ok = reconstructionEngine.reconstructSkill('rec-skill', {
      agentDir,
      behavioralRunner() {
        return {
          status: 'PASS',
          evidence: [{ id: 'EV-2', observation: { expected: ['Exit code 0'] } }],
        };
      },
      evaluator(_evalAgentDir, stage) {
        return {
          skills: { 'rec-skill': { overall_score: stage === 'before' ? 70 : 90 } },
        };
      },
    });
    expect(ok.status).toBe('PREVIEW');
    expect(ok.proposed_change).toContain('verification:');
    expect(sha256(fs.readFileSync(liveSkillFile, 'utf8'))).toBe(baselineHash);
    expect(fs.readdirSync(ws, { recursive: true }).sort()).toEqual(
      ['.agent', 'skills', 'rec-skill', 'SKILL.md'].map((_, i, all) => path.join(...all.slice(0, i + 1))),
    );
  });

  test('mutation_runner still uses a worktree when the repository is reached through another path', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-alias-'));
    cleanupDirs.push(base);
    const repo = path.join(base, 'repo');
    const alias = path.join(base, 'alias');
    fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
    fs.symlinkSync(repo, alias, 'junction');
    const source = 'module.exports = (a, b) => {\n  return a === b;\n};\n';
    fs.writeFileSync(path.join(repo, 'lib', 'eq.js'), source);
    fs.writeFileSync(
      path.join(repo, 'lib', 'eq.test.js'),
      "const eq = require('./eq');\nif (!eq(1, 1) || eq(1, 2)) process.exit(1);\n",
    );
    const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
    git('init');
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-m', 'init');

    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    const result = mutationRunner.runMutationTesting('eq.js', 'node eq.test.js', 1, {
      cwd: path.join(alias, 'lib'),
      exit: false,
    });
    log.mockRestore();

    expect(result.isolatedType).toBe('worktree');
    expect(result.totalMutants).toBeGreaterThan(0);
    expect(result.killedMutants).toBe(result.totalMutants);
    expect(fs.readFileSync(path.join(repo, 'lib', 'eq.js'), 'utf8')).toBe(source);
  });

  test('mutation_runner rejects out-of-repo target when hostCwd aliases a nested subdirectory', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-rebase-escape-'));
    cleanupDirs.push(base);
    const repo = path.join(base, 'repo');
    const nested = path.join(repo, 'sub', 'dir');
    const alias = path.join(base, 'alias');
    const evilDir = path.join(base, 'alias-evil');
    fs.mkdirSync(nested, { recursive: true });
    fs.mkdirSync(evilDir, { recursive: true });
    fs.symlinkSync(nested, alias, 'junction');
    fs.writeFileSync(path.join(nested, 'ok.js'), 'module.exports = 1;\n');
    const evilFile = path.join(evilDir, 'secret.js');
    fs.writeFileSync(evilFile, 'module.exports = "OUTSIDE_REPO";\n');

    const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
    git('init');
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-m', 'init');

    let caught = null;
    try {
      mutationRunner.createIsolatedMutationSandbox(alias, evilFile);
    } catch (err) {
      caught = err;
    } finally {
      mutationRunner.safeRestore();
    }

    expect(caught).toBeTruthy();
    expect(caught.message).toMatch(/Path traversal|escapes authorized root|Path security violation/i);
    const wtDir = path.join(repo, '.tribunal', 'worktrees');
    if (fs.existsSync(wtDir)) {
      expect(fs.readdirSync(wtDir).filter(f => f !== '.gitignore')).toHaveLength(0);
    }
  });

  test('DEF-037.1: mutation_runner executes strictly inside isolated sandbox with zero host mutations or .bak files', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-0371-'));
    cleanupDirs.push(ws);
    const target = path.join(ws, 'math.js');
    const targetTest = path.join(ws, 'math.test.js');
    const sourceCode = 'function eq(a, b) {\n  return a === b;\n}\nmodule.exports = { eq };\n';
    fs.writeFileSync(target, sourceCode, 'utf8');
    fs.writeFileSync(
      targetTest,
      "const assert = require('assert');\nconst { eq } = require('./math');\nassert.strictEqual(eq(1, 1), true);\nassert.strictEqual(eq(1, 2), false);\n",
      'utf8',
    );
    const baselineHash = sha256(sourceCode);

    // Run inside isolated temp dir AND inside a real git repo worktree
    const consoleSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const resNonGit = mutationRunner.runMutationTesting('math.js', 'node math.test.js', 1, {
      cwd: ws,
      exit: false,
    });
    consoleSpy.mockRestore();

    expect(resNonGit.isolatedType).toBe('temp');
    expect(resNonGit.totalMutants).toBeGreaterThan(0);
    expect(resNonGit.killedMutants).toBe(resNonGit.totalMutants);
    expect(sha256(fs.readFileSync(target, 'utf8'))).toBe(baselineHash);
    expect(fs.existsSync(`${target}.bak`)).toBe(false);

    // Now test git worktree isolation
    const gitWs = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-0371-git-'));
    cleanupDirs.push(gitWs);
    execFileSync('git', ['init'], { cwd: gitWs, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: gitWs, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: gitWs, stdio: 'ignore' });
    fs.writeFileSync(path.join(gitWs, 'math.js'), sourceCode, 'utf8');
    fs.writeFileSync(path.join(gitWs, 'math.test.js'), fs.readFileSync(targetTest, 'utf8'), 'utf8');
    execFileSync('git', ['add', '.'], { cwd: gitWs, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: gitWs, stdio: 'ignore' });

    const consoleSpy2 = jest.spyOn(console, 'log').mockImplementation(() => {});
    const resGit = mutationRunner.runMutationTesting('math.js', 'node math.test.js', 1, {
      cwd: gitWs,
      exit: false,
    });
    consoleSpy2.mockRestore();

    expect(resGit.isolatedType).toBe('worktree');
    expect(resGit.killedMutants).toBe(resGit.totalMutants);
    expect(sha256(fs.readFileSync(path.join(gitWs, 'math.js'), 'utf8'))).toBe(baselineHash);
    expect(fs.existsSync(path.join(gitWs, 'math.js.bak'))).toBe(false);
    // Worktrees cleaned up
    const wtDir = path.join(gitWs, '.tribunal', 'worktrees');
    expect(fs.readdirSync(wtDir).filter(f => f !== '.gitignore')).toHaveLength(0);
  });
});
