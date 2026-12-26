'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const WRAPPER = path.resolve(__dirname, '../../bin/wrapper.js');
const IS_WINDOWS = process.platform === 'win32';

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function snapshot(dir) {
  const files = {};
  (function walk(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      const rel = path.relative(dir, full).replace(/\\/g, '/');
      if (entry.isSymbolicLink()) files[rel] = 'LINK';
      else if (entry.isDirectory()) walk(full);
      else files[rel] = fs.readFileSync(full, 'utf8');
    }
  })(dir);
  return files;
}

describe('update containment', () => {
  let base;
  let project;
  let agent;

  const cli = (...args) =>
    spawnSync(process.execPath, [WRAPPER, ...args, '--minimal', '--skip-update-check'], {
      cwd: project,
      encoding: 'utf8',
      env: { ...process.env, TK_SKIP_UPDATE_CHECK: '1', TRIBUNAL_FORCE_JS: '1' },
    });
  const setManifest = manifest =>
    write(
      path.join(agent, '.manifest.json'),
      typeof manifest === 'string' ? manifest : JSON.stringify(manifest),
    );

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-update-containment-'));
    project = path.join(base, 'code', 'project');
    agent = path.join(project, '.agent');
    write(path.join(base, 'outside.txt'), 'outside');
    write(path.join(base, 'code', 'neighbour.txt'), 'neighbour');
    write(path.join(project, 'README.md'), 'user readme');
    write(path.join(agent, 'agents', 'mine.md'), 'custom agent');
  });

  afterEach(async () => {
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const hostileKeys = [
    '../README.md',
    '../../neighbour.txt',
    '../../../outside.txt',
    'agents/../../README.md',
    'agents',
    '.',
    '',
    '/etc/hosts',
    'C:/Windows/win.ini',
    'C:outside.txt',
    '//server/share/file',
    'agents/nul',
    'agents/a\0b',
    ...(IS_WINDOWS ? ['..\\README.md', 'agents\\..\\..\\README.md'] : []),
  ];

  test.each(hostileKeys)('refuses manifest path %j without changing anything', key => {
    setManifest({ 'agents/mine.md': 'x', [key]: 'x' });
    const before = snapshot(base);
    const result = cli('init', '--force');
    expect(result.status).toBe(1);
    expect(result.stdout + result.stderr).toMatch(/Update refused/);
    expect(snapshot(base)).toEqual(before);
  });

  test('update applies the same check', () => {
    setManifest({ '../../neighbour.txt': 'x' });
    const before = snapshot(base);
    expect(cli('update').status).toBe(1);
    expect(snapshot(base)).toEqual(before);
  });

  test.each(['5', '"abc"', 'null', '[]', '{"agents/mine.md":{}}', '{broken'])(
    'malformed manifest %s removes nothing and the update completes',
    content => {
      setManifest(content);
      const result = cli('init', '--force', '--quiet');
      expect(result.status).toBe(0);
      expect(fs.readFileSync(path.join(agent, 'agents', 'mine.md'), 'utf8')).toBe('custom agent');
      expect(fs.readFileSync(path.join(base, 'outside.txt'), 'utf8')).toBe('outside');
      const healed = JSON.parse(fs.readFileSync(path.join(agent, '.manifest.json'), 'utf8'));
      expect(Object.keys(healed).length).toBeGreaterThan(50);
    },
  );

  test.each(['agents', '.backups'])('refuses a linked %s folder that leaves .agent/', name => {
    const elsewhere = path.join(base, 'elsewhere');
    write(path.join(elsewhere, 'old.md'), 'outside content');
    fs.rmSync(path.join(agent, name), { recursive: true, force: true });
    fs.symlinkSync(elsewhere, path.join(agent, name), IS_WINDOWS ? 'junction' : 'dir');
    setManifest({ [name === 'agents' ? 'agents/old.md' : 'rules/old.md']: 'x' });
    const before = snapshot(base);
    expect(cli('init', '--force').status).toBe(1);
    expect(snapshot(base)).toEqual(before);
  });

  test('refuses to write new files through a linked folder, whatever the manifest lists', () => {
    const elsewhere = path.join(base, 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.rmSync(path.join(agent, 'agents'), { recursive: true });
    fs.symlinkSync(elsewhere, path.join(agent, 'agents'), IS_WINDOWS ? 'junction' : 'dir');
    setManifest({});
    const before = snapshot(base);
    expect(cli('init', '--force').status).toBe(1);
    expect(fs.readdirSync(elsewhere)).toEqual([]);
    expect(snapshot(base)).toEqual(before);
  });

  test.each(['case-law/cases', 'skill-evolution'])('refuses a linked history/%s folder', name => {
    const elsewhere = path.join(base, 'elsewhere');
    fs.mkdirSync(elsewhere);
    const link = path.join(agent, 'history', name);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(elsewhere, link, IS_WINDOWS ? 'junction' : 'dir');
    expect(cli('init', '--force').status).toBe(1);
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });

  test('refuses a linked history folder that leaves .agent/', () => {
    const elsewhere = path.join(base, 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, path.join(agent, 'history'), IS_WINDOWS ? 'junction' : 'dir');
    expect(cli('init', '--force').status).toBe(1);
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });

  test('refuses a linked manifest that would overwrite an outside file', () => {
    const outside = path.join(base, 'outside.txt');
    fs.rmSync(path.join(agent, '.manifest.json'), { force: true });
    try {
      fs.symlinkSync(outside, path.join(agent, '.manifest.json'), 'file');
    } catch (error) {
      if (error.code !== 'EPERM') throw error;
      // Windows without symlink rights: a junction exercises the same check.
      const folder = path.join(base, 'elsewhere');
      fs.mkdirSync(folder);
      fs.symlinkSync(folder, path.join(agent, '.manifest.json'), 'junction');
    }
    const result = cli('init', '--force');
    expect(result.status).toBe(1);
    expect(result.stdout + result.stderr).toContain('.manifest.json');
    expect(fs.readFileSync(outside, 'utf8')).toBe('outside');
    expect(fs.existsSync(path.join(agent, 'rules'))).toBe(false);
  });

  test('a genuine update still backs up and removes files dropped by the new version', () => {
    write(path.join(agent, 'agents', 'retired.md'), 'old kit file');
    setManifest({ 'agents/retired.md': 'x' });
    expect(cli('init', '--force', '--quiet').status).toBe(0);
    expect(fs.existsSync(path.join(agent, 'agents', 'retired.md'))).toBe(false);
    expect(fs.existsSync(path.join(agent, 'agents', 'mine.md'))).toBe(true);
    const [backup] = fs.readdirSync(path.join(agent, '.backups'));
    expect(
      fs.readFileSync(path.join(agent, '.backups', backup, 'agents', 'retired.md'), 'utf8'),
    ).toBe('old kit file');
  });
});
