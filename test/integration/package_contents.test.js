'use strict';

/** U30: local files must not be published just because they sit next to packaged ones. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '../..');
const { listPackagedFiles } = require('../../scripts/verify-package-contents');
const pkg = require('../../package.json');

describe('package contents', () => {
  let base;
  let repo;
  const git = (...args) =>
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
      cwd: repo,
      encoding: 'utf8',
    });
  const put = (file, content = 'x\n') => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), content);
  };
  const verify = () =>
    spawnSync(process.execPath, ['scripts/verify-package-contents.js'], {
      cwd: repo,
      encoding: 'utf8',
    });

  beforeEach(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-pack-')));
    repo = path.join(base, 'kit');
    // The real rules applied to a small package.
    put('package.json', JSON.stringify({ name: 'x', version: '1.0.0', files: pkg.files }));
    for (const file of ['.npmignore', '.gitignore', 'scripts/verify-package-contents.js']) {
      put(file, fs.readFileSync(path.join(REPO, file)));
    }
    for (const file of ['README.md', 'CLAUDE.md', 'src/a.js', 'src/index.d.ts', 'bin/w.js'])
      put(file);
    put('.agent/scripts/s.js');
    put('.agent/skills/one/SKILL.md');
    git('init', '-q');
    git('add', '-A');
    git('commit', '-qm', 'x');
  });
  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

  test('local files next to packaged ones are left out', () => {
    const local = [
      '.claude/CLAUDE.md',
      '.claude/settings.local.json',
      '.env',
      'src/.env',
      'src/.env.local',
      'src/notes.md',
      'src/service.pem',
      'src/a.js.bak',
      'src/a.js.orig',
      'src/a.js~',
      'src/debug.log',
      'src/dump.sqlite',
      'bin/tribunal-core.exe',
      'bin/credentials',
      'hooks/evidence.txt',
      '.agent/scripts/out/results.js',
      '.agent/scripts/run.log',
      '.agent/history/memory/.memory.idx',
      '.agent/runtime/kit-runtime.json',
      '.agent/agents/draft.tmp',
      'remediation/evidence.json',
      '.npmrc',
      'id_rsa',
    ];
    for (const file of local) put(file);
    const packaged = listPackagedFiles(repo);
    expect(packaged.filter(f => local.includes(f))).toEqual([]);
    expect(packaged).toEqual(
      expect.arrayContaining([
        'src/a.js',
        'src/index.d.ts',
        'bin/w.js',
        '.agent/scripts/s.js',
        '.agent/skills/one/SKILL.md',
      ]),
    );
  }, 60000);

  test('a local file that looks like a packaged one stops packaging', () => {
    expect(verify().status).toBe(0);
    put('src/local-config.json', '{}');
    const refused = verify();
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('src/local-config.json');
    fs.appendFileSync(path.join(repo, '.gitignore'), '\nsrc/local-config.json\n');
    git('commit', '-qam', 'ignore');
    expect(verify().status).toBe(1);
    fs.rmSync(path.join(repo, 'src/local-config.json'));
    expect(verify().status).toBe(0);
  }, 60000);

  test('uncommitted edits to a packaged file stop packaging', () => {
    fs.appendFileSync(path.join(repo, 'CLAUDE.md'), 'private note\n');
    let refused = verify();
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('CLAUDE.md');
    git('add', '-A');
    expect(verify().status).toBe(1);
    git('commit', '-qm', 'reviewed');
    expect(verify().status).toBe(0);

    put('src/staged.json', '{}');
    git('add', '-A');
    refused = verify();
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('src/staged.json');
  }, 60000);

  test.each(['--skip-worktree', '--assume-unchanged'])('edits hidden with %s are found', flag => {
    git('update-index', flag, 'CLAUDE.md');
    fs.appendFileSync(path.join(repo, 'CLAUDE.md'), 'private note\n');
    const refused = verify();
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('CLAUDE.md');
  }, 60000);

  test('edits to files that are not packaged do not matter', () => {
    put('test/a.js');
    git('add', '-A');
    git('commit', '-qm', 'test');
    fs.appendFileSync(path.join(repo, 'test/a.js'), 'y\n');
    expect(verify().status).toBe(0);
  }, 60000);

  test('a package in a subfolder of a repository is checked too', () => {
    fs.rmSync(path.join(repo, '.git'), { recursive: true, force: true });
    const inBase = (...args) =>
      spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
        cwd: base,
      });
    inBase('init', '-q');
    inBase('add', '-A');
    inBase('commit', '-qm', 'x');
    expect(verify()).toMatchObject({ status: 0, stdout: expect.stringMatching(/Every packaged/) });
    fs.appendFileSync(path.join(repo, 'src/a.js'), 'y\n');
    expect(verify().status).toBe(1);
    put('src/b.js');
    expect(verify().stderr).toContain('src/b.js');
  }, 60000);

  test('without Git the check says that it did not run', () => {
    fs.rmSync(path.join(repo, '.git'), { recursive: true, force: true });
    const run = verify();
    expect(run.status).toBe(0);
    expect(run.stderr).toMatch(/NOT checked/);
    expect(run.stdout).not.toMatch(/Every packaged file/);
  });

  test('npm runs the check before packaging', () => {
    expect(pkg.scripts.prepack).toMatch(/&& node scripts\/verify-package-contents\.js$/);
  });

  test('nothing ignored by Git is packaged from this repository', () => {
    const files = listPackagedFiles(REPO);
    expect(files.length).toBeGreaterThan(1000);
    const ignored = spawnSync('git', ['check-ignore', '--no-index', '--stdin'], {
      cwd: REPO,
      input: files.join('\n'),
      encoding: 'utf8',
    });
    expect(ignored.stdout.split('\n').filter(Boolean)).toEqual([]);
  }, 60000);
});
