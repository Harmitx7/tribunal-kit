/**
 * Tribunal-Kit: Testing Patterns 2.0 (Mutation Engine)
 *
 * Safely mutates source code and runs tests to detect false positives.
 * Includes absolute safety net for file restoration.
 *
 * v2.1 — Context-aware mutations (skips strings/comments),
 *         line number reporting, configurable --max-mutants.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');
const { assertWithinRoot } = require('./_utils');

// ── Mutation Definitions ──────────────────────────────────────────────────────
const MUTATIONS = [
  { name: 'Strict Equality', pattern: /===/g, replacement: '!==' },
  { name: 'Strict Inequality', pattern: /!==/g, replacement: '===' },
  { name: 'Logical AND', pattern: /&&/g, replacement: '||' },
  { name: 'Logical OR', pattern: /\|\|/g, replacement: '&&' },
  { name: 'True -> False', pattern: /\btrue\b/g, replacement: 'false' },
  { name: 'False -> True', pattern: /\bfalse\b/g, replacement: 'true' },
  { name: 'Greater Than', pattern: /(?<!=)>(?!=)/g, replacement: '<' },
  { name: 'Less Than', pattern: /(?<!=)<(?!=)/g, replacement: '>' },
  {
    name: 'Return Early Removal',
    pattern: /\breturn\b/g,
    replacement: '/* return */',
  },
];

// ── Context-Aware Token Map ───────────────────────────────────────────────────
// Builds a boolean mask: true = "live code", false = "inside string or comment"
function buildCodeMask(source) {
  const mask = new Array(source.length).fill(true);
  let inString = false;
  let stringChar = '';
  let inBlockComment = false;
  let inLineComment = false;

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1] || '';

    if (inBlockComment) {
      mask[i] = false;
      if (ch === '*' && next === '/') {
        mask[i + 1] = false;
        inBlockComment = false;
        i++;
      }
      continue;
    }

    if (inLineComment) {
      mask[i] = false;
      if (ch === '\n') {
        inLineComment = false;
      }
      continue;
    }

    if (inString) {
      mask[i] = false;
      if (ch === '\\') {
        i++;
        if (i < source.length) mask[i] = false;
        continue;
      }
      if (ch === stringChar) {
        inString = false;
      }
      continue;
    }

    // Entering block comment
    if (ch === '/' && next === '*') {
      mask[i] = false;
      mask[i + 1] = false;
      inBlockComment = true;
      i++;
      continue;
    }

    // Entering line comment
    if (ch === '/' && next === '/') {
      mask[i] = false;
      mask[i + 1] = false;
      inLineComment = true;
      i++;
      continue;
    }

    // Entering string
    if (ch === '"' || ch === "'" || ch === '`') {
      mask[i] = false;
      inString = true;
      stringChar = ch;
      continue;
    }

    // Everything else is live code
    mask[i] = true;
  }

  return mask;
}

// ── Line Number Lookup ────────────────────────────────────────────────────────
function getLineNumber(source, charIndex) {
  let line = 1;
  for (let i = 0; i < charIndex && i < source.length; i++) {
    if (source[i] === '\n') line++;
  }
  return line;
}

// ── Safe Restore / Sandbox Cleanup Globals ────────────────────────────────────
let targetFile = null;
let originalContent = null;
let backupPath = null;
let activeSandbox = null;

function safeRestore() {
  if (activeSandbox) {
    const sb = activeSandbox;
    activeSandbox = null;
    try {
      if (sb.type === 'worktree' && sb.repoRoot && sb.sandboxPath) {
        try {
          execFileSync('git', ['worktree', 'remove', '--force', sb.sandboxPath], {
            cwd: sb.repoRoot,
            stdio: ['ignore', 'ignore', 'ignore'],
            windowsHide: true,
            timeout: 10000,
          });
        } catch {
          try {
            fs.rmSync(sb.sandboxPath, { recursive: true, force: true });
          } catch {}
        }
        try {
          execFileSync('git', ['worktree', 'prune'], {
            cwd: sb.repoRoot,
            stdio: ['ignore', 'ignore', 'ignore'],
            windowsHide: true,
            timeout: 5000,
          });
        } catch {}
      } else if (sb.sandboxPath && fs.existsSync(sb.sandboxPath)) {
        fs.rmSync(sb.sandboxPath, { recursive: true, force: true });
      }
    } catch {}
  }

  if (targetFile && originalContent) {
    try {
      fs.writeFileSync(targetFile, originalContent, 'utf-8');
    } catch {
      if (backupPath) {
        console.error(
          `[Tribunal] CRITICAL: Could not restore file. Manual backup at: ${backupPath}`,
        );
      }
    }
    if (backupPath && fs.existsSync(backupPath)) {
      try {
        fs.unlinkSync(backupPath);
      } catch {}
    }
  }
  targetFile = null;
  originalContent = null;
  backupPath = null;
}

function copyTreeFiltered(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'worktrees') {
      continue;
    }
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTreeFiltered(src, dst);
    } else if (entry.isFile()) {
      fs.copyFileSync(src, dst);
    }
  }
}

function linkNodeModules(srcRoot, dstRoot) {
  const srcNm = path.join(srcRoot, 'node_modules');
  const dstNm = path.join(dstRoot, 'node_modules');
  if (fs.existsSync(srcNm) && !fs.existsSync(dstNm)) {
    try {
      fs.symlinkSync(srcNm, dstNm, process.platform === 'win32' ? 'junction' : 'dir');
    } catch {}
  }
}

function createIsolatedMutationSandbox(hostCwd, hostTargetFile) {
  let repoRoot = null;
  try {
    const out = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: hostCwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: 5000,
    }).trim();
    if (out && fs.existsSync(out)) repoRoot = path.resolve(out);
  } catch {
    repoRoot = null;
  }

  const sandboxId = `mut-${crypto.randomBytes(6).toString('hex')}`;
  if (repoRoot) {
    // Git reports the real path, which differs if the folder was reached through another one.
    repoRoot = fs.realpathSync.native(repoRoot);
    const realCwd = fs.realpathSync.native(hostCwd);
    const realTargetFile = fs.realpathSync.native(hostTargetFile);
    assertWithinRoot(repoRoot, realTargetFile);
    assertWithinRoot(realCwd, realTargetFile);
    const relTarget = path.relative(repoRoot, realTargetFile);
    if (!relTarget.startsWith('..') && !path.isAbsolute(relTarget)) {
      const worktreeBase = path.join(repoRoot, '.tribunal', 'worktrees');
      fs.mkdirSync(worktreeBase, { recursive: true });
      const gitignorePath = path.join(worktreeBase, '.gitignore');
      if (!fs.existsSync(gitignorePath)) {
        fs.writeFileSync(gitignorePath, '*\n', 'utf8');
      }
      const worktreePath = assertWithinRoot(repoRoot, path.join(worktreeBase, sandboxId));
      const gitArgs = ['worktree', 'add', '--detach', worktreePath, 'HEAD'];
      if (process.platform === 'win32') gitArgs.unshift('-c', 'core.longpaths=true');
      execFileSync('git', gitArgs, {
        cwd: repoRoot,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        timeout: 15000,
      });
      linkNodeModules(repoRoot, worktreePath);

      // Sync uncommitted workspace files into the isolated worktree so current edits are tested
      try {
        const statusOut = execFileSync('git', ['status', '--porcelain', '-z'], {
          cwd: repoRoot,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true,
          timeout: 5000,
        });
        for (const record of statusOut.split('\0').filter(Boolean)) {
          const rel = record.slice(3).trim();
          if (!rel || rel.startsWith('.tribunal/worktrees') || rel.startsWith('node_modules')) continue;
          const srcPath = path.join(repoRoot, rel);
          const dstPath = path.join(worktreePath, rel);
          if (fs.existsSync(srcPath) && fs.statSync(srcPath).isFile()) {
            fs.mkdirSync(path.dirname(dstPath), { recursive: true });
            fs.copyFileSync(srcPath, dstPath);
          }
        }
      } catch {}

      const relCwd = path.relative(repoRoot, realCwd);
      const sandboxCwd = relCwd
        ? assertWithinRoot(worktreePath, path.join(worktreePath, relCwd))
        : worktreePath;
      const sandboxTargetFile = assertWithinRoot(worktreePath, path.join(worktreePath, relTarget));
      fs.mkdirSync(path.dirname(sandboxTargetFile), { recursive: true });
      fs.copyFileSync(realTargetFile, sandboxTargetFile);

      return {
        type: 'worktree',
        repoRoot,
        sandboxPath: worktreePath,
        sandboxCwd,
        sandboxTargetFile,
      };
    }
  }

  // Non-git workspace fallback: isolated temp directory copy (never mutates host files)
  const tmpSandbox = fs.mkdtempSync(path.join(os.tmpdir(), `tk-${sandboxId}-`));
  copyTreeFiltered(hostCwd, tmpSandbox);
  linkNodeModules(hostCwd, tmpSandbox);
  const relTarget = path.relative(hostCwd, hostTargetFile);
  const sandboxTargetFile = assertWithinRoot(tmpSandbox, path.join(tmpSandbox, relTarget));
  return {
    type: 'temp',
    repoRoot: null,
    sandboxPath: tmpSandbox,
    sandboxCwd: tmpSandbox,
    sandboxTargetFile,
  };
}

// 🛑 ABSOLUTE SAFETY NET (active in CLI mode; programmatic callers use try/finally + safeRestore)
if (require.main === module) {
  process.on('SIGINT', () => {
    safeRestore();
    console.error('\n[Tribunal] Mutation Engine aborted. Host files untouched; sandbox cleaned.');
    process.exit(1);
  });

  process.on('uncaughtException', err => {
    safeRestore();
    console.error('\n[Tribunal] Critical error. Host files untouched; sandbox cleaned.', err);
    process.exit(1);
  });
}

process.on('exit', safeRestore);

// ── CLI Argument Parsing ──────────────────────────────────────────────────────
function parseCliArgs(argv) {
  const args = argv.slice(2);
  let maxMutants = 5; // default per mutation type
  let fileToMutate = null;
  const testCommandParts = [];

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--max-mutants' && args[i + 1]) {
      maxMutants = parseInt(args[i + 1], 10) || 5;
      i++; // skip next
    } else if (!fileToMutate) {
      fileToMutate = args[i];
    } else {
      testCommandParts.push(args[i]);
    }
  }

  return { fileToMutate, testCommand: testCommandParts.join(' '), maxMutants };
}

// ── Main Engine ───────────────────────────────────────────────────────────────
function runMutationTesting(fileToMutate, testCommand, maxMutantsPerType, options = {}) {
  const hostCwd = options.cwd ? path.resolve(options.cwd) : process.cwd();
  const exitOnDone = options.exit !== false && require.main === module;

  if (!fileToMutate || typeof fileToMutate !== 'string' || fileToMutate.startsWith('-')) {
    console.error(`ERROR: Invalid target file: ${fileToMutate}`);
    if (exitOnDone) process.exit(1);
    throw new Error(`Invalid target file: ${fileToMutate}`);
  }

  let hostTargetFile;
  try {
    hostTargetFile = assertWithinRoot(hostCwd, fileToMutate);
  } catch (err) {
    console.error(`Security Violation: ${err.message}`);
    if (exitOnDone) process.exit(1);
    throw err;
  }

  if (!fs.existsSync(hostTargetFile)) {
    console.error(`ERROR: File not found: ${hostTargetFile}`);
    if (exitOnDone) process.exit(1);
    throw new Error(`File not found: ${hostTargetFile}`);
  }

  if (!testCommand || typeof testCommand !== 'string') {
    console.error(`ERROR: Invalid test command: ${testCommand}`);
    if (exitOnDone) process.exit(1);
    throw new Error(`Invalid test command: ${testCommand}`);
  }
  const SHELL_META_REGEX = /[;&|><$\\%^!"()\r\n]/;
  if (SHELL_META_REGEX.test(testCommand)) {
    console.error(
      `Security Violation: Shell metacharacters detected in test command: ${testCommand}`,
    );
    if (exitOnDone) process.exit(1);
    throw new Error(`Security Violation: Shell metacharacters detected in test command`);
  }

  const cmdArgs = testCommand.trim().split(/\s+/);
  const cmd = cmdArgs.shift();
  if (!cmd || cmd.startsWith('-')) {
    console.error(`ERROR: Invalid executable in test command: ${cmd}`);
    if (exitOnDone) process.exit(1);
    throw new Error(`Invalid executable in test command: ${cmd}`);
  }

  const baselineContent = fs.readFileSync(hostTargetFile, 'utf-8');
  activeSandbox = createIsolatedMutationSandbox(hostCwd, hostTargetFile);
  const sandboxTarget = activeSandbox.sandboxTargetFile;
  const sandboxCwd = activeSandbox.sandboxCwd;

  try {
    console.log(`\n━━━ Tribunal Mutation Engine v2.2 (Isolated Sandbox) ━━━`);
    console.log(`Target:       ${fileToMutate}`);
    console.log(`Sandbox:      ${activeSandbox.sandboxPath} (${activeSandbox.type})`);
    console.log(`Test cmd:     ${testCommand}`);
    console.log(`Max/type:     ${maxMutantsPerType}`);
    console.log(`\nExecuting baseline test run...`);

    const baseline = spawnSync(cmd, cmdArgs, {
      cwd: sandboxCwd,
      shell: false,
      stdio: 'pipe',
    });
    if (baseline.status !== 0) {
      console.error(`ERROR: Baseline test failed! Fix your tests before mutating.`);
      console.error((baseline.stderr || '').toString());
      if (exitOnDone) {
        safeRestore();
        process.exit(1);
      }
      throw new Error('Baseline test failed');
    }

    console.log(`Baseline passed. Building code mask & generating mutants...\n`);

    const codeMask = buildCodeMask(baselineContent);
    let totalMutants = 0;
    let killedMutants = 0;
    let survivedMutants = 0;
    const survivors = [];

    for (const mutation of MUTATIONS) {
      const regex = new RegExp(mutation.pattern.source, mutation.pattern.flags);
      const matchIndices = [];
      let m;

      while ((m = regex.exec(baselineContent)) !== null && matchIndices.length < maxMutantsPerType) {
        const matchStart = m.index;
        const matchEnd = m.index + m[0].length - 1;
        const isLiveCode = codeMask[matchStart] && codeMask[matchEnd];

        if (isLiveCode) {
          matchIndices.push({
            index: m.index,
            length: m[0].length,
            string: m[0],
          });
        }
      }

      for (const { index, length, string } of matchIndices) {
        totalMutants++;
        const lineNum = getLineNumber(baselineContent, index);
        const mutatedString = string.replace(
          new RegExp(mutation.pattern.source),
          mutation.replacement,
        );
        const mutatedContent =
          baselineContent.substring(0, index) +
          mutatedString +
          baselineContent.substring(index + length);

        // Write mutant ONLY inside isolated sandbox target, NEVER host tree
        fs.writeFileSync(sandboxTarget, mutatedContent, 'utf-8');

        process.stdout.write(`  [Mutant #${totalMutants}] ${mutation.name} (L${lineNum}) ... `);
        const run = spawnSync(cmd, cmdArgs, {
          cwd: sandboxCwd,
          shell: false,
          stdio: 'pipe',
        });

        if (run.status !== 0) {
          console.log(`✅ KILLED`);
          killedMutants++;
        } else {
          console.log(`❌ SURVIVED`);
          survivedMutants++;
          survivors.push({
            type: mutation.name,
            line: lineNum,
            original: string,
            mutated: mutatedString,
          });
        }

        // Restore isolated target immediately after each mutant
        fs.writeFileSync(sandboxTarget, baselineContent, 'utf-8');
      }
    }

    const score = totalMutants > 0 ? Math.round((killedMutants / totalMutants) * 100) : 100;

    console.log(`\n━━━ Mutation Summary ━━━`);
    console.log(`  Total Mutants:  ${totalMutants}`);
    console.log(`  Killed:         ${killedMutants}`);
    console.log(`  Survived:       ${survivedMutants}`);
    console.log(`  Score:          ${score}%`);

    if (survivors.length > 0) {
      console.log(`\n━━━ Surviving Mutants (Weak Test Coverage) ━━━`);
      survivors.forEach((s, i) => {
        console.log(`  ${i + 1}. Line ${s.line}: ${s.type}  (${s.original} → ${s.mutated})`);
      });
      console.log(`\n  ⚠ These lines have no test that catches the mutation.`);
      console.log(`    Add assertions that would FAIL if the operator were swapped.`);
    }

    const exitCode = score < 80 ? 1 : 0;
    const result = {
      totalMutants,
      killedMutants,
      survivedMutants,
      score,
      survivors,
      exitCode,
      isolatedType: activeSandbox.type,
    };
    if (exitOnDone) {
      safeRestore();
      process.exit(exitCode);
    }
    return result;
  } finally {
    safeRestore();
  }
}

// ── Exports & Entry Point ─────────────────────────────────────────────────────
module.exports = {
  runMutationTesting,
  createIsolatedMutationSandbox,
  parseCliArgs,
  safeRestore,
};

if (require.main === module) {
  const { fileToMutate, testCommand, maxMutants } = parseCliArgs(process.argv);

  if (!fileToMutate || !testCommand) {
    console.log(`Usage: node mutation_runner.js <target_file> [--max-mutants N] <test_command>`);
    console.log(`\nExamples:`);
    console.log(`  node mutation_runner.js src/math.js "npx jest src/math.test.js"`);
    console.log(
      `  node mutation_runner.js src/auth.js --max-mutants 10 "npx jest test/auth.test.js"`,
    );
    process.exit(1);
  }

  runMutationTesting(fileToMutate, testCommand, maxMutants);
}
