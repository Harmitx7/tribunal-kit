'use strict';

/** `tk init` at a terminal and without one, in real processes. */

const fs = require('fs');
const path = require('path');
const { readManifest } = require('../../src/utils/hasher');
const { visibleWidth } = require('../../src/tui/text');
const {
  CURSOR_CODES,
  runCli,
  makeFolder,
  removeFolders,
  preload,
  endedBy,
} = require('../helpers/cli');

jest.setTimeout(60000);
afterAll(removeFolders);

/** The question about System-1 follows the installation. */
const init = (options = {}) =>
  runCli(['init', ...(options.args || [])], { input: 'n\n', columns: 100, ...options });

const agentFile = (project, ...names) => path.join(project, '.agent', ...names);
/** Node itself moves the cursor for the question, wherever stdout is a terminal. */
const beforeQuestion = text => text.split('System-1 was not detected')[0];
const isInstalled = project => fs.existsSync(agentFile(project, '.manifest.json'));

/** The part of the screen that starts with the panel, from its symbol on. */
function panelOf({ screen }) {
  const start = screen.search(/\S (Installation|Dry run) (complete|failed|cancelled)/);
  return start < 0 ? '' : screen.slice(start);
}
/** Movements of the cursor. Erasing to the end of a line only fills it with the background. */
const MOVEMENTS = /\x1b\[(?!\d*(?:;\d+)*m|K)|\r(?!\n)/;
/** The robot, and the name of the kit in pixels. */
const BRAND = /▄█████▄ +▄ +▀ {2}█/;

describe('init at a terminal', () => {
  test.concurrent('shows the files that it copies, then what was installed', async () => {
    const result = await init({ columns: 120 });
    expect(result.exitCode).toBe(0);
    expect(isInstalled(result.cwd)).toBe(true);
    expect(result.stdout).toContain('\x1b[?25l');
    expect(result.terminal.isCursorVisible).toBe(true);
    expect(result.screen).not.toMatch(/Working|Installing|Establishing|Running/);
    expect(result.screen).toMatch(BRAND);
    expect(result.screen.match(new RegExp(BRAND, 'g'))).toHaveLength(1);

    const panel = panelOf(result);
    const manifest = readManifest(agentFile(result.cwd));
    const files = Object.keys(manifest);
    expect(panel).toMatch(/^◆ Installation complete +100% │/);
    expect(panel).toMatch(/✓ Check project +Done/);
    expect(panel).toMatch(new RegExp(`✓ Copy runtime +${files.length} files +Done`));
    expect(panel).toMatch(new RegExp(`✓ Write integrity manifest +${files.length} hashes +Done`));
    expect(panel).toMatch(/✓ Configure IDE bridges +8 files +Done/);
    expect(panel).toMatch(/✓ Add design templates +2 files +Done/);

    // The size is the one of the files that are there, and all of it was copied.
    const bytes = files.reduce(
      (sum, file) => sum + fs.statSync(agentFile(result.cwd, file)).size,
      0,
    );
    const size = (bytes / 1e6).toFixed(1);
    expect(panel).toContain(`${size} / ${size} MB`);
    // So are the numbers in the cards.
    const countOf = kind => fs.readdirSync(agentFile(result.cwd, kind)).length;
    expect(panel).toMatch(new RegExp(`│ ${countOf('agents')} +│ │ ${countOf('skills')} +│ │ 8 +│`));
    expect(panel).toMatch(/│ Specialists +│ │ Skills +│ │ IDE bridges +│/);
    expect(panel).toMatch(/Includes +\d+ workflows, \d+ scripts/);
    expect(panel).toMatch(/Project .*project/);
    // The files that it creates are named, and the question comes last.
    expect(panel).toMatch(/Created +\.cursorrules[^]*design-tokens\.json[^]*Install System-1 now/);
    expect(panel).toMatch(/❯ tk status +Inspect workspace[^]*❯ tk --help +Explore commands/);
  });

  test.concurrent('100% is shown only when everything is done', async () => {
    const slow = preload(`
      const fs = require('fs');
      const { writeFile } = fs.promises;
      fs.promises.writeFile = async (...args) => {
        await new Promise(resolve => setTimeout(resolve, 60));
        return writeFile(...args);
      };
    `);
    const { stdout } = await init({ args: ['--minimal'], preload: [slow] });
    const [running, done] = stdout.split('Installation complete');
    const seen = [...running.matchAll(/(\d+)%/g)].map(([, percent]) => Number(percent));
    expect(seen.length).toBeGreaterThan(3);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(Math.max(...seen)).toBeLessThan(100);
    expect(done).toContain('100%');
  });

  test.concurrent('npx leaves no tk behind, so its commands start with npx', async () => {
    const result = await init({ args: ['--minimal'], env: { npm_command: 'exec' } });
    expect(panelOf(result)).toMatch(/❯ npx tribunal-kit status +Inspect workspace/);
    expect(panelOf(result)).not.toMatch(/❯ tk /);
  });

  test.concurrent('System-1 right after it is an operation of its own', async () => {
    const result = await init({
      args: ['--minimal'],
      input: 'y\n',
      preload: [path.join(__dirname, '../helpers/fake_system1.js')],
      env: { FAKE_SYSTEM1: 'nothing', FAKE_WAIT: '200' },
    });
    expect(result.exitCode).toBe(0);
    expect(result.screen).toMatch(
      /Installation complete[^]*Install System-1 now[^]*\[5\/5\][^]*COMPLETED · Set up System-1/,
    );
    const [, second] = result.screen.split('COMPLETED · Set up System-1');
    expect(second).not.toMatch(/Copy runtime/);
    expect(result.terminal.isCursorVisible).toBe(true);
  });

  test.concurrent('a dry run writes nothing, and says so', async () => {
    const result = await init({ args: ['--dry-run'] });
    expect(result.exitCode).toBe(0);
    expect(fs.readdirSync(result.cwd)).toEqual([]);
    expect(panelOf(result)).toMatch(/^◆ Dry run complete/);
    expect(panelOf(result)).toMatch(/Nothing was written\.[^]*\d+ files would be installed\./);
  });

  test.concurrent('--minimal', async () => {
    const result = await init({ args: ['--minimal'] });
    expect(result.exitCode).toBe(0);
    expect(result.screen).toMatch(/Minimal mode/);
    expect(panelOf(result)).toMatch(/│ 20 +│ │ 19 +│/);
  });

  test.concurrent('a project that has it already is left as it is', async () => {
    const cwd = makeFolder();
    fs.mkdirSync(agentFile(cwd));
    const result = await init({ cwd });
    expect(result.exitCode).toBe(0);
    expect(fs.readdirSync(agentFile(cwd))).toEqual([]);
    expect(panelOf(result)).toMatch(/^⊘ Installation cancelled[^]*\.agent\/ already exists/);
    expect(result.screen.match(/already exists/g)).toHaveLength(1);
    expect(result.screen).toMatch(/❯ tk init --force/);
    expect(result.terminal.isCursorVisible).toBe(true);
  });

  test.concurrent('a folder that is missing', async () => {
    const result = await init({ args: ['--path', path.join(makeFolder(), 'missing')] });
    expect(result.exitCode).toBe(1);
    expect(panelOf(result)).toMatch(/^✖ Installation failed[^]*Target directory not found/);
    expect(result.screen.match(/Target directory not found/g)).toHaveLength(1);
    expect(result.terminal.isCursorVisible).toBe(true);
  });

  test.concurrent('a link that leaves the project is refused', async () => {
    const cwd = makeFolder();
    fs.symlinkSync(makeFolder('other'), agentFile(cwd), 'junction');
    const result = await init({ cwd });
    expect(result.exitCode).toBe(1);
    expect(panelOf(result)).toMatch(
      /failed[^]*Refused: \.agent\/ is a link[^]*Nothing was changed/,
    );
  });

  test.concurrent('a full disk: the step, the reason and the exit code', async () => {
    const full = preload(`
      const fs = require('fs');
      const { writeFile } = fs.promises;
      let count = 0;
      fs.promises.writeFile = async (...args) => {
        if (++count > 300) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
        return writeFile(...args);
      };
    `);
    const result = await init({ preload: [full] });
    expect(result.exitCode).toBe(1);
    expect(isInstalled(result.cwd)).toBe(false);
    expect(panelOf(result)).toMatch(/failed +\d\d?%[^]*ENOSPC: no space left on device/);
    expect(panelOf(result)).toMatch(/✖ Copy runtime +Failed/);
    expect(panelOf(result)).toMatch(/· Write integrity manifest +│/);
    expect(result.screen).not.toMatch(/complete|Install System-1/);
    expect(result.terminal.isCursorVisible).toBe(true);
  });

  test.concurrent('a manifest that cannot be written says how to go on', async () => {
    const broken = preload(`
      const fs = require('fs');
      const { writeFileSync } = fs;
      fs.writeFileSync = (file, ...args) => {
        if (String(file).includes('.manifest.json')) throw new Error('EACCES: permission denied');
        return writeFileSync(file, ...args);
      };
    `);
    const result = await init({ preload: [broken] });
    expect(result.exitCode).toBe(1);
    expect(panelOf(result)).toMatch(/The installation is incomplete[^]*EACCES: permission denied/);
    expect(panelOf(result)).toMatch(/Next: .*npx tribunal-kit update/);
  });

  test.concurrent.each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ])('%s gives the terminal back', async (signal, exitCode) => {
    const slow = preload(`
      const fs = require('fs');
      const { writeFile } = fs.promises;
      fs.promises.writeFile = async (...args) => {
        await new Promise(resolve => setTimeout(resolve, 200));
        return writeFile(...args);
      };
    `);
    const result = await init({ preload: [slow], signal: `${signal}:1500` });
    expect(result).toMatchObject(endedBy(signal, exitCode));
    expect(isInstalled(result.cwd)).toBe(false);
    expect(result.terminal.isCursorVisible).toBe(true);
    expect(result.screen).not.toMatch(/Installing|Installation|Running/);
  });

  test.concurrent.each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ])('%s while the end is drawn: the result stays, and is complete', async (signal, exitCode) => {
    const interrupted = preload(`
      const { write } = process.stdout;
      let isSent = false;
      process.stdout.write = function (chunk, ...rest) {
        if (!isSent && String(chunk).includes('Installation complete')) {
          isSent = true;
          setTimeout(() => {
            if (process.platform === 'win32') process.emit('${signal}', '${signal}');
            else process.kill(process.pid, '${signal}');
          }, 100);
        }
        return write.call(this, chunk, ...rest);
      };
    `);
    const result = await init({ preload: [interrupted] });
    expect(result).toMatchObject(endedBy(signal, exitCode));
    expect(isInstalled(result.cwd)).toBe(true);
    expect(result.terminal.isCursorVisible).toBe(true);
    expect(panelOf(result)).toMatch(
      /Installation complete[^]*Skills[^]*Ready to engineer[^]*tk --help/,
    );
    expect(result.screen.match(/Installation complete/g)).toHaveLength(1);
    expect(result.screen).not.toMatch(/System-1/);
  });

  test.concurrent.each([10, 16, 24, 60])('in %i rows everything is there once', async rows => {
    const result = await init({ args: ['--minimal'], rows });
    expect(result.exitCode).toBe(0);
    for (const once of [
      /Installation complete/g,
      /│ Skills/g,
      /Ready to engineer/g,
      /tk status/g,
    ]) {
      expect([once, result.screen.match(once)]).toEqual([once, [expect.any(String)]]);
    }
    expect(result.screen).not.toMatch(/Installing|Running/);
  });

  test.concurrent('16 colours: no background, and no colours that the terminal lacks', async () => {
    const env = { TERM: 'xterm', COLORTERM: '', WT_SESSION: '', TERM_PROGRAM: '' };
    const { stdout, exitCode } = await init({ args: ['--minimal'], env });
    expect(exitCode).toBe(0);
    const [ours] = stdout.split('System-1 was not');
    expect(ours).toMatch(/\x1b\[/);
    if (process.platform !== 'win32') expect(ours).not.toMatch(/\x1b\[[\d;]*[34]8;[25];/);
  });

  test.concurrent.each([
    ['NO_COLOR', { NO_COLOR: '1' }],
    ['REDUCED_MOTION', { REDUCED_MOTION: '1' }],
  ])('%s: a line for each step, and nothing moves', async (_name, env) => {
    const result = await init({ env });
    expect(result.exitCode).toBe(0);
    expect(beforeQuestion(result.stdout)).not.toMatch(MOVEMENTS);
    expect(result.screen.match(new RegExp(BRAND, 'g'))).toHaveLength(1);
    expect(result.screen).toMatch(/❯ Copy runtime\n/);
    expect(result.screen.match(/Copy runtime/g)).toHaveLength(2);
    expect(panelOf(result)).toMatch(/Installation complete +100%/);
    // The still robot stands on both legs.
    expect(result.screen).toMatch(/▄██ {3}██▄/);
  });

  test.concurrent('without Unicode everything is ASCII', async () => {
    const env = { TERM: 'linux', WT_SESSION: '', LANG: 'C', NO_COLOR: '1' };
    const result = await init({ env });
    expect(result.exitCode).toBe(0);
    expect(panelOf(result)).toMatch(/^\* Installation complete +100%/);
    expect(beforeQuestion(result.screen)).toMatch(/^[\x20-\x7e\n]+$/);
  });

  test.concurrent('a narrow window has no frame, and no line that is too long', async () => {
    const result = await init({ columns: 40 });
    expect(result.exitCode).toBe(0);
    expect(panelOf(result)).toMatch(/Installation complete +100%\n/);
    expect(panelOf(result)).not.toMatch(/[╭╰│]/);
    const lines = beforeQuestion(result.screen).split('\n');
    expect(Math.max(...lines.map(visibleWidth))).toBeLessThan(40);
  });
});

describe('without a terminal', () => {
  test.concurrent.each([
    ['a pipe', { isTTY: false }],
    ['CI', { env: { CI: 'true' } }],
    ['TERM=dumb', { env: { TERM: 'dumb' } }],
  ])('%s: the text of before', async (_name, options) => {
    const { exitCode, stdout, stderr, cwd } = await init(options);
    expect(exitCode).toBe(0);
    expect(isInstalled(cwd)).toBe(true);
    expect(beforeQuestion(stdout) + stderr).not.toMatch(CURSOR_CODES);
    expect(stdout).toMatch(/Establishing Anti-Hallucination Barrier/);
    expect(stdout).toMatch(/Tribunal-Kit v[\d.]+ initialized successfully/);
    expect(stdout + stderr).not.toMatch(/Installation complete|Working|Copy runtime/);
  });

  /** The first files take the longest, and `failing` cannot be written. */
  const slowBridges = failing =>
    preload(`
      const fs = require('fs');
      const path = require('path');
      const { writeFile } = fs.promises;
      const waits = { '.cursorrules': 400, '.windsurfrules': 200 };
      fs.promises.writeFile = async (file, ...args) => {
        const name = path.basename(String(file));
        await new Promise(resolve => setTimeout(resolve, waits[name] || 0));
        if (name === '${failing}') throw new Error('ENOSPC: no space left on device');
        return writeFile(file, ...args);
      };
    `);
  const bridgeLines = stdout =>
    stdout.match(/(?<=[✔+] ).+(?= → \S*(rules|\.md|settings\.json)\r?$)/gm);

  test.concurrent('lists the bridge files in the same order each time', async () => {
    const result = await init({
      isTTY: false,
      env: { CI: 'true' },
      preload: [slowBridges('')],
    });
    expect(result.exitCode).toBe(0);
    expect(bridgeLines(result.stdout)).toEqual([
      'Cursor',
      'Windsurf',
      'Gemini rules',
      'GitHub Copilot',
      'Claude',
      'Claude root',
      'Codex / Multi-Agent',
      'Gemini/Antigravity',
      'DESIGN.md System',
    ]);
  });

  test.concurrent('a bridge file that cannot be written: the others are listed', async () => {
    const result = await init({ isTTY: false, preload: [slowBridges('.windsurfrules')] });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/ENOSPC: no space left on device/);
    expect(bridgeLines(result.stdout)).toEqual([
      'Cursor',
      'Gemini rules',
      'GitHub Copilot',
      'Claude',
      'Claude root',
      'Codex / Multi-Agent',
      'Gemini/Antigravity',
    ]);
  });

  test.concurrent('an error goes to stderr', async () => {
    const missing = path.join(makeFolder(), 'missing');
    const { exitCode, stderr } = await init({ isTTY: false, args: ['--path', missing] });
    expect(exitCode).toBe(1);
    expect(stderr).toMatch(/\n {2}✖ Target directory not found: [^\n]*missing\n$/);
    expect(stderr.split('\n')).toHaveLength(3);
  });

  test.concurrent('--quiet at a terminal prints nothing', async () => {
    const { exitCode, stdout, cwd } = await init({ args: ['--quiet'] });
    expect(exitCode).toBe(0);
    expect(isInstalled(cwd)).toBe(true);
    expect(stdout).toBe('');
  });
});
