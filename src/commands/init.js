'use strict';
const __importDefault = function (mod) {
  return mod && mod.__esModule ? mod : { default: mod };
};
Object.defineProperty(exports, '__esModule', { value: true });
exports.cmdInit = cmdInit;
exports.generateIDEBridges = generateIDEBridges;
exports.isContaminantPayloadEntry = isContaminantPayloadEntry;
exports.createPayloadFilter = createPayloadFilter;
const fs_1 = __importDefault(require('fs'));
const path_1 = __importDefault(require('path'));
const crypto_1 = __importDefault(require('crypto'));
const logger_1 = require('../utils/logger');
const fs_2 = require('../utils/fs');
const helpers_1 = require('../utils/helpers');
const hasher_1 = require('../utils/hasher');
const { assertContainedPath } = require('../utils/path_containment');
const { overwriteBridges, resolveBridgePath } = require('../utils/bridge_files');
const { RUNTIME_RELATIVE_PATH, buildRuntimePayload } = require('../utils/runtime_payload');
const {
  PROFILE_FILE,
  INCOMPLETE_MARKER,
  describePayload,
} = require('../../.agent/scripts/integrity_manifest');

const COPY_HASH_CONCURRENCY = 32;
const MAX_PAYLOAD_DEPTH = 20;

const RUNTIME_AGENT_DIRS = new Set([
  'history',
  '.tribunal',
  '.backups',
  'cache',
  'plans',
  'evolution',
  'controlled-writes',
  'transactions',
  'correction-runs',
  'evidence',
  'memory',
  'sessions',
  'logs',
  'intelligence',
]);

const RUNTIME_NESTED_DIRS = new Set([
  '__pycache__',
  '.tribunal',
  '.backups',
  'wal',
  'snapshots',
  'tokens',
  'quarantine',
  'undo',
  'preserved',
]);

const RUNTIME_AGENT_FILES = new Set(['data/skill_certification_ledger.jsonl']);

// Core agents to install in --minimal mode
const CORE_AGENTS = new Set([
  'backend-specialist.md',
  'frontend-specialist.md',
  'database-architect.md',
  'debugger.md',
  'security-auditor.md',
  'logic-reviewer.md',
  'dependency-reviewer.md',
  'type-safety-reviewer.md',
  'performance-reviewer.md',
  'orchestrator.md',
  'explorer-agent.md',
  'project-planner.md',
  'test-engineer.md',
  'frontend-reviewer.md',
  'accessibility-reviewer.md',
  'ux-reviewer.md',
  'visual-reviewer.md',
  'interaction-reviewer.md',
  'anti-pattern-reviewer.md',
  'product-reviewer.md',
]);

// Core skills to install in --minimal mode
const CORE_SKILLS = new Set([
  'clean-code',
  'architecture',
  'testing-patterns',
  'systematic-debugging',
  'frontend-design',
  'database-design',
  'api-patterns',
  'nodejs-best-practices',
  'vulnerability-scanner',
  'typescript-advanced',
  'python-pro',
  'nextjs-react-expert',
  'react-specialist',
  'performance-profiling',
  'lint-and-validate',
  'ui-ux-pro-max',
  'ui-reasoning-engine',
  'product-aware-heuristics',
  'web-design-guidelines',
]);

exports.CORE_AGENTS = CORE_AGENTS;
exports.CORE_SKILLS = CORE_SKILLS;

/**
 * Determine whether a file or directory entry inside `.agent/` is runtime state,
 * Python bytecode, or sensitive secret/custody material that must never be copied.
 */
function isContaminantPayloadEntry(name, relPath, isDir, isTopLevel = false) {
  if (isDir) {
    if (isTopLevel && RUNTIME_AGENT_DIRS.has(name)) return true;
    return RUNTIME_NESTED_DIRS.has(name);
  }

  if (RUNTIME_AGENT_FILES.has(relPath)) return true;
  if (name === '.manifest.json') return true;

  if (/\.(?:bak|key|pem|p12|pfx|lock|log|pyc|pyo|pyd)$/i.test(name)) {
    return true;
  }

  if (
    name === 'wal.json' ||
    name.endsWith('.wal.json') ||
    name.startsWith('.custody_key') ||
    name === 'custody_state.json' ||
    name === 'consumed_tokens.json' ||
    name === 'consumed_approvals.json' ||
    name.startsWith('approval_token') ||
    name === '.memory.idx' ||
    name === '.memory.tombstones.json' ||
    name === 'session.jsonl' ||
    name === '.agent_session.json' ||
    /^seg-.*\.jsonl$/i.test(name) ||
    /^telemetry.*\.jsonl$/i.test(name)
  ) {
    return true;
  }

  if (name === '.env' || (name.startsWith('.env.') && name !== '.env.example')) {
    return true;
  }

  if (
    /^id_rsa/i.test(name) ||
    /^secrets?\./i.test(name) ||
    /_secret|-secret/i.test(name) ||
    /secret.*\.(?:txt|json|ya?ml|env|ini|conf|cfg|toml)$/i.test(name)
  ) {
    return true;
  }

  return false;
}

function createPayloadFilter(agentSrc, isMinimal = false) {
  const resolvedAgentSrc = path_1.default.resolve(agentSrc);
  return (name, parentDir, isDir) => {
    const isTopLevel = path_1.default.resolve(parentDir) === resolvedAgentSrc;
    const rel = path_1.default
      .relative(resolvedAgentSrc, path_1.default.join(parentDir, name))
      .replace(/\\/g, '/');
    if (isContaminantPayloadEntry(name, rel, isDir, isTopLevel)) {
      return false;
    }
    if (!isMinimal) return true;
    const parentName = path_1.default.basename(parentDir);
    if (isDir && parentName === 'skills') return CORE_SKILLS.has(name);
    if (!isDir && parentName === 'agents') return CORE_AGENTS.has(name);
    return true;
  };
}

/**
 * Single-walk filtered copy + SHA-256 manifest hashing with bounded concurrency.
 * Reads each payload file once into memory, computes SHA-256, and writes destination.
 */
async function copyAndHashPayload(agentSrc, agentDest, filter, generatedFiles = {}) {
  /** @type {Record<string, string>} */
  const manifest = {};
  const counts = {
    copied: 0,
    agentsCount: 0,
    workflowsCount: 0,
    skillsCount: 0,
    scriptsCount: 0,
  };

  const agentsRoot = path_1.default.join(agentSrc, 'agents');
  const workflowsRoot = path_1.default.join(agentSrc, 'workflows');
  const skillsRoot = path_1.default.join(agentSrc, 'skills');
  const scriptsRoot = path_1.default.join(agentSrc, 'scripts');

  async function walk(srcDir, destDir, depth) {
    if (depth > MAX_PAYLOAD_DEPTH) {
      throw new Error(`Maximum directory copy depth (${MAX_PAYLOAD_DEPTH}) exceeded at: ${srcDir}`);
    }

    const [, entries] = await Promise.all([
      fs_1.default.promises.mkdir(destDir, { recursive: true }),
      fs_1.default.promises.readdir(srcDir, { withFileTypes: true }),
    ]);

    const files = [];
    const dirs = [];

    for (const entry of entries) {
      const isDir = entry.isDirectory();
      if (filter && !filter(entry.name, srcDir, isDir)) {
        (0, logger_1.dbg)(`  skip: ${entry.name}`);
        continue;
      }
      const srcPath = path_1.default.join(srcDir, entry.name);
      const destPath = path_1.default.join(destDir, entry.name);
      if (isDir) {
        if (srcDir === skillsRoot) counts.skillsCount++;
        dirs.push({ srcPath, destPath });
      } else {
        if (srcDir === agentsRoot) counts.agentsCount++;
        else if (srcDir === workflowsRoot) counts.workflowsCount++;
        else if (srcDir === scriptsRoot) counts.scriptsCount++;
        const rel = path_1.default.relative(agentSrc, srcPath).replace(/\\/g, '/');
        files.push({ srcPath, destPath, rel, name: entry.name });
      }
    }

    for (let i = 0; i < files.length; i += COPY_HASH_CONCURRENCY) {
      const batch = files.slice(i, i + COPY_HASH_CONCURRENCY);
      const results = await Promise.all(
        batch.map(async ({ srcPath, destPath, rel, name }) => {
          const buf = await fs_1.default.promises.readFile(srcPath);
          const hash = crypto_1.default.createHash('sha256').update(buf).digest('hex');
          await fs_1.default.promises.writeFile(destPath, buf);
          (0, logger_1.dbg)(`  copy: ${name}`);
          return { rel, hash };
        }),
      );
      for (const { rel, hash } of results) {
        manifest[rel] = hash;
      }
      counts.copied += results.length;
    }

    for (let i = 0; i < dirs.length; i += COPY_HASH_CONCURRENCY) {
      const dirBatch = dirs.slice(i, i + COPY_HASH_CONCURRENCY);
      await Promise.all(dirBatch.map(d => walk(d.srcPath, d.destPath, depth + 1)));
    }
  }

  await walk(agentSrc, agentDest, 0);
  for (const [rel, content] of Object.entries(generatedFiles)) {
    const destPath = path_1.default.join(agentDest, rel);
    await fs_1.default.promises.mkdir(path_1.default.dirname(destPath), { recursive: true });
    await fs_1.default.promises.writeFile(destPath, content);
    manifest[rel] = crypto_1.default.createHash('sha256').update(content).digest('hex');
    counts.copied++;
  }
  return { manifest, counts };
}

/**
 * Single-walk source manifest & file path collector for incremental `--force` updates.
 */
async function collectAndHashSource(agentSrc, filter, generatedFiles = {}) {
  /** @type {Record<string, string>} */
  const manifest = {};
  const filesByRel = new Map();

  async function walk(srcDir, depth) {
    if (depth > MAX_PAYLOAD_DEPTH) {
      throw new Error(`Maximum directory walk depth (${MAX_PAYLOAD_DEPTH}) exceeded at: ${srcDir}`);
    }
    const entries = await fs_1.default.promises.readdir(srcDir, { withFileTypes: true });
    const files = [];
    const dirs = [];

    for (const entry of entries) {
      const isDir = entry.isDirectory();
      if (filter && !filter(entry.name, srcDir, isDir)) continue;
      const fullPath = path_1.default.join(srcDir, entry.name);
      if (isDir) {
        dirs.push(fullPath);
      } else {
        const rel = path_1.default.relative(agentSrc, fullPath).replace(/\\/g, '/');
        files.push({ fullPath, rel });
      }
    }

    for (let i = 0; i < files.length; i += COPY_HASH_CONCURRENCY) {
      const batch = files.slice(i, i + COPY_HASH_CONCURRENCY);
      const results = await Promise.all(
        batch.map(async ({ fullPath, rel }) => {
          const hash = await (0, hasher_1.hashFile)(fullPath);
          return { fullPath, rel, hash };
        }),
      );
      for (const { fullPath, rel, hash } of results) {
        manifest[rel] = hash;
        filesByRel.set(rel, fullPath);
      }
    }

    for (let i = 0; i < dirs.length; i += COPY_HASH_CONCURRENCY) {
      const dirBatch = dirs.slice(i, i + COPY_HASH_CONCURRENCY);
      await Promise.all(dirBatch.map(d => walk(d, depth + 1)));
    }
  }

  await walk(agentSrc, 0);
  for (const [rel, content] of Object.entries(generatedFiles)) {
    manifest[rel] = crypto_1.default.createHash('sha256').update(content).digest('hex');
    filesByRel.set(rel, content);
  }
  return { manifest, filesByRel };
}

async function copyChangedFiles(filesToCopy, filesByRel, agentDest) {
  const createdDirs = new Set();
  let copied = 0;

  for (let i = 0; i < filesToCopy.length; i += COPY_HASH_CONCURRENCY) {
    const batch = filesToCopy.slice(i, i + COPY_HASH_CONCURRENCY);
    await Promise.all(
      batch.map(async rel => {
        const srcPath = filesByRel.get(rel);
        if (!srcPath) return;
        const destPath = path_1.default.join(agentDest, rel);
        const destDir = path_1.default.dirname(destPath);
        if (!createdDirs.has(destDir)) {
          await fs_1.default.promises.mkdir(destDir, { recursive: true });
          createdDirs.add(destDir);
        }
        if (Buffer.isBuffer(srcPath)) await fs_1.default.promises.writeFile(destPath, srcPath);
        else await fs_1.default.promises.copyFile(srcPath, destPath);
        copied++;
      }),
    );
  }
  return copied;
}

/**
 * Find update targets that must not be backed up, overwritten or deleted.
 * Removed paths come from the project's own .manifest.json, so they are untrusted.
 *
 * @returns {string[]} the unsafe relative paths
 */
function findUnsafeUpdateTargets(agentDest, relativePaths) {
  const isSafe = (rel, hasExpectedType) => {
    try {
      const { resolvedPath, isExisting } = assertContainedPath(rel, agentDest);
      return !isExisting || hasExpectedType(fs_1.default.statSync(resolvedPath));
    } catch {
      return false;
    }
  };
  const unsafe = relativePaths.filter(rel => !isSafe(rel, stat => stat.isFile()));
  // The update itself also writes to these.
  if (!isSafe('.manifest.json', stat => stat.isFile())) unsafe.unshift('.manifest.json');
  if (!isSafe(INCOMPLETE_MARKER, stat => stat.isFile())) unsafe.unshift(INCOMPLETE_MARKER);
  for (const rel of ['.backups', 'history/case-law/cases', 'history/skill-evolution']) {
    if (!isSafe(rel, stat => stat.isDirectory())) unsafe.unshift(rel);
  }
  return unsafe;
}

/**
 * A linked .agent/ may point at a folder that belongs to something else. It is accepted only
 * if it stays inside the project.
 */
function isAgentDirContained(targetDir) {
  const isLink = fs_1.default
    .lstatSync(path_1.default.join(targetDir, '.agent'), { throwIfNoEntry: false })
    ?.isSymbolicLink();
  if (!isLink) return true;
  try {
    assertContainedPath('.agent', targetDir);
    return true;
  } catch {
    return false;
  }
}

async function cmdInit(flags, quiet = false) {
  if (flags.path && (typeof flags.path !== 'string' || flags.path.includes('\0'))) {
    (0, logger_1.err)('Security Violation: Invalid target path specified.');
    process.exit(1);
  }
  const agentSrc = (0, helpers_1.getKitAgent)();
  const targetDir = flags.path ? path_1.default.resolve(flags.path) : process.cwd();
  const agentDest = path_1.default.join(targetDir, '.agent');
  const dryRun = flags.dryRun || false;
  const pkgStr = fs_1.default.readFileSync(
    path_1.default.resolve(__dirname, '../../package.json'),
    'utf8',
  );
  const pkg = JSON.parse(pkgStr);

  // ── Self-install guard ──────────────────────────────────
  if ((0, fs_2.isSelfInstall)(targetDir, pkg.name, path_1.default.resolve(__dirname, '../..'))) {
    (0, logger_1.err)('Cannot run init/update inside the tribunal-kit package itself.');
    (0, logger_1.err)(`Target: ${targetDir}`);
    (0, logger_1.err)(`Package: ${path_1.default.resolve(__dirname, '../..')}`);
    if (!quiet) console.log();
    (0, logger_1.dim)('This command is designed to install .agent/ into OTHER projects.');
    (0, logger_1.dim)('Run it from the root of the project you want to set up:');
    (0, logger_1.dim)('  cd /path/to/your-project');
    (0, logger_1.dim)('  npx tribunal-kit init');
    if (!quiet) console.log();
    process.exit(1);
  }

  // ────────────────────────────────────────────────────────
  const isMinimal = flags.minimal || false;
  const payloadFilter = createPayloadFilter(agentSrc, isMinimal);
  // Built before anything is written, so a broken package cannot leave a partial install.
  const generatedFiles = {
    [RUNTIME_RELATIVE_PATH]: buildRuntimePayload(),
    // Scripts are CommonJS, also in projects with "type": "module".
    'package.json': Buffer.from('{ "type": "commonjs" }\n'),
    // Tells the guardrail what this installation must contain. One line, so that no tool
    // changes its line endings.
    [PROFILE_FILE]: Buffer.from(
      JSON.stringify(
        describePayload(agentSrc, isMinimal ? 'minimal' : 'standard', pkg.version, (kind, name) =>
          payloadFilter(
            kind === 'agents' ? `${name}.md` : name,
            path_1.default.join(agentSrc, kind),
            kind === 'skills',
          ),
        ),
      ),
    ),
  };
  const incompleteMarker = path_1.default.join(agentDest, INCOMPLETE_MARKER);

  let diff = null;
  let incremental = false;
  let precomputedManifest = null;
  let sourceFilesByRel = null;

  if (!isAgentDirContained(targetDir)) {
    (0, logger_1.err)('Refused: .agent/ is a link that leaves this project. Nothing was changed.');
    process.exit(1);
  }

  if (!dryRun && fs_1.default.existsSync(agentDest) && flags.force) {
    const oldManifest = (0, hasher_1.readManifest)(agentDest);
    const collected = await collectAndHashSource(agentSrc, payloadFilter, generatedFiles);
    precomputedManifest = collected.manifest;
    sourceFilesByRel = collected.filesByRel;

    if (!oldManifest && fs_1.default.existsSync(path_1.default.join(agentDest, '.manifest.json'))) {
      (0, logger_1.warn)(
        '.agent/.manifest.json is not a valid manifest. Files from older versions will be left in place.',
      );
    }

    if (oldManifest) {
      diff = (0, hasher_1.diffManifests)(oldManifest, precomputedManifest);
    } else {
      diff = { added: [], changed: [], removed: [], unchanged: 0 };
    }

    // Verify actual on-disk hashes in agentDest so modified/corrupted or deleted
    // .agent/ templates are healed and backed up while preserving custom user files.
    const alreadyAdded = new Set(diff.added);
    const alreadyChanged = new Set(diff.changed);
    const toVerify = Object.keys(precomputedManifest).filter(
      rel => !alreadyAdded.has(rel) && !alreadyChanged.has(rel),
    );
    for (let i = 0; i < toVerify.length; i += COPY_HASH_CONCURRENCY) {
      const batch = toVerify.slice(i, i + COPY_HASH_CONCURRENCY);
      const checks = await Promise.all(
        batch.map(async rel => {
          const destPath = path_1.default.join(agentDest, rel);
          try {
            const diskHash = await (0, hasher_1.hashFile)(destPath);
            return { rel, state: diskHash === precomputedManifest[rel] ? 'match' : 'changed' };
          } catch (err) {
            if (err && err.code === 'ENOENT') {
              return { rel, state: 'missing' };
            }
            return { rel, state: 'changed' };
          }
        }),
      );
      for (const { rel, state } of checks) {
        if (state === 'missing') {
          diff.added.push(rel);
          if (oldManifest && diff.unchanged > 0) diff.unchanged--;
        } else if (state === 'changed') {
          diff.changed.push(rel);
          if (oldManifest && diff.unchanged > 0) diff.unchanged--;
        } else if (!oldManifest) {
          diff.unchanged++;
        }
      }
    }

    // Check every path before the first write so a refused update changes nothing.
    const unsafeTargets = findUnsafeUpdateTargets(agentDest, [
      ...diff.removed,
      ...diff.changed,
      ...diff.added,
    ]);
    if (unsafeTargets.length > 0) {
      (0, logger_1.err)('Update refused: these paths are not regular files inside .agent/:');
      for (const rel of unsafeTargets.slice(0, 10)) (0, logger_1.err)(`  ${JSON.stringify(rel)}`);
      (0, logger_1.err)(
        'Nothing was changed. Check .agent/.manifest.json and any links inside .agent/, then try again.',
      );
      process.exit(1);
    }

    incremental = true;

    const addCount = diff.added.length;
    const changeCount = diff.changed.length;
    const removeCount = diff.removed.length;

    (0, logger_1.log)(
      `  ${(0, logger_1.c)('cyan', '↻')} ${(0, logger_1.bold)('Performing incremental update...')}`,
    );

    const addedPart = `${(0, logger_1.c)('green', `[+ ${addCount}]`)} added`;
    const changedPart = `${(0, logger_1.c)('yellow', `[~ ${changeCount}]`)} changed`;
    const removedPart = `${(0, logger_1.c)('red', `[- ${removeCount}]`)} removed`;
    (0, logger_1.log)(`    ${addedPart}   ${changedPart}   ${removedPart}`);

    const totalChanges = addCount + changeCount + removeCount;
    if (totalChanges > 0) {
      const maxBarWidth = 30;
      const addPct = Math.round((addCount / totalChanges) * maxBarWidth);
      const changePct = Math.round((changeCount / totalChanges) * maxBarWidth);
      const removePct = Math.max(0, maxBarWidth - addPct - changePct);

      const bar =
        (0, logger_1.c)('green', '█'.repeat(addPct)) +
        (0, logger_1.c)('yellow', '█'.repeat(changePct)) +
        (0, logger_1.c)('red', '█'.repeat(removePct));

      (0, logger_1.log)(`    Syncing: [${bar}] ${totalChanges} files`);
    }

    fs_1.default.writeFileSync(incompleteMarker, '');
    // An "added" path is new in the kit, but the user may already have a file there.
    const toBackup = [
      ...diff.added.filter(file => fs_1.default.existsSync(path_1.default.join(agentDest, file))),
      ...diff.changed,
      ...diff.removed,
    ];
    if (toBackup.length > 0) {
      const backupDir = path_1.default.join(agentDest, '.backups', `backup-${Date.now()}`);
      fs_1.default.mkdirSync(backupDir, { recursive: true });
      let backedUpCount = 0;
      for (const file of toBackup) {
        const srcPath = path_1.default.join(agentDest, file);
        const destPath = path_1.default.join(backupDir, file);
        if (fs_1.default.existsSync(srcPath)) {
          fs_1.default.mkdirSync(path_1.default.dirname(destPath), { recursive: true });
          fs_1.default.copyFileSync(srcPath, destPath);
          backedUpCount++;
        }
      }
      (0, logger_1.log)(
        `  ${(0, logger_1.c)('gray', '✦')} Backed up ${backedUpCount} modified/removed files ${(0, logger_1.c)('gray', '→')} ${(0, logger_1.c)('gray', '.agent/.backups/')}`,
      );
    }

    for (const file of diff.removed) {
      const target = path_1.default.join(agentDest, file);
      if (fs_1.default.existsSync(target)) {
        fs_1.default.rmSync(target);
      }
    }
  }

  (0, helpers_1.banner)(quiet);
  if (dryRun) {
    (0, logger_1.log)((0, logger_1.colorize)('yellow', '  DRY RUN — no files will be written'));
    if (!quiet) console.log();
  }

  if (!fs_1.default.existsSync(targetDir)) {
    (0, logger_1.err)(`Target directory not found: ${targetDir}`);
    process.exit(1);
  }

  if (fs_1.default.existsSync(agentDest) && !flags.force) {
    (0, logger_1.warn)('.agent/ already exists in this project.');
    (0, logger_1.log)(
      `  ${(0, logger_1.c)('gray', '▸')} To refresh or update it, run: ${(0, logger_1.colorize)('white', 'tribunal-kit init --force')}`,
    );
    (0, logger_1.log)(
      `  ${(0, logger_1.c)('gray', '▸')} Or check status with:    ${(0, logger_1.colorize)('cyan', 'tribunal-kit status')}`,
    );
    if (!quiet) console.log();
    process.exit(0);
  }

  if (!dryRun) {
    const caseDir = path_1.default.join(agentDest, 'history', 'case-law', 'cases');
    const evoDir = path_1.default.join(agentDest, 'history', 'skill-evolution');
    fs_1.default.mkdirSync(caseDir, { recursive: true });
    fs_1.default.mkdirSync(evoDir, { recursive: true });
    fs_1.default.writeFileSync(incompleteMarker, '');
    const gkCase = path_1.default.join(caseDir, '.gitkeep');
    const gkEvo = path_1.default.join(evoDir, '.gitkeep');
    for (const file of [gkCase, gkEvo]) {
      if (!fs_1.default.lstatSync(file, { throwIfNoEntry: false })) {
        fs_1.default.writeFileSync(file, '', { flag: 'wx' });
      }
    }
  }

  if (isMinimal) {
    (0, logger_1.log)(
      `  ${(0, logger_1.c)('yellow', '⚡')} ${(0, logger_1.bold)('Minimal mode')} — installing ${CORE_AGENTS.size} core agents and ${CORE_SKILLS.size} core skills only`,
    );
    if (!quiet) console.log();
  }

  (0, logger_1.dbg)(`Source: ${agentSrc}`);
  (0, logger_1.dbg)(`Target: ${agentDest}`);

  try {
    let copied = 0;
    let manifest = precomputedManifest;
    let summaryCounts = null;

    if (dryRun) {
      copied =
        (await (0, fs_2.countDir)(agentSrc, payloadFilter)) + Object.keys(generatedFiles).length;
      (0, logger_1.dbg)(`Total source files: ${copied}`);
      (0, logger_1.log)(
        `  ${(0, logger_1.c)('gray', '▸')} Scanning ${(0, logger_1.c)('white', String(copied))} files  ${(0, logger_1.c)('gray', '→')}  ${(0, logger_1.c)('gray', agentDest)}`,
      );
    } else if (incremental && diff && sourceFilesByRel) {
      const filesToCopy = [...diff.added, ...diff.changed];
      copied = await copyChangedFiles(filesToCopy, sourceFilesByRel, agentDest);
      (0, logger_1.log)(
        `  ${(0, logger_1.c)('gray', '▸')} Synced ${(0, logger_1.c)('white', String(copied))} changed files  ${(0, logger_1.c)('gray', '→')}  ${(0, logger_1.c)('gray', agentDest)}`,
      );
    } else {
      const result = await copyAndHashPayload(agentSrc, agentDest, payloadFilter, generatedFiles);
      manifest = result.manifest;
      copied = result.counts.copied;
      summaryCounts = result.counts;
      (0, logger_1.dbg)(`Total source files: ${copied}`);
      (0, logger_1.log)(
        `  ${(0, logger_1.c)('gray', '▸')} Installed ${(0, logger_1.c)('white', String(copied))} files  ${(0, logger_1.c)('gray', '→')}  ${(0, logger_1.c)('gray', agentDest)}`,
      );
    }

    if (!dryRun && manifest) {
      try {
        (0, hasher_1.writeManifest)(agentDest, manifest);
        fs_1.default.rmSync(incompleteMarker, { force: true });
        (0, logger_1.dbg)(`  Manifest saved: ${Object.keys(manifest).length} files hashed`);
      } catch (e) {
        // The marker file stays, so the guardrail fails until this is repeated.
        (0, logger_1.err)(`The installation is incomplete, no manifest was written: ${e.message}`);
        (0, logger_1.err)('Solve that problem, then run: npx tribunal-kit update');
        process.exit(1);
      }
    }
    if (!quiet) console.log();
    if (dryRun) {
      (0, logger_1.ok)(
        `${(0, logger_1.bold)('DRY RUN')} complete — would install ${(0, logger_1.c)('cyan', String(copied))} files`,
      );
      (0, logger_1.dim)(`Target: ${agentDest}`);
    } else {
      if (!quiet) {
        const agentsCount = summaryCounts
          ? summaryCounts.agentsCount
          : fs_1.default.readdirSync(path_1.default.join(agentDest, 'agents')).length;
        const workflowsCount = summaryCounts
          ? summaryCounts.workflowsCount
          : fs_1.default.readdirSync(path_1.default.join(agentDest, 'workflows')).length;
        const skillsCount = summaryCounts
          ? summaryCounts.skillsCount
          : fs_1.default.readdirSync(path_1.default.join(agentDest, 'skills')).length;
        const scriptsCount = summaryCounts
          ? summaryCounts.scriptsCount
          : fs_1.default.readdirSync(path_1.default.join(agentDest, 'scripts')).length;

        const { ActionTree } = require('../tui/tree');
        const tree = new ActionTree();
        await tree.action('Establishing Anti-Hallucination Barrier', agentDest);
        await tree.branch(`${agentsCount} Core Specialists active in registry`);
        await tree.branch(`${skillsCount} Agentic Skills mapped via lazy routing`);
        await tree.branch(
          `${workflowsCount} Workflows & ${scriptsCount} Enforcement scripts installed`,
        );
        await tree.action('Synthesizing IDE Bridges');
        await generateIDEBridges(targetDir, agentDest, dryRun, isMinimal, { quiet });
        await scaffoldDesignSystem(targetDir, agentSrc, dryRun);
        tree.complete(`Tribunal-Kit v${pkg.version} initialized successfully at ${targetDir}`);
      } else {
        await generateIDEBridges(targetDir, agentDest, dryRun, isMinimal, { quiet });
        await scaffoldDesignSystem(targetDir, agentSrc, dryRun);
      }

      if (!quiet && !dryRun) {
        // System-1 Installation Flow
        const { System1Provider } = require('../system1/provider');
        const system1 = new System1Provider();

        let needsPrompt = false;
        let isUpdate = false;
        let isCorrupt = false;

        if (system1.isAvailable()) {
          const { checkHealth, getTargetVersion, getInstalledVersion } = require('./system1');
          const healthy = await checkHealth();
          if (healthy) {
            const installed = getInstalledVersion();
            const target = getTargetVersion();
            if (
              installed.model === target.model &&
              installed.laya === target.laya &&
              installed.onnx === target.onnx
            ) {
              console.log();
              (0, logger_1.log)('Checking System-1...');
              console.log();
              (0, logger_1.log)(`  ${(0, logger_1.c)('green', '✓')} System-1 detected`);
              (0, logger_1.log)(`  ${(0, logger_1.c)('green', '✓')} Model integrity verified`);
              (0, logger_1.log)(`  ${(0, logger_1.c)('green', '✓')} Runtime compatible`);
              (0, logger_1.log)('');
              (0, logger_1.log)('  System-1 is ready.');
              (0, logger_1.log)('  No additional download required.');
            } else {
              isUpdate = true;
              needsPrompt = true;
            }
          } else {
            isCorrupt = true;
            needsPrompt = true;
          }
        } else {
          needsPrompt = true;
        }

        if (needsPrompt) {
          if (process.stdout.isTTY) {
            if (isCorrupt) {
              console.log();
              (0, logger_1.log)('  System-1 installation appears corrupted.');
            } else if (isUpdate) {
              const sys1 = require('./system1');
              const installed = sys1.getInstalledVersion();
              const target = sys1.getTargetVersion();
              console.log();
              (0, logger_1.log)('  System-1 installation detected.');
              (0, logger_1.log)('');
              (0, logger_1.log)(`  Version:  ${installed.laya || 'Unknown'}`);
              (0, logger_1.log)(`  Required: ${target.laya}`);
              (0, logger_1.log)('');
              (0, logger_1.log)('  System-1 requires an update.');
            } else {
              console.log();
              (0, logger_1.log)('  System-1 was not detected.');
              (0, logger_1.log)('');
              (0, logger_1.log)('  System-1 provides:');
              (0, logger_1.log)('    • local decision intelligence');
              (0, logger_1.log)('    • deterministic-first routing');
              (0, logger_1.log)('    • reduced unnecessary LLM calls');
              (0, logger_1.log)('    • faster impact classification');
              (0, logger_1.log)('');
            }

            const readline = require('readline');
            const rl = readline.createInterface({
              input: process.stdin,
              output: process.stdout,
            });

            await new Promise(resolve => {
              let promptStr = '  Install System-1 now? [Y/n] ';
              if (isUpdate) promptStr = '  Update System-1 now? [Y/n] ';
              if (isCorrupt) promptStr = '  Repair System-1 now? [Y/n] ';

              rl.question(promptStr, async answer => {
                rl.close();
                const lower = answer.trim().toLowerCase();
                if (lower === 'y' || lower === 'yes' || lower === '') {
                  const { cmdSystem1 } = require('./system1');
                  let cmd = 'setup';
                  if (isUpdate) cmd = 'update';
                  if (isCorrupt) cmd = 'repair';
                  await cmdSystem1(flags, ['node', 'tk', 'system1', cmd], quiet);
                } else {
                  (0, logger_1.log)('');
                  (0, logger_1.log)('  System-1 installation skipped.');
                  (0, logger_1.log)('');
                  (0, logger_1.log)(
                    '  Tribunal Kit will continue using its deterministic fallback.',
                  );
                  (0, logger_1.log)('');
                  (0, logger_1.log)('  You can install System-1 later with:');
                  (0, logger_1.log)('    tk system1 setup');
                }
                resolve();
              });
            });
          } else {
            // Non-interactive fallback
            console.log();
            (0, logger_1.log)('  System-1: NOT INSTALLED');
            (0, logger_1.log)('  Interactive setup unavailable.');
            (0, logger_1.log)('');
            (0, logger_1.log)('  Tribunal Kit will use deterministic fallback.');
            (0, logger_1.log)('');
            (0, logger_1.log)('  Run:');
            (0, logger_1.log)('    tk system1 setup');
          }
        }
      }
    }
    if (!quiet) console.log();
  } catch (e) {
    if (e instanceof Error) {
      (0, logger_1.err)(`Failed to install: ${e.message}`);
    } else {
      (0, logger_1.err)(`Failed to install: ${String(e)}`);
    }
    process.exit(1);
  }
}

async function generateIDEBridges(
  targetDir,
  agentDest,
  dryRun = false,
  isMinimal = false,
  options = {},
) {
  const forceOverwrite = Boolean(options && options.force);
  const quiet = Boolean(options && options.quiet);
  const rulesFilename = isMinimal ? 'kernel.md' : 'GEMINI.md';
  const rulesFile = path_1.default.join(agentDest, 'rules', rulesFilename);
  let rulesContent = '';
  try {
    rulesContent = await fs_1.default.promises.readFile(rulesFile, 'utf8');
  } catch {
    // rules file doesn't exist
  }

  const kernelFile = path_1.default.join(agentDest, 'rules', 'kernel.md');
  let bridgeRulesContent = '';
  let bridgeSource = rulesFilename;
  try {
    bridgeRulesContent = await fs_1.default.promises.readFile(kernelFile, 'utf8');
    bridgeSource = 'kernel.md';
  } catch {
    bridgeRulesContent = rulesContent;
  }
  if (!bridgeRulesContent) {
    bridgeRulesContent = rulesContent;
  }

  const writeBridge = async (filePath, content, label) => {
    if (dryRun) {
      (0, logger_1.dbg)(`  would create: ${filePath}`);
      return;
    }
    const dir = path_1.default.dirname(filePath);
    if (!fs_1.default.existsSync(filePath)) {
      try {
        resolveBridgePath(targetDir, path_1.default.relative(targetDir, filePath));
      } catch (pathErr) {
        (0, logger_1.warn)(`Skipped ${label} bridge: ${pathErr.message}`);
        return;
      }
    }
    try {
      await fs_1.default.promises.mkdir(dir, { recursive: true });
      await fs_1.default.promises.stat(filePath);
      (0, logger_1.dbg)(`  skip (exists): ${path_1.default.basename(filePath)}`);
    } catch (statErr) {
      if (statErr && statErr.code === 'ENOENT') {
        await fs_1.default.promises.writeFile(filePath, content, 'utf8');
        (0, logger_1.ok)(
          `${label} → ${(0, logger_1.c)('gray', path_1.default.relative(targetDir, filePath))}`,
        );
      }
    }
  };

  const cursorRules = `# Tribunal Kit — Cursor Bridge\n# Auto-generated by tribunal-kit init. Do not edit manually.\n# Source: .agent/rules/${bridgeSource}\n\n${bridgeRulesContent}\n`;
  const windsurfRules = `# Tribunal Kit — Windsurf Bridge\n# Auto-generated by tribunal-kit init. Do not edit manually.\n# Source: .agent/rules/${bridgeSource}\n\n${bridgeRulesContent}\n`;
  const geminiSettings =
    JSON.stringify(
      {
        rules: [{ path: `../.agent/rules/${rulesFilename}`, trigger: 'always_on' }],
        agents: { directory: '../.agent/agents' },
        skills: { directory: '../.agent/skills' },
        workflows: { directory: '../.agent/workflows' },
      },
      null,
      2,
    ) + '\n';
  const geminiRulesBridge = `---\ntrigger: always_on\n---\n\n# Tribunal Kit — Gemini Bridge\n# Auto-generated by tribunal-kit init.\n# Full rules: .agent/rules/${rulesFilename}\n\n${bridgeRulesContent}\n`;
  const copilotInstructions = `# Tribunal Kit — Copilot Bridge\n# Auto-generated by tribunal-kit init. Do not edit manually.\n# Source: .agent/rules/${bridgeSource}\n\n${bridgeRulesContent}\n`;
  const claudeRules = `# Tribunal Kit — Claude Bridge\n# Auto-generated by tribunal-kit init. Do not edit manually.\n# Source: .agent/rules/${bridgeSource}\n\n${bridgeRulesContent}\n`;
  const codexRules = `# Tribunal Kit — Codex Bridge\n# Auto-generated by tribunal-kit init. Do not edit manually.\n# Source: .agent/rules/${bridgeSource}\n\n${bridgeRulesContent}\n`;

  const bridges = [
    { path: path_1.default.join(targetDir, '.cursorrules'), content: cursorRules, label: 'Cursor' },
    {
      path: path_1.default.join(targetDir, '.windsurfrules'),
      content: windsurfRules,
      label: 'Windsurf',
    },
    {
      path: path_1.default.join(targetDir, '.gemini', 'settings.json'),
      content: geminiSettings,
      label: 'Gemini/Antigravity',
    },
    {
      path: path_1.default.join(targetDir, '.gemini', 'GEMINI.md'),
      content: geminiRulesBridge,
      label: 'Gemini rules',
    },
    {
      path: path_1.default.join(targetDir, '.github', 'copilot-instructions.md'),
      content: copilotInstructions,
      label: 'GitHub Copilot',
    },
    {
      path: path_1.default.join(targetDir, '.claude', 'CLAUDE.md'),
      content: claudeRules,
      label: 'Claude',
    },
    {
      path: path_1.default.join(targetDir, 'CLAUDE.md'),
      content: claudeRules,
      label: 'Claude root',
    },
    {
      path: path_1.default.join(targetDir, 'AGENTS.md'),
      content: codexRules,
      label: 'Codex / Multi-Agent',
    },
  ];
  if (forceOverwrite && !dryRun) {
    const written = overwriteBridges(
      targetDir,
      bridges.map(b => [path_1.default.relative(targetDir, b.path).replace(/\\/g, '/'), b.content]),
    );
    if (!quiet) console.log();
    return written;
  }
  await Promise.all(bridges.map(b => writeBridge(b.path, b.content, b.label)));
  if (!quiet) console.log();
  return [];
}

async function scaffoldDesignSystem(targetDir, agentSrc, dryRun = false) {
  const designMdSrc = path_1.default.join(agentSrc, 'templates', 'DESIGN.md');
  const designTokensSrc = path_1.default.join(agentSrc, 'templates', 'design-tokens.json');
  const designMdDest = path_1.default.join(targetDir, 'DESIGN.md');
  const designTokensDest = path_1.default.join(targetDir, 'design-tokens.json');

  const copyIfMissing = async (src, dest, label) => {
    if (!fs_1.default.existsSync(src)) return;
    // lstat: a link to a missing file counts as existing, so nothing is created through it.
    if (fs_1.default.lstatSync(dest, { throwIfNoEntry: false })) {
      (0, logger_1.dbg)(`  skip (exists): ${path_1.default.basename(dest)}`);
      return;
    }
    if (dryRun) {
      (0, logger_1.dbg)(`  would create: ${dest}`);
      return;
    }
    await fs_1.default.promises.copyFile(src, dest);
    (0, logger_1.ok)(
      `${label} → ${(0, logger_1.c)('gray', path_1.default.relative(targetDir, dest))}`,
    );
  };

  await copyIfMissing(designMdSrc, designMdDest, 'DESIGN.md System');
  await copyIfMissing(designTokensSrc, designTokensDest, 'Design Tokens');
}

exports.CORE_AGENTS = CORE_AGENTS;
exports.CORE_SKILLS = CORE_SKILLS;
