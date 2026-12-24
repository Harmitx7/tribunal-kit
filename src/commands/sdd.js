'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { c, err, log } = require('../utils/logger');
const { assertWithinRoot } = require('../security/boundary');

function getOption(args, names) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    for (const name of names) {
      if (arg === name) return args[i + 1] || null;
      if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
    }
  }
  return null;
}

function findRepoRoot() {
  try {
    const gitRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (gitRoot && fs.existsSync(gitRoot)) {
      return gitRoot;
    }
  } catch {
    // Ignore git error and fallback to directory walk
  }

  let current = process.cwd();
  while (true) {
    if (fs.existsSync(path.join(current, '.git'))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return process.cwd();
}

function isMatchingTaskHeading(headingText, taskNum) {
  const prefix = `task ${taskNum}`;
  const lower = String(headingText || '').toLowerCase();
  if (lower === prefix) return true;
  if (lower.startsWith(prefix)) {
    const rest = lower.slice(prefix.length);
    return rest.length === 0 || !/^\d/.test(rest[0]);
  }
  return false;
}

function resolveSafeOutFile(outFile) {
  const repoRoot = findRepoRoot();
  const target = assertWithinRoot(repoRoot, outFile);
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
    throw new Error(`Path security violation: Output target cannot be a directory: ${outFile}`);
  }
  return target;
}

function sddWorkspace(planFile) {
  if (!planFile) {
    throw new Error('Missing required argument: --plan <plan_file>');
  }
  const resolvedPlan = path.resolve(process.cwd(), planFile);
  if (!fs.existsSync(resolvedPlan)) {
    throw new Error(`Plan file not found: ${planFile}`);
  }

  const fileStem = path.parse(resolvedPlan).name;
  if (!fileStem || fileStem === '.' || fileStem === '..' || /[/\\]/.test(fileStem)) {
    throw new Error(`Invalid workspace name derived from: ${planFile}`);
  }
  const repoRoot = findRepoRoot();
  const base = path.join(repoRoot, '.tribunal', 'sdd');
  const workspace = assertWithinRoot(base, path.join(base, fileStem));

  fs.mkdirSync(workspace, { recursive: true });

  const gitignorePath = path.join(base, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    fs.writeFileSync(gitignorePath, '*\n', 'utf8');
  }

  return workspace;
}

function sddBrief(planFile, taskNum, outFile) {
  if (!planFile) throw new Error('Missing required argument: --plan <plan_file>');
  if (taskNum === null || taskNum === undefined || isNaN(taskNum)) {
    throw new Error('Missing required argument: --task <number>');
  }

  const resolvedPlan = path.resolve(process.cwd(), planFile);
  if (!fs.existsSync(resolvedPlan)) {
    throw new Error(`Plan file not found: ${planFile}`);
  }

  const content = fs.readFileSync(resolvedPlan, 'utf8');
  const lines = content.split(/\r?\n/);

  let targetOut;
  if (outFile) {
    targetOut = resolveSafeOutFile(outFile);
  } else {
    const ws = sddWorkspace(planFile);
    targetOut = path.join(ws, `task-${taskNum}-brief.md`);
  }

  let inTargetTask = false;
  let inCodeBlock = false;
  const extractedLines = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) {
      inCodeBlock = !inCodeBlock;
    }

    if (!inCodeBlock && trimmed.startsWith('#')) {
      const headingText = trimmed.replace(/^#+\s*/, '').trim();
      if (isMatchingTaskHeading(headingText, taskNum)) {
        inTargetTask = true;
        extractedLines.push(line);
        continue;
      } else if (inTargetTask && headingText.toLowerCase().startsWith('task ')) {
        break;
      }
    }

    if (inTargetTask) {
      extractedLines.push(line);
    }
  }

  if (extractedLines.length === 0) {
    throw new Error(
      `Task ${taskNum} not found in ${planFile} (no heading matching 'Task ${taskNum}')`,
    );
  }

  const briefContent = extractedLines.join('\n') + '\n';
  fs.mkdirSync(path.dirname(targetOut), { recursive: true });
  fs.writeFileSync(targetOut, briefContent, 'utf8');

  return targetOut;
}

function sddScratchpad(planFile, taskNum, outFile) {
  if (!planFile) throw new Error('Missing required argument: --plan <plan_file>');
  if (taskNum === null || taskNum === undefined || isNaN(taskNum)) {
    throw new Error('Missing required argument: --task <number>');
  }

  let targetOut;
  if (outFile) {
    targetOut = resolveSafeOutFile(outFile);
  } else {
    const ws = sddWorkspace(planFile);
    targetOut = path.join(ws, `task-${taskNum}-scratchpad.md`);
  }

  if (!fs.existsSync(targetOut)) {
    const content = `# Scratchpad - Task ${taskNum}\n\n## 1. Goal\n\n## 2. Execution Plan\n\n## 3. Current Context\n\n## 4. Attempt Log\n`;
    fs.mkdirSync(path.dirname(targetOut), { recursive: true });
    fs.writeFileSync(targetOut, content, 'utf8');
  }

  return targetOut;
}

function sddDiff(planFile, base, head, outFile) {
  if (!planFile) throw new Error('Missing required argument: --plan <plan_file>');
  if (!base) throw new Error('Missing required argument: --base <revision>');
  if (!head) throw new Error('Missing required argument: --head <revision>');

  if (typeof base !== 'string' || base.startsWith('-')) {
    throw new Error(`Security Violation: Invalid BASE git revision: ${base}`);
  }
  if (typeof head !== 'string' || head.startsWith('-')) {
    throw new Error(`Security Violation: Invalid HEAD git revision: ${head}`);
  }

  // SECURITY: Use execFileSync with argument arrays and -- to prevent option/command injection
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', '--', `${base}^{commit}`], {
      stdio: 'ignore',
    });
  } catch {
    throw new Error(`Invalid BASE git revision: ${base}`);
  }

  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', '--', `${head}^{commit}`], {
      stdio: 'ignore',
    });
  } catch {
    throw new Error(`Invalid HEAD git revision: ${head}`);
  }

  let targetOut;
  if (outFile) {
    targetOut = resolveSafeOutFile(outFile);
  } else {
    const ws = sddWorkspace(planFile);
    const shortBase = base.length > 7 ? base.slice(0, 7) : base;
    const shortHead = head.length > 7 ? head.slice(0, 7) : head;
    targetOut = path.join(ws, `review-${shortBase}..${shortHead}.diff`);
  }

  const diffContent = execFileSync('git', ['diff', '--', `${base}..${head}`], {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });

  fs.mkdirSync(path.dirname(targetOut), { recursive: true });
  fs.writeFileSync(targetOut, diffContent, 'utf8');

  return targetOut;
}

async function cmdSdd(flags = {}, processArgs = process.argv, quiet = false) {
  const args = Array.isArray(processArgs) ? processArgs.slice(3) : [];
  const isQuiet = Boolean(
    quiet || (flags && (flags.quiet || flags.q)) || args.includes('--quiet') || args.includes('-q'),
  );
  const subcommand = args.find(a => !a.startsWith('-')) || 'help';

  if (subcommand === 'help' || subcommand === '--help' || subcommand === '-h') {
    if (!isQuiet) {
      log(c('cyan', '  Subagent-Driven Development (SDD) — Commands'));
      log(`  ${c('gray', '─'.repeat(45))}`);
      log(
        `  ${c('cyan', 'sdd workspace'.padEnd(20))} ${c('gray', 'Ensure plan-scoped workspace (.tribunal/sdd/<slug>)')}`,
      );
      log(
        `  ${c('cyan', 'sdd brief'.padEnd(20))} ${c('gray', 'Extract task brief out-of-band (--plan, --task, [--out])')}`,
      );
      log(
        `  ${c('cyan', 'sdd scratchpad'.padEnd(20))} ${c('gray', 'Initialize task scratchpad (--plan, --task, [--out])')}`,
      );
      log(
        `  ${c('cyan', 'sdd diff'.padEnd(20))} ${c('gray', 'Generate diff package (--plan, --base, --head, [--out])')}`,
      );
    }
    return;
  }

  const planArg = getOption(args, ['--plan', '-p']) || (flags && flags.plan) || args[1];
  const outArg = getOption(args, ['--out', '-o']) || (flags && flags.out) || null;

  try {
    if (subcommand === 'workspace') {
      const ws = sddWorkspace(planArg);
      if (!isQuiet) log(c('green', `✔ SDD Workspace: ${ws}`));
      return;
    }

    if (subcommand === 'brief') {
      const taskRaw = getOption(args, ['--task', '-t']) || (flags && flags.task);
      const taskNum =
        taskRaw !== null && taskRaw !== undefined ? parseInt(String(taskRaw), 10) : null;
      const briefPath = sddBrief(planArg, taskNum, outArg);
      if (!isQuiet) log(c('green', `✔ SDD Task Brief: ${briefPath}`));
      return;
    }

    if (subcommand === 'scratchpad') {
      const taskRaw = getOption(args, ['--task', '-t']) || (flags && flags.task);
      const taskNum =
        taskRaw !== null && taskRaw !== undefined ? parseInt(String(taskRaw), 10) : null;
      const scratchpadPath = sddScratchpad(planArg, taskNum, outArg);
      if (!isQuiet) log(c('green', `✔ SDD Task Scratchpad: ${scratchpadPath}`));
      return;
    }

    if (subcommand === 'diff') {
      const base = getOption(args, ['--base']) || (flags && flags.base);
      const head = getOption(args, ['--head']) || (flags && flags.head);
      const diffPath = sddDiff(planArg, base, head, outArg);
      if (!isQuiet) log(c('green', `✔ SDD Diff Package: ${diffPath}`));
      return;
    }

    err(`Unknown SDD subcommand: "${subcommand}"`);
    process.exit(1);
  } catch (error) {
    err(error.message);
    process.exit(1);
  }
}

module.exports = {
  cmdSdd,
  sddWorkspace,
  sddBrief,
  sddScratchpad,
  sddDiff,
};
