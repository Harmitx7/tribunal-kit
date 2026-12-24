// @ts-nocheck
/**
 * _utils.js — Tribunal Kit Shared Utilities
 * ════════════════════════════════════════════════════════════════
 * Single source of truth for all shared utility functions.
 * Import this module instead of duplicating helpers.
 *
 * Usage:
 *   const { findAgentDir, walkDir, loadJson } = require('./_utils');
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { RED, RESET } = require('./_colors');

// ── Default Skip Directories ────────────────────────────────────────────────
const DEFAULT_SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.agent',
  '.agents',
  '__pycache__',
  '.venv',
  'venv',
  'coverage',
  '.turbo',
  '.svelte-kit',
  '.nuxt',
  '.output',
  'scratch',
  'target',
  'benchmarks',
  '.tribunal',
]);

// ── Default Source Extensions ───────────────────────────────────────────────
const SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.rs',
  '.go',
  '.java',
  '.cs',
  '.rb',
  '.vue',
  '.svelte',
]);

// ── Agent Directory Discovery ───────────────────────────────────────────────

/**
 * Walk up the directory tree to find the nearest .agent/ folder.
 * @param {string} [startDir] - Directory to start searching from (defaults to cwd).
 * @returns {string} Absolute path to the .agent directory.
 */
function findAgentDir(startDir) {
  let current = path.resolve(startDir || process.cwd());
  const root = path.parse(current).root;

  while (current !== root) {
    const candidate = path.join(current, '.agent');
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      return candidate;
    }
    current = path.dirname(current);
  }

  console.error(
    `${RED}✖ Error: '.agent' directory not found. Please run 'npx tribunal-kit init' first.${RESET}`,
  );
  process.exit(1);
}

// ── Package.json Helpers ────────────────────────────────────────────────────

/**
 * Check if a package.json exists in the given directory.
 * @param {string} dir - Directory to check.
 * @returns {boolean}
 */
function hasNpm(dir) {
  return fs.existsSync(path.join(dir, 'package.json'));
}

/**
 * Load and parse a JSON file safely. Returns null on failure.
 * @param {string} filePath - Absolute path to the JSON file.
 * @returns {object|null}
 */
function loadJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

// ── Filesystem Walking ──────────────────────────────────────────────────────

/**
 * Recursively walk a directory tree, yielding file paths.
 * This is the consolidated walker used by all scanning scripts.
 *
 * @param {string} dir - Root directory to walk.
 * @param {object} [opts] - Options.
 * @param {Set<string>} [opts.skipDirs] - Directory names to skip (default: DEFAULT_SKIP_DIRS).
 * @param {Set<string>} [opts.extensions] - Only yield files with these extensions. Null = all files.
 * @param {function(string): boolean} [opts.filter] - Custom filter predicate for file paths.
 * @returns {string[]} Array of absolute file paths.
 */
function walkDir(dir, opts = {}) {
  const skipDirs = opts.skipDirs || DEFAULT_SKIP_DIRS;
  const extensions = opts.extensions || null;
  const filter = opts.filter || null;
  const results = [];

  function _walk(currentDir) {
    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);

      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name)) {
          _walk(fullPath);
        }
      } else if (entry.isFile()) {
        if (extensions) {
          const ext = path.extname(entry.name);
          if (!extensions.has(ext)) continue;
        }
        if (filter && !filter(fullPath)) continue;
        results.push(fullPath);
      }
    }
  }

  _walk(dir);
  return results;
}

/**
 * Count files in a directory recursively (fast — no file content reads).
 * @param {string} dir
 * @param {Set<string>} [skipDirs]
 * @returns {number}
 */
function countFiles(dir, skipDirs = DEFAULT_SKIP_DIRS) {
  let count = 0;
  function _count(d) {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory() && !skipDirs.has(e.name)) _count(path.join(d, e.name));
      else if (e.isFile()) count++;
    }
  }
  _count(dir);
  return count;
}

// ── CLI Argument Parsing ────────────────────────────────────────────────────

/**
 * Parse command-line arguments into a structured object.
 * Supports --flag, --key value, and positional arguments.
 *
 * @param {string[]} argv - process.argv.slice(2)
 * @param {object} [schema] - Flag definitions: { flag: { type: 'boolean'|'string'|'number', default: any } }
 * @returns {{ flags: object, positional: string[] }}
 */
function parseArgs(argv, schema = {}) {
  const flags = {};
  const positional = [];

  // Set defaults
  for (const [key, def] of Object.entries(schema)) {
    flags[key] = def.default ?? (def.type === 'boolean' ? false : null);
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === '-h' || arg === '--help') {
      flags.help = true;
      continue;
    }

    if (arg.startsWith('--')) {
      const flagName = arg.slice(2);
      let inlineValue = null;
      if (flagName.includes('=')) {
        const eqIdx = flagName.indexOf('=');
        inlineValue = flagName.slice(eqIdx + 1);
        flagName = flagName.slice(0, eqIdx);
      }
      const schemaDef = schema[flagName];

      if (inlineValue !== null) {
        flags[flagName] =
          schemaDef && schemaDef.type === 'number' ? Number(inlineValue) : inlineValue;
      } else if (schemaDef && schemaDef.type === 'boolean') {
        flags[flagName] = true;
      } else if (schemaDef && i + 1 < argv.length && !argv[i + 1].startsWith('-')) {
        const val = argv[++i];
        flags[flagName] = schemaDef.type === 'number' ? Number(val) : val;
      } else if (!schemaDef && i + 1 < argv.length && !argv[i + 1].startsWith('-')) {
        flags[flagName] = argv[++i];
      } else {
        flags[flagName] = true;
      }
    } else if (arg.startsWith('-') && arg.length === 2) {
      // Short flag — treat as boolean
      flags[arg.slice(1)] = true;
    } else {
      positional.push(arg);
    }
  }

  return { flags, positional };
}

// ── Command Runner ──────────────────────────────────────────────────────────

const WINDOWS_CMD_SHIMS = new Set(['npm', 'npx', 'pnpm', 'yarn', 'bun', 'bunx']);

/**
 * Select the executable that should be passed to spawnSync.
 * Only package-manager shims need a .cmd suffix on Windows; native executables
 * such as node, cargo, and git must retain their original names.
 *
 * @param {string} cmd - Command to run
 * @param {string} [platform] - Platform override for deterministic testing
 * @returns {string}
 */
function normalizeCommand(cmd, platform = process.platform) {
  const lowerCaseCommand = cmd.toLowerCase();
  const hasPath = cmd.includes('/') || cmd.includes('\\\\');
  if (
    platform === 'win32' &&
    !hasPath &&
    !lowerCaseCommand.endsWith('.cmd') &&
    WINDOWS_CMD_SHIMS.has(lowerCaseCommand)
  ) {
    return `${cmd}.cmd`;
  }
  return cmd;
}

/**
 * Run a command synchronously and return a structured result.
 * Handles known Windows package-manager shims without rewriting native tools.
 *
 * @param {string} cmd - Command to run
 * @param {string[]} args - Arguments
 * @param {object} [opts] - spawnSync options (cwd, timeout, etc.)
 * @returns {{ status: number, stdout: string, stderr: string, ok: boolean }}
 */
function runCommand(cmd, args = [], opts = {}) {
  const { spawnSync } = require('child_process');
  let executable = cmd;
  const extraPrefix = [];

  if (process.platform === 'win32') {
    const lower = cmd.toLowerCase();
    if (lower === 'npm' || lower === 'npm.cmd') {
      const npmCli = path.join(
        path.dirname(process.execPath),
        'node_modules',
        'npm',
        'bin',
        'npm-cli.js',
      );
      if (fs.existsSync(npmCli)) {
        executable = process.execPath;
        extraPrefix.push(npmCli);
      }
    } else if (lower === 'npx' || lower === 'npx.cmd') {
      const npxCli = path.join(
        path.dirname(process.execPath),
        'node_modules',
        'npm',
        'bin',
        'npx-cli.js',
      );
      if (fs.existsSync(npxCli)) {
        executable = process.execPath;
        extraPrefix.push(npxCli, '--no-install');
      }
    }
  }

  const fullArgs = [...extraPrefix, ...args];

  // TK-SEC-005: Enforce shell: false unconditionally
  const result = spawnSync(executable, fullArgs, {
    encoding: 'utf8',
    timeout: opts.timeout || 120000,
    cwd: opts.cwd || process.cwd(),
    stdio: opts.stdio || 'pipe',
    ...opts,
    shell: false,
  });

  return {
    status: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || (result.error ? result.error.message : ''),
    ok: result.status === 0,
  };
}
// ── Native Binary Resolution ────────────────────────────────────────────────

const crypto = require('crypto');

// Known stale/defective pre-RC frozen binary SHA-256 digests that must never execute.
const BLOCKED_BINARY_SHA256 = new Set([
  'e4a3f9237ac6c207408f2b8c287d99454c466dea2ff7dbb4a68724b54639e956',
  'f7d4ea1966f0a1e2638842d2d5e88b121de1905908297b08c4b1805f5e094853',
  '555ea608a66641ccd942d6b994ff982d36ff06316dc2028b780f5f060effe919',
]);

function isCanonicalPathContained(rootDir, targetPath) {
  try {
    const realRoot = fs.realpathSync(rootDir);
    const realTarget = fs.realpathSync(targetPath);
    const rel = path.relative(realRoot, realTarget);
    if (!rel) return true;
    return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

function isGenuineKitDevRoot(kitRoot) {
  try {
    if (!fs.existsSync(path.join(kitRoot, 'Cargo.toml'))) return false;
    if (!fs.existsSync(path.join(kitRoot, 'crates', 'core', 'Cargo.toml'))) return false;
    const pkgPath = path.join(kitRoot, 'package.json');
    if (!fs.existsSync(pkgPath)) return false;
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return Boolean(pkg && pkg.name === 'tribunal-kit');
  } catch {
    return false;
  }
}

function extractManifestSha256(checksums, key, binName) {
  if (!checksums || typeof checksums !== 'object') return null;
  const raw = checksums[key] || checksums[binName];
  if (typeof raw === 'string' && /^[a-f0-9]{64}$/i.test(raw.trim())) {
    return raw.trim().toLowerCase();
  }
  if (raw && typeof raw === 'object' && typeof raw.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(raw.sha256.trim())) {
    return raw.sha256.trim().toLowerCase();
  }
  return null;
}

/**
 * Verify binary integrity using SHA-256 digest against an embedded/manifest hash.
 * @param {string} binPath
 * @param {object} [options]
 * @returns {boolean}
 */
function verifyBinaryIntegrity(binPath, options = {}) {
  if (!binPath || typeof binPath !== 'string') {
    return false;
  }
  const resolvedBin = path.resolve(binPath);
  try {
    if (!fs.existsSync(resolvedBin) || !fs.statSync(resolvedBin).isFile()) {
      return false;
    }

    const fileBuf = fs.readFileSync(resolvedBin);
    const actualHash = crypto.createHash('sha256').update(fileBuf).digest('hex').toLowerCase();

    // Unconditionally reject known stale/defective pre-RC binary digests.
    if (BLOCKED_BINARY_SHA256.has(actualHash)) {
      return false;
    }

    const kitRoot = path.resolve(__dirname, '..', '..');

    // Confine TRIBUNAL_TEST_EXPECTED_HASH strictly to genuine dev repo Jest test runner contexts.
    const isJestRunner =
      process.env.NODE_ENV === 'test' &&
      typeof process.env.JEST_WORKER_ID === 'string' &&
      process.env.JEST_WORKER_ID.trim().length > 0;
    const isDevTestContext =
      isJestRunner &&
      isGenuineKitDevRoot(kitRoot) &&
      fs.existsSync(path.join(kitRoot, 'test'));
    if (isDevTestContext && process.env.TRIBUNAL_TEST_EXPECTED_HASH) {
      return actualHash === process.env.TRIBUNAL_TEST_EXPECTED_HASH.trim().toLowerCase();
    }

    const key = `${process.platform}-${process.arch}`;
    const binName = path.basename(resolvedBin);

    if (options && options.pkgDir) {
      if (!isCanonicalPathContained(options.pkgDir, resolvedBin)) {
        return false;
      }
      if (options.expectedPkgName) {
        const pkgJsonPath = path.join(options.pkgDir, 'package.json');
        if (!fs.existsSync(pkgJsonPath)) return false;
        const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
        if (!pkg || pkg.name !== options.expectedPkgName) return false;
        if (Array.isArray(pkg.os) && !pkg.os.includes(process.platform)) return false;
        if (Array.isArray(pkg.cpu) && !pkg.cpu.includes(process.arch)) return false;
      }

      const pkgManifests = [
        path.join(options.pkgDir, 'checksums.json'),
        path.join(options.pkgDir, 'bin', 'checksums.json'),
      ];
      for (const checksumsPath of pkgManifests) {
        if (fs.existsSync(checksumsPath)) {
          const checksums = JSON.parse(fs.readFileSync(checksumsPath, 'utf8'));
          const expected = extractManifestSha256(checksums, key, binName);
          if (!expected) {
            return false;
          }
          return actualHash === expected;
        }
      }
      // Production optional packages must be positively authenticated via checksums.json.
      return false;
    }

    const kitManifestPaths = [path.join(kitRoot, 'bin', 'checksums.json')];
    try {
      const tkPkgPath = require.resolve('tribunal-kit/package.json');
      const tkChecksums = path.join(path.dirname(tkPkgPath), 'bin', 'checksums.json');
      if (!kitManifestPaths.includes(tkChecksums)) {
        kitManifestPaths.push(tkChecksums);
      }
    } catch {}

    for (const checksumsPath of kitManifestPaths) {
      if (fs.existsSync(checksumsPath)) {
        const checksums = JSON.parse(fs.readFileSync(checksumsPath, 'utf8'));
        const expected = extractManifestSha256(checksums, key, binName);
        if (!expected) {
          return false;
        }
        return actualHash === expected;
      }
    }

    if (isGenuineKitDevRoot(kitRoot)) {
      const targetRoots = [
        path.join(kitRoot, 'target'),
        path.join(kitRoot, 'crates', 'core', 'target'),
      ];
      return targetRoots.some(rootDir => fs.existsSync(rootDir) && isCanonicalPathContained(rootDir, resolvedBin));
    }

    return false;
  } catch {
    return false;
  }
}

/**
 * Determine the path to the compiled Rust tribunal-core binary.
 * Resolves exclusively from trusted package locations, never process.cwd() or unverified PATH.
 *
 * @returns {string|null} Absolute path to verified executable or null.
 */
function getBinaryPath() {
  if (
    process.env.TRIBUNAL_FORCE_JS === '1' ||
    process.env.TRIBUNAL_FORCE_JS === 'true' ||
    process.env.TK_DISABLE_RUST === '1' ||
    process.env.TK_DISABLE_RUST === 'true'
  ) {
    return null;
  }

  const isWindows = process.platform === 'win32';
  const ext = isWindows ? '.exe' : '';
  const platform = process.platform;
  const arch = process.arch;

  const pkgName = `@tribunal-kit/core-${platform}-${arch}`;
  try {
    const pkgPath = require.resolve(`${pkgName}/package.json`);
    const pkgDir = path.dirname(pkgPath);
    const candidatePaths = [
      path.resolve(pkgDir, `bin/tribunal-core${ext}`),
      path.resolve(pkgDir, `tribunal-core${ext}`),
    ];
    for (const cand of candidatePaths) {
      if (
        fs.existsSync(cand) &&
        verifyBinaryIntegrity(cand, { pkgDir, expectedPkgName: pkgName })
      ) {
        return cand;
      }
    }
  } catch {}

  const kitRoot = path.resolve(__dirname, '..', '..');
  if (isGenuineKitDevRoot(kitRoot)) {
    const trustedDevCandidates = [
      path.join(kitRoot, 'target', 'release', `tribunal-core${ext}`),
      path.join(kitRoot, 'crates', 'core', 'target', 'release', `tribunal-core${ext}`),
    ];
    for (const cand of trustedDevCandidates) {
      if (fs.existsSync(cand) && verifyBinaryIntegrity(cand)) {
        return cand;
      }
    }
  }

  return null;
}

let assertWithinRoot;
try {
  ({ assertWithinRoot } = require('../../src/utils/path_containment'));
} catch {
  try {
    ({ assertWithinRoot } = require('../src/utils/path_containment'));
  } catch {
    try {
      ({ assertWithinRoot } = require(path.resolve(__dirname, '../../src/utils/path_containment')));
    } catch {
      assertWithinRoot = (root, targetPath) => {
        const resRoot = path.resolve(root);
        const resTarget = path.resolve(resRoot, targetPath);
        const rel = path.relative(resRoot, resTarget);
        if (
          rel === '..' ||
          rel.startsWith('..' + path.sep) ||
          rel.startsWith('../') ||
          path.isAbsolute(rel)
        ) {
          throw new Error(
            `Path security violation: Target "${targetPath}" escapes authorized root "${root}".`,
          );
        }
        return resTarget;
      };
    }
  }
}

module.exports = {
  // Agent discovery
  findAgentDir,
  // Package.json
  hasNpm,
  loadJson,
  // Filesystem
  walkDir,
  countFiles,
  DEFAULT_SKIP_DIRS,
  SOURCE_EXTENSIONS,
  // CLI
  parseArgs,
  // Commands
  normalizeCommand,
  runCommand,
  // Native binary resolution
  getBinaryPath,
  verifyBinaryIntegrity,
  BLOCKED_BINARY_SHA256,
  // Security
  assertWithinRoot,
};
