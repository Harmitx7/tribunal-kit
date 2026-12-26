'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const {
  inspectInvocation,
  COMMAND_SUMMARIES,
  STRICT_COMMANDS,
} = require('../../src/utils/cli_contract');

const ROOT = path.resolve(__dirname, '../..');
const WRAPPER = path.join(ROOT, 'bin', 'wrapper.js');
const ADAPTER = path.join(ROOT, 'bin', 'adapter-install.js');

function snapshot(dir) {
  const files = {};
  (function walk(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else files[path.relative(dir, full)] = fs.readFileSync(full, 'utf8');
    }
  })(dir);
  return files;
}

function run(cwd, home, args, script = WRAPPER) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd,
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        TK_SKIP_UPDATE_CHECK: '1',
        TRIBUNAL_FORCE_JS: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', chunk => (output += chunk));
    child.stderr.on('data', chunk => (output += chunk));
    const timer = setTimeout(() => child.kill(), 20000);
    child.on('close', status => {
      clearTimeout(timer);
      resolve({ status, output });
    });
  });
}

async function runAll(cases, worker, width = 4) {
  const queue = [...cases];
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (queue.length) await worker(queue.shift());
    }),
  );
}

describe('CLI argument safety', () => {
  let base;
  let project;
  let home;
  let before;

  beforeAll(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-cli-safety-'));
    project = path.join(base, 'project');
    home = path.join(base, 'home');
    fs.mkdirSync(home);
    const files = {
      'package.json': '{"name":"fixture","version":"1.0.0"}',
      'CLAUDE.md': 'user instructions\n',
      '.agent/history/memory/note.json': '{"user":"memory"}',
      '.agent/rules/GEMINI.md': '# Rules\n',
      '.agent/skills/project-idioms/SKILL.md': '# Idioms\n',
      '.git/HEAD': 'ref: refs/heads/main\n',
      '.git/hooks/pre-push': '#!/bin/sh\necho user hook\n',
    };
    for (const [name, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
      fs.writeFileSync(path.join(project, name), content);
    }
    before = snapshot(project);
  });

  afterAll(async () => {
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  test('every dispatched command is registered for central help', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src/cli.js'), 'utf8');
    const dispatched = [...source.matchAll(/^ {4}case '([a-z][^']*)':/gm)]
      .map(match => match[1])
      .filter(name => name !== 'help');
    expect(dispatched.length).toBeGreaterThan(50);
    expect(Object.keys(COMMAND_SUMMARIES).sort()).toEqual(dispatched.sort());
  });

  test('help and version requests never run any registered command', async () => {
    const failures = [];
    const cases = Object.keys(COMMAND_SUMMARIES).flatMap(command =>
      ['--help', '-h', '--version'].map(flag => [command, flag]),
    );
    await runAll(cases, async ([command, flag]) => {
      const { status, output } = await run(project, home, [command, flag]);
      if (status !== 0 || !output.trim()) failures.push(`${command} ${flag}: exit ${status}`);
      if (flag === '--version' && !/^\d+\.\d+\.\d+/.test(output.trim())) {
        failures.push(`${command} ${flag}: ${output.trim().slice(0, 80)}`);
      }
    });
    expect(failures).toEqual([]);
    expect(snapshot(project)).toEqual(before);
    expect(fs.readdirSync(home)).toEqual([]);
  }, 180000);

  test('file-changing commands refuse options they do not implement', async () => {
    const failures = [];
    const cases = Object.keys(STRICT_COMMANDS).flatMap(command => [
      [command, '--bogus-flag'],
      [command, '--dryrun'],
      [command, '-z'],
    ]);
    cases.push(['uninstall', 'other-project'], ['init', 'other-project'], ['hook', 'bogus']);
    cases.push(['uninstall', '--path='], ['hook', '--dry-run'], ['sync', '--dry-run']);
    await runAll(cases, async args => {
      const { status, output } = await run(project, home, args);
      if (status !== 1 || !/Nothing was changed/.test(output)) {
        failures.push(`${args.join(' ')}: exit ${status}`);
      }
    });
    expect(failures).toEqual([]);
    expect(snapshot(project)).toEqual(before);
  }, 120000);

  test('options written before the command cannot hide it from the checks', async () => {
    const failures = [];
    const cases = [
      [['--path', '.', 'uninstall', '--help'], 0],
      [['--path', '.', '--help', 'uninstall'], 0],
      [['--path', '.', 'uninstall', '--version'], 0],
      [['--path', '.', 'uninstall', '--dryrun'], 1],
      [['--file', 'x', 'uninstall', '--help'], 0],
      [['--profile', 'x', 'uninstall', '--bogus'], 1],
    ];
    await runAll(cases, async ([args, expected]) => {
      const { status } = await run(project, home, args);
      if (status !== expected) failures.push(`${args.join(' ')}: exit ${status}`);
    });
    expect(failures).toEqual([]);
    expect(snapshot(project)).toEqual(before);
  }, 60000);

  test('on/off options refuse a value instead of misreading it', async () => {
    const failures = [];
    const cases = [
      ['uninstall', '--dry-run=true'],
      ['update', '--dry-run=true'],
      ['init', '--force', '--dry-run=true'],
      ['init', '--force=false'],
      ['hook', '--uninstall=false'],
    ];
    await runAll(cases, async args => {
      const { status, output } = await run(project, home, args);
      if (status !== 1 || !/does not take a value/.test(output)) {
        failures.push(`${args.join(' ')}: exit ${status}`);
      }
    });
    expect(failures).toEqual([]);
    expect(snapshot(project)).toEqual(before);
    expect(inspectInvocation(['case', 'list', '--dry-run=true']).action).toBe('reject');
  }, 60000);

  test('the standalone adapter follows the same rules', async () => {
    expect((await run(project, home, ['--help'], ADAPTER)).output).toMatch(/^Usage:/);
    expect((await run(project, home, ['claude', '--bogus'], ADAPTER)).status).toBe(1);
    expect(snapshot(project)).toEqual(before);
  });

  test('valid invocations and command-specific help still reach the command', () => {
    for (const args of [
      ['init', '--path', 'dir', '--force', '--skip-update-check'],
      ['init', '--minimal', '--dry-run'],
      ['uninstall', '--path=dir', '--dry-run'],
      ['sync', '--quiet', 'dir'],
      ['graph', 'dir'],
      ['learn', '--head'],
      ['learn', '--approve', 'proposal-id', '--approver=me'],
      ['evolve', 'my-skill', '--harness-cmd', 'npm test', '--dry-run'],
      ['guardrail', '--file', 'output.md', '--json'],
      ['guardrail', '--scan'],
      ['compile', '--skills', 'a,b'],
      ['evolve', '--strategy', 'fast'],
      ['learn', '--approve=proposal-id'],
      ['--path', 'dir', 'uninstall', '--dry-run'],
      ['memory', 'recall', '--help'],
      ['memory', '--help'],
      ['sync', '--help'],
      ['memory', 'store', 'key', 'value', '--type', 'semantic'],
      ['mutate', '--', '--help'],
      ['--quiet', 'init'],
      ['no-such-command', '--help'],
    ]) {
      expect({ args, ...inspectInvocation(args) }).toEqual({ args, action: 'run' });
    }
  });

  test('a help flag after a real subcommand is answered without running it', () => {
    for (const args of [
      ['memory', 'store', 'key', 'value', '--help'],
      ['marathon', 'init', 'goal', '--help'],
      ['--help', 'uninstall'],
    ]) {
      expect(inspectInvocation(args).action).toBe('help');
    }
  });
});
