'use strict';
const __importDefault = function (mod) {
  return mod && mod.__esModule ? mod : { default: mod };
};
Object.defineProperty(exports, '__esModule', { value: true });
exports.cmdMemory = cmdMemory;
const fs_1 = __importDefault(require('fs'));
const path_1 = __importDefault(require('path'));
const crypto_1 = __importDefault(require('crypto'));
const logger_1 = require('../utils/logger');
const helpers_1 = require('../utils/helpers');
const { sanitizeTerminal } = require('../tui/theme');
const {
  acquireOwnershipLock,
  releaseOwnershipLock,
  assertNoSymlinkPath,
  writeFileAtomic,
} = require('../utils/ownership_lock');

/**
 * Tribunal Memory Engine — Node.js CLI Handler
 *
 * Routes memory subcommands to the Rust binary when available,
 * with a pure JS fallback for environments without native binaries.
 *
 * Commands:
 *   tk memory store --type semantic --content "..." --tags "db,orm"
 *   tk memory recall --query "database" --budget 2000
 *   tk memory gc
 *   tk memory stats
 *   tk memory export
 */

// ── Memory Index I/O (JS fallback) ──────────────────────────────────────────

const MEMORY_DIR = 'history/memory';
const INDEX_FILE = '.memory.idx';
const TOMBSTONE_FILE = '.memory.tombstones.json';
const PROJECTION_FILE = 'MEMORY.md';
const MAX_ENTRIES = 500;
const EPISODIC_TTL_DAYS = 30;

function resolveLockContainmentRoot(agentDest) {
  const resolved = path_1.default.resolve(agentDest);
  try {
    if (fs_1.default.existsSync(resolved)) {
      return typeof fs_1.default.realpathSync.native === 'function'
        ? fs_1.default.realpathSync.native(resolved)
        : fs_1.default.realpathSync(resolved);
    }
  } catch (_) {}
  return resolved;
}

function acquireLock(agentDest, operation = 'memory') {
  const memDir = getMemoryDir(agentDest);
  fs_1.default.mkdirSync(memDir, { recursive: true });
  const containmentRoot = resolveLockContainmentRoot(agentDest);
  const lockPath = path_1.default.join(containmentRoot, MEMORY_DIR, INDEX_FILE + '.lock');
  return acquireOwnershipLock(lockPath, {
    ttlMs: 10000,
    waitTimeoutMs: 15000,
    runtime: 'node',
    operation,
    containmentRoot,
  });
}

function releaseLock(lockHandle) {
  try {
    if (lockHandle && typeof lockHandle === 'object') {
      releaseOwnershipLock(lockHandle);
    }
  } catch (err) {
    (0, logger_1.warn)(`Failed to release lock: ${err && err.message ? err.message : err}`);
  }
}

function getMemoryDir(agentDest) {
  return path_1.default.join(agentDest, MEMORY_DIR);
}

function getIndexPath(agentDest) {
  return path_1.default.join(getMemoryDir(agentDest), INDEX_FILE);
}

function getTombstonePath(agentDest) {
  return path_1.default.join(getMemoryDir(agentDest), TOMBSTONE_FILE);
}

function canonicalizeMemoryEntry(entry) {
  const rel = Array.isArray(entry.relations)
    ? entry.relations.map(r => String(r)).sort()
    : [];
  const tags = Array.isArray(entry.tags) ? entry.tags.map(t => String(t)) : [];
  return {
    access_count: entry.access_count || 0,
    authoritative: Boolean(entry.authoritative),
    confidence: typeof entry.confidence === 'number' ? entry.confidence : 1.0,
    content: entry.content,
    created_at: entry.created_at,
    id: entry.id,
    last_accessed: entry.last_accessed || entry.created_at,
    memory_type: entry.memory_type,
    ...(typeof entry.priority === 'number' ? { priority: entry.priority } : {}),
    ...(rel.length > 0 ? { relations: rel } : {}),
    session_id: entry.session_id || null,
    source: entry.source || 'manual',
    tags,
    token_estimate: entry.token_estimate || 0,
    trust_tier: entry.trust_tier || 'UNVERIFIED_ADVISORY',
  };
}

function computeEntryDigest(entry) {
  return crypto_1.default
    .createHash('sha256')
    .update(JSON.stringify(canonicalizeMemoryEntry(entry)), 'utf8')
    .digest('hex')
    .slice(0, 16);
}

function sleepSyncMs(ms) {
  if (ms <= 0) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch (_) {
    const end = Date.now() + ms;
    while (Date.now() < end) {}
  }
}

function isTransientWinFsErr(err) {
  return Boolean(
    process.platform === 'win32' &&
      err &&
      (err.code === 'EPERM' || err.code === 'EACCES' || err.code === 'EBUSY'),
  );
}

function readFileWithWinRetry(filePath, containmentRoot, encoding = 'utf8', maxAttempts = 6) {
  assertNoSymlinkPath(filePath, containmentRoot);
  let lastErr;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return fs_1.default.readFileSync(filePath, encoding);
    } catch (err) {
      lastErr = err;
      if (err && err.code === 'ENOENT') throw err;
      if (!isTransientWinFsErr(err) || attempt === maxAttempts - 1) throw err;
      sleepSyncMs(15 * (attempt + 1));
    }
  }
  throw lastErr;
}

function loadTombstones(agentDest) {
  const containmentRoot = resolveLockContainmentRoot(agentDest);
  const tombPath = path_1.default.join(containmentRoot, MEMORY_DIR, TOMBSTONE_FILE);
  try {
    const raw = readFileWithWinRetry(tombPath, containmentRoot, 'utf8');
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      (parsed.version !== undefined && parsed.version !== 1) ||
      !Array.isArray(parsed.tombstones)
    ) {
      throw new Error(`Invalid memory tombstone schema at ${tombPath}`);
    }
    return parsed;
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { version: 1, tombstones: [] };
    }
    throw err;
  }
}

function saveTombstones(agentDest, store, lockHandle) {
  const containmentRoot =
    (lockHandle && lockHandle.containmentRoot) || resolveLockContainmentRoot(agentDest);
  const tombPath = path_1.default.join(containmentRoot, MEMORY_DIR, TOMBSTONE_FILE);
  writeFileAtomic(tombPath, JSON.stringify(store, null, 2), {
    lockHandle: lockHandle || undefined,
    containmentRoot,
  });
}

function recordTombstones(agentDest, deletedIds, reason, lockHandle) {
  if (!Array.isArray(deletedIds) || deletedIds.length === 0) return;
  const store = loadTombstones(agentDest);
  const byId = new Map(store.tombstones.map(t => [Number(t.id), t]));
  const deletedAt = new Date().toISOString();
  for (const rawId of deletedIds) {
    const id = Number(rawId);
    if (!Number.isInteger(id) || id < 0) continue;
    byId.set(id, {
      id,
      deleted_at: deletedAt,
      reason: String(reason || 'deleted'),
      synced: false,
    });
  }
  store.tombstones = Array.from(byId.values()).sort((a, b) => a.id - b.id);
  saveTombstones(agentDest, store, lockHandle);
}

const VALID_MEMORY_TYPES = new Set(['episodic', 'semantic', 'procedural', 'working']);

function validateMemoryEntry(entry, idx, indexPath) {
  const isPlain =
    entry !== null &&
    typeof entry === 'object' &&
    !Array.isArray(entry) &&
    Object.prototype.toString.call(entry) === '[object Object]';
  if (!isPlain) {
    throw new Error(
      `Invalid memory index schema at ${indexPath}: entries[${idx}] must be a plain object`,
    );
  }
  if (!Number.isInteger(entry.id) || entry.id < 0) {
    throw new Error(
      `Invalid memory index schema at ${indexPath}: entries[${idx}].id must be a non-negative integer`,
    );
  }
  if (!VALID_MEMORY_TYPES.has(entry.memory_type)) {
    throw new Error(
      `Invalid memory index schema at ${indexPath}: entries[${idx}].memory_type is invalid`,
    );
  }
  if (typeof entry.content !== 'string' || entry.content.length === 0) {
    throw new Error(
      `Invalid memory index schema at ${indexPath}: entries[${idx}].content must be a non-empty string`,
    );
  }
  if (!Array.isArray(entry.tags) || !entry.tags.every(t => typeof t === 'string')) {
    throw new Error(
      `Invalid memory index schema at ${indexPath}: entries[${idx}].tags must be an array of strings`,
    );
  }
  if (typeof entry.created_at !== 'string' || entry.created_at.length === 0) {
    throw new Error(
      `Invalid memory index schema at ${indexPath}: entries[${idx}].created_at must be a non-empty string`,
    );
  }
  if (entry.last_accessed !== undefined && typeof entry.last_accessed !== 'string') {
    throw new Error(
      `Invalid memory index schema at ${indexPath}: entries[${idx}].last_accessed must be a string`,
    );
  }
  if (
    entry.access_count !== undefined &&
    (typeof entry.access_count !== 'number' ||
      !Number.isFinite(entry.access_count) ||
      entry.access_count < 0)
  ) {
    throw new Error(
      `Invalid memory index schema at ${indexPath}: entries[${idx}].access_count must be a non-negative number`,
    );
  }
  if (
    entry.token_estimate !== undefined &&
    (typeof entry.token_estimate !== 'number' ||
      !Number.isFinite(entry.token_estimate) ||
      entry.token_estimate < 0)
  ) {
    throw new Error(
      `Invalid memory index schema at ${indexPath}: entries[${idx}].token_estimate must be a non-negative number`,
    );
  }
  if (
    entry.source !== undefined &&
    (typeof entry.source !== 'string' || entry.source.length === 0)
  ) {
    throw new Error(
      `Invalid memory index schema at ${indexPath}: entries[${idx}].source must be a non-empty string`,
    );
  }
  if (
    entry.session_id !== undefined &&
    entry.session_id !== null &&
    typeof entry.session_id !== 'string'
  ) {
    throw new Error(
      `Invalid memory index schema at ${indexPath}: entries[${idx}].session_id must be string or null`,
    );
  }
  if (
    entry.priority !== undefined &&
    (typeof entry.priority !== 'number' || !Number.isFinite(entry.priority) || entry.priority < 0)
  ) {
    throw new Error(
      `Invalid memory index schema at ${indexPath}: entries[${idx}].priority must be a non-negative number`,
    );
  }
  if (
    entry.confidence !== undefined &&
    (typeof entry.confidence !== 'number' ||
      !Number.isFinite(entry.confidence) ||
      entry.confidence < 0 ||
      entry.confidence > 1)
  ) {
    throw new Error(
      `Invalid memory index schema at ${indexPath}: entries[${idx}].confidence must be between 0 and 1`,
    );
  }
  if (
    entry.relations !== undefined &&
    (!Array.isArray(entry.relations) ||
      !entry.relations.every(r => Number.isInteger(r) || typeof r === 'string'))
  ) {
    throw new Error(
      `Invalid memory index schema at ${indexPath}: entries[${idx}].relations must be an array of IDs`,
    );
  }
  if (entry.trust_tier !== undefined && typeof entry.trust_tier !== 'string') {
    throw new Error(
      `Invalid memory index schema at ${indexPath}: entries[${idx}].trust_tier must be a string`,
    );
  }
  if (entry.authoritative !== undefined && typeof entry.authoritative !== 'boolean') {
    throw new Error(
      `Invalid memory index schema at ${indexPath}: entries[${idx}].authoritative must be a boolean`,
    );
  }
}

function validateMemoryIndex(parsed, indexPath) {
  const isPlainRoot =
    parsed !== null &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    Object.prototype.toString.call(parsed) === '[object Object]';
  if (!isPlainRoot || !Array.isArray(parsed.entries)) {
    throw new Error(
      `Invalid memory index schema at ${indexPath}: expected object with entries array`,
    );
  }
  if (parsed.version !== undefined && (!Number.isInteger(parsed.version) || parsed.version < 1)) {
    throw new Error(
      `Invalid memory index schema at ${indexPath}: version must be a positive integer`,
    );
  }
  if (parsed.next_id !== undefined && (!Number.isInteger(parsed.next_id) || parsed.next_id < 0)) {
    throw new Error(
      `Invalid memory index schema at ${indexPath}: next_id must be a non-negative integer`,
    );
  }
  for (let i = 0; i < parsed.entries.length; i++) {
    validateMemoryEntry(parsed.entries[i], i, indexPath);
  }
}

function loadIndex(agentDest) {
  const containmentRoot = resolveLockContainmentRoot(agentDest);
  const indexPath = path_1.default.join(containmentRoot, MEMORY_DIR, INDEX_FILE);
  let content;
  try {
    content = readFileWithWinRetry(indexPath, containmentRoot, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { version: 1, entries: [], next_id: 1 };
    }
    throw new Error(`Failed to read memory index at ${indexPath}: ${err ? err.message : err}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    throw new Error(`Corrupted memory index at ${indexPath}: ${err ? err.message : err}`);
  }
  validateMemoryIndex(parsed, indexPath);
  return parsed;
}

function saveIndex(agentDest, index, lockHandle = null, options = {}) {
  const memDir = getMemoryDir(agentDest);
  if (!lockHandle) {
    fs_1.default.mkdirSync(memDir, { recursive: true });
  }
  const containmentRoot =
    (lockHandle && lockHandle.containmentRoot) || resolveLockContainmentRoot(agentDest);
  const indexPath = path_1.default.join(containmentRoot, MEMORY_DIR, INDEX_FILE);
  writeFileAtomic(indexPath, JSON.stringify(index, null, 2), {
    lockHandle: lockHandle || undefined,
    containmentRoot,
    ...(options.fsync === false ? { fsync: false } : {}),
  });
}

function estimateTokens(text) {
  return Math.ceil(text.length / 4);
}

function nowEpochStr() {
  return `${Math.floor(Date.now() / 1000)}Z`;
}

function daysSince(ts) {
  const created = parseInt(ts.replace('Z', ''), 10) || 0;
  const now = Math.floor(Date.now() / 1000);
  return Math.floor((now - created) / 86400);
}

// ── Scoring Engine (BM25 + Priority + Confidence + Recency + Frequency) ─────

const MEMORY_TYPES = Object.freeze({
  SEMANTIC: 'semantic',
  PROCEDURAL: 'procedural',
  EPISODIC: 'episodic',
  WORKING: 'working',
});
const VALID_TYPES = Object.freeze(['semantic', 'procedural', 'episodic', 'working']);
const TYPE_PRIORITY = Object.freeze({
  semantic: 1.0,
  procedural: 0.9,
  episodic: 0.7,
  working: 0.5,
});

function computeScore(entry, query, corpus = []) {
  if (!query || typeof query !== 'string' || !entry.content) return 0;
  const queryLower = query.toLowerCase().trim();
  if (!queryLower) return 0;
  const contentLower = entry.content.toLowerCase();
  const tags = Array.isArray(entry.tags) ? entry.tags : [];
  const tagsLower = tags.map(t => String(t).toLowerCase());
  const rawWords = queryLower.split(/\s+/).filter(Boolean);
  const bm25Words = rawWords.filter(w => w.length > 2);

  let relevance = 0;
  if (Array.isArray(corpus) && corpus.length > 0 && bm25Words.length > 0) {
    const k1 = 1.2;
    const b = 0.75;
    let totalLen = 0;
    for (let i = 0; i < corpus.length; i++) {
      totalLen += corpus[i].content ? corpus[i].content.length : 0;
    }
    const avgdl = totalLen / corpus.length || 100;
    const dl = contentLower.length;

    for (const word of bm25Words) {
      const termFreq = contentLower.split(word).length - 1;
      const tagHit = tagsLower.some(t => t.includes(word));
      if (termFreq === 0 && !tagHit) continue;
      const tf = termFreq + (tagHit ? 2 : 0);
      let docFreq = 0;
      for (let i = 0; i < corpus.length; i++) {
        if (corpus[i].content && corpus[i].content.toLowerCase().includes(word)) {
          docFreq++;
        }
      }
      const idf = Math.log((corpus.length - docFreq + 0.5) / (docFreq + 0.5) + 1.0);
      relevance += (idf * (tf * (k1 + 1))) / (tf + k1 * (1 - b + b * (dl / avgdl)));
    }
  }

  // Exact phrase, short token (<=2 chars), and tag fallback matching
  if (contentLower.includes(queryLower)) {
    relevance += corpus.length > 0 ? 2.0 : 1.0;
  } else if (relevance === 0) {
    if (tagsLower.some(t => t.includes(queryLower))) {
      relevance = 0.8;
    } else if (rawWords.some(word => contentLower.includes(word) || tagsLower.some(t => t.includes(word)))) {
      relevance = 0.3;
    }
  }

  if (relevance === 0) return 0;

  const priority =
    typeof entry.priority === 'number'
      ? entry.priority
      : TYPE_PRIORITY[entry.memory_type] || 0.5;
  const confidence = typeof entry.confidence === 'number' ? entry.confidence : 1.0;
  let recency = 0;
  if (entry.memory_type === 'episodic') {
    const age = daysSince(entry.created_at);
    recency = Math.exp(-age / 30);
  }
  const freqBoost = Math.max(0, Math.log(entry.access_count || 1)) * 0.05;

  return relevance * priority * confidence + recency + freqBoost;
}

// ── Store ───────────────────────────────────────────────────────────────────

function memoryStore(agentDest, type, content, tags = [], sessionId = null, options = {}) {
  if (!VALID_TYPES.includes(type)) {
    throw new Error(`Invalid memory type: "${type}". Must be one of: ${VALID_TYPES.join(', ')}`);
  }
  if (!content || typeof content !== 'string' || content.trim().length === 0) {
    throw new Error('Memory content cannot be empty');
  }

  const opts =
    sessionId && typeof sessionId === 'object'
      ? { ...sessionId, ...(options || {}) }
      : { ...(options || {}), sessionId: sessionId || options?.sessionId || options?.session_id || null };
  const maxEntries =
    Number.isInteger(opts.maxEntries) && opts.maxEntries > 0 ? opts.maxEntries : MAX_ENTRIES;
  const cleanTags = Array.isArray(tags)
    ? tags.filter(t => typeof t === 'string' && t.trim().length > 0).map(t => t.trim())
    : [];
  const resolvedSource = opts.source || (type === 'working' ? 'session' : 'manual');
  const resolvedConfidence =
    typeof opts.confidence === 'number'
      ? opts.confidence
      : resolvedSource === 'learned'
        ? 0.5
        : 1.0;

  let validatedContent = content.trim();
  // A literal path, so that the copy of this file in a project's .agent/runtime finds it too.
  const { validateMemoryAdmission } = require('../../.agent/scripts/engineering_memory.js');
  const admission = validateMemoryAdmission({
    title: `memory_${type}`,
    content: validatedContent,
    status: 'OBSERVED',
    provenance: 'repository_evidence',
  });
  if (!admission.valid) {
    throw Object.assign(new Error(admission.reason), { code: 'ERR_MEMORY_NOT_ADMITTED' });
  }
  if (admission.sanitizedRecord && typeof admission.sanitizedRecord.content === 'string') {
    validatedContent = admission.sanitizedRecord.content;
  }

  const lockHandle = acquireLock(agentDest, 'memory.store');
  try {
    const index = loadIndex(agentDest);
    if (opts.skipExisting) {
      const same = index.entries.find(
        e => e.memory_type === type && e.content === validatedContent,
      );
      if (same) return { id: same.id, type, token_estimate: same.token_estimate, existing: true };
    }

    // Enforce cap — auto-GC if needed (record tombstones so deletions never resurrect on ledger rebuild)
    const autoEvictedIds = [];
    if (index.entries.length >= maxEntries) {
      const keptNonWorking = [];
      for (const e of index.entries) {
        if (e.memory_type === 'working') autoEvictedIds.push(e.id);
        else keptNonWorking.push(e);
      }
      index.entries = keptNonWorking;
      if (index.entries.length >= maxEntries) {
        const keptValidEpisodic = [];
        for (const e of index.entries) {
          if (e.memory_type === 'episodic' && daysSince(e.created_at) >= EPISODIC_TTL_DAYS) {
            autoEvictedIds.push(e.id);
          } else {
            keptValidEpisodic.push(e);
          }
        }
        index.entries = keptValidEpisodic;
      }
      if (index.entries.length >= maxEntries) {
        throw new Error(`Memory at capacity (${maxEntries}). Run: tk memory gc`);
      }
    }

    const now = nowEpochStr();
    const id =
      index.next_id ||
      (index.entries.length > 0 ? Math.max(...index.entries.map(e => e.id)) + 1 : 1);
    const entry = {
      id,
      memory_type: type,
      content: validatedContent,
      tags: cleanTags,
      created_at: now,
      last_accessed: now,
      access_count: 0,
      token_estimate: estimateTokens(validatedContent),
      source: resolvedSource,
      session_id: opts.sessionId || null,
      ...(typeof opts.priority === 'number' ? { priority: opts.priority } : {}),
      ...(Array.isArray(opts.relations) && opts.relations.length > 0
        ? { relations: opts.relations }
        : {}),
      confidence: resolvedConfidence,
      trust_tier: 'UNVERIFIED_ADVISORY',
      authoritative: false,
    };

    if (autoEvictedIds.length > 0) {
      loadTombstones(agentDest);
    }
    index.entries.push(entry);
    index.next_id = id + 1;
    saveIndex(agentDest, index, lockHandle);
    if (autoEvictedIds.length > 0) {
      recordTombstones(agentDest, autoEvictedIds, 'auto_capacity_gc', lockHandle);
    }
    generateProjection(agentDest, index, lockHandle, { fsync: false });

    return { id, type: entry.memory_type, token_estimate: entry.token_estimate };
  } finally {
    releaseLock(lockHandle);
  }
}

// ── Recall ──────────────────────────────────────────────────────────────────

/**
 * @param {string} agentDest
 * @param {string} query
 * @param {number} [budget=2000]
 * @param {Record<string, any>} [options={}]
 */
function memoryRecall(agentDest, query, budget = 2000, options = {}) {
  const isReadOnly = Boolean(
    options && typeof options === 'object' && (options.updateAccessStats === false || options.readOnly === true),
  );
  const lockHandle = isReadOnly ? null : acquireLock(agentDest, 'memory.recall');
  try {
    const index = loadIndex(agentDest);
    const targetSessionId =
      options && typeof options === 'object' && 'sessionId' in options ? options.sessionId : null;

    const visibleEntries = index.entries.filter(entry => {
      if (entry.memory_type === 'working' && entry.session_id) {
        if (!targetSessionId || entry.session_id !== targetSessionId) return false;
      }
      return true;
    });

    const scored = visibleEntries
      .map(entry => ({ entry, score: computeScore(entry, query, visibleEntries) }))
      .filter(s => s.score > 0);

    // 1-hop relational score boosting (consolidated from M060 MemoryEngine)
    // Accumulate into a separate Map so boosts do not compound multi-hop in one loop.
    const boosts = new Map();
    for (const s of scored) {
      if (Array.isArray(s.entry.relations)) {
        for (const relId of s.entry.relations) {
          const key = String(relId);
          boosts.set(key, (boosts.get(key) || 0) + s.score * 0.2);
        }
      }
    }
    for (const s of scored) {
      const boost = boosts.get(String(s.entry.id));
      if (boost) {
        s.score += boost;
      }
    }

    scored.sort((a, b) => b.score - a.score);

    let totalTokens = 0;
    const results = [];

    for (const { entry, score } of scored) {
      if (totalTokens + entry.token_estimate > budget) break;
      totalTokens += entry.token_estimate;
      if (!isReadOnly) {
        entry.last_accessed = nowEpochStr();
        entry.access_count = (entry.access_count || 0) + 1;
      }
      results.push({ ...entry, score });
    }

    // Persist updated access metadata cleanly only when mutable recall requested
    if (!isReadOnly && results.length > 0) {
      saveIndex(agentDest, index, lockHandle);
    }

    return { results, tokens_used: totalTokens, budget };
  } finally {
    if (lockHandle) releaseLock(lockHandle);
  }
}

function memoryGet(agentDest, id) {
  const targetId = Number(id);
  const index = loadIndex(agentDest);
  const entry = index.entries.find(e => e.id === targetId);
  if (!entry) return null;
  return {
    id: entry.id,
    memory_type: entry.memory_type,
    content: entry.content,
    tags: entry.tags || [],
    priority: entry.priority != null ? entry.priority : 1.0,
    created_at: entry.created_at,
    last_accessed: entry.last_accessed,
    access_count: entry.access_count || 0,
    token_estimate: entry.token_estimate,
    source: entry.source,
    session_id: entry.session_id,
    relations: entry.relations || [],
    confidence: typeof entry.confidence === 'number' ? entry.confidence : 1.0,
  };
}

function memoryDelete(agentDest, id) {
  const targetId = Number(id);
  const lockHandle = acquireLock(agentDest, 'memory.delete');
  try {
    const index = loadIndex(agentDest);
    const before = index.entries.length;
    index.entries = index.entries.filter(e => e.id !== targetId);
    if (index.entries.length === before) return false;
    loadTombstones(agentDest);
    saveIndex(agentDest, index, lockHandle);
    recordTombstones(agentDest, [targetId], 'delete', lockHandle);
    generateProjection(agentDest, index, lockHandle, { fsync: false });
    return true;
  } finally {
    releaseLock(lockHandle);
  }
}

function memoryClearWorking(agentDest) {
  const lockHandle = acquireLock(agentDest, 'memory.clear_working');
  try {
    const index = loadIndex(agentDest);
    const removedIds = [];
    const kept = [];
    for (const e of index.entries) {
      if (e.memory_type === 'working') removedIds.push(e.id);
      else kept.push(e);
    }
    index.entries = kept;
    const removed = removedIds.length;
    if (removed > 0) {
      loadTombstones(agentDest);
      saveIndex(agentDest, index, lockHandle);
      recordTombstones(agentDest, removedIds, 'clear_working', lockHandle);
      generateProjection(agentDest, index, lockHandle, { fsync: false });
    }
    return removed;
  } finally {
    releaseLock(lockHandle);
  }
}

// ── Garbage Collect ─────────────────────────────────────────────────────────

function memoryGc(agentDest) {
  const lockHandle = acquireLock(agentDest, 'memory.store');
  try {
    const index = loadIndex(agentDest);
    const before = index.entries.length;

    let workingRemoved = 0;
    let episodicRemoved = 0;
    const removedIds = [];

    index.entries = index.entries.filter(e => {
      if (e.memory_type === 'working') {
        workingRemoved++;
        removedIds.push(e.id);
        return false;
      }
      if (e.memory_type === 'episodic' && daysSince(e.created_at) >= EPISODIC_TTL_DAYS) {
        episodicRemoved++;
        removedIds.push(e.id);
        return false;
      }
      return true;
    });

    if (removedIds.length > 0) {
      loadTombstones(agentDest);
    }
    saveIndex(agentDest, index, lockHandle);
    if (removedIds.length > 0) {
      recordTombstones(agentDest, removedIds, 'gc', lockHandle);
    }
    generateProjection(agentDest, index, lockHandle, { fsync: false });

    return {
      working_removed: workingRemoved,
      episodic_removed: episodicRemoved,
      before,
      after: index.entries.length,
    };
  } finally {
    releaseLock(lockHandle);
  }
}

// ── Stats ───────────────────────────────────────────────────────────────────

function memoryStats(agentDest, maxEntries = MAX_ENTRIES) {
  const index = loadIndex(agentDest);
  const total = index.entries.length;
  const semantic = index.entries.filter(e => e.memory_type === 'semantic').length;
  const procedural = index.entries.filter(e => e.memory_type === 'procedural').length;
  const episodic = index.entries.filter(e => e.memory_type === 'episodic').length;
  const working = index.entries.filter(e => e.memory_type === 'working').length;
  const totalTokens = index.entries.reduce((sum, e) => sum + (e.token_estimate || 0), 0);
  const byType = {};
  for (const type of VALID_TYPES) {
    const typeEntries = index.entries.filter(e => e.memory_type === type);
    byType[type] = {
      count: typeEntries.length,
      total_chars: typeEntries.reduce((sum, e) => sum + (e.content ? e.content.length : 0), 0),
      estimated_tokens: typeEntries.reduce((sum, e) => sum + (e.token_estimate || 0), 0),
    };
  }
  return {
    total,
    semantic,
    procedural,
    episodic,
    working,
    total_tokens: totalTokens,
    capacity: maxEntries,
    by_type: byType,
  };
}

// ── Projection Generator ───────────────────────────────────────────────────

function generateProjection(agentDest, index, lockHandle = null, options = {}) {
  if (!index) index = loadIndex(agentDest);

  let md = '# 🧠 Tribunal Memory Index\n';
  md += '> Auto-generated by `tribunal-kit memory export`. Do not edit manually.\n';

  const sem = index.entries.filter(e => e.memory_type === 'semantic');
  const proc = index.entries.filter(e => e.memory_type === 'procedural');
  const ep = index.entries.filter(e => e.memory_type === 'episodic');
  const work = index.entries.filter(e => e.memory_type === 'working');

  md += `> Entries: ${index.entries.length} | Semantic: ${sem.length} | Procedural: ${proc.length} | Episodic: ${ep.length} | Working: ${work.length}\n\n`;

  if (sem.length > 0) {
    md += '## SEMANTIC (Permanent Facts)\n';
    md += '| ID | Content | Tags | Source | Created |\n';
    md += '|----|---------|------|--------|---------|\n';
    for (const e of sem) {
      md += `| ${e.id} | ${e.content.replace(/\|/g, '\\|')} | ${e.tags.join(', ')} | ${e.source} | ${e.created_at} |\n`;
    }
    md += '\n';
  }

  if (proc.length > 0) {
    md += '## PROCEDURAL (How-To Recipes)\n';
    md += '| ID | Content | Tags | Source | Created |\n';
    md += '|----|---------|------|--------|---------|\n';
    for (const e of proc) {
      md += `| ${e.id} | ${e.content.replace(/\|/g, '\\|')} | ${e.tags.join(', ')} | ${e.source} | ${e.created_at} |\n`;
    }
    md += '\n';
  }

  if (ep.length > 0) {
    md += '## EPISODIC (Session History — auto-decays after 30 days)\n';
    md += '| ID | Content | Tags | Source | Created | Days Remaining |\n';
    md += '|----|---------|------|--------|---------|----------------|\n';
    for (const e of ep) {
      const remaining = Math.max(0, EPISODIC_TTL_DAYS - daysSince(e.created_at));
      md += `| ${e.id} | ${e.content.replace(/\|/g, '\\|')} | ${e.tags.join(', ')} | ${e.source} | ${e.created_at} | ${remaining} |\n`;
    }
    md += '\n';
  }

  if (work.length > 0) {
    md += '## WORKING (Current Session — cleared on GC)\n';
    md += '| ID | Content | Tags | Session |\n';
    md += '|----|---------|------|---------|\n';
    for (const e of work) {
      md += `| ${e.id} | ${e.content.replace(/\|/g, '\\|')} | ${e.tags.join(', ')} | ${e.session_id || '—'} |\n`;
    }
    md += '\n';
  }

  if (index.entries.length === 0) {
    md += '*No memories recorded yet. Run `tk memory store` to add your first memory.*\n';
  }

  const containmentRoot =
    (lockHandle && lockHandle.containmentRoot) || resolveLockContainmentRoot(agentDest);
  const projPath = path_1.default.join(containmentRoot, MEMORY_DIR, PROJECTION_FILE);
  writeFileAtomic(projPath, md, {
    lockHandle: lockHandle || undefined,
    containmentRoot,
    ...(options.fsync === false ? { fsync: false } : {}),
  });

  return projPath;
}

// ── CLI Router ──────────────────────────────────────────────────────────────

async function cmdMemory(flags = {}, processArgs = process.argv, quiet = false) {
  const allArgs = Array.isArray(processArgs) ? processArgs.slice(2) : [];
  if (flags.quiet || allArgs.includes('--quiet')) {
    quiet = true;
  }

  let targetDir = flags.path ? path_1.default.resolve(flags.path) : process.cwd();
  const pathIdx = allArgs.findIndex(a => a === '--path' || a.startsWith('--path='));
  if (pathIdx !== -1) {
    if (allArgs[pathIdx].startsWith('--path=')) {
      targetDir = path_1.default.resolve(allArgs[pathIdx].split('=').slice(1).join('='));
    } else if (allArgs[pathIdx + 1] && !allArgs[pathIdx + 1].startsWith('-')) {
      targetDir = path_1.default.resolve(allArgs[pathIdx + 1]);
    }
  }

  const agentDest = path_1.default.join(targetDir, '.agent');

  if (!fs_1.default.existsSync(agentDest)) {
    (0, logger_1.err)('.agent/ not found. Run: npx tribunal-kit init');
    process.exit(1);
  }

  const memIdx = allArgs.indexOf('memory');
  const searchArgs = memIdx !== -1 ? allArgs.slice(memIdx + 1) : allArgs;

  let subcommand = null;
  const subPositional = [];

  for (let i = 0; i < searchArgs.length; i++) {
    const a = searchArgs[i];
    if (a.startsWith('--')) {
      if (
        ['--path', '--budget', '--type', '--content', '--tags', '--session-id', '--query'].includes(
          a,
        )
      ) {
        i++;
      }
      continue;
    }
    if (a.startsWith('-')) {
      continue;
    }
    if (!subcommand) {
      subcommand = a;
    } else {
      subPositional.push(a);
    }
  }

  const args = searchArgs;

  if (
    !subcommand ||
    subcommand === 'help' ||
    subcommand === '--help' ||
    subcommand === '-h' ||
    (allArgs.includes('--help') && !subcommand)
  ) {
    (0, helpers_1.banner)(quiet);
    const W = 62;
    const title = '  Tribunal Memory — 4-Type Taxonomy Engine';
    const trail = ' '.repeat(Math.max(0, W - title.length));
    console.log(`  ${(0, logger_1.c)('cyan', '\u2554' + '\u2550'.repeat(W) + '\u2557')}`);
    console.log(
      `  ${(0, logger_1.c)('cyan', '\u2551')}${(0, logger_1.bold)((0, logger_1.c)('white', title))}${trail}${(0, logger_1.c)('cyan', '\u2551')}`,
    );
    console.log(`  ${(0, logger_1.c)('cyan', '\u255a' + '\u2550'.repeat(W) + '\u255d')}`);
    console.log();
    (0, logger_1.log)(
      `  ${(0, logger_1.c)('cyan', 'store'.padEnd(10))}  ${(0, logger_1.c)('gray', 'Store a new memory entry')}`,
    );
    (0, logger_1.log)(
      `  ${(0, logger_1.c)('cyan', 'recall'.padEnd(10))}  ${(0, logger_1.c)('gray', 'Budget-constrained memory recall')}`,
    );
    (0, logger_1.log)(
      `  ${(0, logger_1.c)('cyan', 'gc'.padEnd(10))}  ${(0, logger_1.c)('gray', 'Garbage collect expired/working memories')}`,
    );
    (0, logger_1.log)(
      `  ${(0, logger_1.c)('cyan', 'stats'.padEnd(10))}  ${(0, logger_1.c)('gray', 'Show memory index statistics')}`,
    );
    (0, logger_1.log)(
      `  ${(0, logger_1.c)('cyan', 'export'.padEnd(10))}  ${(0, logger_1.c)('gray', 'Export MEMORY.md projection')}`,
    );
    console.log();
    (0, logger_1.log)((0, logger_1.bold)('  Memory Types'));
    (0, logger_1.log)(`  ${(0, logger_1.c)('gray', '─'.repeat(40))}`);
    (0, logger_1.log)(
      `  ${(0, logger_1.c)('green', 'semantic'.padEnd(14))}  ${(0, logger_1.c)('gray', 'Permanent project facts & rules')}`,
    );
    (0, logger_1.log)(
      `  ${(0, logger_1.c)('green', 'procedural'.padEnd(14))}  ${(0, logger_1.c)('gray', 'How-to recipes & build steps')}`,
    );
    (0, logger_1.log)(
      `  ${(0, logger_1.c)('yellow', 'episodic'.padEnd(14))}  ${(0, logger_1.c)('gray', 'Session events (30-day TTL)')}`,
    );
    (0, logger_1.log)(
      `  ${(0, logger_1.c)('yellow', 'working'.padEnd(14))}  ${(0, logger_1.c)('gray', 'Scratch memory (cleared on GC)')}`,
    );
    console.log();
    (0, logger_1.log)((0, logger_1.bold)('  Examples'));
    (0, logger_1.log)(`  ${(0, logger_1.c)('gray', '─'.repeat(40))}`);
    (0, logger_1.log)(
      `  ${(0, logger_1.c)('gray', '▸')} ${(0, logger_1.c)('white', 'tk memory store --type semantic --content "Uses PostgreSQL" --tags db,orm')}`,
    );
    (0, logger_1.log)(
      `  ${(0, logger_1.c)('gray', '▸')} ${(0, logger_1.c)('white', 'tk memory recall --query "database" --budget 2000')}`,
    );
    (0, logger_1.log)(
      `  ${(0, logger_1.c)('gray', '▸')} ${(0, logger_1.c)('white', 'tk memory gc')}`,
    );
    (0, logger_1.log)(
      `  ${(0, logger_1.c)('gray', '▸')} ${(0, logger_1.c)('white', 'tk memory stats')}`,
    );
    (0, logger_1.log)(
      `  ${(0, logger_1.c)('gray', '▸')} ${(0, logger_1.c)('white', 'tk memory export')}`,
    );
    console.log();
    process.exit(0);
  }

  // Parse flags from remaining args
  function getFlag(name) {
    for (let i = 0; i < args.length; i++) {
      if (args[i] === `--${name}`) {
        return args[i + 1] || null;
      }
      if (args[i].startsWith(`--${name}=`)) {
        return args[i].slice(name.length + 3);
      }
    }
    return flags[name] !== undefined ? String(flags[name]) : null;
  }

  try {
    switch (subcommand) {
      case 'store': {
        if (
          args.includes('--help') ||
          args.includes('-h') ||
          allArgs.includes('--help') ||
          allArgs.includes('-h')
        ) {
          console.log(`Usage: tk memory store [OPTIONS] --type <TYPE> --content <CONTENT>

Store a new memory entry

Options:
      --type <TYPE>        Memory type: episodic, semantic, procedural, working
      --content <CONTENT>  The memory content to store
      --tags <TAGS>        Comma-separated tags for searchability
      --session-id <ID>    Session ID (for working memory)
  -h, --help               Print help`);
          process.exit(0);
        }
        const type = getFlag('type');
        const content = getFlag('content');
        const tagsRaw = getFlag('tags') || '';
        const sessionId = getFlag('session-id');
        if (!type || !content) {
          (0, logger_1.err)(
            'Usage: tk memory store --type <type> --content "<text>" [--tags tag1,tag2]',
          );
          process.exit(1);
        }
        const tags = tagsRaw
          .split(',')
          .map(t => t.trim())
          .filter(t => t.length > 0);
        const result = memoryStore(agentDest, type, content, tags, sessionId);
        if (!quiet) {
          process.stderr.write(
            `  ${(0, logger_1.c)('green', '✔')} ${(0, logger_1.bold)('Memory stored')} #${result.id} (${type})\n`,
          );
          process.stderr.write(
            `    ${(0, logger_1.c)('gray', '▶')} ${(0, logger_1.c)('gray', content)}\n`,
          );
          if (tags.length > 0) {
            process.stderr.write(
              `    ${(0, logger_1.c)('gray', '▶')} Tags: ${(0, logger_1.c)('gray', tags.join(', '))}\n`,
            );
          }
          process.stderr.write(
            `    ${(0, logger_1.c)('gray', '▶')} ~${result.token_estimate} tokens\n`,
          );
        }
        break;
      }

      case 'recall': {
        if (
          args.includes('--help') ||
          args.includes('-h') ||
          allArgs.includes('--help') ||
          allArgs.includes('-h')
        ) {
          console.log(`Usage: tk memory recall [OPTIONS] [QUERY]

Budget-constrained memory recall

Arguments:
  [QUERY]  Search query (positional)

Options:
  -q, --query <QUERY>    Search query
      --budget <BUDGET>  Maximum token budget for recall [default: 2000]
  -h, --help             Print help`);
          process.exit(0);
        }

        const query = getFlag('query') || subPositional.join(' ') || '';
        const budgetStr = getFlag('budget');
        const budget = budgetStr ? parseInt(budgetStr, 10) : 2000;
        const noAccessStats =
          args.includes('--no-access-stats') ||
          args.includes('--read-only') ||
          allArgs.includes('--no-access-stats') ||
          allArgs.includes('--read-only');
        const { results, tokens_used } = memoryRecall(agentDest, query, budget, {
          updateAccessStats: !noAccessStats,
          readOnly: noAccessStats,
        });
        if (!quiet) {
          if (results.length === 0) {
            process.stderr.write(
              `  ${(0, logger_1.c)('yellow', '⚠')} No memories match query: "${sanitizeTerminal(query)}"\n`,
            );
          } else {
            process.stderr.write(
              `  ${(0, logger_1.c)('green', '✔')} ${results.length} memories recalled (budget: ${budget} tokens)\n`,
            );
            for (const entry of results) {
              const typeLabel = entry.memory_type.toUpperCase();
              process.stderr.write(
                `    ${(0, logger_1.c)('gray', '▶')} [${(0, logger_1.c)('cyan', typeLabel)}] #${entry.id}: ${entry.content} ${(0, logger_1.c)('gray', `(score: ${entry.score.toFixed(2)}, ~${entry.token_estimate}tok)`)}\n`,
              );
            }
            process.stderr.write(
              `    ${(0, logger_1.c)('gray', '▶')} Total: ~${tokens_used} tokens used of ${budget} budget\n`,
            );
          }
        }
        // Machine output for agent consumption
        console.log(
          JSON.stringify({
            action: 'recall',
            query,
            budget,
            tokens_used,
            count: results.length,
            entries: results.map(e => ({
              id: e.id,
              memory_type: e.memory_type,
              content: e.content,
              tags: e.tags,
              score: e.score,
              token_estimate: e.token_estimate,
            })),
          }),
        );
        break;
      }

      case 'gc': {
        const result = memoryGc(agentDest);
        if (!quiet) {
          (0, logger_1.log)(
            `  ${(0, logger_1.c)('green', '✔')} ${(0, logger_1.bold)('Garbage collection complete')}`,
          );
          (0, logger_1.log)(
            `    ${(0, logger_1.c)('gray', '▶')} Working removed: ${result.working_removed}`,
          );
          (0, logger_1.log)(
            `    ${(0, logger_1.c)('gray', '▶')} Episodic expired: ${result.episodic_removed}`,
          );
          (0, logger_1.log)(
            `    ${(0, logger_1.c)('gray', '▶')} Entries: ${result.before} → ${result.after}`,
          );
        }
        break;
      }

      case 'stats': {
        const stats = memoryStats(agentDest);
        if (!quiet) {
          (0, logger_1.log)(`\n  🧠  ${(0, logger_1.bold)('Tribunal Memory Index')}`);
          (0, logger_1.log)(`    ${(0, logger_1.c)('gray', '▶')} Total entries:  ${stats.total}`);
          (0, logger_1.log)(
            `    ${(0, logger_1.c)('gray', '▶')} Semantic:       ${stats.semantic} (permanent)`,
          );
          (0, logger_1.log)(
            `    ${(0, logger_1.c)('gray', '▶')} Procedural:     ${stats.procedural} (permanent)`,
          );
          (0, logger_1.log)(
            `    ${(0, logger_1.c)('gray', '▶')} Episodic:       ${stats.episodic} (30-day TTL)`,
          );
          (0, logger_1.log)(
            `    ${(0, logger_1.c)('gray', '▶')} Working:        ${stats.working} (session-scoped)`,
          );
          (0, logger_1.log)(
            `    ${(0, logger_1.c)('gray', '▶')} Token budget:   ~${stats.total_tokens} tokens indexed`,
          );
          (0, logger_1.log)(
            `    ${(0, logger_1.c)('gray', '▶')} Capacity:       ${stats.total}/${stats.capacity}\n`,
          );
        }
        break;
      }

      case 'export': {
        const lockHandle = acquireLock(agentDest, 'memory.export');
        let projPath;
        try {
          projPath = generateProjection(agentDest, null, lockHandle);
        } finally {
          releaseLock(lockHandle);
        }
        if (!quiet) {
          (0, logger_1.log)(
            `  ${(0, logger_1.c)('green', '✔')} ${(0, logger_1.bold)('MEMORY.md exported')} → ${projPath}`,
          );
        }
        break;
      }

      default:
        (0, logger_1.err)(`Unknown memory subcommand: "${subcommand}"`);
        (0, logger_1.log)('  Run: tk memory --help');
        process.exit(1);
    }
  } catch (e) {
    (0, logger_1.err)(e.message || String(e));
    process.exit(1);
  }
}

class MemoryEngine {
  constructor(agentDir, options = {}) {
    let resolved = path_1.default.resolve(agentDir || process.cwd());
    if (!resolved.endsWith('.agent') && !resolved.endsWith('.agent' + path_1.default.sep)) {
      const nested = path_1.default.join(resolved, '.agent');
      if (fs_1.default.existsSync(nested) && fs_1.default.statSync(nested).isDirectory()) {
        resolved = nested;
      }
    }
    this.agentDir = resolved;
    this.memoryDir = getMemoryDir(this.agentDir);
    this.indexPath = getIndexPath(this.agentDir);
    this.projectionPath = path_1.default.join(this.memoryDir, PROJECTION_FILE);
    this.options = {
      defaultTTL: EPISODIC_TTL_DAYS * 24 * 60 * 60 * 1000,
      maxEntries: MAX_ENTRIES,
      ...options,
    };
    if (!fs_1.default.existsSync(this.memoryDir)) {
      fs_1.default.mkdirSync(this.memoryDir, { recursive: true });
    }
  }

  loadIndex() {
    return loadIndex(this.agentDir);
  }

  saveIndex(index) {
    const lockHandle = acquireLock(this.agentDir, 'memory.save_index');
    try {
      saveIndex(this.agentDir, index, lockHandle);
    } finally {
      releaseLock(lockHandle);
    }
  }

  store(type, content, tags = [], options = {}) {
    return memoryStore(this.agentDir, type, content, tags, null, {
      ...options,
      maxEntries: this.options.maxEntries,
    });
  }

  recall(query, budget = 2000, options = {}) {
    return memoryRecall(this.agentDir, query, budget, options);
  }

  get(id) {
    return memoryGet(this.agentDir, id);
  }

  delete(id) {
    return memoryDelete(this.agentDir, id);
  }

  clearWorking() {
    return memoryClearWorking(this.agentDir);
  }

  expire() {
    return memoryGc(this.agentDir);
  }

  gc() {
    return this.expire();
  }

  stats() {
    return memoryStats(this.agentDir, this.options.maxEntries);
  }

  generateProjection(index) {
    return generateProjection(this.agentDir, index, null, { fsync: false });
  }

  export() {
    const projPath = this.generateProjection();
    return fs_1.default.readFileSync(projPath, 'utf8');
  }

  estimateTokens(text) {
    return estimateTokens(text);
  }

  close() {}
}

function verifyMemoryLedgerWorkspace(agentDest, ledger, options = {}) {
  const { computeRepositoryId } = require('../system1/repository_cache_contract');
  const candidateWs = options.workspaceRoot
    ? path_1.default.resolve(options.workspaceRoot)
    : path_1.default.basename(path_1.default.resolve(agentDest)) === '.agent'
      ? path_1.default.dirname(path_1.default.resolve(agentDest))
      : null;
  if (candidateWs && ledger.workspaceId) {
    const expectedId = computeRepositoryId(candidateWs);
    if (expectedId !== ledger.workspaceId) {
      throw new Error(
        `ERR_CROSS_WORKSPACE_POLLUTION: Memory directory "${agentDest}" does not match ledger workspaceId "${ledger.workspaceId}".`,
      );
    }
  }
}

function exportMemoryProjectionToLedger(agentDest, ledger, options = {}) {
  if (!ledger || typeof ledger.appendEvent !== 'function') {
    throw new Error('TribunalLedger instance is required for exportMemoryProjectionToLedger');
  }
  verifyMemoryLedgerWorkspace(agentDest, ledger, options);

  const lockHandle = options.lockHandle || acquireLock(agentDest, 'memory.export_to_ledger');
  try {
    const index = loadIndex(agentDest);
    const tombStore = loadTombstones(agentDest);
    const liveIds = new Set(index.entries.map(e => Number(e.id)));

    // Inspect existing non-superseded MEMORY state in this workspace's ledger
    const existingLive = new Map();
    const existingDeletedIds = new Set();
    if (typeof ledger.queryEvents === 'function') {
      const priorEvents = ledger.queryEvents(
        { domain: 'MEMORY', excludeSuperseded: true },
        { bypassSegmentCache: true, strict: true },
      );
      for (const ev of priorEvents) {
        if (
          (ev.evidenceType === 'MEMORY_DELETED' || ev.evidenceType === 'MEMORY_PURGED') &&
          ev.payload?.id !== undefined
        ) {
          const did = Number(ev.payload.id);
          existingLive.delete(did);
          existingDeletedIds.add(did);
        } else if (
          (ev.evidenceType === 'MEMORY_SNAPSHOT_ENTRY' || ev.evidenceType === 'MEMORY_RECORDED') &&
          ev.payload &&
          Number.isInteger(ev.payload.id)
        ) {
          const eid = Number(ev.payload.id);
          existingDeletedIds.delete(eid);
          existingLive.set(eid, {
            eventId: ev.eventId,
            digest: computeEntryDigest(ev.payload),
          });
        }
      }
    }

    const appended = [];
    for (const entry of index.entries) {
      const canonical = canonicalizeMemoryEntry(entry);
      const entryDigest = computeEntryDigest(canonical);
      const prev = existingLive.get(Number(entry.id));
      const idemKey = options.idempotencyPrefix
        ? `${options.idempotencyPrefix}-mem-${entry.id}-${entryDigest}`
        : `mem-proj-v2-${entry.id}-${entryDigest}`;

      const res = ledger.appendEvent({
        evidenceClass: options.evidenceClass || 'TELEMETRY',
        domain: 'MEMORY',
        evidenceType: 'MEMORY_SNAPSHOT_ENTRY',
        idempotencyKey: idemKey,
        workspace: { workspaceId: ledger.workspaceId },
        context: { sessionId: canonical.session_id || undefined },
        supersession:
          prev && prev.digest !== entryDigest && prev.eventId
            ? { supersedesEventIds: [prev.eventId] }
            : undefined,
        execution: {
          executionMode: 'DETERMINISTIC_LOCAL',
          executionEnvironment: 'LOCAL_DEV',
          executionMethod: 'DETERMINISTIC_TOOL',
          authoritative: false,
        },
        producer: {
          producerId: 'memory-projection-bridge',
          producerKind: 'RUNTIME',
        },
        verification: {
          verificationStatus: 'OBSERVED',
          verificationMethod: 'DETERMINISTIC_CHECK',
          checkOutcome: 'NOT_APPLICABLE',
        },
        payload: canonical,
      });
      appended.push(res);
    }

    // Emit durable MEMORY_DELETED tombstones for all deleted IDs so rebuilds never resurrect deleted entries
    const tombstonesToEmit = new Map();
    for (const t of tombStore.tombstones) {
      const tid = Number(t.id);
      if (liveIds.has(tid)) continue;
      const alreadyDeletedInLedger = existingDeletedIds.has(tid) && !existingLive.has(tid);
      if (t.synced === true && !existingLive.has(tid)) continue;
      if (alreadyDeletedInLedger) continue;
      tombstonesToEmit.set(tid, t);
    }
    for (const [priorId, priorInfo] of existingLive.entries()) {
      if (!liveIds.has(priorId) && !tombstonesToEmit.has(priorId)) {
        tombstonesToEmit.set(priorId, {
          id: priorId,
          deleted_at: new Date().toISOString(),
          reason: 'absent_from_primary_index',
          prevEventId: priorInfo.eventId,
        });
      }
    }

    const tombstonesEmitted = [];
    const syncedDeletedIds = new Set(existingDeletedIds);
    for (const [delId, tInfo] of Array.from(tombstonesToEmit.entries()).sort((a, b) => a[0] - b[0])) {
      const prev = existingLive.get(delId);
      const delDigest = crypto_1.default
        .createHash('sha256')
        .update(`${delId}:${tInfo.deleted_at}:${tInfo.reason || 'deleted'}`)
        .digest('hex')
        .slice(0, 12);
      const delKey = options.idempotencyPrefix
        ? `${options.idempotencyPrefix}-del-${delId}-${delDigest}`
        : `mem-del-v2-${delId}-${delDigest}`;

      const delRes = ledger.appendEvent({
        evidenceClass: options.evidenceClass || 'GOVERNED',
        domain: 'MEMORY',
        evidenceType: 'MEMORY_DELETED',
        idempotencyKey: delKey,
        workspace: { workspaceId: ledger.workspaceId },
        supersession: prev?.eventId ? { supersedesEventIds: [prev.eventId] } : undefined,
        execution: {
          executionMode: 'DETERMINISTIC_LOCAL',
          executionEnvironment: 'LOCAL_DEV',
          executionMethod: 'DETERMINISTIC_TOOL',
          authoritative: false,
        },
        producer: {
          producerId: 'memory-projection-bridge',
          producerKind: 'RUNTIME',
        },
        verification: {
          verificationStatus: 'OBSERVED',
          verificationMethod: 'DETERMINISTIC_CHECK',
          checkOutcome: 'NOT_APPLICABLE',
        },
        payload: {
          id: delId,
          deleted_at: tInfo.deleted_at,
          reason: tInfo.reason || 'deleted',
        },
      });
      tombstonesEmitted.push(delRes);
      if (delRes && delRes.accepted === true) {
        syncedDeletedIds.add(delId);
      }
    }

    if (tombStore.tombstones.length > 0) {
      const updatedTombs = [];
      let changed = false;
      for (const t of tombStore.tombstones) {
        const tid = Number(t.id);
        if (liveIds.has(tid)) {
          changed = true;
          continue;
        }
        const nextSynced =
          (t.synced === true && !existingLive.has(tid)) || syncedDeletedIds.has(tid);
        if (nextSynced !== Boolean(t.synced)) {
          changed = true;
        }
        updatedTombs.push({ ...t, synced: nextSynced });
      }
      if (changed) {
        saveTombstones(agentDest, { version: 1, tombstones: updatedTombs }, lockHandle);
      }
    }

    return {
      count: index.entries.length,
      tombstonesCount: tombstonesEmitted.length,
      results: appended,
      tombstoneResults: tombstonesEmitted,
    };
  } finally {
    if (!options.lockHandle) {
      releaseLock(lockHandle);
    }
  }
}

function rebuildMemoryIndexFromLedger(agentDest, ledger, options = {}) {
  if (!ledger || typeof ledger.queryEvents !== 'function') {
    throw new Error('TribunalLedger instance is required for rebuildMemoryIndexFromLedger');
  }
  verifyMemoryLedgerWorkspace(agentDest, ledger, options);

  const memEvents = ledger.queryEvents(
    { domain: 'MEMORY', excludeSuperseded: true },
    { bypassSegmentCache: true, strict: options.strict !== false },
  );
  const contradicted = new Set();
  const deletedRecords = new Map();
  const byId = new Map();
  let maxId = 0;

  for (const ev of memEvents) {
    if (ev.evidenceType === 'CONTRADICTED' && ev.payload?.memoryId !== undefined) {
      const cid = Number(ev.payload.memoryId);
      contradicted.add(cid);
      byId.delete(cid);
      if (cid > maxId) maxId = cid;
      continue;
    }
    if (
      (ev.evidenceType === 'MEMORY_DELETED' || ev.evidenceType === 'MEMORY_PURGED') &&
      ev.payload?.id !== undefined
    ) {
      const did = Number(ev.payload.id);
      byId.delete(did);
      deletedRecords.set(did, {
        id: did,
        deleted_at: ev.payload.deleted_at || new Date(ev.timestampMs || Date.now()).toISOString(),
        reason: ev.payload.reason || 'ledger_tombstone',
        synced: true,
      });
      if (did > maxId) maxId = did;
      continue;
    }
    if (
      (ev.evidenceType === 'MEMORY_SNAPSHOT_ENTRY' || ev.evidenceType === 'MEMORY_RECORDED') &&
      ev.payload &&
      Number.isInteger(ev.payload.id)
    ) {
      const entry = canonicalizeMemoryEntry(ev.payload);
      if (!contradicted.has(entry.id) && !deletedRecords.has(entry.id)) {
        byId.set(entry.id, entry);
      }
      if (entry.id > maxId) maxId = entry.id;
    }
  }

  const entries = Array.from(byId.values()).sort((a, b) => a.id - b.id);
  const lockHandle = acquireLock(agentDest, 'memory.rebuild_from_ledger');
  try {
    let existingNextId = 1;
    try {
      const prevIdx = loadIndex(agentDest);
      if (Number.isInteger(prevIdx.next_id)) existingNextId = prevIdx.next_id;
    } catch (_) {}
    const rebuilt = {
      version: 1,
      entries,
      next_id: Math.max(maxId + 1, existingNextId, 1),
    };
    saveIndex(agentDest, rebuilt, lockHandle);
    if (deletedRecords.size > 0 || fs_1.default.existsSync(getTombstonePath(agentDest))) {
      saveTombstones(
        agentDest,
        {
          version: 1,
          tombstones: Array.from(deletedRecords.values()).sort((a, b) => a.id - b.id),
        },
        lockHandle,
      );
    }
    generateProjection(agentDest, rebuilt, lockHandle, { fsync: false });
    return rebuilt;
  } finally {
    releaseLock(lockHandle);
  }
}

// Export internal & consolidated MemoryEngine API for MCP server, learn/case integration, and tests
exports._memoryStore = memoryStore;
exports._memoryRecall = memoryRecall;
exports._memoryGc = memoryGc;
exports._memoryStats = memoryStats;
exports._memoryGet = memoryGet;
exports._memoryDelete = memoryDelete;
exports._memoryClearWorking = memoryClearWorking;
exports._generateProjection = generateProjection;
exports._exportMemoryProjectionToLedger = exportMemoryProjectionToLedger;
exports._rebuildMemoryIndexFromLedger = rebuildMemoryIndexFromLedger;
exports.MemoryEngine = MemoryEngine;
exports.MEMORY_TYPES = MEMORY_TYPES;
exports.VALID_TYPES = VALID_TYPES;
exports.TYPE_PRIORITY = TYPE_PRIORITY;
exports.estimateTokens = estimateTokens;
