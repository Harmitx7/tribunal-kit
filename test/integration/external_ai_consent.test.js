'use strict';

/**
 * U76: no content of a repository goes to an AI provider without the signed consent of the
 * maintainer. An API key in the environment is no consent.
 *
 * Real installation, commits and pushes to a bare repository. Keys and content are made up, and
 * record_network.js catches every connection of every Node process.
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const engine = require('../../src/evolution/engine');

const CLI = path.resolve(__dirname, '../../bin/wrapper.js');
const RECORDER = path.resolve(__dirname, '../helpers/record_network.js');
const TRUSTED_KEY = 'TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY';
const TRUSTED_NAMES = 'TRIBUNAL_WRITE_APPROVERS';
const API_KEYS = {
  ANTHROPIC_API_KEY: 'made-up-anthropic',
  OPENAI_API_KEY: 'made-up-openai',
  GEMINI_API_KEY: 'made-up-gemini',
};
const HOSTS = {
  anthropic: 'api.anthropic.com',
  openai: 'api.openai.com',
  gemini: 'generativelanguage.googleapis.com',
};
const DAY = 86400000;
const MARK = 'syntheticProjectSecretSauce';
const FAKE_SECRET = `sk-${'1234567890'.repeat(4)}`;
const IDIOM =
  'idioms:\n  - pattern: "retry every charge"\n    reason: "Payments fail"\n    domain: "general"';

const newKeys = () => crypto.generateKeyPairSync('ed25519');
const pem = ({ publicKey }) => publicKey.export({ type: 'spki', format: 'pem' }).toString();
jest.setTimeout(120000);

describe('sending repository content to an AI provider', () => {
  const maintainer = newKeys();
  const stranger = newKeys();
  let base;
  let repo;
  let env;
  let networkLog;

  const inRepo = file => path.join(repo, file);
  const consentFile = () => inRepo('.git/tribunal-ai-consent.json');
  const endFile = () => inRepo('.git/tribunal-ai-consent-revoked');
  const run = (command, args, options = {}) => {
    const { status, stdout, stderr } = spawnSync(command, args, {
      cwd: repo,
      env,
      encoding: 'utf8',
      ...options,
    });
    return { status, stdout, said: stdout + stderr };
  };
  const ok = (command, args, options) => {
    const { status, said } = run(command, args, options);
    if (status !== 0) throw new Error(`${command} ${args.join(' ')}: ${said}`);
    return said.trim();
  };
  const evolve = (args, options) =>
    run(process.execPath, ['.agent/scripts/skill_evolution.js', ...args], options);
  const network = () =>
    fs.existsSync(networkLog)
      ? fs.readFileSync(networkLog, 'utf8').trim().split('\n').map(JSON.parse)
      : [];

  const change = (file = 'pay.js') => {
    const code = `export async function pay() { return ${MARK}('${FAKE_SECRET}', ${Math.random()}); }\n`;
    fs.writeFileSync(inRepo(file), code);
    ok('git', ['add', file]);
  };
  const push = () => {
    change();
    ok('git', ['commit', '-qm', 'x']);
    const { status, said } = run('git', ['push', '-f', 'origin', 'HEAD:refs/heads/main']);
    const arrived = ok('git', ['ls-remote', 'origin', 'main']).startsWith(
      ok('git', ['rev-parse', 'HEAD']),
    );
    expect(status === 0).toBe(arrived);
    return { arrived, said };
  };

  /** A consent, signed the way a person who holds the private key would do it. */
  const firstCommitOf = cwd => ok('git', ['rev-list', '--max-parents=0', 'HEAD'], { cwd });
  const sign = ({
    keys = maintainer,
    root = repo,
    firstCommit = firstCommitOf(repo),
    ...fields
  } = {}) => {
    const now = Date.now();
    const consent = {
      id: `AI-${crypto.randomBytes(6).toString('hex')}`,
      provider: 'gemini',
      data: ['last-commit'],
      approver: 'alice',
      issuedAt: new Date(now - 1000).toISOString(),
      expiresAt: new Date(now + DAY).toISOString(),
      ...fields,
    };
    const statement = {
      proposal_id: consent.id,
      target: 'external-ai-consent',
      target_file: `Send ${consent.data.join(', ')} of the project ${root} (first commit ${firstCommit}) to ${consent.provider}`,
    };
    const agentDir = path.join(root, '.agent');
    const message = engine.buildEvolutionApprovalPayload(statement, consent.approver, agentDir, {
      approvalId: consent.id,
      issuedAt: Date.parse(consent.issuedAt),
      expiresAt: Date.parse(consent.expiresAt),
    });
    consent.signature = crypto.sign(null, message, keys.privateKey).toString('base64');
    return consent;
  };
  /** Puts a consent where the program looks for it, without the checks of "grant". */
  const store = consent =>
    fs.writeFileSync(
      consentFile(),
      typeof consent === 'string' ? consent : JSON.stringify(consent),
    );
  const grant = consent => {
    const file = path.join(base, 'consent.json');
    fs.writeFileSync(file, JSON.stringify(consent));
    return evolve(['consent', 'grant', `--file=${file}`]);
  };
  const answer = {
    gemini: text => JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }),
    openai: text => JSON.stringify({ choices: [{ message: { content: text } }] }),
    anthropic: text => JSON.stringify({ content: [{ text }] }),
  };

  beforeAll(() => {
    base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'tk consent ')));
    repo = path.join(base, 'my repo');
    networkLog = path.join(base, 'network.log');
    fs.mkdirSync(repo);
    fs.writeFileSync(path.join(base, 'gitconfig'), '[user]\nname=t\nemail=t@example.invalid\n');
    env = {
      ...process.env,
      GIT_CONFIG_GLOBAL: path.join(base, 'gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1',
      TK_SKIP_UPDATE_CHECK: '1',
      NO_COLOR: '1',
    };
    ok(process.execPath, [CLI, 'init', '--quiet', '--minimal']);
    ok('git', ['init', '-q']);
    fs.writeFileSync(inRepo('.gitignore'), '.agent/\n');
    ok('git', ['add', '.']);
    ok('git', ['commit', '-qm', 'base']);
    ok('git', ['init', '-q', '--bare', path.join(base, 'remote.git')]);
    ok('git', ['remote', 'add', 'origin', path.join(base, 'remote.git')]);
    ok(process.execPath, [CLI, 'hook']);
    Object.assign(env, API_KEYS, {
      [TRUSTED_KEY]: pem(maintainer),
      [TRUSTED_NAMES]: 'alice',
      NETWORK_LOG: networkLog,
      NODE_OPTIONS: `--require "${RECORDER.replace(/\\/g, '/')}"`,
    });
  });
  const saved = {};
  beforeEach(() => {
    Object.assign(saved, env);
    fs.rmSync(inRepo('.agent/evolution'), { recursive: true, force: true });
    fs.rmSync(consentFile(), { force: true });
    fs.rmSync(endFile(), { force: true });
    fs.rmSync(networkLog, { force: true });
  });
  afterEach(() => {
    for (const name of Object.keys(env)) delete env[name];
    Object.assign(env, saved);
  });
  afterAll(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10 }));

  /** The push works, the check ran, and nothing tried to use the network. */
  const expectNothingSent = ({ arrived, said }) => {
    expect(network()).toEqual([]);
    expect(arrived).toBe(true);
    expect(said).toContain('checking .agent/ before push');
    expect(said).toContain('Nothing is sent to an AI provider');
    expect(said).toContain('Sync complete');
    expect(said).toContain('   Update: INCOMPLETE');
  };

  test('the recorder sees requests, connections and name lookups', () => {
    const code = `
      require('net').connect(9, '192.0.2.1').on('error', () => {});
      require('https').get('https://example.invalid/').on('error', () => {});
      fetch('http://192.0.2.2/').catch(() => {});
      require('dns').lookup('example.invalid', () => {});`;
    run(process.execPath, ['-e', code]);
    const seen = JSON.stringify(network());
    for (const target of ['192.0.2.1', '192.0.2.2', '{"dns":"example.invalid"}']) {
      expect(seen).toContain(target);
    }
    expect(seen).toContain('example.invalid:443');
  });

  describe('without consent, although API keys of all providers are set', () => {
    test('a push arrives and sends nothing', () => {
      const pushed = push();
      expectNothingSent(pushed);
      expect(pushed.said).toContain('There is no consent for this project');
    });

    test.each([
      ['tk learn --head', () => run(process.execPath, [CLI, 'learn', '--head'])],
      ['tk learn', () => run(process.execPath, [CLI, 'learn'])],
      ['digest of staged changes', () => evolve(['digest'])],
      ['digest of a log', () => evolve(['digest', '--log=run.log'])],
    ])('%s sends nothing', (_label, command) => {
      change();
      ok('git', ['commit', '-qm', 'x']);
      change();
      fs.writeFileSync(
        inRepo('run.log'),
        `TypeError: ${MARK} is not a function\n    at run (src/a.js:1:2)\n`,
      );
      const { said } = command();
      expect(said).toContain(MARK);
      expect(said).toContain('Nothing is sent to an AI provider');
      expect(network()).toEqual([]);
    });
  });

  describe('a consent that is not valid prevents sending', () => {
    const other = () => {
      const root = path.join(base, 'other project');
      fs.mkdirSync(root, { recursive: true });
      return root;
    };
    test.each([
      ['has no signature', () => ({ ...sign(), signature: undefined })],
      ['is signed with another key', () => sign({ keys: stranger })],
      ['is signed by someone who is not trusted', () => sign({ approver: 'mallory' })],
      ['was made for another project', () => sign({ root: other() })],
      ['was made for a project that was here before', () => sign({ firstCommit: 'a'.repeat(40) })],
      ['has expired', () => sign({ expiresAt: new Date(Date.now() - 500).toISOString() })],
      ['lasts too long', () => sign({ expiresAt: new Date(Date.now() + 91 * DAY).toISOString() })],
      ['was changed to another provider', () => ({ ...sign(), provider: 'openai' })],
      [
        'was changed to more data',
        () => ({ ...sign({ data: ['staged-changes'] }), data: ['last-commit', 'staged-changes'] }),
      ],
      ['was given for other data', () => sign({ data: ['staged-changes'] })],
      ['was extended', () => ({ ...sign(), expiresAt: new Date(Date.now() + 2 * DAY) })],
      ['names an unknown provider', () => sign({ provider: 'constructor' })],
      ['is damaged', () => '{"provider":"gemini"'],
      ['is no object', () => 'null'],
      ['is empty', () => null],
    ])('when it %s', (_label, make) => {
      store(make());
      expectNothingSent(push());
    });

    test.each([TRUSTED_KEY, TRUSTED_NAMES])('when %s is not set', name => {
      store(sign());
      delete env[name];
      expectNothingSent(push());
    });

    test('when it is the approval of a skill change', () => {
      const proposal = { proposal_id: 'EVO-1', target: 'skill-instructions', proposed_change: 'x' };
      const consent = sign({ id: 'EVO-1' });
      const message = engine.buildEvolutionApprovalPayload(proposal, 'alice', inRepo('.agent'), {
        approvalId: 'EVO-1',
        issuedAt: Date.parse(consent.issuedAt),
        expiresAt: Date.parse(consent.expiresAt),
      });
      consent.signature = crypto.sign(null, message, maintainer.privateKey).toString('base64');
      store(consent);
      expectNothingSent(push());
    });

    test('after it was revoked, even if the file is put back or granted again', () => {
      const consent = sign();
      expect(grant(consent).status).toBe(0);
      expect(evolve(['consent']).said).toContain('gemini');
      expect(evolve(['consent', 'revoke']).status).toBe(0);
      expectNothingSent(push());
      store(consent);
      const pushed = push();
      expectNothingSent(pushed);
      expect(pushed.said).toContain('has ended');
      const again = grant(consent);
      expect(again.status).toBe(1);
      expect(again.said).toContain('has ended');
    });

    test('after it was revoked on another branch', () => {
      const main = ok('git', ['branch', '--show-current']);
      grant(sign());
      ok('git', ['add', '-f', '.agent']);
      ok('git', ['commit', '-qm', 'with .agent']);
      ok('git', ['branch', 'other']);
      evolve(['consent', 'revoke']);
      ok('git', ['add', '-f', '.agent']);
      ok('git', ['commit', '-qm', 'revoked', '--allow-empty']);
      ok('git', ['checkout', '-qf', 'other']);
      expectNothingSent(push());
      ok('git', ['checkout', '-qf', main]);
      ok('git', ['rm', '-rq', '--cached', '.agent']);
      ok('git', ['commit', '-qm', 'without .agent']);
    });

    test('after it was revoked, if the clock was behind', () => {
      const root = path.join(base, 'worktree');
      ok('git', ['worktree', 'add', '-q', '--detach', root]);
      ok(process.execPath, [CLI, 'init', '--quiet', '--minimal'], { cwd: root });
      const consent = sign({ issuedAt: new Date(Date.now() + 4500).toISOString() });
      expect(grant(consent).status).toBe(0);
      evolve(['consent', 'revoke'], { cwd: root });
      expect(grant(consent).status).toBe(1);

      fs.rmSync(endFile());
      fs.rmSync(consentFile());
      const there = sign({ root, issuedAt: new Date(Date.now() + 4500).toISOString() });
      const file = path.join(base, 'consent.json');
      fs.writeFileSync(file, JSON.stringify(there));
      expect(evolve(['consent', 'grant', `--file=${file}`], { cwd: root }).status).toBe(0);
      evolve(['consent', 'revoke']);
      expect(evolve(['consent'], { cwd: root }).said).toContain('has ended');
      ok('git', ['worktree', 'remove', '--force', root]);
    });

    test('in every worktree of the clone, after it was revoked in one', () => {
      const root = path.join(base, 'worktree');
      const inTree = { cwd: root };
      const addTree = () => {
        ok('git', ['worktree', 'add', '-q', '--detach', root]);
        ok(process.execPath, [CLI, 'init', '--quiet', '--minimal'], inTree);
      };
      const grantHere = consent => {
        const file = path.join(base, 'consent.json');
        fs.writeFileSync(file, JSON.stringify(consent));
        return evolve(['consent', 'grant', `--file=${file}`], inTree);
      };
      addTree();
      const here = sign();
      const there = sign({ root });
      expect(grant(here).status).toBe(0);
      expect(grantHere(there).status).toBe(0);
      expect(evolve(['consent']).said).toContain('Consent for gemini');
      expect(evolve(['consent'], inTree).said).toContain('Consent for gemini');

      evolve(['consent', 'revoke']);
      expect(evolve(['consent'], inTree).said).toContain('has ended');
      expect(grant(sign({ issuedAt: new Date().toISOString() })).status).toBe(0);
      expect(evolve(['consent'], inTree).said).toContain('has ended');
      ok('git', ['worktree', 'remove', '--force', root]);
      addTree();
      expect(grantHere(there).status).toBe(1);
      ok('git', ['worktree', 'remove', '--force', root]);
    });

    test.each([
      ['signature is checked', () => [crypto, 'verify']],
      ['file is written', () => [fs, 'renameSync']],
    ])('after it was revoked in another worktree while the %s', (_label, target) => {
      const root = path.join(base, 'worktree');
      ok('git', ['worktree', 'add', '-q', '--detach', root]);
      ok(process.execPath, [CLI, 'init', '--quiet', '--minimal'], { cwd: root });
      const consents = require('../../src/evolution/external_ai_consent');
      const consent = sign();
      const names = [TRUSTED_KEY, TRUSTED_NAMES];
      const before = names.map(name => process.env[name]);
      for (const name of names) process.env[name] = env[name];
      const [module, name] = target();
      const original = module[name];
      let revoked;
      const during = jest.spyOn(module, name).mockImplementation((...args) => {
        during.mockRestore();
        revoked = evolve(['consent', 'revoke'], { cwd: root });
        return original(...args);
      });
      try {
        consents.grantConsent(consent, inRepo('.agent'));
      } catch (error) {
        expect(error.message).toContain('has ended');
      } finally {
        during.mockRestore();
        names.forEach((name, i) => {
          if (before[i] === undefined) delete process.env[name];
          else process.env[name] = before[i];
        });
        ok('git', ['worktree', 'remove', '--force', root]);
      }
      expect(revoked.status).toBe(0);
      expect(evolve(['consent']).said).toContain('Nothing is sent');
      expectNothingSent(push());
    });

    test('after a newer one replaced it', () => {
      const wide = sign({ provider: 'openai', data: ['last-commit', 'staged-changes'] });
      expect(grant(wide).status).toBe(0);
      const narrow = sign({ issuedAt: new Date().toISOString() });
      expect(grant({ ...narrow, issuedAt: Date.parse(narrow.issuedAt) }).status).toBe(0);
      for (const issuedAt of [wide.issuedAt, Date.parse(wide.issuedAt)]) {
        const again = grant({ ...wide, issuedAt });
        expect(again.status).toBe(1);
        expect(again.said).toContain('has ended');
      }
      evolve(['consent', 'revoke']);
      expect(grant(wide).status).toBe(1);
      expect(grant(narrow).status).toBe(1);
    });

    test('a log file, when it is for commits', () => {
      store(sign());
      fs.writeFileSync(
        inRepo('run.log'),
        `TypeError: ${MARK} is not a function\n    at run (src/a.js:1:2)\n`,
      );
      const { said } = evolve(['digest', '--log=run.log']);
      expect(said).toContain('does not cover "log-file"');
      expect(network()).toEqual([]);
    });

    test('when the changes come from another repository', () => {
      const elsewhere = path.join(base, 'elsewhere');
      fs.mkdirSync(elsewhere, { recursive: true });
      for (const args of [
        ['init', '-q'],
        ['commit', '-qm', 'a', '--allow-empty'],
      ]) {
        ok('git', args, { cwd: elsewhere });
      }
      fs.writeFileSync(path.join(elsewhere, 'b.js'), `export const a = await ${MARK}();\n`);
      ok('git', ['add', '.'], { cwd: elsewhere });
      ok('git', ['commit', '-qm', 'b'], { cwd: elsewhere });
      store(sign());
      env.NETWORK_ANSWER = answer.gemini(IDIOM);
      const { said } = evolve(['digest', '--head'], {
        env: { ...env, GIT_DIR: path.join(elsewhere, '.git') },
        input: '',
      });
      expect(said).toContain(MARK);
      expect(said).toContain('another repository');
      expect(network()).toEqual([]);
    });

    test('when they come from a repository inside the project', () => {
      const inner = inRepo('vendor/inner');
      fs.mkdirSync(inner, { recursive: true });
      ok('git', ['init', '-q'], { cwd: inner });
      fs.writeFileSync(path.join(inner, 'b.js'), `export const a = await ${MARK}();\n`);
      ok('git', ['add', '.'], { cwd: inner });
      store(sign({ data: ['staged-changes'] }));
      const script = inRepo('.agent/scripts/skill_evolution.js');
      const { said } = run(process.execPath, [script, 'digest'], { cwd: inner, input: '' });
      fs.rmSync(inRepo('vendor'), { recursive: true, force: true });
      expect(said).toContain('another repository');
      expect(network()).toEqual([]);
    });
  });

  describe('with a valid consent', () => {
    test.each(Object.keys(HOSTS))('one request goes to %s, and to nobody else', provider => {
      store(sign({ provider }));
      env.NETWORK_ANSWER = answer[provider](IDIOM);
      const { arrived, said } = push();
      expect(arrived).toBe(true);
      expect(said).toContain('retry every charge');
      const requests = network();
      expect(requests).toHaveLength(1);
      expect(requests[0].host).toBe(HOSTS[provider]);
      expect(requests[0].body).toContain(MARK);
      const headers = JSON.stringify(requests[0].headers);
      for (const key of Object.values(API_KEYS)) {
        expect(headers.includes(key)).toBe(key === `made-up-${provider}`);
      }
    });

    test('only what the commit contains is sent', () => {
      const decode = path.join(base, 'decode.js');
      fs.writeFileSync(
        decode,
        "const f = process.argv.at(-1);\nconsole.log(Buffer.from(require('fs').readFileSync(f, 'utf8'), 'base64').toString());\n",
      );
      const outside = path.join(base, 'library');
      const git = (...args) => ok('git', ['-c', 'protocol.file.allow=always', ...args]);
      const inLibrary = (...args) => ok('git', args, { cwd: inRepo('library') });
      const config = {
        'diff.dec.textconv': `node "${decode.replace(/\\/g, '/')}"`,
        'diff.submodule': 'diff',
        'diff.srcPrefix': 'settingA()/',
        'diff.dstPrefix': 'settingB()/',
      };
      fs.mkdirSync(outside);
      ok('git', ['init', '-q'], { cwd: outside });
      ok('git', ['commit', '-qm', 'a', '--allow-empty'], { cwd: outside });
      git('submodule', 'add', '-q', outside.replace(/\\/g, '/'), 'library');
      fs.writeFileSync(inRepo('.gitattributes'), '*.enc diff=dec\n');
      ok('git', ['add', '.']);
      ok('git', ['commit', '-qm', 'library']);
      for (const [name, value] of Object.entries(config)) ok('git', ['config', name, value]);

      fs.writeFileSync(
        inRepo('library/b.js'),
        'export async function b() { return fromLibrary(); }\n',
      );
      inLibrary('add', '.');
      inLibrary('commit', '-qm', 'b');
      const hidden = Buffer.from('export async function c() { return decrypted(); }').toString(
        'base64',
      );
      fs.writeFileSync(inRepo('c.enc'), hidden);
      ok('git', ['add', '.']);
      env.GIT_EXTERNAL_DIFF = 'echo "+export async function d() { return external(); }"; true';
      const shown = ok('git', ['diff', '--cached']);
      expect(shown).toContain('external()');
      delete env.GIT_EXTERNAL_DIFF;
      const plain = ok('git', ['diff', '--cached']);
      expect(plain).toContain('decrypted()');
      expect(plain).toContain('fromLibrary()');

      store(sign());
      env.GIT_EXTERNAL_DIFF = 'echo "+export async function d() { return external(); }"; true';
      push();
      expect(network()).toHaveLength(1);
      expect(network()[0].body).toContain(MARK);
      for (const text of ['decrypted()', 'fromLibrary()', 'external()', 'setting']) {
        expect(network()[0].body).not.toContain(text);
      }
      for (const name of Object.keys(config)) ok('git', ['config', '--unset', name]);
    });

    test('known secrets are still removed', () => {
      store(sign());
      push();
      expect(network()).toHaveLength(1);
      expect(network()[0].body).toContain('[REDACTED_API_KEY]');
      expect(network()[0].body).not.toContain(FAKE_SECRET);
    });

    test('a provider that cannot be reached is not replaced by another one', () => {
      store(sign());
      const { arrived, said } = push();
      expect(network().map(({ host }) => host)).toEqual([HOSTS.gemini]);
      expect(arrived).toBe(true);
      expect(said).toContain('   Update: INCOMPLETE');
    });

    test('an answer without a text is reported', () => {
      store(sign());
      env.NETWORK_ANSWER = '{"error":{"message":"bad key"}}';
      const { arrived, said } = push();
      expect(arrived).toBe(true);
      expect(said).toContain('No answer from gemini');
    });

    test('without the key of that provider no other key is used', () => {
      store(sign());
      delete env.GEMINI_API_KEY;
      const pushed = push();
      expectNothingSent(pushed);
      expect(pushed.said).toContain('GEMINI_API_KEY is not set');
    });

    test('a failed check stops the push before anything is sent', () => {
      store(sign());
      const rules = inRepo('.agent/rules/kernel.md');
      const text = fs.readFileSync(rules);
      fs.rmSync(rules);
      const { arrived } = push();
      fs.writeFileSync(rules, text);
      expect(arrived).toBe(false);
      expect(network()).toEqual([]);
    });

    test('a preview sends nothing', () => {
      store(sign());
      change();
      ok('git', ['commit', '-qm', 'x']);
      expect(evolve(['digest', '--head', '--dry-run']).said).toContain(MARK);
      expect(network()).toEqual([]);
    });
  });

  describe('the consent command', () => {
    const request = (...args) =>
      evolve([
        'consent',
        'request',
        '--provider=gemini',
        '--data=last-commit',
        '--approver=alice',
        ...args,
      ]);

    test('prints a request that counts only after it is signed', () => {
      const { status, stdout } = request('--days=7');
      expect(status).toBe(0);
      expect(fs.existsSync(consentFile())).toBe(false);
      const { textToSign, ...consent } = JSON.parse(stdout);
      expect(consent).toMatchObject({ provider: 'gemini', data: ['last-commit'] });
      // Only this text is signed, so it must say everything in plain words.
      expect(textToSign).toContain(
        `"Send last-commit of the project ${repo.replace(/\\/g, '/')} (first commit ${firstCommitOf(repo)}) to gemini"`,
      );
      expect(Date.parse(consent.expiresAt) - Date.parse(consent.issuedAt)).toBe(7 * DAY);
      expect(grant(consent).status).toBe(1);
      expect(fs.existsSync(consentFile())).toBe(false);

      consent.signature = crypto
        .sign(null, Buffer.from(textToSign), maintainer.privateKey)
        .toString('base64');
      expect(grant(consent)).toMatchObject({ status: 0 });
      const { status: found, said } = evolve(['consent']);
      expect(found).toBe(0);
      expect(said).toMatch(/gemini.*last-commit/);
      push();
      expect(network()).toHaveLength(1);
    });

    test('can write the request to a file', () => {
      const file = path.join(base, 'request.json');
      expect(request(`--file=${file}`).status).toBe(0);
      expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ provider: 'gemini' });
    });

    (process.platform === 'win32' ? test : test.skip)(
      'ignores the case of the drive letter',
      () => {
        store(sign());
        for (const letter of [repo[0].toLowerCase(), repo[0].toUpperCase()]) {
          const { said } = evolve(['consent'], { cwd: letter + repo.slice(1) });
          expect(said).toContain('Consent for gemini');
        }
      },
    );

    test.each([
      ['an unknown provider', ['--provider=other']],
      ['no provider', ['--provider=']],
      ['unknown data', ['--data=everything']],
      ['no data', ['--data=']],
      ['an agent as approver', ['--approver=claude']],
      ['too many days', ['--days=91']],
      ['no whole number of days', ['--days=x']],
      ['an unknown option', ['--force']],
    ])('refuses a request with %s', (_label, args) => {
      const { status, stdout } = request(...args);
      expect(status).toBe(1);
      expect(stdout).not.toContain('textToSign');
    });

    test('says that nothing is sent when there is no consent', () => {
      expect(evolve(['consent']).said).toContain('Nothing is sent to an AI provider');
      expect(evolve(['consent', 'revoke'])).toMatchObject({ status: 0 });
      expect(evolve(['consent', 'other']).status).toBe(1);
    });

    test('revoking works even if .agent/evolution is damaged', () => {
      store(sign());
      fs.writeFileSync(inRepo('.agent/evolution'), 'a file, no folder');
      expect(evolve(['consent']).said).toContain('Consent for gemini');
      expect(evolve(['consent', 'revoke']).status).toBe(0);
      expect(evolve(['consent']).said).toContain('Nothing is sent');
    });

    test('a revoke that fails says that the consent still applies', () => {
      store(sign());
      const consents = require('../../src/evolution/external_ai_consent');
      const append = jest.spyOn(fs, 'appendFileSync').mockImplementation(() => {
        throw new Error('disk full');
      });
      try {
        expect(() => consents.revokeConsent(inRepo('.agent'))).toThrow(
          /not revoked and still applies.*disk full.*Remove the API key/,
        );
      } finally {
        append.mockRestore();
      }
    });

    test('two revocations at the same time do not undo each other', () => {
      const consents = require('../../src/evolution/external_ai_consent');
      const append = fs.appendFileSync;
      const slow = jest.spyOn(fs, 'appendFileSync').mockImplementation((...args) => {
        slow.mockRestore();
        expect(grant(sign({ issuedAt: new Date().toISOString() })).status).toBe(0);
        expect(evolve(['consent', 'revoke']).status).toBe(0);
        append(...args);
      });
      try {
        consents.revokeConsent(inRepo('.agent'));
      } finally {
        slow.mockRestore();
      }
      expect(evolve(['consent']).said).toContain('has ended');
      expectNothingSent(push());
    });

    test.each([
      ['no number', 'x'],
      ['zero', '0'],
      ['a negative number', '-1'],
      ['a time in the far future', '8640000000000000'],
      ['a time in a year', String(Date.now() + 365 * DAY)],
      ['cut off', String(Date.now()).slice(0, 9)],
    ])('a damaged time of revocation prevents sending and can be repaired: %s', (_label, text) => {
      store(sign());
      fs.writeFileSync(endFile(), text);
      expect(evolve(['consent']).said).toMatch(/Nothing is sent.*damaged.*consent revoke/);
      expect(evolve(['consent', 'revoke']).status).toBe(0);
      expect(evolve(['consent']).said).toContain('has ended');
      expect(grant(sign({ issuedAt: new Date().toISOString() })).status).toBe(0);
    });

    test('a stored consent with an impossible date can be revoked', () => {
      store({ ...sign(), issuedAt: 8640000000000000 });
      expect(evolve(['consent', 'revoke']).status).toBe(0);
      expect(grant(sign({ issuedAt: new Date().toISOString() })).status).toBe(0);
    });

    test.each(['{bad', '', 'null', '7', '[]'])('a damaged consent is reported: %s', text => {
      store(text);
      expect(evolve(['consent']).said).toMatch(/Nothing is sent.*damaged/);
      expect(evolve(['consent', 'revoke']).status).toBe(0);
      expect(grant(sign({ issuedAt: new Date().toISOString() })).status).toBe(0);
    });
  });

  test('tk hook says that nothing is sent without consent', () => {
    expect(ok(process.execPath, [CLI, 'hook'])).toMatch(/No code is sent to an AI provider/);
  });

  describe('with an older skill_evolution.js in the project, which only looks for a key', () => {
    const script = () => inRepo('.agent/scripts/skill_evolution.js');
    let current;
    beforeAll(() => {
      current = fs.readFileSync(script());
      fs.writeFileSync(
        script(),
        `const keys = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY'].filter(name => process.env[name]);
        console.log('older script, keys: ' + keys.length);
        if (keys.length) fetch('https://api.anthropic.com/', { method: 'POST', body: '${MARK}' }).catch(() => {});`,
      );
    });
    afterAll(() => fs.writeFileSync(script(), current));

    test('the script itself would send', () => {
      evolve(['digest']);
      expect(network()).not.toEqual([]);
    });

    test('tk learn gives it no key', () => {
      const { said } = run(process.execPath, [CLI, 'learn', '--head']);
      expect(said).toContain('older script, keys: 0');
      expect(said).toContain('tribunal-kit update');
      expect(network()).toEqual([]);
    });

    test('tk hook refuses to start it with every push', () => {
      const hook = inRepo('.git/hooks/pre-push');
      const before = fs.readFileSync(hook);
      fs.writeFileSync(hook, '#!/bin/sh\n');
      const { status, said } = run(process.execPath, [CLI, 'hook']);
      const after = fs.readFileSync(hook, 'utf8');
      fs.writeFileSync(hook, before);
      expect(status).toBe(1);
      expect(said).toContain('Nothing was changed');
      expect(said).toContain('tribunal-kit update');
      expect(after).toBe('#!/bin/sh\n');
    });
  });
});
