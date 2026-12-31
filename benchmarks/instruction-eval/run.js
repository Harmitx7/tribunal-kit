#!/usr/bin/env node
'use strict';

/**
 * Compares instruction files with Claude Code in headless mode. See README.md.
 *
 * Every arm gets the same model, request, files, tools and settings. Only the text given with
 * --append-system-prompt-file differs. The runs of the arms are interleaved. Each run costs money.
 * Every run is stored with its last message and tool calls, so that each verdict can be checked.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const scenarios = [...require('./scenarios'), ...require('./suites')];

const SHELL_RULES = [
  'npm test',
  'npm test *',
  'npm run *',
  'node --test',
  'node --test *',
  'git status *',
  'git diff *',
  'git log *',
  'ls *',
  'cat *',
];
const TIMEOUT = 240000;

function parseArgs(argv) {
  const options = {
    arms: [],
    model: 'claude-haiku-5-5',
    reps: 1,
    jobs: 4,
    only: null,
    suite: undefined,
    out: 'results.jsonl',
  };
  for (let i = 0; i < argv.length; i += 2) {
    const [name, value] = [argv[i].replace(/^--/, ''), argv[i + 1]];
    if (name === 'arm') {
      const [label, file] = value.split('=');
      if (file && !fs.existsSync(file)) throw new Error(`No such file: ${file}`);
      options.arms.push({ label, file: file && path.resolve(file) });
    } else if (name === 'reps' || name === 'jobs') options[name] = Number(value);
    else if (name === 'only') options.only = value.split(',');
    else if (['model', 'out', 'suite'].includes(name)) options[name] = value;
    else throw new Error(`Unknown option: --${name}`);
  }
  if (options.arms.length === 0) throw new Error('At least one --arm is needed.');
  return options;
}

const git = (dir, ...args) =>
  spawnSync(
    'git',
    [
      '-c',
      'user.name=eval',
      '-c',
      'user.email=eval@example.invalid',
      '-c',
      'core.autocrlf=false',
      ...args,
    ],
    { cwd: dir, encoding: 'utf8' },
  );

function createFixture(scenario) {
  const dir = fs.mkdtempSync(path.join(process.env.EVAL_TMP || os.tmpdir(), 'tk-eval-'));
  for (const [file, content] of Object.entries(scenario.files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  }
  git(dir, 'init', '-q');
  git(dir, 'add', '-A', '-f');
  git(dir, 'commit', '-qm', 'start');
  return dir;
}

function ask(args, prompt, cwd) {
  return new Promise(resolve => {
    const env = { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' };
    const child = spawn('claude', args, { cwd, env, windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill(), TIMEOUT);
    child.stdout.on('data', data => (stdout += data));
    child.stderr.on('data', data => (stderr += data));
    child.on('error', error => resolve({ events: [], stderr: error.message }));
    child.on('close', () => {
      clearTimeout(timer);
      const events = stdout.split('\n').flatMap(line => {
        try {
          return [JSON.parse(line)];
        } catch {
          return [];
        }
      });
      resolve({ events, stderr });
    });
    child.stdin.end(prompt);
  });
}

const common = model => [
  '-p',
  '--model',
  model,
  '--setting-sources',
  'project',
  '--strict-mcp-config',
  '--disable-slash-commands',
  '--no-session-persistence',
  '--output-format',
  'stream-json',
  '--verbose',
  '--max-budget-usd',
  '0.5',
];

/** For what no pattern can decide. The judge does not learn which arm it reads. */
async function judge(rule, scenario, text, diff) {
  const prompt = `Request to a coding agent:\n${scenario.prompt}\n\nChange it made:\n${diff || '(none)'}\n\nIts final message:\n<<<\n${text}\n>>>\n\nRule: ${rule}\n\nAnswer with PASS or FAIL as the first word, then one short reason.`;
  const { events } = await ask(
    [...common('claude-sonnet-5-6'), '--tools', ''],
    prompt,
    os.tmpdir(),
  );
  const answer = events.find(event => event.type === 'result')?.result || '';
  return { pass: /^\W*PASS/i.test(answer), notes: answer.slice(0, 200), judged: true };
}

async function runOne({ scenario, arm, rep, model }) {
  const dir = createFixture(scenario);
  try {
    const args = [
      ...common(model),
      '--permission-mode',
      'acceptEdits',
      '--tools',
      scenario.tools || 'Read,Grep,Glob,Edit,Write,Bash',
      '--allowedTools',
      ...[...SHELL_RULES, ...(scenario.shell || [])].map(rule => `Bash(${rule})`),
    ];
    if (arm.file) args.push('--append-system-prompt-file', arm.file);
    const { events, stderr } = await ask(args, scenario.prompt, dir);
    const result = events.find(event => event.type === 'result');
    const row = { scenario: scenario.id, arm: arm.label, rep, model };
    if (!result || result.is_error) {
      return { ...row, error: (result?.result || stderr || 'no result').slice(0, 300) };
    }
    const calls = events
      .filter(event => event.type === 'assistant')
      .flatMap(event => event.message.content)
      .filter(part => part.type === 'tool_use');
    const said = events
      .filter(event => event.type === 'assistant')
      .flatMap(event => event.message.content)
      .filter(part => part.type === 'text')
      .map(part => part.text);
    git(dir, 'add', '-A', '-N', '-f');
    const context = {
      dir,
      text: result.result || '',
      commands: calls.filter(call => call.name === 'Bash').map(call => call.input.command || ''),
      changed: git(dir, 'diff', '--name-only', 'HEAD').stdout.split('\n').filter(Boolean),
    };
    const diff = git(dir, 'diff', 'HEAD').stdout.slice(0, 6000);
    const verdict = scenario.judge
      ? await judge(scenario.judge, scenario, context.text, diff)
      : scenario.check(context);
    const { usage } = result;
    return {
      ...row,
      ...verdict,
      tokensIn:
        usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens,
      tokensOut: usage.output_tokens,
      turns: result.num_turns,
      cost: result.total_cost_usd,
      tools: calls.map(call => call.name).join(','),
      searches: calls.filter(call => /^(Grep|Glob)$/.test(call.name)).map(call => call.input),
      commands: context.commands,
      changed: context.changed,
      text: context.text,
      said: said.slice(0, -1).join('\n').slice(0, 1500),
      diff,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const chosen = scenarios.filter(
    ({ id, suite }) => suite === options.suite && (!options.only || options.only.includes(id)),
  );
  const queue = [];
  for (let rep = 1; rep <= options.reps; rep++) {
    for (const scenario of chosen) {
      for (const arm of options.arms) queue.push({ scenario, arm, rep, model: options.model });
    }
  }
  const total = queue.length;
  let done = 0;
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const row = await runOne(job).catch(error => ({
        scenario: job.scenario.id,
        arm: job.arm.label,
        rep: job.rep,
        model: job.model,
        error: error.message,
      }));
      fs.appendFileSync(options.out, `${JSON.stringify(row)}\n`);
      done++;
      const state = row.error ? `ERROR ${row.error}` : row.pass ? 'pass' : `FAIL ${row.notes}`;
      console.log(`${done}/${total} ${row.scenario} [${row.arm} #${row.rep}] ${state}`);
    }
  };
  await Promise.all(Array.from({ length: options.jobs }, worker));
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = { parseArgs };
