'use strict';

// Stops the process at every file operation of a command, one run per operation, and checks
// that the user's own files can still be recovered and the command can simply be repeated.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const WRAPPER = path.join(ROOT, 'bin', 'wrapper.js');
// "kill" ends the process like a power cut; "fail" makes the operation throw like a full disk.
const PRELOAD = `
const fs = require('fs');
let left = Number(process.env.STOP_AT);
for (const name of ['writeFileSync', 'renameSync', 'copyFileSync', 'unlinkSync', 'rmSync']) {
  const original = fs[name];
  fs[name] = function (...args) {
    if (--left === 0) {
      if (process.env.STOP_MODE === 'fail') {
        throw Object.assign(new Error('ENOSPC: injected'), { code: 'ENOSPC' });
      }
      fs.writeSync(2, 'STOPPED');
      process.exit(86);
    }
    return original.apply(this, args);
  };
}
`;
const USER_FILES = {
  'CLAUDE.md': Buffer.from([0x6d, 0x69, 0x6e, 0x65, 0xff, 0x0d, 0x0a]),
  'AGENTS.md': Buffer.from('my agents file'),
  '.github/copilot-instructions.md': Buffer.from('my copilot file\n'),
};
const USER_HOOK = Buffer.from('#!/bin/sh\r\necho mine \xe9\r\n', 'latin1');

let base;
let count = 0;

function run(cwd, args, stopAt = 0, mode = 'kill') {
  return new Promise(resolve => {
    const child = spawn(
      process.execPath,
      ['--require', path.join(base, 'preload.js'), WRAPPER, ...args],
      {
        cwd,
        env: {
          ...process.env,
          STOP_AT: String(stopAt),
          STOP_MODE: mode,
          TK_SKIP_UPDATE_CHECK: '1',
          TRIBUNAL_FORCE_JS: '1',
          // The settings of the person running the tests must not decide where hooks go.
          GIT_CONFIG_GLOBAL: path.join(base, 'no-git-config'),
          GIT_CONFIG_NOSYSTEM: '1',
        },
        stdio: 'ignore',
      },
    );
    child.on('close', resolve);
  });
}

function contents(dir) {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => fs.readFileSync(path.join(entry.parentPath || entry.path, entry.name)));
}

function newProject() {
  const project = path.join(base, `p${count++}`);
  const write = (rel, content) => {
    fs.mkdirSync(path.dirname(path.join(project, rel)), { recursive: true });
    fs.writeFileSync(path.join(project, rel), content);
  };
  write('.agent/rules/kernel.md', '# Kernel\n');
  for (const [rel, content] of Object.entries(USER_FILES)) write(rel, content);
  fs.cpSync(path.join(base, 'repository', '.git'), path.join(project, '.git'), {
    recursive: true,
  });
  for (const name of ['pre-push', 'pre-commit']) write(`.git/hooks/${name}`, USER_HOOK);
  for (const name of ['pre-push', 'pre-commit'])
    fs.chmodSync(path.join(project, '.git/hooks', name), 0o755);
  return project;
}

const missing = (dir, files) => {
  const found = contents(dir);
  return files.filter(file => !found.some(content => content.equals(file)));
};

/** Runs \`check\` for each operation until the command finishes without being stopped. */
async function atEveryOperation(mode, prepare, args, check) {
  let stops = 0;
  for (let first = 1; first < 200; first += 4) {
    const codes = await Promise.all(
      [0, 1, 2, 3].map(async offset => {
        const project = newProject();
        await prepare(project);
        const code = await run(project, args, first + offset, mode);
        await check(project, first + offset);
        return code;
      }),
    );
    stops += codes.filter(code => code !== 0).length;
    if (codes.includes(0)) return stops;
  }
  throw new Error('the command never finished');
}

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-interrupted-'));
  fs.writeFileSync(path.join(base, 'preload.js'), PRELOAD);
  execFileSync('git', ['init', '--quiet', path.join(base, 'repository')]);
});

afterAll(async () => {
  await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}, 60000);

describe.each(['kill', 'fail'])('%s at every file operation', mode => {
  const originals = Object.values(USER_FILES);

  test('sync --force: every original survives, and so does repeating it and uninstalling', async () => {
    const stops = await atEveryOperation(
      mode,
      async () => {},
      ['sync', '--quiet', '--force'],
      async project => {
        expect(missing(project, originals)).toEqual([]);
        expect(await run(project, ['sync', '--quiet', '--force'])).toBe(0);
        expect(missing(project, originals)).toEqual([]);
        expect(await run(project, ['uninstall'])).toBe(0);
        expect(missing(project, originals)).toEqual([]);
      },
    );
    expect(stops).toBeGreaterThan(8);
  }, 180000);

  test('uninstall: the saved originals survive', async () => {
    const synced = project => run(project, ['sync', '--quiet', '--force']);
    const stops = await atEveryOperation(mode, synced, ['uninstall'], async project => {
      expect(missing(project, originals)).toEqual([]);
      expect(await run(project, ['uninstall'])).toBe(0);
      expect(missing(project, originals)).toEqual([]);
    });
    expect(stops).toBeGreaterThan(2);
  }, 180000);

  test.each([
    ['hook', async () => {}],
    ['hook --uninstall', project => run(project, ['hook'])],
  ])(
    '%s: the user hooks survive and can be restored',
    async (command, prepare) => {
      const stops = await atEveryOperation(mode, prepare, command.split(' '), async project => {
        const hooks = path.join(project, '.git', 'hooks');
        for (const name of ['pre-push', 'pre-commit']) {
          const text = fs.readFileSync(path.join(hooks, name), 'latin1');
          expect(text.replace(/\n# >>> tribunal[\s\S]*<<<(?=\r)/, '')).toBe(
            USER_HOOK.toString('latin1'),
          );
          // A hook must never call a helper that is not there.
          if (text.includes('.tribunal-kit"')) {
            expect(fs.existsSync(path.join(hooks, `${name}.tribunal-kit`))).toBe(true);
          }
        }
        expect(await run(project, ['hook'])).toBe(0);
        expect(await run(project, ['hook', '--uninstall'])).toBe(0);
        for (const name of ['pre-push', 'pre-commit']) {
          expect(fs.readFileSync(path.join(hooks, name)).equals(USER_HOOK)).toBe(true);
        }
      });
      expect(stops).toBeGreaterThan(3);
    },
    180000,
  );
});
