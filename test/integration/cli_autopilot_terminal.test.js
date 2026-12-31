'use strict';

/** `tk autopilot` at a terminal and without one, in real processes. */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { stripAnsi } = require('../../src/tui/text');
const { CURSOR_CODES, runCli, makeFolder, removeFolders, preload } = require('../helpers/cli');

jest.setTimeout(40000);
afterAll(removeFolders);

/** Autopilot compares the files with a commit. */
function makeRepository() {
  const project = makeFolder();
  fs.mkdirSync(path.join(project, 'src'));
  fs.writeFileSync(path.join(project, 'package.json'), '{"name":"shop","version":"1.0.0"}\n');
  fs.writeFileSync(path.join(project, 'src/auth.js'), 'exports.login = () => true;\n');
  fs.writeFileSync(path.join(project, 'src/app.js'), "require('./auth').login();\n");
  const identity = ['-c', 'user.name=test', '-c', 'user.email=test@example.com'];
  const options = { cwd: project, stdio: 'ignore' };
  const git = (...args) => execFileSync('git', [...identity, ...args], options);
  git('init', '-q');
  git('add', '.');
  git('-c', 'commit.gpgsign=false', 'commit', '-qm', 'first');
  return project;
}

const inspect = (options = {}) =>
  runCli(['autopilot', 'inspect', 'Build JWT authentication', 'src/auth.js'], {
    cwd: makeRepository(),
    columns: 100,
    ...options,
  });
const panelOf = text => text.slice(text.search(/. (COMPLETED|ERROR|WARNING|CANCELLED)/));

describe('at a terminal', () => {
  test.concurrent('stdout is the same JSON as without one, and stderr shows the run', async () => {
    const cwd = makeRepository();
    const plain = await inspect({ cwd, isTTY: false });
    const shown = await inspect({ cwd, isTTY: 'split' });
    expect([plain.exitCode, shown.exitCode]).toEqual([0, 0]);
    expect(plain.stderr).toBe('');
    expect(shown.stdout).not.toMatch(/\x1b/);
    expect(shown.stdout.split('\n')).toHaveLength(2);

    const [before, after] = [plain, shown].map(({ stdout }) => JSON.parse(stdout));
    expect(Object.keys(after)).toEqual(Object.keys(before));
    expect(after.plan.nodes).toEqual(before.plan.nodes);
    const { status, pending, writeHandoff } = before.result;
    expect(after.result).toMatchObject({ status, pending, writeHandoff });
    const evidence = result =>
      result.results.map(({ agentId, evidence: found }) => [agentId, found]);
    expect(evidence(after.result)).toEqual(evidence(before.result));
    expect(shown.stderr).toMatch(/WARNING/);
  });

  test.concurrent('evidence that is still missing is not shown as a success', async () => {
    const result = await inspect();
    expect(result.exitCode).toBe(0);
    expect(result.terminal.isCursorVisible).toBe(true);
    // The names of the steps are those of the plan, and what they do comes from its events.
    expect(result.stdout).toContain('cli:understand:impact');
    const [panel] = panelOf(result.screen).split('{"plan"');
    expect(panel).toMatch(/^⚠ WARNING · Autopilot execution/);
    expect(panel).toMatch(/✔ cli:understand:impact +completed/);
    expect(panel).toMatch(/Write approval required|Required evidence is pending/);
    expect(panel).toMatch(/was not executed/);
    expect(panel).not.toMatch(/COMPLETED|authorized|approved/);
    expect(result.screen).not.toMatch(/Working|Scanning|Thinking/);
  });

  test.concurrent('a run that fails says so once, and keeps the reason to itself', async () => {
    // The files change while they are inspected.
    const changing = preload(`
      const childProcess = require('child_process');
      const { execFile } = childProcess;
      const { promisify } = require('util');
      const run = promisify(execFile);
      const changed = (...args) => execFile(...args);
      changed[promisify.custom] = async (...args) => {
        if (args[1][0] === '-e') require('fs').writeFileSync('src/auth.js', 'secret change');
        return run(...args);
      };
      childProcess.execFile = changed;
    `);
    const result = await inspect({ preload: [changing] });
    expect(result.exitCode).toBe(0);
    const panel = panelOf(result.screen);
    expect(panel).toMatch(/^✖ ERROR · Autopilot execution/);
    expect(panel).toMatch(/Execution could not verify evidence/);
    expect(panel).toMatch(/✖ cli:understand:impact +failed/);
    expect(panel).not.toMatch(/Workspace changed/);
    const json = result.stdout.slice(result.stdout.lastIndexOf('{"plan"'));
    expect(JSON.parse(json).result).toEqual({
      status: 'blocked',
      reason: 'policy-or-verification-failure',
    });
  });

  test.concurrent('a plan alone is only JSON', async () => {
    const args = ['autopilot', 'plan', 'Build JWT authentication', 'src/auth.js'];
    const { exitCode, stdout } = await runCli(args, { cwd: makeRepository() });
    expect(exitCode).toBe(0);
    expect(JSON.parse(stdout).plan).toMatchObject({ status: 'proposal' });
  });

  test.concurrent.each([['NO_COLOR'], ['REDUCED_MOTION']])('%s', async name => {
    const { stdout, stderr } = await inspect({ isTTY: 'split', env: { [name]: '1' } });
    expect(stderr).not.toMatch(CURSOR_CODES);
    expect(stripAnsi(stderr)).toMatch(
      /Working · cli:understand:impact\n[^]*Scanning · [^]*Working · Tool: [^]*Thinking · [^]*WARNING/,
    );
    expect(JSON.parse(stdout).result.status).toBe('awaiting-evidence');
  });
});

describe('without a terminal', () => {
  test.concurrent.each([
    ['a pipe', { isTTY: false }],
    ['CI', { isTTY: 'split', env: { CI: 'true' } }],
  ])('%s: one line of JSON and nothing else', async (_name, options) => {
    const { exitCode, stdout, stderr } = await inspect(options);
    expect(exitCode).toBe(0);
    expect(stderr).toBe('');
    expect(JSON.parse(stdout).result.status).toBe('awaiting-evidence');
  });
});
