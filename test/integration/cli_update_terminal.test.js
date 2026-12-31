'use strict';

/** `tk update` at a terminal, in real processes. */

const fs = require('fs');
const path = require('path');
const { runCli, removeFolders, preload } = require('../helpers/cli');

jest.setTimeout(60000);
afterAll(removeFolders);

const install = async (args = []) => (await runCli(['init', ...args], { isTTY: false })).cwd;
/** The question about System-1 follows the update. */
const update = (options = {}) => runCli(['update'], { input: 'n\n', columns: 100, ...options });
const agentFile = (project, ...names) => path.join(project, '.agent', ...names);
/** The part of the screen that starts with the panel. */
const panelOf = ({ screen }) => screen.slice(screen.search(/\S Update (complete|failed)/));

describe('update at a terminal', () => {
  test.concurrent('compares, saves what it replaces, and counts the files', async () => {
    const cwd = await install();
    const [changed, missing] = ['kernel.md', 'GEMINI.md'].map(name =>
      agentFile(cwd, 'rules', name),
    );
    fs.writeFileSync(changed, 'mine');
    fs.rmSync(missing);

    const result = await update({ cwd, columns: 120 });
    expect(result.exitCode).toBe(0);
    expect(fs.readFileSync(changed, 'utf8')).not.toBe('mine');
    expect(fs.existsSync(missing)).toBe(true);
    expect(result.terminal.isCursorVisible).toBe(true);

    const panel = panelOf(result);
    expect(panel).toMatch(/^◆ Update complete +100%/);
    expect(panel).toMatch(/ (\d+) \/ \1 files /);
    expect(panel).toMatch(/✓ Compare installed files +\d+ files +Done/);
    expect(panel).toMatch(/✓ Back up changed files +1 file +Done/);
    expect(panel).toMatch(/✓ Copy changed files +2 files +Done/);
    expect(panel).toMatch(/✓ Configure IDE bridges +8 kept +Done/);
    expect(panel).toMatch(/Changes +1 added, 1 changed, 0 removed/);
    expect(panel).toMatch(/Backup +\.agent\/\.backups\/ \(1 file\)/);
    expect(result.screen).not.toMatch(/Updating/);
  });

  test.concurrent('without changes nothing is saved, and it says so', async () => {
    const cwd = await install(['--minimal']);
    const panel = panelOf(await update({ cwd }));
    expect(panel).toMatch(/✓ Copy changed files +0 files +Done/);
    expect(panel).toMatch(/Changes +None, it was up to date/);
    expect(panel).not.toMatch(/Back up|Backup/);
    expect(fs.existsSync(agentFile(cwd, '.backups'))).toBe(false);
  });

  test.concurrent('without a terminal it prints the text of before', async () => {
    const cwd = await install(['--minimal']);
    const { stdout, exitCode } = await update({ cwd, isTTY: false });
    expect(exitCode).toBe(0);
    expect(stdout).toMatch(/Updating \.agent\/ to latest version[^]*Performing incremental update/);
    expect(stdout).not.toMatch(/Update complete|Copy changed files/);
  });

  test.concurrent('100% is shown only when all files are compared', async () => {
    const cwd = await install(['--minimal']);
    // Slow enough for several pictures.
    const slow = preload(`
      const fs = require('fs');
      const { readFile } = fs.promises;
      fs.promises.readFile = async (...args) => {
        await new Promise(resolve => setTimeout(resolve, 60));
        return readFile(...args);
      };
    `);
    const { stdout } = await update({ cwd, preload: [slow] });
    const [running, done] = stdout.split('Update complete');
    const percents = [...running.matchAll(/(\d+)%/g)].map(([, percent]) => Number(percent));
    const counts = [...running.matchAll(/(\d+) \/ (\d+) files/g)];
    expect(counts.length).toBeGreaterThan(3);
    // One of them may be drawn alone, when only that changed.
    const right = counts.map(([, current, total]) =>
      Math.min(99, Math.floor((current * 100) / total)),
    );
    percents.forEach(percent => expect(right).toContain(percent));
    expect(done).toContain('100%');
  });

  test.concurrent('a folder in the place of a file is refused, and named', async () => {
    const cwd = await install();
    fs.rmSync(agentFile(cwd, 'rules', 'kernel.md'));
    fs.mkdirSync(agentFile(cwd, 'rules', 'kernel.md'));
    const result = await update({ cwd });
    expect(result.exitCode).toBe(1);
    expect(panelOf(result)).toMatch(/^✖ Update failed +│[^]*Update refused[^]*"rules\/kernel\.md"/);
    expect(panelOf(result)).toMatch(/Next: Nothing was changed\./);
  });

  test.concurrent(
    'an error that nobody expected leaves a clean terminal and its message',
    async () => {
      const cwd = await install(['--minimal']);
      const broken = preload(`
      const fs = require('fs');
      const { readdir } = fs.promises;
      fs.promises.readdir = async (folder, ...args) => {
        await new Promise(resolve => setTimeout(resolve, 100));
        if (String(folder).endsWith('workflows')) throw new Error('EIO: i/o error, scandir');
        return readdir(folder, ...args);
      };
    `);
      const result = await update({ cwd, preload: [broken] });
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toContain('\x1b[?25l');
      expect(result.terminal.isCursorVisible).toBe(true);
      expect(result.screen).toMatch(/Fatal Error:.* EIO: i\/o error, scandir$/);
      expect(result.screen).not.toMatch(/Updating|Running|complete/);
    },
  );

  test.concurrent('a broken manifest is a warning', async () => {
    const cwd = await install();
    fs.writeFileSync(agentFile(cwd, '.manifest.json'), 'broken');
    const result = await update({ cwd });
    expect(result.exitCode).toBe(0);
    expect(panelOf(result)).toMatch(/^⚠ Update complete, with warnings[^]*is not a valid manifest/);
    expect(result.screen.match(/is not a valid manifest/g)).toHaveLength(1);
  });
});
