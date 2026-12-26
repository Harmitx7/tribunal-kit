'use strict';

/** U14 / TK-020: what an installation contains is recorded, and updates keep it. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const CLI = path.resolve(__dirname, '../../bin/wrapper.js');
const env = { ...process.env, NO_COLOR: '1', TK_SKIP_UPDATE_CHECK: '1' };

describe('installation profile', () => {
  let project;
  const tk = (...args) => {
    const run = spawnSync(process.execPath, [CLI, ...args], {
      cwd: project,
      env,
      encoding: 'utf8',
    });
    return run.status;
  };
  const p = rel => path.join(project, '.agent', rel);
  const json = rel => JSON.parse(fs.readFileSync(p(rel), 'utf8'));
  const agents = () => fs.readdirSync(p('agents')).length;
  const FULL = fs.readdirSync(path.resolve(__dirname, '../../.agent/agents')).length;
  const backups = rel =>
    fs.existsSync(p('.backups'))
      ? fs
          .readdirSync(p('.backups'))
          .map(d => p(`.backups/${d}/${rel}`))
          .filter(f => fs.existsSync(f))
          .map(f => fs.readFileSync(f, 'utf8'))
      : [];

  const expectIncomplete = () => {
    const report = spawnSync(process.execPath, [CLI, 'guardrail', '--json'], {
      cwd: project,
      env,
      encoding: 'utf8',
    });
    expect(report.status).toBe(1);
    expect(report.stdout).toContain('installation-incomplete');
  };

  beforeEach(() => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-profile-'));
  });
  afterEach(() => fs.rmSync(project, { recursive: true, force: true, maxRetries: 5 }));

  test('update keeps a minimal installation minimal, and init --force makes it complete', () => {
    expect(tk('init', '--quiet', '--minimal')).toBe(0);
    const core = agents();
    expect(core).toBeLessThan(FULL);
    expect(json('runtime/payload.json').profile).toBe('minimal');
    fs.rmSync(p('rules/kernel.md'));
    expect(tk('guardrail', '--quiet')).toBe(1);
    expect(tk('update', '--quiet')).toBe(0);
    expect(agents()).toBe(core);
    expect(json('runtime/payload.json').profile).toBe('minimal');
    expect(tk('guardrail', '--quiet')).toBe(0);
    expect(tk('init', '--force', '--quiet')).toBe(0);
    expect(agents()).toBe(FULL);
    expect(json('runtime/payload.json').profile).toBe('standard');
    expect(tk('guardrail', '--quiet')).toBe(0);
    expect(tk('update', '--quiet', '--minimal')).toBe(0);
    expect(agents()).toBe(core);
    expect(tk('guardrail', '--quiet')).toBe(0);
  }, 120000);

  test.each([
    ['minimal', ['--minimal']],
    ['standard', []],
  ])(
    'update recognises a %s installation from before the profile was recorded',
    (name, args) => {
      expect(tk('init', '--quiet', ...args)).toBe(0);
      const before = agents();
      const manifest = json('.manifest.json');
      delete manifest['runtime/payload.json'];
      fs.writeFileSync(p('.manifest.json'), JSON.stringify(manifest));
      fs.rmSync(p('runtime/payload.json'));
      expect(tk('update', '--quiet')).toBe(0);
      expect(agents()).toBe(before);
      expect(json('runtime/payload.json').profile).toBe(name);
    },
    120000,
  );

  test.each([
    ['damaged', () => fs.writeFileSync(p('runtime/payload.json'), '{')],
    ['deleted', () => fs.rmSync(p('runtime/payload.json'))],
    [
      'deleted together with the manifest',
      () => ['runtime/payload.json', '.manifest.json'].forEach(f => fs.rmSync(p(f))),
    ],
  ])(
    'update keeps a minimal installation whose profile record is %s',
    (_label, damage) => {
      expect(tk('init', '--quiet', '--minimal')).toBe(0);
      const core = agents();
      fs.writeFileSync(p('agents/our-own.md'), '# Ours\n');
      damage();
      expect(tk('guardrail', '--quiet')).toBe(1);
      expect(tk('update', '--quiet')).toBe(0);
      expect(agents()).toBe(core + 1);
      expect(json('runtime/payload.json').profile).toBe('minimal');
      expect(tk('guardrail', '--quiet')).toBe(0);
    },
    120000,
  );

  test('update keeps a standard installation whose profile record is damaged', () => {
    expect(tk('init', '--quiet')).toBe(0);
    fs.writeFileSync(p('runtime/payload.json'), '{');
    expect(tk('update', '--quiet')).toBe(0);
    expect(agents()).toBe(FULL);
    expect(json('runtime/payload.json').profile).toBe('standard');
  }, 60000);

  test.each([['init'], ['update']])(
    '%s fails when the manifest cannot be written',
    command => {
      if (command === 'update') expect(tk('init', '--quiet')).toBe(0);
      const preload = path.join(project, 'refuse.js');
      fs.writeFileSync(
        preload,
        `const fs = require('fs'); const real = fs.writeFileSync;
        fs.writeFileSync = (f, ...a) => {
          if (String(f).endsWith('.manifest.json')) throw new Error('EPERM: refused');
          return real(f, ...a);
        };`,
      );
      const run = spawnSync(process.execPath, ['-r', preload, CLI, command], {
        cwd: project,
        env,
        encoding: 'utf8',
      });
      expect(run.status).toBe(1);
      expect(run.stdout + run.stderr).toContain('EPERM: refused');
      expect(run.stdout + run.stderr).not.toMatch(/success/i);
      expect(tk('guardrail', '--quiet')).toBe(1);
      expectIncomplete();
    },
    60000,
  );

  test("update backs up a user's file at a path that is new in this version", () => {
    expect(tk('init', '--quiet')).toBe(0);
    const manifest = json('.manifest.json');
    delete manifest['package.json'];
    fs.writeFileSync(p('.manifest.json'), JSON.stringify(manifest));
    fs.writeFileSync(p('package.json'), '{"name":"MINE"}');
    expect(tk('update', '--quiet')).toBe(0);
    expect(fs.readFileSync(p('package.json'), 'utf8')).toContain('commonjs');
    expect(backups('package.json')).toEqual(['{"name":"MINE"}']);
  }, 60000);

  test('an update that stops while removing old files fails the guardrail until it is repeated', () => {
    expect(tk('init', '--quiet')).toBe(0);
    const old = 'skills/from-an-old-version/SKILL.md';
    fs.mkdirSync(path.dirname(p(old)));
    fs.writeFileSync(p(old), '# Old');
    const hash = require('crypto').createHash('sha256').update('# Old').digest('hex');
    fs.writeFileSync(
      p('.manifest.json'),
      JSON.stringify({ ...json('.manifest.json'), [old]: hash }),
    );
    expect(tk('guardrail', '--quiet')).toBe(0);
    const preload = path.join(project, 'stop.js');
    fs.writeFileSync(
      preload,
      `const fs = require('fs'); const real = fs.rmSync;
      fs.rmSync = (f, ...a) => {
        if (/from-an-old-version/.test(String(f))) process.exit(9);
        return real(f, ...a);
      };`,
    );
    const stopped = spawnSync(process.execPath, ['-r', preload, CLI, 'update'], {
      cwd: project,
      env,
    });
    expect(stopped.status).toBe(9);
    expectIncomplete();
    expect(tk('update', '--quiet')).toBe(0);
    expect(fs.existsSync(p(old))).toBe(false);
    expect(tk('guardrail', '--quiet')).toBe(0);
  }, 60000);

  test('an installation or update that stops halfway fails the guardrail until it is repeated', () => {
    const stop = `
      const fs = require('fs');
      const { copyFile, writeFile } = fs.promises;
      let left = 200;
      const limited = real => async (...a) => { if (left-- <= 0) process.exit(9); return real(...a); };
      fs.promises.copyFile = limited(copyFile);
      fs.promises.writeFile = limited(writeFile);`;
    const preload = path.join(project, 'stop.js');
    fs.writeFileSync(preload, stop);
    const interrupted = (...args) =>
      spawnSync(process.execPath, ['-r', preload, CLI, ...args], { cwd: project, env }).status;
    expect(interrupted('init', '--quiet')).toBe(9);
    expect(tk('guardrail', '--quiet')).toBe(1);
    expect(tk('update', '--quiet')).toBe(0);
    expect(tk('guardrail', '--quiet')).toBe(0);
    for (const f of fs.readdirSync(p('workflows'))) fs.appendFileSync(p(`workflows/${f}`), ' ');
    for (const d of fs.readdirSync(p('skills'))) fs.appendFileSync(p(`skills/${d}/SKILL.md`), ' ');
    expect(interrupted('update', '--quiet')).toBe(9);
    expectIncomplete();
    expect(tk('update', '--quiet')).toBe(0);
    expect(tk('guardrail', '--quiet')).toBe(0);
  }, 120000);
});
