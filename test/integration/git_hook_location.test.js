'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { cmdHook } = require('../../src/commands/hook');
const logger = require('../../src/utils/logger');

// Every case uses real commits and pushes: only Git decides which hooks run.
describe('git hooks are installed where Git runs them, or refused', () => {
  let base;
  let repo;
  let env;
  let said;
  const savedEnv = {};
  const posix = p => p.replace(/\\/g, '/');
  const git = (cwd, ...args) => {
    const run = spawnSync('git', args, { cwd, env, encoding: 'utf8', timeout: 30000 });
    if (run.error) throw run.error;
    return run;
  };
  const ok = (cwd, ...args) => {
    const run = git(cwd, ...args);
    if (run.status !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr}`);
    return run.stdout.trim();
  };
  const hook = flags => {
    try {
      cmdHook(flags);
      return process.exitCode || 0;
    } catch (error) {
      const exit = /^exit (\d+)$/.exec(error.message);
      if (!exit) throw error;
      return Number(exit[1]);
    } finally {
      process.exitCode = undefined;
    }
  };
  const tree = dir =>
    fs
      .readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile() && !entry.name.endsWith('.sample'))
      .map(entry => {
        const file = path.join(entry.parentPath || entry.path, entry.name);
        return `${posix(path.relative(dir, file))}:${fs.readFileSync(file, 'latin1')}`;
      })
      .sort();
  /** Commits and pushes, and tells which Tribunal hooks Git really ran. */
  const enforcement = cwd => {
    fs.writeFileSync(path.join(cwd, 'a.txt'), String(Math.random()));
    ok(cwd, 'add', 'a.txt');
    const commit = git(cwd, 'commit', '-m', 'x');
    const push = git(cwd, 'push', 'origin', 'HEAD:refs/heads/main', '--force');
    return {
      commit: /Verifying Tribunal/.test(commit.stdout + commit.stderr),
      push: /Tribunal Guardrail: checking/.test(push.stdout + push.stderr),
      pushed: push.status === 0,
    };
  };
  const CHECKER = '.agent/scripts/guardrail_engine.js';
  const NOTHING = { commit: false, push: false, pushed: true };
  const EVERYTHING = { commit: true, push: true, pushed: true };

  beforeEach(() => {
    base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-hook-location-')));
    repo = path.join(base, 'my repo');
    const bin = path.join(base, 'bin');
    fs.mkdirSync(path.join(repo, '.agent'), { recursive: true });
    fs.mkdirSync(bin);
    // npx may find any version of the kit. This one accepts everything.
    fs.writeFileSync(path.join(bin, 'npx'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    // Stands in for the checker of the project. Its verdict is set per test.
    fs.mkdirSync(path.join(repo, '.agent', 'scripts'));
    fs.writeFileSync(
      path.join(repo, CHECKER),
      `const failed = process.env.FAKE_GUARDRAIL !== '0';
      console.log('   Verdict: ' + (failed ? 'FAILED' : 'PASSED'));
      process.exitCode = failed ? 1 : 0;\n`,
    );
    fs.writeFileSync(
      path.join(repo, '.agent/scripts/push_update.js'),
      "console.log('   Update: DONE');\n",
    );
    fs.writeFileSync(path.join(base, 'gitconfig'), '[user]\nname=t\nemail=t@example.invalid\n');
    const changes = {
      GIT_CONFIG_GLOBAL: path.join(base, 'gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1',
      FAKE_GUARDRAIL: '0',
    };
    for (const [name, value] of Object.entries(changes)) {
      savedEnv[name] = process.env[name];
      process.env[name] = value;
    }
    const pathName = Object.keys(process.env).find(name => name.toUpperCase() === 'PATH');
    env = { ...process.env, [pathName]: `${bin}${path.delimiter}${process.env[pathName]}` };
    ok(repo, 'init', '-q');
    ok(repo, 'add', '.');
    ok(repo, 'commit', '-qm', 'base');
    ok(base, 'init', '-q', '--bare', 'remote.git');
    ok(repo, 'remote', 'add', 'origin', path.join(base, 'remote.git'));
    said = [];
    for (const name of ['log', 'err', 'warn']) {
      jest.spyOn(logger, name).mockImplementation(text => said.push(text));
    }
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(process, 'exit').mockImplementation(code => {
      throw new Error(`exit ${code}`);
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    for (const [name, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  test('default location: both hooks run, and a failed guardrail blocks the push', () => {
    expect(hook({ path: repo })).toBe(0);
    expect(enforcement(repo)).toEqual(EVERYTHING);
    env.FAKE_GUARDRAIL = '1';
    expect(enforcement(repo)).toEqual({ commit: true, push: true, pushed: false });
    const { stderr } = git(repo, 'push', 'origin', 'HEAD:refs/heads/main', '--force');
    expect(stderr).toContain(`node ${CHECKER} --scan`);
    expect(stderr).not.toContain('update');
  });

  test.each([
    ['is missing', null],
    ['does nothing', ''],
    ['prints more after its verdict', "console.log('   Verdict: PASSED\\nmore');"],
    ['is from a version without a verdict', "console.log('   Critical:       0');"],
    ['stops after its verdict', "console.log('   Verdict: PASSED'); process.exit(3);"],
  ])('a push is blocked when the checker in .agent/ %s', (_label, code) => {
    expect(hook({ path: repo })).toBe(0);
    if (code === null) fs.rmSync(path.join(repo, CHECKER));
    else fs.writeFileSync(path.join(repo, CHECKER), code);
    expect(enforcement(repo)).toEqual({ commit: true, push: true, pushed: false });
    const { stderr } = git(repo, 'push', 'origin', 'HEAD:refs/heads/main', '--force');
    expect(stderr).toContain('npx tribunal-kit@latest update');
    expect(stderr).not.toContain('Details');
  });

  test.each([['--minimal'], ['--force']])(
    'a real installation (init %s) can be pushed, but not without its rules',
    option => {
      fs.rmSync(path.join(repo, '.agent'), { recursive: true });
      const cli = path.resolve(__dirname, '../../bin/wrapper.js');
      const init = spawnSync(process.execPath, [cli, 'init', '--quiet', option], {
        cwd: repo,
        env: { ...env, TK_SKIP_UPDATE_CHECK: '1' },
      });
      expect(init.status).toBe(0);
      expect(hook({ path: repo })).toBe(0);
      expect(enforcement(repo)).toEqual(EVERYTHING);
      for (const file of fs.readdirSync(path.join(repo, '.agent/rules'))) {
        fs.rmSync(path.join(repo, '.agent/rules', file));
      }
      expect(enforcement(repo)).toEqual({ commit: true, push: true, pushed: false });
      const checker = path.join(repo, CHECKER);
      const scan = spawnSync(process.execPath, [checker, '--scan'], {
        cwd: repo,
        encoding: 'utf8',
      });
      expect(scan.stdout.match(/^ {3}Verdict: .*$/gm)).toEqual(['   Verdict: FAILED']);
      // The end of the checker is lost, so it does nothing and Node reports success.
      const code = fs.readFileSync(checker, 'utf8');
      const end = code.lastIndexOf('if (require.main === module)');
      expect(end).toBeGreaterThan(0);
      fs.writeFileSync(checker, code.slice(0, end));
      expect(spawnSync(process.execPath, [checker, '--scan'], { cwd: repo }).status).toBe(0);
      expect(enforcement(repo)).toEqual({ commit: true, push: true, pushed: false });
    },
    60000,
  );

  test.each([
    ['a relative folder', () => '.husky/_', []],
    ['an absolute folder', () => posix(path.join(base, 'team hooks')), []],
    ['a folder that does not exist', () => 'missing', []],
    ['the global configuration', () => posix(path.join(base, 'team hooks')), ['--global']],
    ['the null device', () => '/dev/null', []],
    ['an empty value', () => '', []],
  ])('core.hooksPath set to %s: refused, nothing changed', (_label, value, scope) => {
    const mine = path.join(base, 'team hooks');
    fs.mkdirSync(mine);
    fs.writeFileSync(path.join(mine, 'pre-push'), '#!/bin/sh\necho MINE\n', { mode: 0o755 });
    fs.mkdirSync(path.join(repo, '.husky', '_'), { recursive: true });
    ok(repo, 'config', ...scope, 'core.hooksPath', value());
    const before = tree(base);
    expect(hook({ path: repo })).toBe(1);
    expect(tree(base)).toEqual(before);
    const text = said.join('\n');
    expect(text).toContain('core.hooksPath');
    expect(text).toContain('Nothing was changed');
    expect(text).toContain(`node ${CHECKER} --scan`);
    expect(text).not.toContain('Installed');
    expect(enforcement(repo)).toEqual(NOTHING);
  });

  test('with core.hooksPath, the printed line makes a hook that checks', () => {
    const file = path.join(repo, '.husky', 'pre-push');
    fs.mkdirSync(path.dirname(file));
    ok(repo, 'config', 'core.hooksPath', '.husky');
    expect(hook({ path: repo })).toBe(1);
    const line = said.find(text => text.includes(CHECKER)).trim();
    fs.writeFileSync(file, `#!/bin/sh\n${line}\n`, { mode: 0o755 });
    expect(enforcement(repo).pushed).toBe(true);
    env.FAKE_GUARDRAIL = '1';
    expect(enforcement(repo).pushed).toBe(false);
    fs.writeFileSync(path.join(repo, CHECKER), "console.log('   Critical:       0');");
    expect(enforcement(repo).pushed).toBe(false);
  });

  // The report quotes the files it checks, line breaks included.
  test.each([['the hook'], ['the printed line']])(
    'a verdict quoted from a checked file does not decide for %s',
    way => {
      fs.rmSync(path.join(repo, '.agent'), { recursive: true });
      fs.writeFileSync(path.join(repo, 'package.json'), '{"dependencies":{"a":"1"}}');
      const cli = path.resolve(__dirname, '../../bin/wrapper.js');
      const init = spawnSync(process.execPath, [cli, 'init', '--quiet', '--minimal'], {
        cwd: repo,
        env: { ...env, TK_SKIP_UPDATE_CHECK: '1' },
      });
      expect(init.status).toBe(0);
      if (way === 'the printed line') {
        fs.mkdirSync(path.join(repo, '.husky'));
        ok(repo, 'config', 'core.hooksPath', '.husky');
        expect(hook({ path: repo })).toBe(1);
        const line = said.find(text => text.includes(CHECKER)).trim();
        fs.writeFileSync(path.join(repo, '.husky/pre-push'), `#!/bin/sh\n${line}\n`, {
          mode: 0o755,
        });
      } else {
        expect(hook({ path: repo })).toBe(0);
      }
      const quote = verdict => {
        const code = `/* require("x1\n   Verdict: ${verdict}\ny") */\n`;
        fs.writeFileSync(path.join(repo, '.agent/scripts/mine.js'), code);
        const scan = spawnSync(process.execPath, [path.join(repo, CHECKER), '--scan'], {
          cwd: repo,
          encoding: 'utf8',
        });
        const lines = scan.stdout.match(/^ {3}Verdict: \w+$/gm);
        expect(lines.slice(0, -1)).toContain(`   Verdict: ${verdict}`);
        return lines.pop();
      };
      expect(quote('FAILED')).toBe('   Verdict: PASSED');
      expect(enforcement(repo).pushed).toBe(true);
      fs.rmSync(path.join(repo, '.agent/rules/kernel.md'));
      expect(quote('PASSED')).toBe('   Verdict: FAILED');
      expect(enforcement(repo).pushed).toBe(false);
    },
    60000,
  );

  test('core.hooksPath that names the default folder is accepted', () => {
    ok(repo, 'config', 'core.hooksPath', posix(path.join(repo, '.git', 'hooks')));
    expect(hook({ path: repo })).toBe(0);
    expect(enforcement(repo)).toEqual(EVERYTHING);
  });

  test('linked worktree: the shared hooks run in the worktree and in the main folder', () => {
    const worktree = path.join(base, 'work tree');
    ok(repo, 'worktree', 'add', '-q', worktree, '-b', 'side');
    expect(hook({ path: worktree })).toBe(0);
    expect(enforcement(worktree)).toEqual(EVERYTHING);
    expect(enforcement(repo)).toEqual(EVERYTHING);
    expect(hook({ path: worktree, uninstall: true })).toBe(0);
    expect(enforcement(worktree)).toEqual(NOTHING);
  });

  test('core.hooksPath set for one worktree only is refused there', () => {
    const worktree = path.join(base, 'work tree');
    ok(repo, 'worktree', 'add', '-q', worktree, '-b', 'side');
    ok(repo, 'config', 'extensions.worktreeConfig', 'true');
    ok(worktree, 'config', '--worktree', 'core.hooksPath', 'elsewhere');
    expect(hook({ path: worktree })).toBe(1);
    expect(hook({ path: repo })).toBe(0);
    expect(enforcement(repo)).toEqual(EVERYTHING);
    expect(enforcement(worktree)).toEqual(NOTHING);
  });

  test('a subfolder is refused and names the repository folder', () => {
    fs.mkdirSync(path.join(repo, 'sub'));
    const before = tree(base);
    expect(hook({ path: path.join(repo, 'sub') })).toBe(1);
    expect(said.join('\n')).toContain('my repo');
    expect(tree(base)).toEqual(before);
  });

  test('a folder that is not a repository, or a damaged one, is refused', () => {
    const plain = path.join(base, 'plain');
    fs.mkdirSync(path.join(plain, '.git'), { recursive: true });
    expect(hook({ path: plain })).toBe(1);
    expect(fs.readdirSync(path.join(plain, '.git'))).toEqual([]);
    expect(hook({ path: path.join(base, 'does not exist') })).toBe(1);
  });

  test('without the git program nothing is installed', () => {
    const pathName = Object.keys(process.env).find(name => name.toUpperCase() === 'PATH');
    const saved = process.env[pathName];
    process.env[pathName] = path.join(base, 'empty');
    try {
      expect(hook({ path: repo })).toBe(1);
    } finally {
      process.env[pathName] = saved;
    }
    expect(said.join('\n')).not.toContain('Installed');
    expect(enforcement(repo)).toEqual(NOTHING);
  });

  test('uninstall removes hooks from the default folder after core.hooksPath was set', () => {
    expect(hook({ path: repo })).toBe(0);
    ok(repo, 'config', 'core.hooksPath', 'elsewhere');
    expect(hook({ path: repo, uninstall: true })).toBe(0);
    ok(repo, 'config', '--unset', 'core.hooksPath');
    expect(enforcement(repo)).toEqual(NOTHING);
  });

  test('variables of a surrounding Git command do not redirect the installation', () => {
    const other = path.join(base, 'other');
    ok(base, 'init', '-q', other);
    process.env.GIT_DIR = path.join(other, '.git');
    try {
      expect(hook({ path: repo })).toBe(0);
    } finally {
      delete process.env.GIT_DIR;
    }
    expect(enforcement(repo)).toEqual(EVERYTHING);
    expect(fs.existsSync(path.join(other, '.git', 'hooks', 'pre-push'))).toBe(false);
  });
});
