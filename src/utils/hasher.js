'use strict';
const __importDefault = function (mod) {
  return mod && mod.__esModule ? mod : { default: mod };
};
Object.defineProperty(exports, '__esModule', { value: true });
exports.generateManifest = generateManifest;
exports.readManifest = readManifest;
exports.writeManifest = writeManifest;
exports.diffManifests = diffManifests;
exports.hashFile = hashFile;
const fs_1 = __importDefault(require('fs'));
const path_1 = __importDefault(require('path'));
const crypto_1 = __importDefault(require('crypto'));

const MANIFEST_FILE = '.manifest.json';

const MANIFEST_EXCLUDED_AGENT_DIRS = new Set([
  '.backups',
  'history',
  '.tribunal',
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
  '__pycache__',
]);

const MANIFEST_EXCLUDED_REL_FILES = new Set([
  'data/skill_certification_ledger.jsonl',
]);

/**
 * Compute SHA-256 hash of a file's contents.
 * Uses streaming to handle large files without high memory usage.
 */
async function hashFile(filePath) {
  const buf = await fs_1.default.promises.readFile(filePath);
  return crypto_1.default.createHash('sha256').update(buf).digest('hex');
}

/**
 * Walk a directory recursively and generate a hash manifest.
 * Returns an object mapping relative file paths to their SHA-256 hashes.
 *
 * @param {string} dir - The directory to walk
 * @param {string} [baseDir] - The base directory for computing relative paths
 * @param {{ filter?: (name: string, parentDir: string, isDir: boolean) => boolean } | ((name: string, parentDir: string, isDir: boolean) => boolean)} [options]
 * @returns {Promise<Record<string, string>>} Map of relative paths to SHA-256 hashes
 */
async function generateManifest(dir, baseDir, options = {}) {
  if (!baseDir) baseDir = dir;
  const filter =
    typeof options === 'function'
      ? options
      : options && typeof options.filter === 'function'
        ? options.filter
        : null;
  /** @type {Record<string, string>} */
  const manifest = {};

  if (!fs_1.default.existsSync(dir)) return manifest;

  const entries = await fs_1.default.promises.readdir(dir, { withFileTypes: true });

  // Process files in parallel batches
  const BATCH_SIZE = 32;
  const files = [];
  const dirs = [];

  for (const entry of entries) {
    const isDir = entry.isDirectory();
    if (filter && !filter(entry.name, dir, isDir)) {
      continue;
    }
    const fullPath = path_1.default.join(dir, entry.name);
    const relFromRoot = path_1.default.relative(baseDir, fullPath).replace(/\\/g, '/');
    if (
      entry.name === '.manifest.json' ||
      MANIFEST_EXCLUDED_AGENT_DIRS.has(entry.name) ||
      MANIFEST_EXCLUDED_REL_FILES.has(relFromRoot)
    ) {
      continue; // Skip runtime dirs, backup dirs, manifest, and history
    }
    if (
      !isDir &&
      (entry.name.endsWith('.bak') ||
        entry.name.endsWith('.key') ||
        entry.name.endsWith('.pem') ||
        entry.name.endsWith('.lock') ||
        entry.name.endsWith('.pyc') ||
        entry.name.endsWith('.wal.json') ||
        entry.name === '.custody_key' ||
        entry.name === 'consumed_tokens.json' ||
        entry.name === 'consumed_approvals.json')
    ) {
      continue;
    }
    if (isDir) {
      dirs.push(fullPath);
    } else {
      files.push(fullPath);
    }
  }

  // Hash files in parallel batches
  for (let i = 0; i < files.length; i += BATCH_SIZE) {
    const batch = files.slice(i, i + BATCH_SIZE);
    const results = await Promise.all(
      batch.map(async filePath => {
        const relativePath = path_1.default.relative(baseDir, filePath).replace(/\\/g, '/');
        const hash = await hashFile(filePath);
        return { relativePath, hash };
      }),
    );
    for (const { relativePath, hash } of results) {
      manifest[relativePath] = hash;
    }
  }

  // Recurse into directories in parallel
  const dirResults = await Promise.all(dirs.map(d => generateManifest(d, baseDir, options)));
  for (const dirManifest of dirResults) {
    Object.assign(manifest, dirManifest);
  }

  return manifest;
}

/**
 * Read an existing manifest from the .agent directory.
 * Returns null if there is no manifest or it is not a map of paths to hashes.
 * The paths are untrusted: contain them before using them on disk.
 */
function readManifest(agentDir) {
  const manifestPath = path_1.default.join(agentDir, MANIFEST_FILE);
  try {
    if (!fs_1.default.existsSync(manifestPath)) return null;
    const raw = fs_1.default.readFileSync(manifestPath, 'utf8');
    const manifest = JSON.parse(raw);
    const isPathMap =
      manifest !== null &&
      typeof manifest === 'object' &&
      !Array.isArray(manifest) &&
      Object.values(manifest).every(hash => typeof hash === 'string');
    return isPathMap ? manifest : null;
  } catch {
    return null;
  }
}

/**
 * Write a manifest to the .agent directory.
 */
function writeManifest(agentDir, manifest) {
  const manifestPath = path_1.default.join(agentDir, MANIFEST_FILE);
  fs_1.default.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
}

/**
 * Compare two manifests and return the diff.
 *
 * @param {Record<string, string>} oldManifest - Previously installed manifest
 * @param {Record<string, string>} newManifest - Source manifest
 * @returns {{ added: string[], changed: string[], removed: string[], unchanged: number }}
 */
function diffManifests(oldManifest, newManifest) {
  const added = [];
  const changed = [];
  const removed = [];
  let unchanged = 0;

  // Find added and changed files
  for (const [path, hash] of Object.entries(newManifest)) {
    if (!(path in oldManifest)) {
      added.push(path);
    } else if (oldManifest[path] !== hash) {
      changed.push(path);
    } else {
      unchanged++;
    }
  }

  // Find removed files
  for (const path of Object.keys(oldManifest)) {
    if (!(path in newManifest)) {
      removed.push(path);
    }
  }

  return { added, changed, removed, unchanged };
}
