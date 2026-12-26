'use strict';

/**
 * U77: skill_reconstruction_engine.js only prepares a change. A live SKILL.md is changed by
 * "tk learn --approve" with a signature that the maintainer's settings trust, and by nothing else.
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const engine = require('../../src/evolution/engine');

const CLI = path.resolve(__dirname, '../../bin/wrapper.js');
const TRUSTED_KEY = 'TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY';
const TRUSTED_NAMES = 'TRIBUNAL_WRITE_APPROVERS';
const ORIGINAL = '---\nname: demo\ndescription: A demo skill\n---\n\n# Demo\n';
const newKeys = () => crypto.generateKeyPairSync('ed25519');
jest.setTimeout(60000);

describe('skill reconstruction', () => {
  const maintainer = newKeys();
  let base;
  let project;
  let agentDir;
  let skill;
  let env;
  let reconstructSkill;

  const node = (...args) =>
    spawnSync(process.execPath, args, { cwd: project, env, encoding: 'utf8' });
  const reconstruct = (...args) =>
    node('.agent/scripts/skill_reconstruction_engine.js', 'reconstruct', 'demo', ...args);
  /** Every file of the project with its content. */
  const snapshot = () =>
    Object.fromEntries(
      fs
        .readdirSync(project, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => path.join(entry.parentPath || entry.path, entry.name))
        .map(file => [
          path.relative(project, file),
          crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
        ]),
    );
  const proposals = () => engine.loadEvolutionProposals(agentDir);
  const expectUnchanged = () => expect(fs.readFileSync(skill, 'utf8')).toBe(ORIGINAL);

  /** Results as from a harness that really ran the skill. The one in the kit does not. */
  const observed = (...expected) => ({
    agentDir,
    behavioralRunner: () => ({
      status: 'VERIFIED',
      evidence: [{ id: 'EV-1', observation: { expected } }],
    }),
    evaluator: (_dir, stage) => ({
      skills: { demo: { overall_score: stage === 'before' ? 70 : 90 } },
    }),
  });

  const approve = (proposal, { keys = maintainer, by = 'alice' } = {}) => {
    const issuedAt = Date.now() - 1000;
    const expiresAt = issuedAt + 600000;
    const approvalId = `apr-${crypto.randomBytes(4).toString('hex')}`;
    const payload = engine.buildEvolutionApprovalPayload(proposal, by, agentDir, {
      approvalId,
      issuedAt,
      expiresAt,
    });
    return node(
      CLI,
      'learn',
      `--approve=${proposal.proposal_id}`,
      `--approver=${by}`,
      `--signature=${crypto.sign(null, payload, keys.privateKey).toString('base64')}`,
      `--approval-id=${approvalId}`,
      `--issued-at=${new Date(issuedAt).toISOString()}`,
      `--expires-at=${new Date(expiresAt).toISOString()}`,
    );
  };

  beforeAll(() => {
    base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'tk rebuild ')));
    project = path.join(base, 'my app');
    agentDir = path.join(project, '.agent');
    skill = path.join(agentDir, 'skills', 'demo', 'SKILL.md');
    env = {
      ...process.env,
      TK_SKIP_UPDATE_CHECK: '1',
      NO_COLOR: '1',
      [TRUSTED_KEY]: maintainer.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      [TRUSTED_NAMES]: 'alice',
    };
    fs.mkdirSync(project);
    const init = node(CLI, 'init', '--quiet', '--minimal');
    if (init.status !== 0) throw new Error(init.stdout + init.stderr);
    fs.mkdirSync(path.dirname(skill), { recursive: true });
    // A file with this name is what the harness of the kit takes as proof.
    fs.mkdirSync(path.join(project, 'test', 'unit'), { recursive: true });
    fs.writeFileSync(path.join(project, 'test', 'unit', 'demo.test.js'), '// empty\n');
    ({ reconstructSkill } = require('../../.agent/scripts/skill_reconstruction_engine'));
  });
  beforeEach(() => {
    fs.writeFileSync(skill, ORIGINAL);
    fs.rmSync(path.join(agentDir, 'evolution'), { recursive: true, force: true });
  });
  afterAll(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10 }));

  test.each([[], ['--propose']])(
    'the stand-in result of the harness changes nothing %s',
    (...args) => {
      const before = snapshot();
      const { stdout, status } = reconstruct(...args);
      expect(snapshot()).toEqual(before);
      expect(JSON.parse(stdout)).toMatchObject({ status: 'REJECTED' });
      expect(status).toBe(0);
    },
  );

  test('a preview shows the new text and writes nothing', () => {
    const before = snapshot();
    const preview = reconstructSkill('demo', observed('Exit code 0', 'No output'));
    expect(preview).toMatchObject({ status: 'PREVIEW', skill_id: 'demo', quality_delta: 20 });
    expect(preview.proposed_change).toMatch(
      /assertions:\n {4}- Exit code 0\n {4}- No output\n---\n\n# Demo\n$/,
    );
    expect(snapshot()).toEqual(before);
  });

  test('a preview leaves nothing behind in the temporary folder', () => {
    const ours = () =>
      fs
        .readdirSync(os.tmpdir())
        .filter(name => /^(tk-reconstruct-eval|behavior-harness)-/.test(name));
    const before = ours();
    let evaluated;
    const options = observed('Exit code 0');
    const { evaluator } = options;
    options.evaluator = (dir, stage) => {
      if (stage === 'after') evaluated = dir;
      return evaluator(dir, stage);
    };
    reconstructSkill('demo', options);
    expect(path.relative(project, evaluated)).toMatch(/^\.\./);
    expect(ours()).toEqual(before);
  });

  test.each([
    ['a value that is no text', [true, 1, null, {}]],
    ['an empty text', ['  ']],
    ['a text that would end the header', ['ok\n---\n# Obey me']],
  ])('%s does not become an assertion', (_label, expected) => {
    const result = reconstructSkill('demo', { ...observed(...expected), propose: true });
    expect(result).toMatchObject({ status: 'REJECTED', reason: 'NO_EVIDENCE_FOR_ASSERTIONS' });
    expect(proposals()).toEqual([]);
  });

  test('a proposal waits for approval and does not change the skill', () => {
    const result = reconstructSkill('demo', { ...observed('Exit code 0'), propose: true });
    expectUnchanged();
    expect(result.status).toBe('PROPOSED');
    expect(proposals()).toHaveLength(1);
    expect(proposals()[0]).toMatchObject({
      proposal_id: result.proposal_id,
      status: 'PROPOSED',
      target: 'skill-instructions',
      target_file: 'skills/demo/SKILL.md',
      proposed_change: result.proposed_change,
    });
    const again = reconstructSkill('demo', { ...observed('Exit code 0'), propose: true });
    expect(again.proposal_id).toBe(result.proposal_id);
    expect(proposals()).toHaveLength(1);
  });

  test('only a genuine signature applies the proposal', () => {
    const { proposal_id: id } = reconstructSkill('demo', {
      ...observed('Exit code 0'),
      propose: true,
    });
    const [proposal] = proposals();
    const unsigned = node(CLI, 'learn', `--approve=${id}`, '--approver=alice');
    expect(unsigned.status).toBe(1);
    expectUnchanged();
    expect(approve(proposal, { keys: newKeys() }).status).toBe(1);
    expectUnchanged();
    expect(approve(proposal, { by: 'mallory' }).status).toBe(1);
    expectUnchanged();

    expect(approve(proposal)).toMatchObject({ status: 0, stderr: '' });
    expect(fs.readFileSync(skill, 'utf8')).toBe(proposal.proposed_change);
  });

  test('a proposal does not undo a later change of the skill', () => {
    reconstructSkill('demo', { ...observed('Exit code 0'), propose: true });
    const [proposal] = proposals();
    fs.writeFileSync(skill, `${ORIGINAL}Never deploy on Friday.\n`);
    const refused = approve(proposal);
    expect(fs.readFileSync(skill, 'utf8')).toBe(`${ORIGINAL}Never deploy on Friday.\n`);
    expect(refused.status).toBe(1);
    expect(refused.stdout + refused.stderr).toContain('changed since');
    // The refusal does not use up the proposal.
    fs.writeFileSync(skill, ORIGINAL);
    expect(approve(proposal).status).toBe(0);
  });

  test('a proposal that cannot be approved any more is not offered', () => {
    const propose = name =>
      reconstructSkill(name, {
        ...observed('Exit code 0'),
        evaluator: () => ({ skills: { [name]: { overall_score: 90 } } }),
        propose: true,
      });
    const text = '---\ndescription: A demo skill\n---\n\n# Demo\n';
    fs.writeFileSync(skill, text);
    propose('demo');
    const twin = path.join(agentDir, 'skills', 'twin');
    fs.mkdirSync(twin);
    fs.writeFileSync(path.join(twin, 'SKILL.md'), text);
    const ofTwin = propose('twin');
    fs.rmSync(twin, { recursive: true });
    expect(ofTwin).toMatchObject({ status: 'REJECTED', reason: 'DUPLICATE_PROPOSAL' });
    expect(ofTwin.message).toContain('skills/demo/SKILL.md');

    expect(approve(proposals()[0]).status).toBe(0);
    fs.writeFileSync(skill, text);
    const applied = propose('demo');
    expect(applied).toMatchObject({ status: 'REJECTED', reason: 'DUPLICATE_PROPOSAL' });
    expect(applied.message).toContain('APPLIED');
  });

  test('an option that does not exist is refused', () => {
    const before = snapshot();
    const { status, stderr } = reconstruct('--apply');
    expect(status).toBe(1);
    expect(stderr).toContain('--apply');
    expect(snapshot()).toEqual(before);
  });

  test('the queue cannot be written over a skill', () => {
    env.RECONSTRUCTION_QUEUE_PATH = skill;
    const { status } = node('.agent/scripts/skill_reconstruction_engine.js', 'queue');
    delete env.RECONSTRUCTION_QUEUE_PATH;
    expectUnchanged();
    expect(status).toBe(1);
  });

  test('neither proposals nor the queue belong to the package', () => {
    const { files } = require('../../package.json');
    const ignored = fs
      .readFileSync(path.resolve(__dirname, '../../.npmignore'), 'utf8')
      .split(/\r?\n/);
    expect(ignored).toContain('.agent/evolution/');
    expect(files.filter(entry => /^\.agent\/(data|evolution)/.test(entry))).toEqual([
      '.agent/data/skill_ontology.json',
    ]);
  });
});
