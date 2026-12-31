'use strict';

/** `tk adapt` at a terminal and without one, in real processes. */

const fs = require('fs');
const path = require('path');
const {
  CURSOR_CODES,
  ROOT,
  runCli,
  makeFolder,
  removeFolders,
  preload,
} = require('../helpers/cli');

jest.setTimeout(40000);
afterAll(removeFolders);

/** Which agents are installed is not up to the computer that runs the tests. */
const FAKE_AGENTS = preload(`
  const childProcess = require('child_process');
  const { execFileSync } = childProcess;
  const agents = (process.env.FAKE_AGENTS || '').split(',');
  childProcess.execFileSync = (command, args, options) => {
    if (command !== 'where' && command !== 'which') return execFileSync(command, args, options);
    if (!agents.includes(args[0])) throw new Error('not found');
    return '';
  };
`);

const adapt = ({ args = [], agents = '', ...options } = {}) =>
  runCli(['adapt', ...args], {
    ...options,
    preload: [FAKE_AGENTS],
    env: { FAKE_AGENTS: agents, ...options.env },
  });

const panelOf = ({ screen }) => screen.slice(screen.search(/. (COMPLETED|ERROR)/));

describe('at a terminal', () => {
  test.concurrent('one step for each agent that is there', async () => {
    const result = await adapt({ agents: 'claude,aider,gemini', columns: 105 });
    expect(result.exitCode).toBe(0);
    expect(fs.existsSync(path.join(result.cwd, 'CONVENTIONS.md'))).toBe(true);
    expect(result.terminal.isCursorVisible).toBe(true);
    // What is written is listed as before.
    expect(result.screen).toMatch(/⚡ Aider CLI \(detected\)\n {2}✓ Wrote [^✅]*CONVENTIONS\.md/);
    expect(result.screen).not.toMatch(/Working|┌/);

    const panel = panelOf(result);
    expect(panel).toMatch(/^✔ COMPLETED · Configure CLI agents/);
    expect(panel).toMatch(/✔ Looking for CLI agents +completed/);
    for (const name of ['Claude Code CLI', 'Aider CLI', 'Google Gemini CLI']) {
      expect(panel).toMatch(new RegExp(`✔ ${name} +completed`));
    }
    expect(panel).not.toMatch(/Codex|OpenCode/);
    expect(panel).toMatch(/Target .*project\b[^]*Mode +Project[^]*Configured +3[^]*Detected +3/);
    expect(panel).toMatch(/Next steps:\n +1\. Open your CLI agent normally/);
    expect(panel).not.toMatch(/auto-detected/);
  });

  test.concurrent('one that fails stops no other, and decides the exit code', async () => {
    const cwd = makeFolder();
    fs.mkdirSync(path.join(cwd, 'AGENTS.md'));
    const result = await adapt({ cwd, agents: 'aider,codex,opencode' });
    expect(result.exitCode).toBe(1);
    expect(fs.existsSync(path.join(cwd, '.opencode/rules.md'))).toBe(true);
    const panel = panelOf(result);
    expect(panel).toMatch(/^✖ ERROR · Configure CLI agents/);
    expect(panel).toMatch(/1 of 3 agents could not be configured\./);
    expect(panel).toMatch(/✔ Aider CLI +completed/);
    expect(panel).toMatch(/✖ OpenAI Codex CLI +failed +\S+/);
    expect(panel).toMatch(/✔ OpenCode CLI +completed/);
    expect(result.screen).toMatch(/❌ Failed: [^]*Next steps:/);
    expect(result.screen).not.toMatch(/COMPLETED/);
  });

  test.concurrent('no agent at all is a warning with the names that are known', async () => {
    const result = await adapt();
    expect(result.exitCode).toBe(0);
    expect(fs.readdirSync(result.cwd)).toEqual([]);
    const panel = panelOf(result);
    expect(panel).toMatch(/COMPLETED WITH WARNINGS[^]*No CLI agents detected on this machine\./);
    expect(panel).toMatch(/Nothing was configured\./);
    expect(panel).toMatch(/Supported agents:[^]*claude-code[^]*Or specify manually/);
  });

  test.concurrent('a name that no agent has', async () => {
    const result = await adapt({ args: ['nonsense'], agents: 'aider' });
    expect(result.exitCode).toBe(0);
    expect(fs.readdirSync(result.cwd)).toEqual([]);
    const panel = panelOf(result);
    expect(panel).toMatch(/COMPLETED WITH WARNINGS[^]*No agent has the name "nonsense"\./);
    expect(panel).toMatch(/Supported agents:/);
    expect(panel).not.toMatch(/are now enforced|on this machine/);
  });

  test.concurrent('--global, and an agent by name', async () => {
    const result = await adapt({ args: ['aider', '--global'] });
    expect(result.exitCode).toBe(0);
    expect(fs.existsSync(path.join(result.home, '.tribunal-kit/CONVENTIONS.md'))).toBe(true);
    expect(fs.readdirSync(result.cwd)).toEqual([]);
    expect(panelOf(result)).toMatch(/Mode +Global[^]*Configured +1[^]*Detected +0/);
  });

  test.concurrent.each([['NO_COLOR'], ['REDUCED_MOTION']])('%s', async name => {
    const result = await adapt({ agents: 'aider', env: { [name]: '1' } });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toMatch(CURSOR_CODES);
    expect(panelOf(result)).toMatch(/COMPLETED/);
    expect(result.screen).not.toMatch(/Working/);
  });
});

// U+009B starts an escape sequence like ESC [ does, and Windows allows it in a name as well.
test.concurrent.each([true, false])('a folder name has no control, terminal: %s', async isTTY => {
  const cwd = makeFolder('my \x9b2J project');
  const result = await adapt({ args: ['aider'], isTTY, cwd });
  expect(result.exitCode).toBe(0);
  expect(fs.existsSync(path.join(cwd, 'CONVENTIONS.md'))).toBe(true);
  expect(result.stdout + result.stderr).not.toContain('\x9b');
  expect(result.stdout).toMatch(/Installing to .*my {2}project\n/);
  expect(result.stdout).toMatch(/Wrote .*my {2}project.CONVENTIONS\.md\n/);
});

describe('without a terminal', () => {
  test.concurrent.each([
    ['a pipe', { isTTY: false }],
    ['CI', { env: { CI: 'true' } }],
  ])('%s: the text of before', async (_name, options) => {
    const { exitCode, stdout, stderr } = await adapt({ ...options, agents: 'aider' });
    expect(exitCode).toBe(0);
    expect(stderr).toBe('');
    expect(stdout).not.toMatch(CURSOR_CODES);
    expect(stdout).not.toMatch(/COMPLETED|Working/);
    expect(stdout).toMatch(/^\n┌─+┐\n│ {2}🔱 Tribunal Kit — Universal Agent Adapter {2}│\n/);
    expect(stdout).toMatch(
      /─{45}\n✅ Configured 1 agent\(s\) \(1 auto-detected\)\n\n {3}Next steps:\n/,
    );
  });

  test.concurrent('tk-adapt itself, and an option that it does not know', async () => {
    const script = path.join(ROOT, 'bin/adapter-install.js');
    const { exitCode, stdout, stderr } = await runCli(['--nonsense'], { script });
    expect(exitCode).toBe(1);
    expect(stdout + stderr).toMatch(/Nothing was changed\. Run: tk-adapt --help/);
    expect(stdout + stderr).not.toMatch(/ERROR|COMPLETED|\x1b/);
  });
});
