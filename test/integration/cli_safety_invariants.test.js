'use strict';

// Safety guarantees that must hold for every equivalent way to call a command, not only
// for the exact forms from past bug reports.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { inspectInvocation, COMMAND_SUMMARIES } = require('../../src/utils/cli_contract');
const { parseArgs } = require('../../src/cli');

const ROOT = path.resolve(__dirname, '../..');
const WRAPPER = path.join(ROOT, 'bin', 'wrapper.js');
const LINK = process.platform === 'win32' ? 'junction' : 'dir';
const PREVIEW_COMMANDS = ['init', 'update', 'uninstall', 'learn', 'evolve', 'auto-tune'];
const COMMANDS = Object.keys(COMMAND_SUMMARIES);

function snapshot(dir) {
  const files = {};
  (function walk(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      const rel = path.relative(dir, full);
      if (entry.isSymbolicLink()) files[rel] = 'LINK';
      else if (entry.isDirectory()) {
        files[rel] = 'DIR';
        walk(full);
      } else files[rel] = fs.readFileSync(full, 'latin1');
    }
  })(dir);
  return files;
}

describe('which command an invocation starts', () => {
  const befores = [
    [],
    [''],
    ['--quiet'],
    ['--path', 'uninstall'],
    ['--path=x', ''],
    ['--profile', 'init', '--json'],
    ['--file', 'a', '--target', 'b'],
  ];

  test('the checks and the parser always agree', () => {
    const { VALUE_FLAGS } = require('../../src/utils/cli_contract');
    const prefixes = [...befores, ...[...VALUE_FLAGS].map(name => [`--${name}`, '3'])];
    const disagreements = [];
    for (const command of COMMANDS) {
      for (const before of prefixes) {
        const parsed = parseArgs(['node', 'tk', ...before, command]).command;
        const checked = inspectInvocation([...before, command, '--dry-run=true']).command;
        if (parsed !== command || checked !== command) {
          disagreements.push([before, command, parsed, checked]);
        }
      }
    }
    expect(disagreements).toEqual([]);
  });

  test('help and version win over everything else, in any position', () => {
    const failures = [];
    for (const command of COMMANDS) {
      for (const before of befores) {
        for (const flag of ['--help', '-h', '--version', '-v']) {
          for (const args of [
            [...before, flag, command, '--force'],
            [...before, command, '--force', flag],
            [...before, command, '--dry-run', '--bogus', flag],
          ]) {
            const { action } = inspectInvocation(args);
            if (action !== (flag.includes('h') ? 'help' : 'version')) failures.push([args, action]);
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });

  test('--dry-run is refused in any position by commands without a preview', () => {
    const accepted = new Set();
    for (const command of COMMANDS) {
      for (const args of [
        [command, '--dry-run'],
        ['--dry-run', command],
        ['--path', '.', '--dry-run', command],
        [command, 'store', 'x', '--dryRun'],
      ]) {
        if (inspectInvocation(args).action !== 'reject') accepted.add(command);
      }
    }
    expect([...accepted].sort()).toEqual([...PREVIEW_COMMANDS].sort());
    expect(inspectInvocation(['mutate', '--', 'npm', 'test', '--dry-run']).action).toBe('run');
  });

  test('--path is refused where it would be ignored', () => {
    for (const command of [
      'autopilot',
      'deconstruct',
      'heal',
      'review',
      'sdd',
      'understand',
      'tribunal-understand',
      'intelligence',
      'cases',
      'similar',
      'failures',
      'risk',
      'review-plan',
      'evidence-plan',
      'reviewer-stats',
      'governance-drift',
      'simulate-policy',
      'policy-proposals',
      'browse',
      'audit-web',
      'compare-web',
      'system1',
      'activity',
      'mcp',
      'compile',
    ]) {
      expect(inspectInvocation([command, '--path', 'other']).action).toBe('reject');
      expect(inspectInvocation(['--path=other', command]).action).toBe('reject');
    }
    for (const args of [
      ['sync', 'a', 'b'],
      ['graph', 'a', '--path', 'b'],
      ['sync', '--path=b', 'a'],
    ]) {
      expect(inspectInvocation(args).action).toBe('reject');
    }
    for (const command of ['memory', 'contract', 'status', 'case', 'dag-schedule']) {
      expect(inspectInvocation([command, '--path', 'other']).action).toBe('run');
    }
  });
});

describe('effects on real projects', () => {
  let base;
  let template;
  let count = 0;

  const run = (cwd, args, script = WRAPPER) =>
    new Promise(resolve => {
      const home = path.join(base, 'home');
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
      const timer = setTimeout(() => child.kill(), 60000);
      child.on('close', status => {
        clearTimeout(timer);
        resolve({ status, output });
      });
    });

  // Two installed projects side by side, so acting on the wrong one is visible.
  const projects = (folder = 'project') => {
    const dir = path.join(base, `case-${count++}`);
    const project = path.join(dir, folder);
    const other = path.join(dir, 'other');
    for (const target of [project, other]) {
      // Copied under an ASCII name first: fs.cpSync itself fails on other names (Node 22, Windows).
      const staged = path.join(base, `staged-${count++}`);
      fs.cpSync(template, staged, { recursive: true });
      fs.mkdirSync(dir, { recursive: true });
      fs.renameSync(staged, target);
      fs.writeFileSync(
        path.join(target, 'CLAUDE.md'),
        `instructions of ${path.basename(target)}\n`,
      );
    }
    return { dir, project, other };
  };

  const write = (file, content) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const holds = (dir, content) => Object.values(snapshot(dir)).includes(content);

  beforeAll(async () => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-invariants-'));
    fs.mkdirSync(path.join(base, 'home'));
    // Built under an ASCII name with a small .agent/, then copied for every case.
    template = path.join(base, 'template');
    fs.mkdirSync(template);
    write(
      path.join(template, 'package.json'),
      '{"name":"fixture","version":"1.0.0","scripts":{"test":"node -e 0"}}',
    );
    const installed = await run(template, ['init', '--minimal', '--quiet']);
    if (installed.status !== 0) throw new Error(installed.output);
    write(
      path.join(template, '.agent/skills/project-idioms/SKILL.md'),
      '# Idioms\n\n- Always validate input at every boundary\n',
    );
    write(
      path.join(template, '.agent/evolution/proposals/p-1.json'),
      JSON.stringify({
        proposal_id: 'p-1',
        status: 'PROPOSED',
        target: 'project-idioms',
        risk: 'low',
      }),
    );
    write(path.join(template, '.agent/agents/debugger.md'), 'edited by the user\n');
    write(path.join(template, 'a.js'), 'module.exports = 1;\n');
    const git = (...args) =>
      spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
        cwd: template,
      });
    git('init', '-q');
    git('add', '.');
    git('commit', '-qm', 'one');
    write(path.join(template, 'a.js'), 'module.exports = 2;\n');
  }, 60000);

  afterAll(async () => {
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }, 60000);

  test.concurrent.each([
    [['init', '--dry-run']],
    [['init', '--force', '--dry-run']],
    [['--dry-run', 'update', '--minimal']],
    [['update', '--dry-run', '--quiet']],
    [['uninstall', '--dry-run', '--force']],
    [['--dry-run', 'uninstall']],
    [['learn', '--dry-run']],
    [['learn', '--head', '--dry-run']],
    [['evolve', '--target', 'project-idioms', '--rounds', '1', '--dry-run']],
    [
      [
        'evolve',
        '--target',
        'project-idioms',
        '--rounds',
        '1',
        '--harness-cmd',
        'node -e 0',
        '--dry-run',
      ],
    ],
    [
      [
        '--dry-run',
        'evolve',
        '--target',
        'project-idioms',
        '--no-sandbox',
        '--auto-promote',
        '--rounds',
        '1',
      ],
    ],
  ])(
    'preview %j changes nothing, here or through --path',
    async args => {
      const { dir, project, other } = projects();
      const before = snapshot(dir);
      const here = await run(project, args);
      expect({ status: here.status, output: here.output.slice(-300) }).toMatchObject({ status: 0 });
      expect((await run(project, [...args, '--path', other])).status).toBe(0);
      expect(snapshot(dir)).toEqual(before);
    },
    90000,
  );

  test('preview of a first install creates nothing', async () => {
    const project = path.join(base, 'empty');
    fs.mkdirSync(project);
    const env = snapshot(path.join(base, 'home'));
    for (const args of [
      ['init', '--dry-run'],
      ['--dry-run', 'init', '--minimal', '--quiet'],
    ]) {
      expect((await run(project, args)).status).toBe(0);
    }
    expect(fs.readdirSync(project)).toEqual([]);
    expect(snapshot(path.join(base, 'home'))).toEqual(env);
  }, 60000);

  test.concurrent.each([
    [['sdd', '--help', 'workspace', '--plan', 'plan.md']],
    [['sdd', '-h', 'brief', '--plan', 'plan.md', '--task', '1']],
    [['sdd', '--quiet', '--help', 'workspace', '--plan', 'plan.md']],
    [['--path', 'workspace', 'sdd', '--help', 'brief']],
    [['memory', '--help', 'store', '--type', 'semantic', '--content', 'x']],
    [['memory', 'recall', '-h', 'store']],
    [['case', '--help', 'add']],
    [['marathon', '--help', 'start', 'x']],
    [['sync', '--help', '../other']],
  ])(
    '%j only prints help',
    async args => {
      const { dir, project } = projects();
      write(path.join(project, 'plan.md'), '# Plan\n\n## Task 1: one\n\nText\n');
      const before = snapshot(dir);
      const { status, output } = await run(project, args);
      expect(status).toBe(0);
      expect(output).toMatch(/usage|commands/i);
      expect(snapshot(dir)).toEqual(before);
    },
    60000,
  );

  test('previews do not check for updates, which would use the network and write a cache', async () => {
    const preload = path.join(base, 'record-network.js');
    const record = path.join(base, 'network.txt');
    write(
      preload,
      `for (const m of ['http', 'https']) for (const f of ['get', 'request']) {
        require(m)[f] = () => {
          require('fs').writeFileSync(${JSON.stringify(record)}, 'used');
          throw new Error('no network in this test');
        };
      }`,
    );
    const { project } = projects();
    const start = (...args) =>
      spawnSync(process.execPath, ['--require', preload, WRAPPER, ...args], {
        cwd: project,
        env: {
          ...process.env,
          HOME: path.join(base, 'home'),
          USERPROFILE: path.join(base, 'home'),
          TK_SKIP_UPDATE_CHECK: '',
          TRIBUNAL_FORCE_JS: '1',
        },
      });
    for (const args of [
      ['init', '--dry-run'],
      ['--dry-run', 'update'],
      ['init', '--force', '--dry-run'],
    ]) {
      start(...args);
      expect(fs.existsSync(record)).toBe(false);
    }
    start('init', '--force', '--minimal');
    expect(fs.existsSync(record)).toBe(true);
  }, 90000);

  test('an option value that names a command is not mistaken for the command', async () => {
    const { dir, project } = projects();
    const before = snapshot(dir);
    const args = ['--path', 'context-broker', 'uninstall', '--js', '--help'];
    expect((await run(project, args)).output).toMatch(/^Usage: tribunal-kit uninstall/);
    expect(snapshot(dir)).toEqual(before);
  }, 30000);

  test.concurrent.each([
    [['learn', '--approve=p-1', '--dry-run']],
    [['learn', '--dry-run', '--reject=p-1']],
    [['memory', 'store', '--type', 'semantic', '--content', 'x', '--dry-run']],
    [['contract', 'init', '--dry-run']],
    [['rsi', 'freeze', '--dry-run']],
    [['', 'uninstall', '--dryrun']],
    [['--path', '.', '', 'uninstall', '--bogus']],
  ])(
    '%j is refused before anything changes',
    async args => {
      const { dir, project } = projects();
      const before = snapshot(dir);
      const { status, output } = await run(project, args);
      expect(status).toBe(1);
      expect(output).toContain('Nothing was changed');
      expect(snapshot(dir)).toEqual(before);
    },
    60000,
  );

  test.concurrent.each([
    [['sync', '../other']],
    [['sync', '--quiet', '../other']],
    [['--quiet', 'sync', '--json', '../other']],
    [['sync', '--path', '../other', '--quiet']],
    [['--path=../other', 'sync']],
    [['uninstall', '--path', '../other']],
    [['--path', '../other', 'uninstall']],
  ])(
    '%j acts only on the project it names',
    async args => {
      const { project, other } = projects();
      // Gives sync something to write in both, so that a wrong choice shows.
      for (const dir of [project, other]) fs.rmSync(path.join(dir, '.cursorrules'), { force: true });
      const before = snapshot(project);
      const otherBefore = snapshot(other);
      expect((await run(project, args)).status).toBe(0);
      expect(snapshot(project)).toEqual(before);
      expect(snapshot(other)).not.toEqual(otherBefore);
    },
    60000,
  );

  test.concurrent.each([
    [['init', '--force', '--minimal']],
    [['update']],
    [['init', '--minimal', '--path', '.', '--force']],
  ])(
    '%j refuses an .agent/ folder that is linked outside the project',
    async args => {
      const { dir, project } = projects();
      const outside = path.join(dir, 'outside');
      fs.renameSync(path.join(project, '.agent'), outside);
      fs.symlinkSync(outside, path.join(project, '.agent'), LINK);
      const before = snapshot(dir);
      expect((await run(project, args)).status).toBe(1);
      expect(snapshot(dir)).toEqual(before);
    },
    60000,
  );

  test('a first install refuses an .agent link whose target does not exist yet', async () => {
    const dir = path.join(base, 'dangling');
    const project = path.join(dir, 'project');
    fs.mkdirSync(project, { recursive: true });
    fs.symlinkSync(path.join(dir, 'outside'), path.join(project, '.agent'), LINK);
    expect((await run(project, ['init', '--minimal'])).status).toBe(1);
    expect(fs.existsSync(path.join(dir, 'outside'))).toBe(false);
    expect(fs.readdirSync(project)).toEqual(['.agent']);
  }, 60000);

  test('an .agent link inside the same project still updates', async () => {
    const { project } = projects();
    fs.renameSync(path.join(project, '.agent'), path.join(project, 'kit'));
    fs.symlinkSync(path.join(project, 'kit'), path.join(project, '.agent'), LINK);
    expect((await run(project, ['init', '--force', '--minimal', '--quiet'])).status).toBe(0);
  }, 60000);

  const expectRecoverable = async (args, file) => {
    // Accented on purpose: recovery must not depend on ASCII paths.
    const { project } = projects('José projet');
    const mine = `// my own ${file}\n`;
    write(path.join(project, file), mine);
    expect((await run(project, args)).status).toBe(0);
    // Without a replacement, the recovery checks below would prove nothing.
    if (args[0] !== 'init') {
      expect(fs.readFileSync(path.join(project, file), 'utf8')).not.toBe(mine);
    }
    expect(holds(project, mine)).toBe(true);
    const removed = await run(project, ['uninstall']);
    expect({ status: removed.status, output: removed.output.slice(-300) }).toMatchObject({
      status: 0,
    });
    expect(fs.existsSync(path.join(project, '.agent'))).toBe(false);
    expect(holds(project, mine)).toBe(true);
    expect(fs.readdirSync(path.dirname(project)).sort()).toEqual(['José projet', 'other']);
  };

  test.concurrent.each([
    [['compile', '--target', 'CLAUDE.md'], 'CLAUDE.md'],
    [['compile', '--target', 'claude'], '.claude/CLAUDE.md'],
    [['compile', '--target=claude'], '.claude.json'],
    [['compile', '--target', 'aider'], 'CONVENTIONS.md'],
    [['compile', '--target', 'aider'], '.aider.conf.yml'],
    [['adapt', 'aider'], 'CONVENTIONS.md'],
    [['adapt', 'claude'], '.claude/mcp.json'],
    [['adapt', 'claude'], '.claude/CLAUDE.md'],
    [['adapt', 'codex'], 'AGENTS.md'],
    [['adapt', 'gemini-cli'], '.gemini/rules/GEMINI.md'],
    [['adapt', 'gemini-cli'], '.gemini/settings.json'],
    [['adapt', 'opencode'], '.opencode/rules.md'],
    [['adapt', 'copilot-cli'], '.github/copilot-instructions.md'],
    [['sync', '--force'], 'CLAUDE.md'],
    [['init', '--force', '--minimal'], 'CLAUDE.md'],
  ])('after %j the previous %s can be recovered, even after uninstall', expectRecoverable, 90000);

  test('adapt claude installs the packaged rules', async () => {
    const project = path.join(base, 'claude rules');
    fs.mkdirSync(project, { recursive: true });
    expect((await run(project, ['adapt', 'claude'])).status).toBe(0);
    const rules = fs.readFileSync(path.join(ROOT, '.agent/rules/kernel.md'), 'utf8');
    for (const file of ['.claude/CLAUDE.md', 'CLAUDE.md']) {
      expect(fs.readFileSync(path.join(project, file), 'utf8')).toContain(rules);
    }
  });

  test('adapt in a project without .agent/ keeps the original and does not fake an install', async () => {
    const project = path.join(base, 'plain');
    write(path.join(project, 'AGENTS.md'), 'mine\n');
    expect((await run(project, ['adapt', 'codex'])).status).toBe(0);
    expect(fs.existsSync(path.join(project, '.agent'))).toBe(false);
    expect(holds(project, 'mine\n')).toBe(true);
    expect(fs.readFileSync(path.join(project, 'AGENTS.md'), 'utf8')).not.toBe('mine\n');
  }, 60000);

  test.concurrent.each([
    [['compile', '--target', '../other/CLAUDE.md']],
    [['compile', '--file', '..\\other\\CLAUDE.md']],
    [['compile', '--target', 'linked/CLAUDE.md']],
    [['compile', '--target', 'linked/new/deep/rules.md']],
    [['compile', '--target', 'docs/ai/linked/rules.md']],
    [['adapt', 'copilot-cli']],
    [['adapt', 'gemini-cli']],
    [['adapt', 'opencode']],
    [['sync']],
  ])(
    '%j never writes outside the project',
    async args => {
      const { project, other } = projects();
      fs.symlinkSync(other, path.join(project, 'linked'), LINK);
      for (const name of ['docs', '.gemini', '.opencode']) {
        fs.rmSync(path.join(project, name), { recursive: true, force: true });
        fs.symlinkSync(other, path.join(project, name), LINK);
      }
      fs.rmSync(path.join(project, '.github'), { recursive: true, force: true });
      fs.symlinkSync(other, path.join(project, '.github'), LINK);
      const before = snapshot(other);
      const { status } = await run(project, args);
      if (process.platform === 'win32' || !args.join().includes('\\')) expect(status).not.toBe(0);
      expect(snapshot(other)).toEqual(before);
    },
    60000,
  );

  test('the proxy answers --version without creating its store', async () => {
    const home = path.join(base, 'home');
    const before = fs.readdirSync(home);
    const result = await run(base, ['--version'], path.join(ROOT, 'bin', 'tk-proxy.js'));
    expect(result.output.trim()).toMatch(/^\d+\.\d+\.\d+$/);
    expect(result.status).toBe(0);
    expect(fs.readdirSync(home)).toEqual(before);
  }, 30000);
});
