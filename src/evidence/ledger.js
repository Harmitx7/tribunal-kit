'use strict';

/**
 * src/evidence/ledger.js — Durable Writer-Isolated Segmented Evidence Ledger
 * ===========================================================================
 * Implements Stage 4 Workstreams S4-C, S4-E & Decision Amendments C5-C7:
 *   - Layout under <workspaceRoot>/.tribunal/ledger/:
 *       manifest.json, manifest.lock, locks/, checkpoints/,
 *       segments/{active,sealed,quarantine,archive}/
 *   - Writer-isolated active segment files (seg-e<epoch>-<writerId>-<seq>.jsonl)
 *   - Strict Class G (fsyncSync, fail-closed) vs Class T (degrade cleanly) durability
 *   - Pre-side-effect persistent idempotency reservations & equivocation detection
 *   - Configurable segment rotation (default 4 MiB) & ledger quota (default 256 MiB)
 *   - Torn-tail crash recovery vs fail-closed mid-segment corruption quarantine
 *   - Deterministic causal-partial-order replay & snapshot-isolated concurrent reads
 *   - Crash-safe 5-phase compaction preserving governed history & archive chain
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { assertContainedPath } = require('../utils/path_containment');
const {
  acquireOwnershipLock,
  assertOwnershipLockHeld,
  releaseOwnershipLock,
  syncDirBestEffort,
  unlinkWithWinRetry,
  writeFileAtomic,
  assertNoSymlinkPath,
} = require('../utils/ownership_lock');
const {
  EVIDENCE_SCHEMA_VERSION,
  MAX_ENVELOPE_BYTES,
  ZERO_HASH,
  EVIDENCE_CLASSES,
  canonicalStringify,
  sha256Hex,
  resolveWorkspaceId,
  buildCanonicalEnvelope,
  verifyEnvelopeIntegrity,
  sanitizeCorruptRecordForQuarantine,
  computeEventIntegrityDigest,
} = require('./schema');

const DEFAULT_MAX_SEGMENT_BYTES = 4 * 1024 * 1024; // 4 MiB
const DEFAULT_MAX_LEDGER_BYTES = 256 * 1024 * 1024; // 256 MiB
const LEDGER_LOCK_TTL_MS = 15000;

class EvidenceLedgerError extends Error {
  constructor(message, code = 'ERR_LEDGER') {
    super(message);
    this.name = 'EvidenceLedgerError';
    this.code = code;
  }
}

function getDirByteSize(dirPath, fileSizesOut = null) {
  let total = 0;
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === 'ENOENT') return 0;
    throw err;
  }
  for (const ent of entries) {
    const full = path.join(dirPath, ent.name);
    if (ent.isDirectory()) {
      total += getDirByteSize(full);
    } else if (
      ent.isFile() &&
      !ent.name.endsWith('.lock') &&
      !ent.name.includes('.lock.reclaim.') &&
      !ent.name.includes('.tmp.')
    ) {
      try {
        const sz = fs.statSync(full).size;
        total += sz;
        if (fileSizesOut instanceof Map) {
          fileSizesOut.set(ent.name, sz);
        }
      } catch (_) {}
    }
  }
  return total;
}

function computeManifestDigest(manifestWithoutDigest) {
  const { manifestDigest: _ignored, ...rest } = manifestWithoutDigest;
  return sha256Hex(canonicalStringify(rest));
}

function safeIdemFilename(workspaceId, idempotencyKey) {
  const hash = sha256Hex(`${workspaceId}:${idempotencyKey}`).slice(0, 32);
  return `idem-${hash}.json`;
}

function safeSegmentId(epoch, writerId, startSeq) {
  const cleanWriter = String(writerId).replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 48);
  return `seg-e${epoch}-${cleanWriter}-${String(startSeq).padStart(6, '0')}`;
}

class TribunalLedger {
  constructor(options = {}) {
    this.workspaceRoot = path.resolve(options.workspaceRoot || process.cwd());
    this.realWorkspaceRoot = this._resolveRealRoot(this.workspaceRoot);
    this.workspaceId = resolveWorkspaceId(options.workspaceId || this.workspaceRoot);
    this.ledgerDir = options.ledgerDir
      ? path.resolve(options.ledgerDir)
      : path.join(this.realWorkspaceRoot, '.tribunal', 'ledger');

    // Enforce containment if ledgerDir resides within workspaceRoot
    if (this.ledgerDir.toLowerCase().startsWith(this.realWorkspaceRoot.toLowerCase())) {
      assertContainedPath(this.ledgerDir, this.realWorkspaceRoot, {
        operation: 'write',
        allowRoot: false,
      });
    }

    this.writerId =
      options.writerId ||
      `w_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
    this.maxSegmentBytes =
      Number.isInteger(options.maxSegmentBytes) && options.maxSegmentBytes > 256
        ? options.maxSegmentBytes
        : DEFAULT_MAX_SEGMENT_BYTES;
    this.maxLedgerBytes =
      Number.isInteger(options.maxLedgerBytes) && options.maxLedgerBytes > 512
        ? options.maxLedgerBytes
        : DEFAULT_MAX_LEDGER_BYTES;
    this.lockTtlMs = options.lockTtlMs || LEDGER_LOCK_TTL_MS;
    this.allowLegacyTelemetryDrop = options.allowTelemetryDegrade !== false;

    this.manifestPath = path.join(this.ledgerDir, 'manifest.json');
    this.manifestLockPath = path.join(this.ledgerDir, 'manifest.lock');
    this.locksDir = path.join(this.ledgerDir, 'locks');
    this.checkpointsDir = path.join(this.ledgerDir, 'checkpoints');
    this.segmentsDir = path.join(this.ledgerDir, 'segments');
    this.activeDir = path.join(this.segmentsDir, 'active');
    this.sealedDir = path.join(this.segmentsDir, 'sealed');
    this.quarantineDir = path.join(this.segmentsDir, 'quarantine');
    this.archiveDir = path.join(this.segmentsDir, 'archive');
    this._layoutVerified = false;
    this._tailCache = new Map();
    this._telemetryIdemCache = new Map();
    this._cachedUsageBytes = null;
    this._cachedLocksDirBytes = null;
    this._cachedLocksJsonCount = null;
    this._cachedLocksNameHash = null;
    this._cachedLocksDirStat = null;
    this._locksFileSizeCache = null;
    this._manifestCache = null;
    this._segmentReadCache = new Map();
    this._replayCache = null;
  }

  _resolveRealRoot(rootPath) {
    const resolved = path.resolve(rootPath);
    try {
      if (fs.existsSync(resolved)) {
        return typeof fs.realpathSync.native === 'function'
          ? fs.realpathSync.native(resolved)
          : fs.realpathSync(resolved);
      }
    } catch (_) {}
    return resolved;
  }

  _ensureLayout() {
    if (this._layoutVerified && fs.existsSync(this.activeDir) && fs.existsSync(this.locksDir)) {
      return;
    }
    for (const d of [
      this.ledgerDir,
      this.locksDir,
      this.checkpointsDir,
      this.activeDir,
      this.sealedDir,
      this.quarantineDir,
      this.archiveDir,
    ]) {
      assertNoSymlinkPath(d);
      fs.mkdirSync(d, { recursive: true });
      assertNoSymlinkPath(d);
    }
    this._layoutVerified = true;
  }

  _quarantineRaw(prefix, rawContent, reason) {
    try {
      this._ensureLayout();
      const qName = `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.json`;
      const qPath = path.join(this.quarantineDir, qName);
      const doc = {
        quarantinedAt: new Date().toISOString(),
        reason: String(reason || 'Corrupt record'),
        redactedSample: sanitizeCorruptRecordForQuarantine(rawContent),
      };
      writeFileAtomic(qPath, JSON.stringify(doc, null, 2), {
        mode: 0o600,
        containmentRoot: this.quarantineDir,
      });
      return qPath;
    } catch (_) {
      return null;
    }
  }

  _createInitialManifest() {
    const base = {
      schemaVersion: EVIDENCE_SCHEMA_VERSION,
      workspaceId: this.workspaceId,
      epoch: 0,
      compactionSeq: 0,
      lastCompactionHash: ZERO_HASH,
      activeSegments: {},
      sealedSegments: [],
      archivedSegments: [],
      writerWatermarks: {},
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    return {
      ...base,
      manifestDigest: computeManifestDigest(base),
    };
  }

  _loadManifestUnlocked(createIfMissing = false, manifestLockHandle = null, bypassCache = false) {
    assertNoSymlinkPath(this.manifestPath, this.ledgerDir);
    let st = null;
    try {
      st = fs.lstatSync(this.manifestPath);
      if (st.isSymbolicLink()) {
        throw new EvidenceLedgerError(
          `Symlink prohibited at ledger manifest ${this.manifestPath}`,
          'ERR_MANIFEST_CORRUPT',
        );
      }
    } catch (err) {
      if (err && err.code === 'ERR_MANIFEST_CORRUPT') throw err;
      if (err && err.code === 'ENOENT') {
        if (!createIfMissing) return null;
        if (!manifestLockHandle) {
          return this._withManifestLock('init-manifest', mLock =>
            this._loadManifestUnlocked(true, mLock),
          );
        }
        assertOwnershipLockHeld(manifestLockHandle);
        const init = this._createInitialManifest();
        writeFileAtomic(this.manifestPath, JSON.stringify(init, null, 2), {
          lockHandle: manifestLockHandle,
          containmentRoot: this.ledgerDir,
          mode: 0o644,
        });
        return init;
      }
      st = null;
    }

    let raw;
    try {
      raw = fs.readFileSync(this.manifestPath, 'utf8');
    } catch (err) {
      throw new EvidenceLedgerError(
        `Failed to read ledger manifest: ${err.message}`,
        'ERR_MANIFEST_CORRUPT',
      );
    }
    const rawDigest = sha256Hex(raw);

    if (
      !bypassCache &&
      !manifestLockHandle &&
      st &&
      this._manifestCache &&
      this._manifestCache.rawDigest === rawDigest &&
      this._manifestCache.size === st.size &&
      this._manifestCache.mtimeMs === st.mtimeMs &&
      this._manifestCache.ctimeMs === st.ctimeMs &&
      this._manifestCache.ino === st.ino
    ) {
      return this._manifestCache.manifest;
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      this._manifestCache = null;
      this._quarantineRaw('manifest-corrupt', raw, `Invalid JSON: ${err.message}`);
      throw new EvidenceLedgerError(
        `Ledger manifest corrupted at ${this.manifestPath}: ${err.message}`,
        'ERR_MANIFEST_CORRUPT',
      );
    }

    if (!parsed || typeof parsed !== 'object') {
      this._manifestCache = null;
      this._quarantineRaw('manifest-corrupt', raw, 'Manifest is not an object');
      throw new EvidenceLedgerError('Ledger manifest is not an object', 'ERR_MANIFEST_CORRUPT');
    }

    if (parsed.schemaVersion !== EVIDENCE_SCHEMA_VERSION) {
      throw new EvidenceLedgerError(
        `Unsupported ledger manifest schemaVersion "${parsed.schemaVersion}"`,
        'ERR_UNSUPPORTED_SCHEMA_VERSION',
      );
    }

    if (parsed.workspaceId !== this.workspaceId) {
      throw new EvidenceLedgerError(
        `Workspace mismatch: ledger bound to "${parsed.workspaceId}", requested "${this.workspaceId}"`,
        'ERR_CROSS_WORKSPACE_POLLUTION',
      );
    }

    const expectedDigest = computeManifestDigest(parsed);
    if (parsed.manifestDigest !== expectedDigest) {
      this._manifestCache = null;
      this._quarantineRaw('manifest-tampered', raw, 'Manifest digest mismatch');
      throw new EvidenceLedgerError(
        'Ledger manifest integrity digest mismatch (ERR_MANIFEST_CORRUPT)',
        'ERR_MANIFEST_CORRUPT',
      );
    }

    if (st) {
      this._manifestCache = {
        rawDigest,
        size: st.size,
        mtimeMs: st.mtimeMs,
        ctimeMs: st.ctimeMs,
        ino: st.ino,
        manifest: parsed,
      };
    }
    return parsed;
  }

  _saveManifestLocked(manifest, lockHandle) {
    const updated = {
      ...manifest,
      updatedAt: new Date().toISOString(),
    };
    updated.manifestDigest = computeManifestDigest(updated);
    const serialized = JSON.stringify(updated, null, 2);
    const rawDigest = sha256Hex(serialized);
    writeFileAtomic(this.manifestPath, serialized, {
      lockHandle,
      containmentRoot: this.ledgerDir,
      mode: 0o644,
    });
    try {
      const st = fs.lstatSync(this.manifestPath);
      this._manifestCache = {
        rawDigest,
        size: st.size,
        mtimeMs: st.mtimeMs,
        ctimeMs: st.ctimeMs,
        ino: st.ino,
        manifest: updated,
      };
    } catch (_) {
      this._manifestCache = null;
    }
    this._replayCache = null;
    return updated;
  }

  _withManifestLock(operation, fn, options = {}) {
    if (!options.skipLayoutCheck) this._ensureLayout();
    const handle = acquireOwnershipLock(this.manifestLockPath, {
      ttlMs: this.lockTtlMs,
      waitTimeoutMs: 15000,
      runtime: 'node',
      operation: `ledger:${operation}`,
      containmentRoot: this.ledgerDir,
    });
    try {
      return fn(handle);
    } finally {
      releaseOwnershipLock(handle);
    }
  }

  _withWriterLock(writerId, operation, fn, options = {}) {
    if (!options.skipLayoutCheck) this._ensureLayout();
    const cleanWriter = String(writerId).replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 64);
    const lockPath = path.join(this.activeDir, `${cleanWriter}.writer.lock`);
    const handle = acquireOwnershipLock(lockPath, {
      ttlMs: this.lockTtlMs,
      waitTimeoutMs: 15000,
      runtime: 'node',
      operation: `writer:${operation}`,
      containmentRoot: this.activeDir,
    });
    try {
      return fn(handle);
    } finally {
      releaseOwnershipLock(handle);
    }
  }

  getSegmentDirsByteSize() {
    return (
      getDirByteSize(this.activeDir) +
      getDirByteSize(this.sealedDir) +
      getDirByteSize(this.archiveDir)
    );
  }

  _getLocksDirByteSize(forceRefresh = false) {
    let entries;
    try {
      entries = fs.readdirSync(this.locksDir);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        this._cachedLocksDirBytes = 0;
        this._cachedLocksJsonCount = 0;
        this._cachedLocksNameHash = 0;
        this._cachedLocksDirStat = null;
        this._locksFileSizeCache = new Map();
        return 0;
      }
      this._cachedLocksDirBytes = null;
      this._cachedLocksJsonCount = null;
      this._cachedLocksNameHash = null;
      this._cachedLocksDirStat = null;
      this._locksFileSizeCache = null;
      return getDirByteSize(this.locksDir);
    }

    let nonLockCount = 0;
    let nameHash = 0;
    const activeNames = [];
    for (let i = 0; i < entries.length; i++) {
      const name = entries[i];
      if (!name.endsWith('.lock') && !name.includes('.lock.reclaim.') && !name.includes('.tmp')) {
        nonLockCount += 1;
        activeNames.push(name);
        // Order-independent XOR of per-name FNV-1a hash detects simultaneous delete+create at same count
        let h = 2166136261;
        for (let j = 0; j < name.length; j++) {
          h ^= name.charCodeAt(j);
          h = Math.imul(h, 16777619) >>> 0;
        }
        nameHash = (nameHash ^ h) >>> 0;
      }
    }

    const cacheValid =
      !forceRefresh &&
      this._cachedLocksDirBytes !== null &&
      this._cachedLocksJsonCount !== null &&
      this._cachedLocksNameHash !== null &&
      this._locksFileSizeCache instanceof Map;

    if (
      cacheValid &&
      nonLockCount === this._cachedLocksJsonCount &&
      nameHash === this._cachedLocksNameHash
    ) {
      return this._cachedLocksDirBytes;
    }

    if (cacheValid) {
      const nextMap = new Map();
      let total = 0;
      for (let i = 0; i < activeNames.length; i++) {
        const name = activeNames[i];
        let sz = this._locksFileSizeCache.get(name);
        if (sz === undefined) {
          try {
            sz = fs.statSync(path.join(this.locksDir, name)).size;
          } catch (_) {
            sz = 0;
          }
        }
        nextMap.set(name, sz);
        total += sz;
      }
      this._locksFileSizeCache = nextMap;
      this._cachedLocksDirBytes = total;
      this._cachedLocksJsonCount = nonLockCount;
      this._cachedLocksNameHash = nameHash;
      return total;
    }

    const locksMap = new Map();
    const bytes = getDirByteSize(this.locksDir, locksMap);
    this._locksFileSizeCache = locksMap;
    this._cachedLocksDirBytes = bytes;
    this._cachedLocksJsonCount = nonLockCount;
    this._cachedLocksNameHash = nameHash;
    return bytes;
  }

  _recordLocksDirDelta(deltaBytes, isNewFile = false, fileName = null, knownFileBytes = null) {
    if (this._cachedLocksDirBytes !== null && Number.isFinite(deltaBytes) && deltaBytes > 0) {
      this._cachedLocksDirBytes += deltaBytes;
    }
    if (fileName && this._locksFileSizeCache instanceof Map && Number.isFinite(knownFileBytes)) {
      this._locksFileSizeCache.set(fileName, knownFileBytes);
    }
    if (isNewFile && this._cachedLocksJsonCount !== null) {
      this._cachedLocksJsonCount += 1;
      if (fileName && this._cachedLocksNameHash !== null) {
        let h = 2166136261;
        for (let j = 0; j < fileName.length; j++) {
          h ^= fileName.charCodeAt(j);
          h = Math.imul(h, 16777619) >>> 0;
        }
        this._cachedLocksNameHash = (this._cachedLocksNameHash ^ h) >>> 0;
      }
    }
  }

  _getFastLedgerByteUsage(forceRefreshLocks = false) {
    return this.getSegmentDirsByteSize() + this._getLocksDirByteSize(forceRefreshLocks);
  }

  getLedgerByteUsage() {
    if (!fs.existsSync(this.ledgerDir)) return 0;
    const locksMap = new Map();
    const locksBytes = getDirByteSize(this.locksDir, locksMap);
    this._locksFileSizeCache = locksMap;
    this._cachedLocksDirBytes = locksBytes;
    let nonLockCount = 0;
    let nameHash = 0;
    for (const name of locksMap.keys()) {
      nonLockCount += 1;
      let h = 2166136261;
      for (let j = 0; j < name.length; j++) {
        h ^= name.charCodeAt(j);
        h = Math.imul(h, 16777619) >>> 0;
      }
      nameHash = (nameHash ^ h) >>> 0;
    }
    this._cachedLocksJsonCount = nonLockCount;
    this._cachedLocksNameHash = nameHash;
    return (
      getDirByteSize(this.activeDir) +
      getDirByteSize(this.sealedDir) +
      getDirByteSize(this.archiveDir) +
      locksBytes
    );
  }

  /**
   * Reserves an idempotency key durably on disk BEFORE executing any governed side effect.
   * Detects conflicting retries (`ERR_EQUIVOCATION`) and safe replays (`DUPLICATE_*`).
   */
  reserveIdempotency(params = {}) {
    const {
      idempotencyKey,
      logicalDigest,
      domain = 'WRITE_TX',
      evidenceType = 'RESERVATION',
      producerId = this.writerId,
      allowRetryAfterAbort = false,
      metadata = {},
    } = params;

    if (!idempotencyKey || typeof idempotencyKey !== 'string') {
      throw new EvidenceLedgerError('idempotencyKey must be a non-empty string', 'ERR_INVALID_IDEMPOTENCY_KEY');
    }
    if (!logicalDigest || !/^[a-f0-9]{64}$/i.test(logicalDigest)) {
      throw new EvidenceLedgerError('logicalDigest must be a 64-char hex SHA-256', 'ERR_INVALID_LOGICAL_DIGEST');
    }

    this._ensureLayout();
    const fileName = safeIdemFilename(this.workspaceId, idempotencyKey);
    const recPath = path.join(this.locksDir, fileName);
    const lockPath = `${recPath}.lock`;
    const handle = acquireOwnershipLock(lockPath, {
      ttlMs: this.lockTtlMs,
      waitTimeoutMs: 10000,
      runtime: 'node',
      operation: 'idempotency-reserve',
      containmentRoot: this.locksDir,
    });

    try {
      if (fs.existsSync(recPath)) {
        let existing;
        try {
          existing = JSON.parse(fs.readFileSync(recPath, 'utf8'));
        } catch (err) {
          this._quarantineRaw('idem-corrupt', fs.readFileSync(recPath, 'utf8'), err.message);
          throw new EvidenceLedgerError(
            `Corrupt idempotency record for key "${idempotencyKey}"`,
            'ERR_IDEMPOTENCY_CORRUPT',
          );
        }

        if (existing.workspaceId !== this.workspaceId) {
          throw new EvidenceLedgerError(
            'Cross-workspace idempotency collision detected',
            'ERR_CROSS_WORKSPACE_POLLUTION',
          );
        }

        if (existing.logicalDigest !== logicalDigest.toLowerCase()) {
          throw new EvidenceLedgerError(
            `Equivocation detected for idempotencyKey "${idempotencyKey}": existing logicalDigest=${existing.logicalDigest}, incoming=${logicalDigest}`,
            'ERR_EQUIVOCATION',
          );
        }

        if (existing.status === 'COMMITTED') {
          return { status: 'DUPLICATE_COMMITTED', duplicate: true, record: existing };
        }
        if (existing.status === 'RESERVED' || existing.status === 'COMMITTING') {
          return { status: 'DUPLICATE_RESERVED', duplicate: true, record: existing };
        }
        if (existing.status === 'ABORTED' && !allowRetryAfterAbort) {
          return { status: 'DUPLICATE_ABORTED', duplicate: true, record: existing };
        }
      }

      if (!fs.existsSync(recPath)) {
        const segHit = this._findCommittedInSegments(idempotencyKey, logicalDigest);
        if (segHit) {
          const healedRec = {
            schemaVersion: EVIDENCE_SCHEMA_VERSION,
            workspaceId: this.workspaceId,
            idempotencyKey,
            logicalDigest: logicalDigest.toLowerCase(),
            domain,
            evidenceType,
            producerId,
            status: 'COMMITTED',
            eventId: segHit.eventId,
            eventDigest: segHit.eventDigest,
            segmentId: segHit.segmentId,
            writerSeq: segHit.writerSeq,
            reservedAtMs: Date.now(),
            updatedAtMs: Date.now(),
            error: null,
            metadata,
          };
          writeFileAtomic(recPath, JSON.stringify(healedRec, null, 2), {
            lockHandle: handle,
            containmentRoot: this.locksDir,
            mode: 0o644,
            fsync: params.fsync !== false,
          });
          return { status: 'DUPLICATE_COMMITTED', duplicate: true, record: healedRec };
        }
      }

      const fresh = {
        schemaVersion: EVIDENCE_SCHEMA_VERSION,
        workspaceId: this.workspaceId,
        idempotencyKey,
        logicalDigest: logicalDigest.toLowerCase(),
        domain,
        evidenceType,
        producerId,
        status: 'RESERVED',
        eventId: null,
        eventDigest: null,
        segmentId: null,
        writerSeq: null,
        reservedAtMs: Date.now(),
        updatedAtMs: Date.now(),
        metadata,
      };
      const oldIdemBytes = fs.existsSync(recPath) ? fs.statSync(recPath).size : 0;
      const freshJson = JSON.stringify(fresh, null, 2);
      writeFileAtomic(recPath, freshJson, {
        lockHandle: handle,
        containmentRoot: this.locksDir,
        mode: 0o644,
        fsync: params.fsync !== false,
      });
      this._recordLocksDirDelta(Buffer.byteLength(freshJson, 'utf8') - oldIdemBytes);
      return { status: 'RESERVED', duplicate: false, record: fresh };
    } finally {
      releaseOwnershipLock(handle);
    }
  }

  completeIdempotency(idempotencyKey, logicalDigest, outcome = {}, options = {}) {
    if (!idempotencyKey) return null;
    this._ensureLayout();
    const recPath = path.join(this.locksDir, safeIdemFilename(this.workspaceId, idempotencyKey));
    const lockPath = `${recPath}.lock`;
    const handle = acquireOwnershipLock(lockPath, {
      ttlMs: this.lockTtlMs,
      waitTimeoutMs: 10000,
      runtime: 'node',
      operation: 'idempotency-complete',
      containmentRoot: this.locksDir,
    });
    try {
      if (!fs.existsSync(recPath)) {
        throw new EvidenceLedgerError(
          `Cannot complete missing idempotency reservation for "${idempotencyKey}"`,
          'ERR_IDEMPOTENCY_NOT_RESERVED',
        );
      }
      const existing = JSON.parse(fs.readFileSync(recPath, 'utf8'));
      if (existing.logicalDigest !== logicalDigest.toLowerCase()) {
        throw new EvidenceLedgerError(
          `Equivocation on completion for idempotencyKey "${idempotencyKey}"`,
          'ERR_EQUIVOCATION',
        );
      }
      // Otherwise a finished operation could be reserved and run a second time.
      if (existing.status === 'COMMITTED' && (outcome.status || 'COMMITTED') !== 'COMMITTED') {
        throw new EvidenceLedgerError(
          `"${idempotencyKey}" is already committed and cannot become ${outcome.status}`,
          'ERR_IDEMPOTENCY_COMMITTED',
        );
      }
      const updated = {
        ...existing,
        status: outcome.status || 'COMMITTED',
        eventId: outcome.eventId || existing.eventId,
        eventDigest: outcome.eventDigest || existing.eventDigest,
        segmentId: outcome.segmentId || existing.segmentId,
        writerSeq: outcome.writerSeq ?? existing.writerSeq,
        error: outcome.error || null,
        updatedAtMs: Date.now(),
      };
      const oldIdemBytes = fs.statSync(recPath).size;
      const updatedJson = JSON.stringify(updated, null, 2);
      writeFileAtomic(recPath, updatedJson, {
        lockHandle: handle,
        containmentRoot: this.locksDir,
        mode: 0o644,
        fsync: options.fsync !== false,
      });
      this._recordLocksDirDelta(Buffer.byteLength(updatedJson, 'utf8') - oldIdemBytes);
      return updated;
    } finally {
      releaseOwnershipLock(handle);
    }
  }

  _computeSegmentAnchors(buf) {
    if (!buf || buf.length === 0) {
      return {
        headWindowDigest: ZERO_HASH,
        tailWindowStart: 0,
        tailWindowDigest: ZERO_HASH,
        tailWindowBuf: Buffer.alloc(0),
      };
    }
    const headLen = Math.min(buf.length, 512);
    const tailStart = Math.max(0, buf.length - 4096);
    const tailWindowBuf = Buffer.from(buf.subarray(tailStart));
    return {
      headWindowDigest: sha256Hex(buf.subarray(0, headLen)),
      tailWindowStart: tailStart,
      tailWindowDigest: sha256Hex(tailWindowBuf),
      tailWindowBuf,
    };
  }

  _verifySegmentAnchorsFd(fd, fileSize, expectedSize, cached) {
    if (!cached || fileSize < expectedSize) return false;
    if (expectedSize === 0) return true;
    const headLen = Math.min(expectedSize, 512);
    if (expectedSize <= 4096) {
      const sample = Buffer.allocUnsafe(expectedSize);
      let off = 0;
      while (off < expectedSize) {
        const n = fs.readSync(fd, sample, off, expectedSize - off, off);
        if (n <= 0) return false;
        off += n;
      }
      if (sha256Hex(sample.subarray(0, headLen)) !== cached.headWindowDigest) return false;
      if (sha256Hex(sample) !== cached.tailWindowDigest) return false;
      return true;
    }
    const headBuf = Buffer.allocUnsafe(headLen);
    let hOff = 0;
    while (hOff < headLen) {
      const n = fs.readSync(fd, headBuf, hOff, headLen - hOff, hOff);
      if (n <= 0) return false;
      hOff += n;
    }
    if (sha256Hex(headBuf) !== cached.headWindowDigest) return false;
    const tailLen = expectedSize - cached.tailWindowStart;
    const tailBuf = Buffer.allocUnsafe(tailLen);
    let tOff = 0;
    while (tOff < tailLen) {
      const n = fs.readSync(fd, tailBuf, tOff, tailLen - tOff, cached.tailWindowStart + tOff);
      if (n <= 0) return false;
      tOff += n;
    }
    return sha256Hex(tailBuf) === cached.tailWindowDigest;
  }

  _updateTailCachePostAppend(activePath, prevTail, appendedBuf, nextCount, nextLastSeq, nextLastHash, nextIdemIndex) {
    let stAfter = null;
    try {
      stAfter = fs.lstatSync(activePath);
    } catch (_) {
      stAfter = null;
    }
    const expectedSize = (prevTail.sizeBytes || 0) + appendedBuf.length;
    if (
      stAfter &&
      !stAfter.isSymbolicLink() &&
      stAfter.size === expectedSize &&
      prevTail.rollingHasher &&
      typeof prevTail.rollingHasher.copy === 'function'
    ) {
      const nextHasher = prevTail.rollingHasher.copy().update(appendedBuf);
      const nextFileDigest = nextHasher.copy().digest('hex');
      let headWindowDigest = prevTail.headWindowDigest;
      if ((prevTail.sizeBytes || 0) < 512) {
        const prefixBuf =
          prevTail.tailWindowBuf && prevTail.tailWindowBuf.length > 0
            ? Buffer.concat([prevTail.tailWindowBuf, appendedBuf])
            : appendedBuf;
        headWindowDigest = sha256Hex(prefixBuf.subarray(0, Math.min(prefixBuf.length, 512)));
      }
      let tailWindowBuf;
      if (appendedBuf.length >= 4096) {
        tailWindowBuf = Buffer.from(appendedBuf.subarray(appendedBuf.length - 4096));
      } else {
        const combined =
          prevTail.tailWindowBuf && prevTail.tailWindowBuf.length > 0
            ? Buffer.concat([prevTail.tailWindowBuf, appendedBuf])
            : appendedBuf;
        const start = Math.max(0, combined.length - 4096);
        tailWindowBuf = Buffer.from(combined.subarray(start));
      }
      const nextInfo = {
        sizeBytes: expectedSize,
        mtimeMs: stAfter.mtimeMs,
        ctimeMs: stAfter.ctimeMs,
        ino: stAfter.ino,
        fileDigest: nextFileDigest,
        rollingHasher: nextHasher,
        headWindowDigest,
        tailWindowStart: Math.max(0, expectedSize - 4096),
        tailWindowDigest: sha256Hex(tailWindowBuf),
        tailWindowBuf,
        count: nextCount,
        lastSeq: nextLastSeq,
        lastHash: nextLastHash,
        hadTornTail: false,
        idemIndex: nextIdemIndex,
      };
      this._tailCache.set(activePath, nextInfo);
      return nextInfo;
    }
    const writtenBuf = fs.readFileSync(activePath);
    const anchors = this._computeSegmentAnchors(writtenBuf);
    const fallbackInfo = {
      sizeBytes: writtenBuf.length,
      mtimeMs: stAfter ? stAfter.mtimeMs : 0,
      ctimeMs: stAfter ? stAfter.ctimeMs : 0,
      ino: stAfter ? stAfter.ino : 0,
      fileDigest: sha256Hex(writtenBuf),
      rollingHasher: crypto.createHash('sha256').update(writtenBuf),
      ...anchors,
      count: nextCount,
      lastSeq: nextLastSeq,
      lastHash: nextLastHash,
      hadTornTail: false,
      idemIndex: nextIdemIndex,
    };
    this._tailCache.set(activePath, fallbackInfo);
    return fallbackInfo;
  }

  _inspectActiveSegmentTail(segPath, writerLockHandle = null) {
    let st;
    try {
      st = fs.lstatSync(segPath);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        this._tailCache.delete(segPath);
        return {
          sizeBytes: 0,
          fileDigest: sha256Hex(Buffer.alloc(0)),
          rollingHasher: crypto.createHash('sha256'),
          headWindowDigest: ZERO_HASH,
          tailWindowStart: 0,
          tailWindowDigest: ZERO_HASH,
          tailWindowBuf: Buffer.alloc(0),
          count: 0,
          lastSeq: -1,
          lastHash: null,
          hadTornTail: false,
          idemIndex: new Map(),
        };
      }
      throw err;
    }
    if (st.isSymbolicLink()) {
      throw new EvidenceLedgerError(
        `ERR_SEGMENT_CORRUPT: Symlink prohibited at active segment ${path.basename(segPath)}`,
        'ERR_SEGMENT_CORRUPT',
      );
    }

    const cached = this._tailCache.get(segPath);
    if (cached && cached.ino === st.ino) {
      if (
        cached.sizeBytes === st.size &&
        cached.mtimeMs === st.mtimeMs &&
        cached.ctimeMs === st.ctimeMs
      ) {
        if (st.size === 0) {
          return { ...cached, hadTornTail: false };
        }
        const fd = fs.openSync(segPath, 'r');
        let anchorsOk = false;
        try {
          anchorsOk = this._verifySegmentAnchorsFd(fd, st.size, cached.sizeBytes, cached);
        } finally {
          fs.closeSync(fd);
        }
        if (anchorsOk) {
          return { ...cached, hadTornTail: false };
        }
        this._tailCache.delete(segPath);
      } else if (
        cached.sizeBytes > 0 &&
        st.size > cached.sizeBytes &&
        cached.rollingHasher &&
        typeof cached.rollingHasher.copy === 'function'
      ) {
        const fd = fs.openSync(segPath, 'r');
        let anchorsOk = false;
        let deltaBuf = null;
        try {
          anchorsOk = this._verifySegmentAnchorsFd(fd, st.size, cached.sizeBytes, cached);
          if (anchorsOk) {
            const deltaLen = st.size - cached.sizeBytes;
            deltaBuf = Buffer.allocUnsafe(deltaLen);
            let dOff = 0;
            while (dOff < deltaLen) {
              const n = fs.readSync(fd, deltaBuf, dOff, deltaLen - dOff, cached.sizeBytes + dOff);
              if (n <= 0) break;
              dOff += n;
            }
            if (dOff !== deltaLen) deltaBuf = null;
          }
        } finally {
          fs.closeSync(fd);
        }

        if (anchorsOk && deltaBuf) {
          const deltaRaw = deltaBuf.toString('utf8');
          const dLines = deltaRaw.split('\n');
          const dEndsWithNewline = deltaRaw.endsWith('\n');
          const dNonEmptyCount = dEndsWithNewline ? dLines.length - 1 : dLines.length;
          let deltaValidEndOffset = 0;
          let count = cached.count || 0;
          let lastSeq = cached.lastSeq;
          let lastHash = cached.lastHash;
          let hadTornTail = false;
          const idemIndex = cached.idemIndex instanceof Map ? new Map(cached.idemIndex) : new Map();

          let runningDeltaOffset = 0;
          for (let i = 0; i < dNonEmptyCount; i++) {
            const lineStr = dLines[i];
            const lineByteLen =
              Buffer.byteLength(lineStr, 'utf8') + (i < dLines.length - 1 || dEndsWithNewline ? 1 : 0);
            const isLastLine = i === dNonEmptyCount - 1;

            if (!lineStr.trim()) {
              runningDeltaOffset += lineByteLen;
              deltaValidEndOffset = runningDeltaOffset;
              continue;
            }

            let parsedLine = null;
            let valid = false;
            try {
              parsedLine = JSON.parse(lineStr);
              const check = verifyEnvelopeIntegrity(parsedLine, { fastReplay: true });
              valid = check.valid;
            } catch (_) {
              valid = false;
            }

            const isIncompleteTornTail = isLastLine && !dEndsWithNewline;
            if (!valid || isIncompleteTornTail) {
              if (isIncompleteTornTail) {
                this._quarantineRaw('torn-tail', lineStr, 'Interrupted trailing line in active segment');
                if (writerLockHandle) {
                  assertOwnershipLockHeld(writerLockHandle);
                  assertNoSymlinkPath(segPath, this.ledgerDir);
                  fs.truncateSync(segPath, cached.sizeBytes + deltaValidEndOffset);
                  const tfd = fs.openSync(segPath, 'r+');
                  try {
                    fs.fsyncSync(tfd);
                  } finally {
                    fs.closeSync(tfd);
                  }
                }
                hadTornTail = true;
                break;
              }
              this._quarantineRaw(
                isLastLine ? 'tail-corrupt' : 'mid-segment-corrupt',
                lineStr,
                `Corrupt complete line ${(cached.count || 0) + i + 1} in active segment ${path.basename(segPath)}`,
              );
              throw new EvidenceLedgerError(
                `ERR_SEGMENT_CORRUPT: Corrupt segment line detected in ${path.basename(segPath)} at line ${(cached.count || 0) + i + 1}`,
                'ERR_SEGMENT_CORRUPT',
              );
            }

            if (parsedLine.idempotencyKey) {
              idemIndex.set(parsedLine.idempotencyKey, {
                eventId: parsedLine.eventId,
                logicalDigest: parsedLine.integrity.logicalDigest,
                eventDigest: parsedLine.integrity.eventDigest,
                segmentId: parsedLine.integrity.durability.segmentId,
                writerSeq: parsedLine.integrity.durability.writerSeq,
              });
            }
            count += 1;
            lastSeq = parsedLine.integrity.durability.writerSeq ?? lastSeq;
            lastHash = parsedLine.integrity.eventDigest;
            runningDeltaOffset += lineByteLen;
            deltaValidEndOffset = runningDeltaOffset;
          }

          const validDelta = hadTornTail ? deltaBuf.subarray(0, deltaValidEndOffset) : deltaBuf;
          const totalValidSize = cached.sizeBytes + validDelta.length;
          const nextHasher = cached.rollingHasher.copy().update(validDelta);
          const nextFileDigest = nextHasher.copy().digest('hex');
          const combinedTail =
            validDelta.length >= 4096
              ? validDelta.subarray(validDelta.length - 4096)
              : Buffer.concat([cached.tailWindowBuf || Buffer.alloc(0), validDelta]);
          const nextTailWindowBuf = Buffer.from(
            combinedTail.subarray(Math.max(0, combinedTail.length - 4096)),
          );
          let latestSt = st;
          if (hadTornTail && writerLockHandle) {
            try {
              latestSt = fs.lstatSync(segPath);
            } catch (_) {}
          }
          const deltaInfo = {
            sizeBytes: totalValidSize,
            mtimeMs: latestSt.mtimeMs,
            ctimeMs: latestSt.ctimeMs,
            ino: latestSt.ino,
            fileDigest: nextFileDigest,
            rollingHasher: nextHasher,
            headWindowDigest: cached.headWindowDigest,
            tailWindowStart: Math.max(0, totalValidSize - 4096),
            tailWindowDigest: sha256Hex(nextTailWindowBuf),
            tailWindowBuf: nextTailWindowBuf,
            count,
            lastSeq,
            lastHash,
            hadTornTail,
            idemIndex,
          };
          if (!hadTornTail || writerLockHandle) {
            this._tailCache.set(segPath, deltaInfo);
          } else {
            this._tailCache.delete(segPath);
          }
          return deltaInfo;
        }
        this._tailCache.delete(segPath);
      } else {
        this._tailCache.delete(segPath);
      }
    }

    const rawBuf = fs.readFileSync(segPath);
    const fileDigest = sha256Hex(rawBuf);
    const raw = rawBuf.toString('utf8');
    if (raw.length === 0) {
      const emptyInfo = {
        sizeBytes: 0,
        mtimeMs: st.mtimeMs,
        ctimeMs: st.ctimeMs,
        ino: st.ino,
        fileDigest,
        rollingHasher: crypto.createHash('sha256'),
        headWindowDigest: ZERO_HASH,
        tailWindowStart: 0,
        tailWindowDigest: ZERO_HASH,
        tailWindowBuf: Buffer.alloc(0),
        count: 0,
        lastSeq: -1,
        lastHash: null,
        hadTornTail: false,
        idemIndex: new Map(),
      };
      this._tailCache.set(segPath, emptyInfo);
      return emptyInfo;
    }

    const lines = raw.split('\n');
    const endsWithNewline = raw.endsWith('\n');
    const nonEmptyCount = endsWithNewline ? lines.length - 1 : lines.length;
    let validEndOffset = 0;
    let count = 0;
    let lastSeq = -1;
    let lastHash = null;
    let hadTornTail = false;
    const idemIndex = new Map();

    let runningByteOffset = 0;
    for (let i = 0; i < nonEmptyCount; i++) {
      const lineStr = lines[i];
      const lineByteLen =
        Buffer.byteLength(lineStr, 'utf8') + (i < lines.length - 1 || endsWithNewline ? 1 : 0);
      const isLastLine = i === nonEmptyCount - 1;

      if (!lineStr.trim()) {
        runningByteOffset += lineByteLen;
        validEndOffset = runningByteOffset;
        continue;
      }

      let parsedLine = null;
      let valid = false;
      try {
        parsedLine = JSON.parse(lineStr);
        const check = verifyEnvelopeIntegrity(parsedLine, { fastReplay: true });
        valid = check.valid;
      } catch (_) {
        valid = false;
      }

      const isIncompleteTornTail = isLastLine && !endsWithNewline;
      if (!valid || isIncompleteTornTail) {
        if (isIncompleteTornTail) {
          // Only an incomplete trailing line without newline delimiter may be torn-tail truncated
          this._quarantineRaw('torn-tail', lineStr, 'Interrupted trailing line in active segment');
          if (writerLockHandle) {
            assertOwnershipLockHeld(writerLockHandle);
            assertNoSymlinkPath(segPath, this.ledgerDir);
            fs.truncateSync(segPath, validEndOffset);
            const fd = fs.openSync(segPath, 'r+');
            try {
              fs.fsyncSync(fd);
            } finally {
              fs.closeSync(fd);
            }
          }
          hadTornTail = true;
          break;
        }
        // Complete '\n'-terminated corrupt line (even at EOF) or mid-segment corruption: fail closed!
        this._quarantineRaw(
          isLastLine ? 'tail-corrupt' : 'mid-segment-corrupt',
          lineStr,
          `Corrupt complete line ${i + 1} in active segment ${path.basename(segPath)}`,
        );
        throw new EvidenceLedgerError(
          `ERR_SEGMENT_CORRUPT: Corrupt segment line detected in ${path.basename(segPath)} at line ${i + 1}`,
          'ERR_SEGMENT_CORRUPT',
        );
      }

      if (parsedLine.idempotencyKey) {
        idemIndex.set(parsedLine.idempotencyKey, {
          eventId: parsedLine.eventId,
          logicalDigest: parsedLine.integrity.logicalDigest,
          eventDigest: parsedLine.integrity.eventDigest,
          segmentId: parsedLine.integrity.durability.segmentId,
          writerSeq: parsedLine.integrity.durability.writerSeq,
        });
      }
      count += 1;
      lastSeq = parsedLine.integrity.durability.writerSeq ?? lastSeq;
      lastHash = parsedLine.integrity.eventDigest;
      runningByteOffset += lineByteLen;
      validEndOffset = runningByteOffset;
    }

    const validBuf = hadTornTail ? rawBuf.subarray(0, validEndOffset) : rawBuf;
    const validFileDigest = hadTornTail ? sha256Hex(validBuf) : fileDigest;
    const anchors = this._computeSegmentAnchors(validBuf);
    let latestSt = st;
    if (hadTornTail && writerLockHandle) {
      try {
        latestSt = fs.lstatSync(segPath);
      } catch (_) {}
    }
    const info = {
      sizeBytes: validEndOffset,
      mtimeMs: latestSt.mtimeMs,
      ctimeMs: latestSt.ctimeMs,
      ino: latestSt.ino,
      fileDigest: validFileDigest,
      rollingHasher: crypto.createHash('sha256').update(validBuf),
      ...anchors,
      count,
      lastSeq,
      lastHash,
      hadTornTail,
      idemIndex,
    };
    if (!hadTornTail || writerLockHandle) {
      this._tailCache.set(segPath, info);
    } else {
      this._tailCache.delete(segPath);
    }
    return info;
  }

  _rotateActiveSegmentLocked(writerId, activeMeta, manifest, manifestLock, writerLock = null) {
    assertOwnershipLockHeld(manifestLock);
    const activeFile = path.join(this.activeDir, activeMeta.filename);
    const sealedFilename = `${activeMeta.segmentId}.jsonl`;
    const sealedPath = path.join(this.sealedDir, sealedFilename);
    const markerPath = path.join(this.sealedDir, `${activeMeta.segmentId}.sealed.marker`);

    let sourcePath = activeFile;
    if (!fs.existsSync(activeFile)) {
      if (fs.existsSync(sealedPath)) {
        sourcePath = sealedPath;
      } else {
        delete manifest.activeSegments[writerId];
        return null;
      }
    }

    const tail = this._inspectActiveSegmentTail(
      sourcePath,
      sourcePath === activeFile ? writerLock : null,
    );

    writeFileAtomic(
      markerPath,
      JSON.stringify({
        segmentId: activeMeta.segmentId,
        writerId,
        epoch: manifest.epoch,
        sealedAt: new Date().toISOString(),
        lineCount: tail.count,
        lastHash: tail.lastHash || ZERO_HASH,
      }),
      { lockHandle: manifestLock, containmentRoot: this.sealedDir, mode: 0o644 },
    );

    let sealedBytes = null;
    if (sourcePath === activeFile) {
      sealedBytes = fs.readFileSync(activeFile);
      writeFileAtomic(sealedPath, sealedBytes, {
        lockHandle: manifestLock,
        containmentRoot: this.sealedDir,
        mode: 0o644,
      });
    } else {
      sealedBytes = fs.readFileSync(sealedPath);
    }

    const segmentDigest = sha256Hex(sealedBytes);
    const alreadyInSealed = manifest.sealedSegments.some(s => s.segmentId === activeMeta.segmentId);
    const sealedEntry = {
      segmentId: activeMeta.segmentId,
      filename: sealedFilename,
      writerId,
      epoch: activeMeta.epoch ?? manifest.epoch,
      startSeq: activeMeta.startSeq,
      endSeq: tail.lastSeq,
      lineCount: tail.count,
      sizeBytes: fs.statSync(sealedPath).size,
      segmentDigest,
      lastHash: tail.lastHash || ZERO_HASH,
      sealedAt: new Date().toISOString(),
    };
    if (!alreadyInSealed) {
      manifest.sealedSegments.push(sealedEntry);
    }
    if (Number.isInteger(tail.lastSeq) && tail.lastSeq >= 0) {
      manifest.writerWatermarks[writerId] = Math.max(
        manifest.writerWatermarks[writerId] ?? -1,
        tail.lastSeq,
      );
    }
    delete manifest.activeSegments[writerId];
    this._tailCache.delete(activeFile);
    this._segmentReadCache.delete(activeFile);
    this._replayCache = null;
    const saved = this._saveManifestLocked(manifest, manifestLock);
    Object.assign(manifest, saved);

    if (fs.existsSync(activeFile)) {
      if (writerLock) {
        assertOwnershipLockHeld(writerLock);
      } else {
        assertOwnershipLockHeld(manifestLock);
      }
      assertNoSymlinkPath(activeFile, this.ledgerDir);
      try {
        unlinkWithWinRetry(activeFile);
      } catch (_) {}
    }
    this._cachedUsageBytes = null;
    this._cachedLocksDirBytes = null;
    this._cachedLocksJsonCount = null;
    this._cachedLocksNameHash = null;
    this._cachedLocksDirStat = null;
    return sealedEntry;
  }

  _sweepUnreferencedOrphansLocked(manifest, manifestLock, options = {}) {
    assertOwnershipLockHeld(manifestLock);
    const activeFiles = new Set(
      Object.values(manifest.activeSegments || {})
        .map(s => s && s.filename)
        .filter(Boolean),
    );
    const sealedFiles = new Set(
      (manifest.sealedSegments || []).map(s => s && s.filename).filter(Boolean),
    );
    const sealedMarkers = new Set(
      (manifest.sealedSegments || [])
        .map(s => (s && s.segmentId ? `${s.segmentId}.sealed.marker` : null))
        .filter(Boolean),
    );
    const archivedFiles = new Set(
      (manifest.archivedSegments || []).map(s => s && s.filename).filter(Boolean),
    );

    let sweptBytes = 0;
    const sweepDir = (dirPath, shouldSweepFile) => {
      if (!fs.existsSync(dirPath)) return;
      const entries = fs.readdirSync(dirPath, { withFileTypes: true });
      for (const ent of entries) {
        if (!ent.isFile()) continue;
        if (
          ent.name.endsWith('.lock') ||
          ent.name.includes('.lock.reclaim.') ||
          ent.name.includes('.tmp.')
        ) {
          continue;
        }
        if (!shouldSweepFile(ent.name)) continue;
        const full = path.join(dirPath, ent.name);
        try {
          assertNoSymlinkPath(full, this.ledgerDir);
          const sz = fs.statSync(full).size;
          if (unlinkWithWinRetry(full)) {
            sweptBytes += sz;
          }
        } catch (_) {}
      }
    };

    sweepDir(this.activeDir, name => name.endsWith('.jsonl') && !activeFiles.has(name));
    sweepDir(
      this.sealedDir,
      name =>
        (name.endsWith('.jsonl') && !sealedFiles.has(name)) ||
        (name.endsWith('.sealed.marker') && !sealedMarkers.has(name)),
    );
    if (options.sweepArchive !== false) {
      sweepDir(this.archiveDir, name => name.endsWith('.jsonl') && !archivedFiles.has(name));
    }
    if (options.sweepCheckpoints !== false) {
      const currentEpoch = Number.isInteger(manifest.epoch) ? manifest.epoch : 0;
      sweepDir(this.checkpointsDir, name => {
        const m = /^epoch-(\d+)\.json$/.exec(name);
        return Boolean(m && Number(m[1]) > currentEpoch);
      });
    }
    if (sweptBytes > 0) {
      this._cachedUsageBytes = null;
      this._cachedLocksDirBytes = null;
      this._cachedLocksDirStat = null;
    }
    return sweptBytes;
  }

  _evictExpendableTelemetryIfNeeded(requiredBytes, manifestLock) {
    assertOwnershipLockHeld(manifestLock);
    const manifest = this._loadManifestUnlocked(true, manifestLock);
    this._sweepUnreferencedOrphansLocked(manifest, manifestLock, { sweepArchive: true });

    let usage = this.getLedgerByteUsage();
    this._cachedUsageBytes = usage;
    if (usage + requiredBytes <= this.maxLedgerBytes) {
      return true;
    }

    // Check sealed segments containing ONLY Class T (TELEMETRY) events and drop oldest telemetry-only sealed segments
    const keptSealed = [];
    let freed = 0;

    for (const seg of manifest.sealedSegments) {
      if (usage + requiredBytes - freed <= this.maxLedgerBytes) {
        keptSealed.push(seg);
        continue;
      }
      const p = path.join(this.sealedDir, seg.filename);
      if (!fs.existsSync(p)) {
        continue;
      }
      let allTelemetry = true;
      const lines = fs.readFileSync(p, 'utf8').split('\n').filter(Boolean);
      for (const l of lines) {
        try {
          const ev = JSON.parse(l);
          if (ev.evidenceClass === EVIDENCE_CLASSES.GOVERNED) {
            allTelemetry = false;
            break;
          }
        } catch (_) {
          allTelemetry = false;
          break;
        }
      }
      if (allTelemetry) {
        freed += seg.sizeBytes || 0;
        const marker = path.join(this.sealedDir, `${seg.segmentId}.sealed.marker`);
        manifest.sealedSegments = manifest.sealedSegments.filter(s => s.segmentId !== seg.segmentId);
        // Save manifest before unlink (C7 ordering)
        this._saveManifestLocked(
          { ...manifest, sealedSegments: manifest.sealedSegments },
          manifestLock,
        );
        assertOwnershipLockHeld(manifestLock);
        assertNoSymlinkPath(p, this.ledgerDir);
        try { unlinkWithWinRetry(p); } catch (_) {}
        try {
          if (fs.existsSync(marker)) {
            assertNoSymlinkPath(marker, this.ledgerDir);
            unlinkWithWinRetry(marker);
          }
        } catch (_) {}
      } else {
        keptSealed.push(seg);
      }
    }

    usage = this.getLedgerByteUsage();
    this._cachedUsageBytes = usage;
    this._cachedLocksDirBytes = null;
    this._cachedLocksJsonCount = null;
    this._cachedLocksNameHash = null;
    this._cachedLocksDirStat = null;
    return usage + requiredBytes <= this.maxLedgerBytes;
  }

  /**
   * Appends a CanonicalEvidenceEnvelope (or builds+validates input into one) durably to the writer's isolated segment.
   */
  _findCommittedInSegments(idempotencyKey, logicalDigest, activeMeta = null, options = {}) {
    if (!idempotencyKey) return null;
    const expected = new Map([[idempotencyKey, String(logicalDigest || '').toLowerCase()]]);
    const hits = this._findCommittedBatchInSegments(expected, { ...options, activeMeta });
    return hits.get(idempotencyKey) || null;
  }

  _findCommittedBatchInSegments(keyToDigestMap, options = {}) {
    const hits = new Map();
    if (!keyToDigestMap || keyToDigestMap.size === 0) return hits;
    const manifest = options.manifest || this._loadManifestUnlocked(false);
    if (!manifest) return hits;

    const strictVerify = options.strictVerifySegments === true;
    const activeMeta = options.activeMeta || null;
    const skipActiveWriterId = options.skipActiveWriterId || null;
    const remaining = new Set(keyToDigestMap.keys());

    const candidates = [];
    const seen = new Set();
    const addCandidate = (ref, dir, isActive) => {
      if (!ref || !ref.filename) return;
      const key = `${dir}:${ref.filename}`;
      if (seen.has(key)) return;
      seen.add(key);
      candidates.push({ ref, dir, isActive });
    };

    if (activeMeta && activeMeta.filename) {
      addCandidate(activeMeta, this.activeDir, true);
    }
    if (manifest.activeSegments && typeof manifest.activeSegments === 'object') {
      for (const [wId, seg] of Object.entries(manifest.activeSegments)) {
        if (skipActiveWriterId && wId === skipActiveWriterId) continue;
        addCandidate(seg, this.activeDir, true);
      }
    }
    for (const seg of manifest.sealedSegments || []) {
      addCandidate(seg, this.sealedDir, false);
    }
    for (const seg of manifest.archivedSegments || []) {
      addCandidate(seg, this.archiveDir, false);
    }

    for (const { ref, dir, isActive } of candidates) {
      if (remaining.size === 0) break;
      const segPath = path.join(dir, ref.filename);
      if (!fs.existsSync(segPath)) continue;

      if (isActive) {
        if (strictVerify) {
          this._tailCache.delete(segPath);
        }
        let tail = null;
        try {
          tail = this._inspectActiveSegmentTail(segPath, null);
        } catch (err) {
          if (err && err.code === 'ERR_SEGMENT_CORRUPT') throw err;
          tail = null;
        }
        if (tail && tail.idemIndex) {
          for (const k of Array.from(remaining)) {
            const hit = tail.idemIndex.get(k);
            if (!hit) continue;
            const expectedLogical = keyToDigestMap.get(k);
            if (hit.logicalDigest !== expectedLogical) {
              throw new EvidenceLedgerError(
                `ERR_EQUIVOCATION: Equivocation detected for idempotencyKey "${k}": existing logicalDigest=${hit.logicalDigest}, incoming=${expectedLogical}`,
                'ERR_EQUIVOCATION',
              );
            }
            hits.set(k, hit);
            remaining.delete(k);
          }
          continue;
        }
      }

      const readRes = this._readSegmentSafely(ref, dir, {
        bypassSegmentCache: strictVerify,
        allowFastImmutableCache: !strictVerify,
      });
      if (readRes.idemIndex instanceof Map) {
        for (const k of Array.from(remaining)) {
          const hit = readRes.idemIndex.get(k);
          if (!hit) continue;
          const expectedLogical = keyToDigestMap.get(k);
          if (hit.logicalDigest !== expectedLogical) {
            throw new EvidenceLedgerError(
              `ERR_EQUIVOCATION: Equivocation detected for idempotencyKey "${k}": existing logicalDigest=${hit.logicalDigest}, incoming=${expectedLogical}`,
              'ERR_EQUIVOCATION',
            );
          }
          hits.set(k, hit);
          remaining.delete(k);
        }
      } else {
        for (const ev of readRes.events) {
          if (!ev.idempotencyKey || !remaining.has(ev.idempotencyKey)) continue;
          const expectedLogical = keyToDigestMap.get(ev.idempotencyKey);
          if (ev.integrity.logicalDigest !== expectedLogical) {
            throw new EvidenceLedgerError(
              `ERR_EQUIVOCATION: Equivocation detected for idempotencyKey "${ev.idempotencyKey}": existing logicalDigest=${ev.integrity.logicalDigest}, incoming=${expectedLogical}`,
              'ERR_EQUIVOCATION',
            );
          }
          hits.set(ev.idempotencyKey, {
            eventId: ev.eventId,
            logicalDigest: ev.integrity.logicalDigest,
            eventDigest: ev.integrity.eventDigest,
            segmentId: ev.integrity.durability.segmentId,
            writerSeq: ev.integrity.durability.writerSeq,
          });
          remaining.delete(ev.idempotencyKey);
          if (remaining.size === 0) break;
        }
      }
    }
    return hits;
  }

  appendEvent(inputOrEnvelope, options = {}) {
    this._ensureLayout();
    const effectiveWriterId = options.writerId || this.writerId;

    // Validate/seal envelope first (also checks workspace, redaction, ACLs, trust seals, 256 KiB cap)
    let baseEnvelope;
    if (inputOrEnvelope && inputOrEnvelope.schemaVersion === EVIDENCE_SCHEMA_VERSION && inputOrEnvelope.integrity?.eventDigest) {
      const check = verifyEnvelopeIntegrity(inputOrEnvelope);
      if (!check.valid) {
        throw new EvidenceLedgerError(check.reason, check.code);
      }
      baseEnvelope = inputOrEnvelope;
    } else {
      baseEnvelope = buildCanonicalEnvelope(inputOrEnvelope, {
        workspaceRoot: this.workspaceRoot,
        workspaceId: this.workspaceId,
        writerId: effectiveWriterId,
        ...options,
      });
    }

    if (baseEnvelope.workspace.workspaceId !== this.workspaceId) {
      throw new EvidenceLedgerError(
        `Cross-workspace event rejected: envelope="${baseEnvelope.workspace.workspaceId}", ledger="${this.workspaceId}"`,
        'ERR_CROSS_WORKSPACE_POLLUTION',
      );
    }

    const isClassG = baseEnvelope.evidenceClass === EVIDENCE_CLASSES.GOVERNED;

    // Canonical lock hierarchy: idemLock -> manifestLock -> writerLock (never writerLock -> manifestLock!)
    const ensureManifestAndActiveSegment = () => {
      const fastManifest = this._loadManifestUnlocked(false);
      if (fastManifest && fastManifest.activeSegments && fastManifest.activeSegments[effectiveWriterId]) {
        return fastManifest;
      }
      return this._withManifestLock('ensure-active', mLock => {
        const m = this._loadManifestUnlocked(true, mLock);
        if (!m.activeSegments[effectiveWriterId]) {
          const startSeq = Number.isInteger(m.writerWatermarks[effectiveWriterId])
            ? m.writerWatermarks[effectiveWriterId] + 1
            : 0;
          const segmentId = safeSegmentId(m.epoch, effectiveWriterId, startSeq);
          m.activeSegments[effectiveWriterId] = {
            segmentId,
            filename: `${segmentId}.jsonl`,
            writerId: effectiveWriterId,
            epoch: m.epoch,
            startSeq,
            lastSeq: startSeq - 1,
            lastHash: ZERO_HASH,
          };
          return this._saveManifestLocked(m, mLock);
        }
        return m;
      }, { skipLayoutCheck: true });
    };

    const handleQuotaExceeded = requiredBytes => {
      const freedEnough = this._withManifestLock('quota-evict', mLock =>
        this._evictExpendableTelemetryIfNeeded(requiredBytes, mLock),
      );
      if (!freedEnough) {
        if (isClassG) {
          throw new EvidenceLedgerError(
            `Ledger storage quota exceeded (${this.maxLedgerBytes} bytes): cannot write Class G event without sacrificing governed history`,
            'ERR_LEDGER_QUOTA_EXCEEDED',
          );
        }
        return {
          accepted: false,
          degraded: true,
          code: 'TELEMETRY_DROPPED_QUOTA',
          warning: 'Class T telemetry dropped due to ledger storage quota exhaustion',
        };
      }
      return null;
    };

    const checkAndReserveQuotaUnlockedOrLocked = requiredBytes => {
      let usage = this._getFastLedgerByteUsage(false);
      // Refresh authoritative byte count whenever approaching or exceeding 85% of quota
      if (usage + requiredBytes > Math.floor(this.maxLedgerBytes * 0.85)) {
        usage = this.getLedgerByteUsage();
      }
      this._cachedUsageBytes = usage;
      if (usage + requiredBytes <= this.maxLedgerBytes) {
        return null;
      }
      return handleQuotaExceeded(requiredBytes);
    };

    const executeWrite = (idemHandle = null, idemRecPath = null, idemExisting = null, ensuredManifestArg = null) => {
      const buildCommittedIdemJson = hit => {
        const baseRec = idemExisting || {
          schemaVersion: EVIDENCE_SCHEMA_VERSION,
          workspaceId: this.workspaceId,
          idempotencyKey: baseEnvelope.idempotencyKey,
          logicalDigest: baseEnvelope.integrity.logicalDigest.toLowerCase(),
          domain: baseEnvelope.domain,
          evidenceType: baseEnvelope.evidenceType,
          producerId: baseEnvelope.producer.producerId,
          reservedAtMs: Date.now(),
          metadata: {},
        };
        const committedRec = {
          ...baseRec,
          status: 'COMMITTED',
          eventId: hit.eventId,
          eventDigest: hit.eventDigest,
          segmentId: hit.segmentId,
          writerSeq: hit.writerSeq,
          error: null,
          updatedAtMs: Date.now(),
        };
        return JSON.stringify(committedRec, null, 2);
      };

      const getOldIdemBytes = () => {
        if (!idemExisting || !idemRecPath) return 0;
        try {
          return fs.statSync(idemRecPath).size;
        } catch (_) {
          return 0;
        }
      };

      const sealCommittedIdem = (hit, prebuiltJson = null, knownOldBytes = null) => {
        if (!baseEnvelope.idempotencyKey || !idemHandle || !idemRecPath) return;
        const oldBytes = knownOldBytes !== null ? knownOldBytes : getOldIdemBytes();
        const jsonStr = prebuiltJson || buildCommittedIdemJson(hit);
        const newBytes = Buffer.byteLength(jsonStr, 'utf8');
        writeFileAtomic(idemRecPath, jsonStr, {
          lockHandle: idemHandle,
          containmentRoot: this.locksDir,
          mode: 0o644,
          fsync: isClassG,
        });
        this._recordLocksDirDelta(
          newBytes - oldBytes,
          oldBytes === 0,
          path.basename(idemRecPath),
          newBytes,
        );
      };

      let forceStrictManifestLock = false;
      for (let attempt = 0; attempt < 8; attempt++) {
        const fastManifest = attempt === 0 && ensuredManifestArg
          ? ensuredManifestArg
          : ensureManifestAndActiveSegment();
        const estBytes = Buffer.byteLength(JSON.stringify(baseEnvelope), 'utf8') + 512;
        const liveApprox =
          this._cachedUsageBytes !== null
            ? this._cachedUsageBytes
            : this._getFastLedgerByteUsage(false);
        if (liveApprox + estBytes > Math.floor(this.maxLedgerBytes * 0.85)) {
          const quotaDegradeBefore = checkAndReserveQuotaUnlockedOrLocked(estBytes);
          if (quotaDegradeBefore) return quotaDegradeBefore;
        }

        const activeWriterCount = fastManifest && fastManifest.activeSegments
          ? Object.keys(fastManifest.activeSegments).length
          : 1;
        this._cachedUsageBytes = liveApprox;
        const needStrictQuotaManifestLock =
          forceStrictManifestLock ||
          this.maxLedgerBytes < 4 * 1024 * 1024 ||
          activeWriterCount > 1 ||
          liveApprox + estBytes * 4 > Math.floor(this.maxLedgerBytes * 0.50);

        const runUnderLocks = (mLockOpt, innerFn) =>
          this._withWriterLock(effectiveWriterId, 'append', wLock => innerFn(mLockOpt, wLock), {
            skipLayoutCheck: true,
          });

        const execLocked = (mLockOpt = null) =>
          runUnderLocks(mLockOpt, (mLock, writerLock) => {
            const manifest = this._loadManifestUnlocked(false, null, false);
            if (!manifest || !manifest.activeSegments[effectiveWriterId]) {
              return { needsRetryEnsure: true };
            }
            const activeMeta = manifest.activeSegments[effectiveWriterId];
            const activePath = path.join(this.activeDir, activeMeta.filename);
            assertNoSymlinkPath(activePath, this.ledgerDir);

            const tailInfo = this._inspectActiveSegmentTail(activePath, writerLock);
            if (baseEnvelope.idempotencyKey && tailInfo.idemIndex?.has(baseEnvelope.idempotencyKey)) {
              const hit = tailInfo.idemIndex.get(baseEnvelope.idempotencyKey);
              const expectedLogical = baseEnvelope.integrity.logicalDigest.toLowerCase();
              if (hit.logicalDigest !== expectedLogical) {
                throw new EvidenceLedgerError(
                  `ERR_EQUIVOCATION: Equivocation detected for idempotencyKey "${baseEnvelope.idempotencyKey}": existing logicalDigest=${hit.logicalDigest}, incoming=${baseEnvelope.integrity.logicalDigest}`,
                  'ERR_EQUIVOCATION',
                );
              }
              sealCommittedIdem(hit);
              return {
                done: {
                  accepted: true,
                  deduplicated: true,
                  eventId: hit.eventId,
                  segmentId: hit.segmentId,
                  writerId: effectiveWriterId,
                  writerSeq: hit.writerSeq,
                  eventDigest: hit.eventDigest,
                  logicalDigest: hit.logicalDigest,
                },
              };
            }

            const currentSeq = Math.max(
              activeMeta.lastSeq,
              tailInfo.lastSeq,
              Number.isInteger(manifest.writerWatermarks[effectiveWriterId])
                ? manifest.writerWatermarks[effectiveWriterId]
                : -1,
            );
            const prevHash = tailInfo.lastHash || activeMeta.lastHash || ZERO_HASH;
            const nextSeq = currentSeq + 1;
            const sealedEnvelope = this._sealDurabilityFields(
              baseEnvelope,
              effectiveWriterId,
              nextSeq,
              activeMeta.segmentId,
              prevHash,
              isClassG ? 'FSYNCED' : 'BUFFERED',
            );
            const linePayload = canonicalStringify(sealedEnvelope) + '\n';
            const lineBytes = Buffer.byteLength(linePayload, 'utf8');
            if (lineBytes > MAX_ENVELOPE_BYTES + 256) {
              throw new EvidenceLedgerError('Sealed event exceeds maximum event size budget', 'ERR_ENVELOPE_TOO_LARGE');
            }

            const needsRotation =
              tailInfo.sizeBytes > 0 && tailInfo.sizeBytes + lineBytes > this.maxSegmentBytes;

            let idemDeltaBytes = 0;
            let prebuiltCommittedIdemJson = null;
            let knownOldIdemBytes = 0;
            if (baseEnvelope.idempotencyKey && idemHandle && idemRecPath) {
              prebuiltCommittedIdemJson = buildCommittedIdemJson({
                eventId: sealedEnvelope.eventId,
                eventDigest: sealedEnvelope.integrity.eventDigest,
                segmentId: activeMeta.segmentId,
                writerSeq: nextSeq,
              });
              knownOldIdemBytes = getOldIdemBytes();
              idemDeltaBytes = Math.max(
                0,
                Buffer.byteLength(prebuiltCommittedIdemJson, 'utf8') - knownOldIdemBytes,
              );
            }

            const writerTotal = Object.keys(manifest.activeSegments || {}).length;
            const rotationHeadroom = needsRotation ? 300 : 0;
            const commitHeadroom = lineBytes + idemDeltaBytes + rotationHeadroom;

            if (!mLock && (writerTotal > 1 || this.maxLedgerBytes < 4 * 1024 * 1024)) {
              return { needsStrictManifestLock: true };
            }

            const segmentBytes = this.getSegmentDirsByteSize();
            let locksBytes = this._getLocksDirByteSize(false);
            let liveUsage = segmentBytes + locksBytes;

            if (!mLock && liveUsage + commitHeadroom > Math.floor(this.maxLedgerBytes * 0.50)) {
              return { needsStrictManifestLock: true };
            }

            if (
              this.maxLedgerBytes < 512 * 1024 ||
              this.maxLedgerBytes - liveUsage <= 512 * 1024 ||
              liveUsage + commitHeadroom > Math.floor(this.maxLedgerBytes * 0.75)
            ) {
              locksBytes = this._getLocksDirByteSize(true);
              liveUsage = segmentBytes + locksBytes;
            }
            this._cachedUsageBytes = liveUsage;

            if (liveUsage + commitHeadroom > this.maxLedgerBytes) {
              return { needsQuotaEvict: true, lineBytes: commitHeadroom };
            }

            if (needsRotation) {
              return { needsRotation: true, nextSeq, prevHash };
            }

            assertOwnershipLockHeld(writerLock);
            assertNoSymlinkPath(activePath, this.ledgerDir);
            const existedBefore = tailInfo.sizeBytes > 0 || fs.existsSync(activePath);
            const openFlags =
              fs.constants.O_WRONLY |
              fs.constants.O_CREAT |
              fs.constants.O_APPEND |
              (fs.constants.O_NOFOLLOW || 0);

            const fd = fs.openSync(activePath, openFlags, 0o644);
            const buf = Buffer.from(linePayload, 'utf8');
            try {
              let written = 0;
              while (written < buf.length) {
                written += fs.writeSync(fd, buf, written, buf.length - written);
              }
              if (isClassG) {
                fs.fsyncSync(fd);
              }
            } finally {
              fs.closeSync(fd);
            }
            if (!existedBefore) {
              syncDirBestEffort(this.activeDir);
            }

            const updatedIdemIndex =
              tailInfo.idemIndex instanceof Map ? new Map(tailInfo.idemIndex) : new Map();
            if (sealedEnvelope.idempotencyKey) {
              updatedIdemIndex.set(sealedEnvelope.idempotencyKey, {
                eventId: sealedEnvelope.eventId,
                logicalDigest: sealedEnvelope.integrity.logicalDigest,
                eventDigest: sealedEnvelope.integrity.eventDigest,
                segmentId: activeMeta.segmentId,
                writerSeq: nextSeq,
              });
            }

            this._updateTailCachePostAppend(
              activePath,
              tailInfo,
              buf,
              (tailInfo.count || 0) + 1,
              nextSeq,
              sealedEnvelope.integrity.eventDigest,
              updatedIdemIndex,
            );
            this._segmentReadCache.delete(activePath);
            this._replayCache = null;
            this._cachedUsageBytes = liveUsage + lineBytes;

            sealCommittedIdem(
              {
                eventId: sealedEnvelope.eventId,
                eventDigest: sealedEnvelope.integrity.eventDigest,
                segmentId: activeMeta.segmentId,
                writerSeq: nextSeq,
              },
              prebuiltCommittedIdemJson,
              knownOldIdemBytes,
            );

            return {
              done: {
                accepted: true,
                deduplicated: false,
                eventId: sealedEnvelope.eventId,
                segmentId: activeMeta.segmentId,
                writerId: effectiveWriterId,
                writerSeq: nextSeq,
                eventDigest: sealedEnvelope.integrity.eventDigest,
                logicalDigest: sealedEnvelope.integrity.logicalDigest,
                envelope: sealedEnvelope,
              },
            };
          });

        const attemptRes = needStrictQuotaManifestLock
          ? this._withManifestLock('quota-append', mLock => execLocked(mLock), { skipLayoutCheck: true })
          : execLocked(null);

        if (attemptRes.needsStrictManifestLock) {
          forceStrictManifestLock = true;
          continue;
        }
        if (attemptRes.needsRetryEnsure) {
          continue;
        }
        if (attemptRes.done) {
          return attemptRes.done;
        }
        if (attemptRes.needsRotation) {
          this._withManifestLock('rotate-segment', mLock =>
            this._withWriterLock(effectiveWriterId, 'rotate-writer', wLock => {
              const m = this._loadManifestUnlocked(true, mLock);
              const curActive = m.activeSegments[effectiveWriterId];
              let rotatedPrevHash = attemptRes.prevHash;
              let newStartSeq = attemptRes.nextSeq;
              if (curActive) {
                const sealed = this._rotateActiveSegmentLocked(effectiveWriterId, curActive, m, mLock, wLock);
                if (sealed) {
                  rotatedPrevHash = sealed.lastHash;
                  if (Number.isInteger(sealed.endSeq) && sealed.endSeq >= 0) {
                    newStartSeq = sealed.endSeq + 1;
                  }
                }
              }
              const newSegId = safeSegmentId(m.epoch, effectiveWriterId, newStartSeq);
              m.activeSegments[effectiveWriterId] = {
                segmentId: newSegId,
                filename: `${newSegId}.jsonl`,
                writerId: effectiveWriterId,
                epoch: m.epoch,
                startSeq: newStartSeq,
                lastSeq: newStartSeq - 1,
                lastHash: rotatedPrevHash,
              };
              this._saveManifestLocked(m, mLock);
            }),
          );
          continue;
        }
        if (attemptRes.needsQuotaEvict) {
          // Enforce strict serialized quota eviction/check under manifestLock without ping-pong retries
          const evictResult = this._withManifestLock('quota-evict-strict', mLock => {
            const freed = this._evictExpendableTelemetryIfNeeded(attemptRes.lineBytes, mLock);
            if (!freed) {
              if (isClassG) {
                throw new EvidenceLedgerError(
                  `Ledger storage quota exceeded (${this.maxLedgerBytes} bytes): cannot write Class G event without sacrificing governed history`,
                  'ERR_LEDGER_QUOTA_EXCEEDED',
                );
              }
              return {
                degraded: {
                  accepted: false,
                  degraded: true,
                  code: 'TELEMETRY_DROPPED_QUOTA',
                  warning: 'Class T telemetry dropped due to ledger storage quota exhaustion',
                },
              };
            }
            return { freed: true };
          });
          if (evictResult?.degraded) return evictResult.degraded;
          continue;
        }
      }

      throw new EvidenceLedgerError(
        'Failed to append evidence event after bounded lock/rotation retries',
        'ERR_APPEND_RETRY_EXHAUSTED',
      );
    };

    const runWithIdempotency = () => {
      if (!baseEnvelope.idempotencyKey) {
        return executeWrite();
      }
      const idemRecPath = path.join(
        this.locksDir,
        safeIdemFilename(this.workspaceId, baseEnvelope.idempotencyKey),
      );
      if (!isClassG && !fs.existsSync(idemRecPath)) {
        const cached = this._telemetryIdemCache.get(baseEnvelope.idempotencyKey);
        const incomingDigest = baseEnvelope.integrity.logicalDigest.toLowerCase();
        if (cached) {
          if (cached.logicalDigest !== incomingDigest) {
            throw new EvidenceLedgerError(
              `Equivocation detected for idempotencyKey "${baseEnvelope.idempotencyKey}"`,
              'ERR_EQUIVOCATION',
            );
          }
          return {
            accepted: true,
            deduplicated: true,
            eventId: cached.eventId,
            segmentId: cached.segmentId,
            writerSeq: cached.writerSeq,
            logicalDigest: incomingDigest,
          };
        }
        const out = executeWrite();
        if (out.accepted && !out.degraded) {
          if (this._telemetryIdemCache.size >= 2048) {
            this._telemetryIdemCache.clear();
          }
          this._telemetryIdemCache.set(baseEnvelope.idempotencyKey, {
            logicalDigest: incomingDigest,
            eventId: out.eventId,
            segmentId: out.segmentId,
            writerSeq: out.writerSeq,
          });
        }
        return out;
      }
      const idemLockPath = `${idemRecPath}.lock`;
      const idemHandle = acquireOwnershipLock(idemLockPath, {
        ttlMs: this.lockTtlMs,
        waitTimeoutMs: 10000,
        runtime: 'node',
        operation: 'idempotency-append',
        containmentRoot: this.locksDir,
      });
      try {
        const incomingDigest = baseEnvelope.integrity.logicalDigest.toLowerCase();
        let existing = null;
        let existingRaw = null;
        try {
          existingRaw = fs.readFileSync(idemRecPath, 'utf8');
        } catch (readErr) {
          if (!readErr || readErr.code !== 'ENOENT') throw readErr;
        }
        if (existingRaw !== null) {
          try {
            existing = JSON.parse(existingRaw);
          } catch (parseErr) {
            this._quarantineRaw('idem-corrupt', existingRaw, parseErr.message);
            throw new EvidenceLedgerError(
              `Corrupt idempotency record for key "${baseEnvelope.idempotencyKey}"`,
              'ERR_IDEMPOTENCY_CORRUPT',
            );
          }
          if (existing.workspaceId !== this.workspaceId) {
            throw new EvidenceLedgerError(
              'Cross-workspace idempotency collision detected',
              'ERR_CROSS_WORKSPACE_POLLUTION',
            );
          }
          if (existing.logicalDigest !== incomingDigest) {
            throw new EvidenceLedgerError(
              `ERR_EQUIVOCATION: Equivocation detected for idempotencyKey "${baseEnvelope.idempotencyKey}": existing logicalDigest=${existing.logicalDigest}, incoming=${baseEnvelope.integrity.logicalDigest}`,
              'ERR_EQUIVOCATION',
            );
          }
          if (existing.status === 'COMMITTED') {
            return {
              accepted: true,
              deduplicated: true,
              eventId: existing.eventId,
              segmentId: existing.segmentId,
              writerSeq: existing.writerSeq,
              logicalDigest: baseEnvelope.integrity.logicalDigest,
            };
          }
          // Crash recovery: if a prior crash left RESERVED / COMMITTING after fsyncing segment, recover cleanly
          const segHit = this._findCommittedInSegments(baseEnvelope.idempotencyKey, incomingDigest, null, {
            strictVerifySegments: true,
          });
          if (segHit) {
            const committedRec = {
              ...existing,
              status: 'COMMITTED',
              eventId: segHit.eventId,
              eventDigest: segHit.eventDigest,
              segmentId: segHit.segmentId,
              writerSeq: segHit.writerSeq,
              error: null,
              updatedAtMs: Date.now(),
            };
            writeFileAtomic(idemRecPath, JSON.stringify(committedRec, null, 2), {
              lockHandle: idemHandle,
              containmentRoot: this.locksDir,
              mode: 0o644,
              fsync: isClassG,
            });
            return {
              accepted: true,
              deduplicated: true,
              eventId: segHit.eventId,
              segmentId: segHit.segmentId,
              writerSeq: segHit.writerSeq,
              logicalDigest: incomingDigest,
            };
          }
          if (existing.status === 'ABORTED') {
            if (options.allowRetryAfterAbort !== true) {
              throw new EvidenceLedgerError(
                `ERR_IDEMPOTENCY_ABORTED: Idempotency key "${baseEnvelope.idempotencyKey}" was previously ABORTED`,
                'ERR_IDEMPOTENCY_ABORTED',
              );
            }
            existing = {
              ...existing,
              status: 'RESERVED',
              error: null,
              updatedAtMs: Date.now(),
            };
          }
        }
        const preloadedManifest = isClassG && existing === null ? ensureManifestAndActiveSegment() : null;
        if (existing === null && isClassG && preloadedManifest) {
          const hasOtherSegments =
            (preloadedManifest.sealedSegments && preloadedManifest.sealedSegments.length > 0) ||
            (preloadedManifest.archivedSegments && preloadedManifest.archivedSegments.length > 0) ||
            Object.keys(preloadedManifest.activeSegments || {}).some(w => w !== effectiveWriterId);
          // This writer's own active segment is always checked under writerLock inside executeWrite().
          const segHit = hasOtherSegments
            ? this._findCommittedInSegments(baseEnvelope.idempotencyKey, incomingDigest, null, {
                manifest: preloadedManifest,
                skipActiveWriterId: effectiveWriterId,
              })
            : null;
          if (segHit) {
            const healedRec = {
              schemaVersion: EVIDENCE_SCHEMA_VERSION,
              workspaceId: this.workspaceId,
              idempotencyKey: baseEnvelope.idempotencyKey,
              logicalDigest: incomingDigest,
              domain: baseEnvelope.domain,
              evidenceType: baseEnvelope.evidenceType,
              producerId: baseEnvelope.producer.producerId,
              status: 'COMMITTED',
              eventId: segHit.eventId,
              eventDigest: segHit.eventDigest,
              segmentId: segHit.segmentId,
              writerSeq: segHit.writerSeq,
              reservedAtMs: Date.now(),
              updatedAtMs: Date.now(),
              error: null,
              metadata: {},
            };
            const healedJson = JSON.stringify(healedRec, null, 2);
            const healedBytes = Buffer.byteLength(healedJson, 'utf8');
            writeFileAtomic(idemRecPath, healedJson, {
              lockHandle: idemHandle,
              containmentRoot: this.locksDir,
              mode: 0o644,
              fsync: true,
            });
            this._recordLocksDirDelta(healedBytes, true, path.basename(idemRecPath), healedBytes);
            return {
              accepted: true,
              deduplicated: true,
              eventId: segHit.eventId,
              segmentId: segHit.segmentId,
              writerSeq: segHit.writerSeq,
              logicalDigest: incomingDigest,
            };
          }
        }
        return executeWrite(idemHandle, idemRecPath, existing, preloadedManifest);
      } finally {
        releaseOwnershipLock(idemHandle);
      }
    };

    try {
      return runWithIdempotency();
    } catch (err) {
      const nonDegradable =
        err &&
        (err.code === 'ERR_EQUIVOCATION' ||
          err.code === 'ERR_CROSS_WORKSPACE_POLLUTION' ||
          err.code === 'ERR_IDEMPOTENCY_ABORTED' ||
          err.code === 'ERR_IDEMPOTENCY_CORRUPT' ||
          err.code === 'ERR_ENVELOPE_TOO_LARGE');
      if (!isClassG && !nonDegradable && this.allowLegacyTelemetryDrop) {
        // Class T degrades gracefully without halting operational flow
        return {
          accepted: false,
          degraded: true,
          code: 'TELEMETRY_DROPPED',
          warning: `Telemetry append degraded: ${err.message}`,
        };
      }
      throw err;
    }
  }

  /**
   * Batch-appends multiple evidence events in a single writer-locked segment append + fsync,
   * preserving full Class G durability, hash-chaining, idempotency non-equivocation, rotation,
   * canonical serialization, and Class T quota isolation.
   */
  appendEventsBatch(inputs = [], options = {}) {
    if (!Array.isArray(inputs)) {
      throw new EvidenceLedgerError('appendEventsBatch expects an array of events', 'ERR_EVIDENCE_SCHEMA');
    }
    if (inputs.length === 0) return [];
    this._ensureLayout();

    const effectiveWriterId = options.writerId || this.writerId;
    const probeBytesByIdx = new Array(inputs.length);
    const baseEnvelopes = inputs.map((inputOrEnvelope, idx) => {
      let baseEnvelope;
      if (
        inputOrEnvelope &&
        inputOrEnvelope.schemaVersion === EVIDENCE_SCHEMA_VERSION &&
        inputOrEnvelope.integrity?.eventDigest
      ) {
        const check = verifyEnvelopeIntegrity(inputOrEnvelope);
        if (!check.valid) throw new EvidenceLedgerError(check.reason, check.code);
        baseEnvelope = inputOrEnvelope;
      } else {
        baseEnvelope = buildCanonicalEnvelope(inputOrEnvelope, {
          workspaceRoot: this.workspaceRoot,
          workspaceId: this.workspaceId,
          writerId: effectiveWriterId,
          ...options,
        });
      }
      if (baseEnvelope.workspace.workspaceId !== this.workspaceId) {
        throw new EvidenceLedgerError(
          `Cross-workspace event rejected: envelope="${baseEnvelope.workspace.workspaceId}", ledger="${this.workspaceId}"`,
          'ERR_CROSS_WORKSPACE_POLLUTION',
        );
      }
      const probeSealed = this._sealDurabilityFields(
        baseEnvelope,
        effectiveWriterId,
        0,
        'seg-e999999-probe-999999999',
        ZERO_HASH,
        baseEnvelope.evidenceClass === EVIDENCE_CLASSES.GOVERNED ? 'FSYNCED' : 'BUFFERED',
      );
      const probeBytes = Buffer.byteLength(`${canonicalStringify(probeSealed)}\n`, 'utf8');
      if (probeBytes > MAX_ENVELOPE_BYTES + 256) {
        throw new EvidenceLedgerError(
          'Sealed event exceeds maximum event size budget',
          'ERR_ENVELOPE_TOO_LARGE',
        );
      }
      probeBytesByIdx[idx] = probeBytes;
      return baseEnvelope;
    });

    // Check in-batch key equivocation before acquiring locks
    const seenBatchKeys = new Map();
    const keyInfoMap = new Map();
    for (const env of baseEnvelopes) {
      if (!env.idempotencyKey) continue;
      const incomingDigest = env.integrity.logicalDigest.toLowerCase();
      const prevInBatch = seenBatchKeys.get(env.idempotencyKey);
      if (prevInBatch && prevInBatch !== incomingDigest) {
        throw new EvidenceLedgerError(
          `ERR_EQUIVOCATION: Conflicting batch idempotencyKey "${env.idempotencyKey}"`,
          'ERR_EQUIVOCATION',
        );
      }
      seenBatchKeys.set(env.idempotencyKey, incomingDigest);
      const recPath = path.join(this.locksDir, safeIdemFilename(this.workspaceId, env.idempotencyKey));
      const prevMeta = keyInfoMap.get(env.idempotencyKey);
      const isClassG = env.evidenceClass === EVIDENCE_CLASSES.GOVERNED;
      if (!prevMeta) {
        keyInfoMap.set(env.idempotencyKey, { recPath, isClassG: isClassG });
      } else if (isClassG) {
        prevMeta.isClassG = true;
      }
    }

    // Canonical lock hierarchy: sorted idemLocks -> manifestLock -> writerLock
    const lockOrderEntries = Array.from(keyInfoMap.entries())
      .filter(([, meta]) => meta.isClassG || fs.existsSync(meta.recPath))
      .sort((a, b) => (a[1].recPath < b[1].recPath ? -1 : a[1].recPath > b[1].recPath ? 1 : 0));

    const idemHandlesByKey = new Map();
    const acquiredHandles = [];
    const freshReservedRecs = [];
    try {
      for (const [k, meta] of lockOrderEntries) {
        const handle = acquireOwnershipLock(`${meta.recPath}.lock`, {
          ttlMs: this.lockTtlMs,
          waitTimeoutMs: 10000,
          runtime: 'node',
          operation: 'idempotency-batch',
          containmentRoot: this.locksDir,
        });
        idemHandlesByKey.set(k, handle);
        acquiredHandles.push(handle);
      }

      const resultsByIdx = new Array(baseEnvelopes.length);
      const toAppend = [];
      const keyStates = new Map();
      const needsSegScan = new Map();

      for (let i = 0; i < baseEnvelopes.length; i++) {
        const env = baseEnvelopes[i];
        const isClassG = env.evidenceClass === EVIDENCE_CLASSES.GOVERNED;
        const k = env.idempotencyKey;
        if (!k) continue;
        const recPath = keyInfoMap.get(k).recPath;
        const idemHandle = idemHandlesByKey.get(k) || null;
        if (!idemHandle && !isClassG) continue;
        if (keyStates.has(k)) continue;

        const incomingDigest = env.integrity.logicalDigest.toLowerCase();
        if (fs.existsSync(recPath)) {
          let existing;
          try {
            existing = JSON.parse(fs.readFileSync(recPath, 'utf8'));
          } catch (parseErr) {
            this._quarantineRaw('idem-corrupt', fs.readFileSync(recPath, 'utf8'), parseErr.message);
            throw new EvidenceLedgerError(
              `Corrupt idempotency record for key "${k}"`,
              'ERR_IDEMPOTENCY_CORRUPT',
            );
          }
          if (existing.workspaceId !== this.workspaceId) {
            throw new EvidenceLedgerError(
              'Cross-workspace idempotency collision detected',
              'ERR_CROSS_WORKSPACE_POLLUTION',
            );
          }
          if (existing.logicalDigest !== incomingDigest) {
            throw new EvidenceLedgerError(
              `ERR_EQUIVOCATION: Equivocation detected for idempotencyKey "${k}"`,
              'ERR_EQUIVOCATION',
            );
          }
          if (existing.status === 'COMMITTED') {
            keyStates.set(k, {
              recPath,
              idemHandle,
              isClassG,
              incomingDigest,
              existing,
              committedResult: {
                accepted: true,
                deduplicated: true,
                eventId: existing.eventId,
                segmentId: existing.segmentId,
                writerSeq: existing.writerSeq,
                logicalDigest: env.integrity.logicalDigest,
              },
            });
            continue;
          }
          needsSegScan.set(k, incomingDigest);
          keyStates.set(k, {
            recPath,
            idemHandle,
            isClassG,
            incomingDigest,
            existing,
            committedResult: null,
          });
        } else if (isClassG) {
          // Omit un-fsynced RESERVED write while idemLock is held exclusively through COMMITTED;
          // scan segments once below to heal/deduplicate any cross-writer power-loss write.
          needsSegScan.set(k, incomingDigest);
          keyStates.set(k, {
            recPath,
            idemHandle,
            isClassG: true,
            incomingDigest,
            existing: null,
            committedResult: null,
          });
        }
      }

      const segHits = needsSegScan.size > 0 ? this._findCommittedBatchInSegments(needsSegScan) : new Map();

      for (let i = 0; i < baseEnvelopes.length; i++) {
        const env = baseEnvelopes[i];
        const isClassG = env.evidenceClass === EVIDENCE_CLASSES.GOVERNED;
        const k = env.idempotencyKey;
        if (!k) {
          toAppend.push({ idx: i, env, isClassG, recPath: null, idemHandle: null, existing: null });
          continue;
        }
        const incomingDigest = env.integrity.logicalDigest.toLowerCase();
        const idemHandle = idemHandlesByKey.get(k) || null;

        if (!idemHandle && !isClassG) {
          const cached = this._telemetryIdemCache.get(k);
          if (cached) {
            if (cached.logicalDigest !== incomingDigest) {
              throw new EvidenceLedgerError(
                `Equivocation detected for idempotencyKey "${k}"`,
                'ERR_EQUIVOCATION',
              );
            }
            resultsByIdx[i] = {
              accepted: true,
              deduplicated: true,
              eventId: cached.eventId,
              segmentId: cached.segmentId,
              writerSeq: cached.writerSeq,
              logicalDigest: incomingDigest,
            };
            continue;
          }
          toAppend.push({ idx: i, env, isClassG, recPath: null, idemHandle: null, existing: null });
          continue;
        }

        const kState = keyStates.get(k);
        if (kState.committedResult) {
          resultsByIdx[i] = { ...kState.committedResult };
          continue;
        }

        const segHit = segHits.get(k);
        if (segHit) {
          const baseRec = kState.existing || {
            schemaVersion: EVIDENCE_SCHEMA_VERSION,
            workspaceId: this.workspaceId,
            idempotencyKey: k,
            logicalDigest: incomingDigest,
            domain: env.domain,
            evidenceType: env.evidenceType,
            producerId: env.producer.producerId,
            reservedAtMs: Date.now(),
            metadata: {},
          };
          const committedRec = {
            ...baseRec,
            status: 'COMMITTED',
            eventId: segHit.eventId,
            eventDigest: segHit.eventDigest,
            segmentId: segHit.segmentId,
            writerSeq: segHit.writerSeq,
            error: null,
            updatedAtMs: Date.now(),
          };
          writeFileAtomic(kState.recPath, JSON.stringify(committedRec, null, 2), {
            lockHandle: kState.idemHandle,
            containmentRoot: this.locksDir,
            mode: 0o644,
            fsync: kState.isClassG || isClassG,
          });
          kState.existing = committedRec;
          kState.committedResult = {
            accepted: true,
            deduplicated: true,
            eventId: segHit.eventId,
            segmentId: segHit.segmentId,
            writerSeq: segHit.writerSeq,
            logicalDigest: incomingDigest,
          };
          resultsByIdx[i] = { ...kState.committedResult };
          continue;
        }

        if (kState.existing && kState.existing.status === 'ABORTED' && !kState.retriedAbort) {
          if (options.allowRetryAfterAbort !== true) {
            throw new EvidenceLedgerError(
              `ERR_IDEMPOTENCY_ABORTED: Idempotency key "${k}" was previously ABORTED`,
              'ERR_IDEMPOTENCY_ABORTED',
            );
          }
          const retriedRec = {
            ...kState.existing,
            status: 'RESERVED',
            error: null,
            updatedAtMs: Date.now(),
          };
          writeFileAtomic(kState.recPath, JSON.stringify(retriedRec, null, 2), {
            lockHandle: kState.idemHandle,
            containmentRoot: this.locksDir,
            mode: 0o644,
            fsync: false,
          });
          kState.existing = retriedRec;
          kState.retriedAbort = true;
        }

        toAppend.push({
          idx: i,
          env,
          isClassG,
          recPath: kState.recPath,
          idemHandle: kState.idemHandle,
          existing: kState.existing,
        });
      }

      if (toAppend.length === 0) return resultsByIdx;

      try {
        return this._withManifestLock('batch-ensure-quota', mLock => {
          const manifest = this._loadManifestUnlocked(true, mLock);
          if (!manifest.activeSegments[effectiveWriterId]) {
            const startSeq = Number.isInteger(manifest.writerWatermarks[effectiveWriterId])
              ? manifest.writerWatermarks[effectiveWriterId] + 1
              : 0;
            const segmentId = safeSegmentId(manifest.epoch, effectiveWriterId, startSeq);
            manifest.activeSegments[effectiveWriterId] = {
              segmentId,
              filename: `${segmentId}.jsonl`,
              writerId: effectiveWriterId,
              epoch: manifest.epoch,
              startSeq,
              lastSeq: startSeq - 1,
              lastHash: ZERO_HASH,
            };
            this._saveManifestLocked(manifest, mLock);
          }

          return this._withWriterLock(effectiveWriterId, 'batch-append', wLock => {
            let activeMeta = manifest.activeSegments[effectiveWriterId];
            let activePath = path.join(this.activeDir, activeMeta.filename);
            assertNoSymlinkPath(activePath, this.ledgerDir);
            const tailInfo = this._inspectActiveSegmentTail(activePath, wLock);

            const tailIdemIndex =
              tailInfo.idemIndex instanceof Map ? new Map(tailInfo.idemIndex) : new Map();

            const uniqueCandidates = [];
            const batchPendingKeys = new Map();
            for (const item of toAppend) {
              const k = item.env.idempotencyKey;
              const logical = item.env.integrity.logicalDigest.toLowerCase();
              if (k && tailIdemIndex.has(k)) {
                const hit = tailIdemIndex.get(k);
                if (hit.logicalDigest !== logical) {
                  throw new EvidenceLedgerError(
                    `ERR_EQUIVOCATION: Equivocation detected for idempotencyKey "${k}"`,
                    'ERR_EQUIVOCATION',
                  );
                }
                if (item.recPath && item.idemHandle && item.isClassG) {
                  const committedRec = {
                    ...(item.existing || {
                      schemaVersion: EVIDENCE_SCHEMA_VERSION,
                      workspaceId: this.workspaceId,
                      idempotencyKey: k,
                      logicalDigest: logical,
                      domain: item.env.domain,
                      evidenceType: item.env.evidenceType,
                      producerId: item.env.producer.producerId,
                      reservedAtMs: Date.now(),
                      metadata: {},
                    }),
                    status: 'COMMITTED',
                    eventId: hit.eventId,
                    eventDigest: hit.eventDigest,
                    segmentId: hit.segmentId,
                    writerSeq: hit.writerSeq,
                    error: null,
                    updatedAtMs: Date.now(),
                  };
                  writeFileAtomic(item.recPath, JSON.stringify(committedRec, null, 2), {
                    lockHandle: item.idemHandle,
                    containmentRoot: this.locksDir,
                    mode: 0o644,
                    fsync: true,
                  });
                }
                resultsByIdx[item.idx] = {
                  accepted: true,
                  deduplicated: true,
                  eventId: hit.eventId,
                  segmentId: hit.segmentId,
                  writerSeq: hit.writerSeq,
                  logicalDigest: logical,
                };
                continue;
              }
              if (k && batchPendingKeys.has(k)) {
                batchPendingKeys.get(k).dupIndices.push(item.idx);
                continue;
              }
              const estBytes = (probeBytesByIdx[item.idx] || 0) + 256;
              const entry = { item, estBytes, dupIndices: [] };
              if (k) batchPendingKeys.set(k, entry);
              uniqueCandidates.push(entry);
            }

            if (uniqueCandidates.length === 0) return resultsByIdx;

            // Pre-flight quota check & Class T isolation (never upgrade Class T or drop Class G)
            const totalNeededBytes = uniqueCandidates.reduce((s, c) => s + c.estBytes, 0);
            const classGEntries = uniqueCandidates.filter(c => c.item.isClassG);
            const classGBytes = classGEntries.reduce((s, c) => s + c.estBytes, 0);

            let usage = this.getLedgerByteUsage();
            this._cachedUsageBytes = usage;
            let admitted = uniqueCandidates;

            if (usage + totalNeededBytes > this.maxLedgerBytes) {
              this._evictExpendableTelemetryIfNeeded(totalNeededBytes, mLock);
              usage = this.getLedgerByteUsage();
              this._cachedUsageBytes = usage;

              if (usage + totalNeededBytes > this.maxLedgerBytes) {
                if (classGBytes > 0 && usage + classGBytes > this.maxLedgerBytes) {
                  throw new EvidenceLedgerError(
                    `Ledger storage quota exceeded (${this.maxLedgerBytes} bytes): cannot write Class G batch`,
                    'ERR_LEDGER_QUOTA_EXCEEDED',
                  );
                }
                let budgetLeft = Math.max(0, this.maxLedgerBytes - usage - classGBytes);
                admitted = [];
                for (const cand of uniqueCandidates) {
                  if (cand.item.isClassG) {
                    admitted.push(cand);
                  } else if (budgetLeft >= cand.estBytes) {
                    budgetLeft -= cand.estBytes;
                    admitted.push(cand);
                  } else {
                    const droppedRes = {
                      accepted: false,
                      degraded: true,
                      code: 'TELEMETRY_DROPPED_QUOTA',
                      warning: 'Class T telemetry dropped due to ledger storage quota exhaustion',
                    };
                    resultsByIdx[cand.item.idx] = droppedRes;
                    for (const dupIdx of cand.dupIndices) {
                      resultsByIdx[dupIdx] = { ...droppedRes };
                    }
                  }
                }
              }
            }

            if (admitted.length === 0) return resultsByIdx;

            let planSeq = Math.max(
              tailInfo.lastSeq + 1,
              activeMeta.startSeq,
              (manifest.writerWatermarks[effectiveWriterId] ?? -1) + 1,
            );
            let planPrevHash = tailInfo.lastHash || activeMeta.lastHash || ZERO_HASH;
            let planSegBytes = tailInfo.sizeBytes || 0;
            let planSegId = activeMeta.segmentId;

            // Pre-build & pre-validate all chunks and sealed envelopes in memory BEFORE rotating or writing chunk #1.
            const plannedChunks = [];
            let curPlanChunk = {
              segmentId: planSegId,
              rotateFirst: false,
              lines: [],
              writes: [],
              chunkBytes: 0,
              hasClassG: false,
              endSeq: planSeq - 1,
              lastHash: planPrevHash,
            };

            for (const entry of admitted) {
              const { item } = entry;
              const durState = item.isClassG ? 'FSYNCED' : 'BUFFERED';
              let sealedEnvelope = this._sealDurabilityFields(
                item.env,
                effectiveWriterId,
                planSeq,
                planSegId,
                planPrevHash,
                durState,
              );
              let linePayload = `${canonicalStringify(sealedEnvelope)}\n`;
              let lineBytes = Buffer.byteLength(linePayload, 'utf8');
              if (lineBytes > MAX_ENVELOPE_BYTES + 256) {
                throw new EvidenceLedgerError(
                  'Sealed event exceeds maximum event size budget',
                  'ERR_ENVELOPE_TOO_LARGE',
                );
              }

              if (planSegBytes + curPlanChunk.chunkBytes > 0 && planSegBytes + curPlanChunk.chunkBytes + lineBytes > this.maxSegmentBytes) {
                const hadWritesInPrior = curPlanChunk.writes.length > 0;
                if (hadWritesInPrior) {
                  plannedChunks.push(curPlanChunk);
                } else if (Number.isInteger(tailInfo.lastSeq) && tailInfo.lastSeq >= 0) {
                  planSeq = tailInfo.lastSeq + 1;
                }
                planSegId = safeSegmentId(manifest.epoch, effectiveWriterId, planSeq);
                planSegBytes = 0;
                curPlanChunk = {
                  segmentId: planSegId,
                  rotateFirst: true,
                  lines: [],
                  writes: [],
                  chunkBytes: 0,
                  hasClassG: false,
                  endSeq: planSeq - 1,
                  lastHash: planPrevHash,
                };

                sealedEnvelope = this._sealDurabilityFields(
                  item.env,
                  effectiveWriterId,
                  planSeq,
                  planSegId,
                  planPrevHash,
                  durState,
                );
                linePayload = `${canonicalStringify(sealedEnvelope)}\n`;
                lineBytes = Buffer.byteLength(linePayload, 'utf8');
                if (lineBytes > MAX_ENVELOPE_BYTES + 256) {
                  throw new EvidenceLedgerError(
                    'Sealed event exceeds maximum event size budget',
                    'ERR_ENVELOPE_TOO_LARGE',
                  );
                }
              }

              if (sealedEnvelope.idempotencyKey) {
                tailIdemIndex.set(sealedEnvelope.idempotencyKey, {
                  eventId: sealedEnvelope.eventId,
                  logicalDigest: sealedEnvelope.integrity.logicalDigest.toLowerCase(),
                  eventDigest: sealedEnvelope.integrity.eventDigest,
                  segmentId: planSegId,
                  writerSeq: planSeq,
                });
              }

              curPlanChunk.lines.push(linePayload);
              curPlanChunk.writes.push({
                entry,
                sealedEnvelope,
                writerSeq: planSeq,
                segmentId: planSegId,
              });
              curPlanChunk.chunkBytes += lineBytes;
              if (item.isClassG) curPlanChunk.hasClassG = true;
              curPlanChunk.endSeq = planSeq;
              curPlanChunk.lastHash = sealedEnvelope.integrity.eventDigest;
              planPrevHash = sealedEnvelope.integrity.eventDigest;
              planSeq += 1;
            }
            if (curPlanChunk.lines.length > 0) {
              plannedChunks.push(curPlanChunk);
            }

            const rotationCount = plannedChunks.filter(c => c.rotateFirst).length;
            const totalPlannedSegmentBytes = plannedChunks.reduce((s, c) => s + c.chunkBytes, 0);
            const seenIdemSizes = new Map();
            let totalPlannedIdemDeltaBytes = 0;
            for (const chunk of plannedChunks) {
              for (const pw of chunk.writes) {
                const { item } = pw.entry;
                if (item.recPath && item.idemHandle && pw.sealedEnvelope.idempotencyKey && item.isClassG) {
                  let oldSize = seenIdemSizes.get(item.recPath);
                  if (oldSize === undefined) {
                    oldSize = fs.existsSync(item.recPath) ? fs.statSync(item.recPath).size : 0;
                    seenIdemSizes.set(item.recPath, oldSize);
                  }
                  const committedRec = {
                    ...(item.existing || {
                      schemaVersion: EVIDENCE_SCHEMA_VERSION,
                      workspaceId: this.workspaceId,
                      idempotencyKey: pw.sealedEnvelope.idempotencyKey,
                      logicalDigest: pw.sealedEnvelope.integrity.logicalDigest.toLowerCase(),
                      domain: pw.sealedEnvelope.domain,
                      evidenceType: pw.sealedEnvelope.evidenceType,
                      producerId: pw.sealedEnvelope.producer.producerId,
                      reservedAtMs: Date.now(),
                      metadata: {},
                    }),
                    status: 'COMMITTED',
                    eventId: pw.sealedEnvelope.eventId,
                    eventDigest: pw.sealedEnvelope.integrity.eventDigest,
                    segmentId: pw.segmentId,
                    writerSeq: pw.writerSeq,
                    error: null,
                    updatedAtMs: Date.now(),
                  };
                  const newJson = JSON.stringify(committedRec, null, 2);
                  pw.committedRecJson = newJson;
                  const newSize = Buffer.byteLength(newJson, 'utf8');
                  const delta = Math.max(0, newSize - oldSize);
                  totalPlannedIdemDeltaBytes += delta;
                  seenIdemSizes.set(item.recPath, Math.max(oldSize, newSize));
                }
              }
            }
            const totalActualRequired =
              totalPlannedSegmentBytes + rotationCount * 300 + totalPlannedIdemDeltaBytes;
            if (usage + totalActualRequired > this.maxLedgerBytes) {
              this._evictExpendableTelemetryIfNeeded(totalActualRequired, mLock);
              usage = this.getLedgerByteUsage();
              this._cachedUsageBytes = usage;
              if (usage + totalActualRequired > this.maxLedgerBytes) {
                if (plannedChunks.some(c => c.hasClassG)) {
                  throw new EvidenceLedgerError(
                    `Ledger storage quota exceeded (${this.maxLedgerBytes} bytes): cannot write multi-chunk Class G batch`,
                    'ERR_LEDGER_QUOTA_EXCEEDED',
                  );
                }
                const droppedRes = {
                  accepted: false,
                  degraded: true,
                  code: 'TELEMETRY_DROPPED_QUOTA',
                  warning: 'Class T telemetry dropped due to ledger storage quota exhaustion',
                };
                for (const chunk of plannedChunks) {
                  for (const pw of chunk.writes) {
                    const { item, dupIndices } = pw.entry;
                    resultsByIdx[item.idx] = { ...droppedRes };
                    for (const dupIdx of dupIndices) {
                      resultsByIdx[dupIdx] = { ...droppedRes };
                    }
                  }
                }
                return resultsByIdx;
              }
            }

            let curTail = tailInfo;
            const flushPlannedChunk = chunk => {
              if (chunk.lines.length === 0) return;
              const buf = Buffer.from(chunk.lines.join(''), 'utf8');
              assertOwnershipLockHeld(wLock);
              assertNoSymlinkPath(activePath, this.ledgerDir);
              const existedBefore = fs.existsSync(activePath);
              const openFlags =
                fs.constants.O_WRONLY |
                fs.constants.O_CREAT |
                fs.constants.O_APPEND |
                (fs.constants.O_NOFOLLOW || 0);
              const fd = fs.openSync(activePath, openFlags, 0o644);
              try {
                let written = 0;
                while (written < buf.length) {
                  written += fs.writeSync(fd, buf, written, buf.length - written);
                }
                if (chunk.hasClassG) fs.fsyncSync(fd);
              } finally {
                fs.closeSync(fd);
              }
              if (!existedBefore) syncDirBestEffort(this.activeDir);

              const nextSegIdemIndex =
                curTail.idemIndex instanceof Map ? new Map(curTail.idemIndex) : new Map();
              for (const pw of chunk.writes) {
                const envSealed = pw.sealedEnvelope;
                if (envSealed.idempotencyKey) {
                  nextSegIdemIndex.set(envSealed.idempotencyKey, {
                    eventId: envSealed.eventId,
                    logicalDigest: envSealed.integrity.logicalDigest.toLowerCase(),
                    eventDigest: envSealed.integrity.eventDigest,
                    segmentId: pw.segmentId,
                    writerSeq: pw.writerSeq,
                  });
                }
              }
              curTail = this._updateTailCachePostAppend(
                activePath,
                curTail,
                buf,
                (curTail.count || 0) + chunk.writes.length,
                chunk.endSeq,
                chunk.lastHash,
                nextSegIdemIndex,
              );
              this._segmentReadCache.delete(activePath);
              this._replayCache = null;
              this._cachedUsageBytes = null;

              for (const pw of chunk.writes) {
                const { entry, sealedEnvelope, writerSeq: seq, segmentId: segId } = pw;
                const { item, dupIndices } = entry;
                if (item.recPath && item.idemHandle && sealedEnvelope.idempotencyKey && item.isClassG) {
                  const committedJson =
                    pw.committedRecJson ||
                    JSON.stringify(
                      {
                        ...(item.existing || {
                          schemaVersion: EVIDENCE_SCHEMA_VERSION,
                          workspaceId: this.workspaceId,
                          idempotencyKey: sealedEnvelope.idempotencyKey,
                          logicalDigest: sealedEnvelope.integrity.logicalDigest.toLowerCase(),
                          domain: sealedEnvelope.domain,
                          evidenceType: sealedEnvelope.evidenceType,
                          producerId: sealedEnvelope.producer.producerId,
                          reservedAtMs: Date.now(),
                          metadata: {},
                        }),
                        status: 'COMMITTED',
                        eventId: sealedEnvelope.eventId,
                        eventDigest: sealedEnvelope.integrity.eventDigest,
                        segmentId: segId,
                        writerSeq: seq,
                        error: null,
                        updatedAtMs: Date.now(),
                      },
                      null,
                      2,
                    );
                  const oldBatchIdemBytes = seenIdemSizes.get(item.recPath) || 0;
                  const newBatchIdemBytes = Buffer.byteLength(committedJson, 'utf8');
                  writeFileAtomic(item.recPath, committedJson, {
                    lockHandle: item.idemHandle,
                    containmentRoot: this.locksDir,
                    mode: 0o644,
                    fsync: true,
                  });
                  this._recordLocksDirDelta(
                    newBatchIdemBytes - oldBatchIdemBytes,
                    oldBatchIdemBytes === 0,
                    path.basename(item.recPath),
                    newBatchIdemBytes,
                  );
                } else if (!item.isClassG && !item.recPath && sealedEnvelope.idempotencyKey) {
                  if (this._telemetryIdemCache.size >= 2048) {
                    this._telemetryIdemCache.clear();
                  }
                  this._telemetryIdemCache.set(sealedEnvelope.idempotencyKey, {
                    logicalDigest: sealedEnvelope.integrity.logicalDigest.toLowerCase(),
                    eventId: sealedEnvelope.eventId,
                    segmentId: segId,
                    writerSeq: seq,
                  });
                }

                resultsByIdx[item.idx] = {
                  accepted: true,
                  deduplicated: false,
                  eventId: sealedEnvelope.eventId,
                  segmentId: segId,
                  writerId: effectiveWriterId,
                  writerSeq: seq,
                  eventDigest: sealedEnvelope.integrity.eventDigest,
                  logicalDigest: sealedEnvelope.integrity.logicalDigest,
                  envelope: sealedEnvelope,
                };
                for (const dupIdx of dupIndices) {
                  resultsByIdx[dupIdx] = {
                    accepted: true,
                    deduplicated: true,
                    eventId: sealedEnvelope.eventId,
                    segmentId: segId,
                    writerId: effectiveWriterId,
                    writerSeq: seq,
                    eventDigest: sealedEnvelope.integrity.eventDigest,
                    logicalDigest: sealedEnvelope.integrity.logicalDigest,
                  };
                }
              }
            };

            for (const chunk of plannedChunks) {
              if (chunk.rotateFirst) {
                const sealed = this._rotateActiveSegmentLocked(
                  effectiveWriterId,
                  activeMeta,
                  manifest,
                  mLock,
                  wLock,
                );
                let rotStartSeq = chunk.writes[0].writerSeq;
                let rotPrevHash = activeMeta.lastHash || ZERO_HASH;
                if (sealed) {
                  rotPrevHash = sealed.lastHash || rotPrevHash;
                  if (Number.isInteger(sealed.endSeq) && sealed.endSeq >= 0) {
                    rotStartSeq = sealed.endSeq + 1;
                  }
                }
                const newSegId = safeSegmentId(manifest.epoch, effectiveWriterId, rotStartSeq);
                manifest.activeSegments[effectiveWriterId] = {
                  segmentId: newSegId,
                  filename: `${newSegId}.jsonl`,
                  writerId: effectiveWriterId,
                  epoch: manifest.epoch,
                  startSeq: rotStartSeq,
                  lastSeq: rotStartSeq - 1,
                  lastHash: rotPrevHash,
                };
                const savedMf = this._saveManifestLocked(manifest, mLock);
                Object.assign(manifest, savedMf);
                activeMeta = manifest.activeSegments[effectiveWriterId];
                activePath = path.join(this.activeDir, activeMeta.filename);
                curTail = {
                  sizeBytes: 0,
                  fileDigest: sha256Hex(Buffer.alloc(0)),
                  rollingHasher: crypto.createHash('sha256'),
                  headWindowDigest: ZERO_HASH,
                  tailWindowStart: 0,
                  tailWindowDigest: ZERO_HASH,
                  tailWindowBuf: Buffer.alloc(0),
                  count: 0,
                  lastSeq: rotStartSeq - 1,
                  lastHash: rotPrevHash,
                  hadTornTail: false,
                  idemIndex: new Map(),
                };
              }
              flushPlannedChunk(chunk);
            }
            return resultsByIdx;
          });
        });
      } catch (batchErr) {
        for (const rec of freshReservedRecs) {
          try {
            if (fs.existsSync(rec.recPath)) {
              let recData = null;
              try {
                recData = JSON.parse(fs.readFileSync(rec.recPath, 'utf8'));
              } catch (_) {}
              if (!recData || recData.status !== 'COMMITTED') {
                unlinkWithWinRetry(rec.recPath);
              }
            }
          } catch (_) {}
        }
        throw batchErr;
      }
    } finally {
      for (let i = acquiredHandles.length - 1; i >= 0; i--) {
        try {
          releaseOwnershipLock(acquiredHandles[i]);
        } catch (_) {}
      }
    }
  }

  _sealDurabilityFields(baseEnvelope, writerId, writerSeq, segmentId, prevSegmentHash, durState) {
    const draft = {
      ...baseEnvelope,
      integrity: {
        ...baseEnvelope.integrity,
        durability: {
          state: durState,
          durabilityClass: baseEnvelope.evidenceClass,
          writerId,
          writerSeq,
          segmentId,
          prevSegmentHash,
        },
      },
    };
    draft.integrity.eventDigest = computeEventIntegrityDigest(draft);
    return Object.freeze(draft);
  }

  _readSegmentSafely(segRef, baseDir, options = {}) {
    const primaryPath = path.join(baseDir, segRef.filename);
    let targetPath = primaryPath;
    if (!fs.existsSync(targetPath)) {
      // Snapshot-isolated fallback: active -> sealed -> archive
      const sealedCand = path.join(this.sealedDir, `${segRef.segmentId}.jsonl`);
      const archiveCand = path.join(this.archiveDir, `${segRef.segmentId}.jsonl`);
      if (fs.existsSync(sealedCand)) targetPath = sealedCand;
      else if (fs.existsSync(archiveCand)) targetPath = archiveCand;
      else {
        if (baseDir === this.sealedDir || baseDir === this.archiveDir) {
          return {
            events: [],
            corruption: {
              code: 'ERR_SEGMENT_CORRUPT',
              segmentId: segRef.segmentId,
              line: 0,
              reason: `Missing referenced segment file ${segRef.filename}`,
            },
          };
        }
        return { events: [], corruption: null };
      }
    }

    let st = null;
    try {
      st = fs.lstatSync(targetPath);
      if (st.isSymbolicLink()) {
        return {
          events: [],
          corruption: {
            code: 'ERR_SEGMENT_CORRUPT',
            segmentId: segRef.segmentId,
            line: 0,
            reason: `Symlink prohibited at segment ${segRef.segmentId}`,
          },
        };
      }
    } catch (_) {
      st = null;
    }

    const expectedDigest =
      (baseDir === this.sealedDir || baseDir === this.archiveDir) && segRef.segmentDigest
        ? segRef.segmentDigest
        : null;

    if (
      options.allowFastImmutableCache === true &&
      !options.bypassSegmentCache &&
      st &&
      (baseDir === this.sealedDir || baseDir === this.archiveDir)
    ) {
      const cachedFast = this._segmentReadCache.get(targetPath);
      if (
        cachedFast &&
        cachedFast.size === st.size &&
        cachedFast.mtimeMs === st.mtimeMs &&
        cachedFast.ctimeMs === st.ctimeMs &&
        cachedFast.ino === st.ino &&
        cachedFast.segmentDigest === expectedDigest &&
        cachedFast.headWindowDigest
      ) {
        let anchorsOk = false;
        if (st.size === 0) {
          anchorsOk = true;
        } else {
          const fd = fs.openSync(targetPath, 'r');
          try {
            anchorsOk = this._verifySegmentAnchorsFd(fd, st.size, cachedFast.size, cachedFast);
          } finally {
            fs.closeSync(fd);
          }
        }
        if (anchorsOk) {
          return cachedFast.result;
        }
      }
    }

    const rawBuf = fs.readFileSync(targetPath);
    const actualDigest = sha256Hex(rawBuf);

    if (expectedDigest && actualDigest !== segRef.segmentDigest) {
      this._segmentReadCache.delete(targetPath);
      this._quarantineRaw(
        'segment-digest-mismatch',
        rawBuf.toString('utf8'),
        `Segment ${segRef.segmentId} SHA-256 mismatch (expected=${segRef.segmentDigest}, actual=${actualDigest})`,
      );
      return {
        events: [],
        corruption: {
          code: 'ERR_SEGMENT_CORRUPT',
          segmentId: segRef.segmentId,
          line: 0,
          reason: `Segment SHA-256 digest mismatch for ${segRef.segmentId}`,
        },
        idemIndex: new Map(),
      };
    }

    if (!options.bypassSegmentCache && st) {
      const cached = this._segmentReadCache.get(targetPath);
      if (
        cached &&
        cached.fileDigest === actualDigest &&
        cached.size === st.size &&
        cached.mtimeMs === st.mtimeMs &&
        cached.ctimeMs === st.ctimeMs &&
        cached.ino === st.ino &&
        cached.segmentDigest === expectedDigest
      ) {
        if (options._collectSigs) {
          options._collectSigs.push({
            targetPath,
            fileDigest: actualDigest,
            size: st.size,
            mtimeMs: st.mtimeMs,
            ctimeMs: st.ctimeMs,
            ino: st.ino,
          });
        }
        return cached.result;
      }
    }

    const raw = rawBuf.toString('utf8');
    if (!raw) return { events: [], corruption: null, idemIndex: new Map() };

    const lines = raw.split('\n');
    const endsWithNewline = raw.endsWith('\n');
    const count = endsWithNewline ? lines.length - 1 : lines.length;
    const events = [];
    const idemIndex = new Map();
    let expectedPrevHash = null;
    let prevSeq = -1;

    for (let i = 0; i < count; i++) {
      const lineStr = lines[i];
      const isLast = i === count - 1;
      if (!lineStr.trim()) continue;

      let parsed;
      let valid = false;
      let errMsg = null;
      try {
        parsed = JSON.parse(lineStr);
        const check = verifyEnvelopeIntegrity(parsed, { fastReplay: true });
        valid = check.valid;
        if (!valid) errMsg = check.reason;
      } catch (e) {
        errMsg = e.message;
      }

      const isIncompleteActiveTail = isLast && !endsWithNewline && baseDir === this.activeDir;
      if (!valid || isIncompleteActiveTail) {
        this._quarantineRaw(
          isIncompleteActiveTail ? 'reader-torn-tail' : 'reader-corrupt',
          lineStr,
          errMsg || 'Truncated line',
        );
        if (isIncompleteActiveTail) {
          // Trailing incomplete write in active segment is safely ignored by reader
          continue;
        }
        return {
          events,
          corruption: {
            code: 'ERR_SEGMENT_CORRUPT',
            segmentId: segRef.segmentId,
            line: i + 1,
            reason: errMsg || 'Corrupt segment line',
          },
          idemIndex,
        };
      }

      const dur = parsed.integrity.durability;
      if (i > 0 && prevSeq >= 0 && Number.isInteger(dur.writerSeq) && dur.writerSeq <= prevSeq) {
        this._quarantineRaw('seq-regression', lineStr, `Seq regression ${dur.writerSeq} <= ${prevSeq}`);
        return {
          events,
          corruption: {
            code: 'ERR_SEGMENT_CORRUPT',
            segmentId: segRef.segmentId,
            line: i + 1,
            reason: `Sequence regression (${dur.writerSeq} <= ${prevSeq})`,
          },
          idemIndex,
        };
      }
      if (expectedPrevHash !== null && dur.prevSegmentHash !== expectedPrevHash) {
        this._quarantineRaw(
          'hash-chain-break',
          lineStr,
          `Hash chain break at ${dur.segmentId}:${i + 1}`,
        );
        return {
          events,
          corruption: {
            code: 'ERR_SEGMENT_CORRUPT',
            segmentId: segRef.segmentId,
            line: i + 1,
            reason: `Hash chain break at ${dur.segmentId}:${i + 1}`,
          },
          idemIndex,
        };
      }

      prevSeq = dur.writerSeq ?? prevSeq;
      expectedPrevHash = parsed.integrity.eventDigest;
      if (parsed.idempotencyKey) {
        idemIndex.set(parsed.idempotencyKey, {
          eventId: parsed.eventId,
          logicalDigest: parsed.integrity.logicalDigest.toLowerCase(),
          eventDigest: parsed.integrity.eventDigest,
          segmentId: dur.segmentId,
          writerSeq: dur.writerSeq,
        });
      }
      events.push(parsed);
    }

    const result = { events, corruption: null, idemIndex };
    if (st) {
      const anchors = this._computeSegmentAnchors(rawBuf);
      this._segmentReadCache.set(targetPath, {
        fileDigest: actualDigest,
        size: st.size,
        mtimeMs: st.mtimeMs,
        ctimeMs: st.ctimeMs,
        ino: st.ino,
        segmentDigest: expectedDigest,
        ...anchors,
        result,
      });
      if (options._collectSigs) {
        options._collectSigs.push({
          targetPath,
          fileDigest: actualDigest,
          size: st.size,
          mtimeMs: st.mtimeMs,
          ctimeMs: st.ctimeMs,
          ino: st.ino,
        });
      }
    }
    return result;
  }

  /**
   * Reads a consistent snapshot across active, sealed, and archived segments and sorts deterministically
   * respecting causal `parentEventIds` partial order + timestamp/writer/seq tie-breakers.
   */
  replayLedger(options = {}) {
    const strict = options.strict !== false;
    const includeArchived = options.includeArchived !== false;
    const bypassCache = options.bypassSegmentCache === true;

    let manifestStat = null;
    try {
      manifestStat = fs.lstatSync(this.manifestPath);
    } catch (_) {
      manifestStat = null;
    }
    if (!manifestStat) {
      this._replayCache = null;
      return {
        workspaceId: this.workspaceId,
        epoch: 0,
        events: [],
        corruptions: [],
        replayDigest: sha256Hex('[]'),
      };
    }

    let manifestRawDigest = null;
    try {
      manifestRawDigest = sha256Hex(fs.readFileSync(this.manifestPath));
    } catch (_) {
      manifestRawDigest = null;
    }

    if (
      !bypassCache &&
      strict &&
      manifestRawDigest &&
      this._replayCache &&
      this._replayCache.includeArchived === includeArchived &&
      this._replayCache.manifestRawDigest === manifestRawDigest &&
      this._replayCache.manifestSize === manifestStat.size &&
      this._replayCache.manifestMtimeMs === manifestStat.mtimeMs &&
      this._replayCache.manifestCtimeMs === manifestStat.ctimeMs &&
      this._replayCache.manifestIno === manifestStat.ino
    ) {
      let allUnchanged = true;
      for (const sig of this._replayCache.segSigs) {
        try {
          const curSt = fs.lstatSync(sig.targetPath);
          if (
            curSt.isSymbolicLink() ||
            curSt.size !== sig.size ||
            curSt.mtimeMs !== sig.mtimeMs ||
            curSt.ctimeMs !== sig.ctimeMs ||
            curSt.ino !== sig.ino ||
            sha256Hex(fs.readFileSync(sig.targetPath)) !== sig.fileDigest
          ) {
            allUnchanged = false;
            break;
          }
        } catch (_) {
          allUnchanged = false;
          break;
        }
      }
      if (allUnchanged) {
        return {
          ...this._replayCache.snapshot,
          events: this._replayCache.snapshot.events.slice(),
        };
      }
    }

    const manifest = this._loadManifestUnlocked(false, null, bypassCache || strict);
    const allEventsById = new Map();
    const corruptions = [];
    const segSigs = [];
    const readOpts = { bypassSegmentCache: bypassCache, _collectSigs: segSigs };

    const segmentRefs = [];
    if (includeArchived && Array.isArray(manifest.archivedSegments)) {
      for (const s of manifest.archivedSegments) segmentRefs.push({ ref: s, dir: this.archiveDir });
    }
    if (Array.isArray(manifest.sealedSegments)) {
      for (const s of manifest.sealedSegments) segmentRefs.push({ ref: s, dir: this.sealedDir });
    }
    if (manifest.activeSegments && typeof manifest.activeSegments === 'object') {
      for (const s of Object.values(manifest.activeSegments)) {
        segmentRefs.push({ ref: s, dir: this.activeDir });
      }
    }

    // Sort each segment group deterministically by writer startSeq to verify cross-segment continuity
    const byEpochWriter = new Map();
    let hasParentEdges = false;
    for (const { ref, dir } of segmentRefs) {
      const { events, corruption } = this._readSegmentSafely(ref, dir, readOpts);
      if (corruption) {
        corruptions.push(corruption);
      }
      if (!ref.isCompactionSeal && events.length > 0 && ref.writerId && Number.isInteger(ref.epoch)) {
        const key = `${ref.epoch}:${ref.writerId}`;
        if (!byEpochWriter.has(key)) byEpochWriter.set(key, []);
        byEpochWriter.get(key).push({ ref, events });
      }
      for (const ev of events) {
        if (ev.workspace.workspaceId !== this.workspaceId) {
          throw new EvidenceLedgerError(
            `Cross-workspace event found during replay (${ev.eventId})`,
            'ERR_CROSS_WORKSPACE_POLLUTION',
          );
        }
        if (ev.context?.parentEventIds && ev.context.parentEventIds.length > 0) {
          hasParentEdges = true;
        }
        allEventsById.set(ev.eventId, ev);
      }
    }

    for (const segList of byEpochWriter.values()) {
      segList.sort((a, b) => (a.ref.startSeq ?? 0) - (b.ref.startSeq ?? 0));
      for (let k = 1; k < segList.length; k++) {
        const prevSeg = segList[k - 1];
        const curSeg = segList[k];
        const prevLastEv = prevSeg.events[prevSeg.events.length - 1];
        const curFirstEv = curSeg.events[0];
        if (
          Number.isInteger(prevSeg.ref.endSeq) &&
          curSeg.ref.startSeq === prevSeg.ref.endSeq + 1 &&
          curFirstEv.integrity.durability.prevSegmentHash !== prevLastEv.integrity.eventDigest
        ) {
          corruptions.push({
            code: 'ERR_SEGMENT_CORRUPT',
            segmentId: curSeg.ref.segmentId,
            line: 1,
            reason: `Cross-segment hash discontinuity at ${curSeg.ref.segmentId}`,
          });
        }
      }
    }

    if (strict && corruptions.length > 0) {
      throw new EvidenceLedgerError(
        `ERR_SEGMENT_CORRUPT: Ledger integrity check failed: ${corruptions[0].reason} (${corruptions[0].segmentId}:${corruptions[0].line})`,
        'ERR_SEGMENT_CORRUPT',
      );
    }

    // Deterministic causal partial order + total tie-breaker sort (Kahn topological sort)
    const nodes = Array.from(allEventsById.values());
    const compareEvents = (a, b) => {
      const epochA = a.supersession?.epoch ?? 0;
      const epochB = b.supersession?.epoch ?? 0;
      if (epochA !== epochB) return epochA - epochB;
      if (a.timestampMs !== b.timestampMs) return a.timestampMs - b.timestampMs;
      const wA = a.integrity.durability.writerId || '';
      const wB = b.integrity.durability.writerId || '';
      if (wA !== wB) return wA < wB ? -1 : 1;
      const sA = a.integrity.durability.writerSeq ?? 0;
      const sB = b.integrity.durability.writerSeq ?? 0;
      if (sA !== sB) return sA - sB;
      return a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0;
    };

    nodes.sort(compareEvents);
    let ordered;
    if (!hasParentEdges) {
      ordered = nodes;
    } else {
      const inDegree = new Map();
      const children = new Map();
      for (const ev of nodes) {
        inDegree.set(ev.eventId, 0);
        children.set(ev.eventId, []);
      }
      for (const ev of nodes) {
        const parents = ev.context?.parentEventIds || [];
        for (const pid of parents) {
          if (allEventsById.has(pid) && pid !== ev.eventId) {
            inDegree.set(ev.eventId, (inDegree.get(ev.eventId) || 0) + 1);
            children.get(pid).push(ev.eventId);
          }
        }
      }

      const ready = nodes.filter(n => inDegree.get(n.eventId) === 0);
      ordered = [];
      let readyIdx = 0;
      const insertReady = node => {
        let lo = readyIdx;
        let hi = ready.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (compareEvents(ready[mid], node) <= 0) lo = mid + 1;
          else hi = mid;
        }
        ready.splice(lo, 0, node);
      };
      while (readyIdx < ready.length) {
        const cur = ready[readyIdx++];
        ordered.push(cur);
        for (const cid of children.get(cur.eventId) || []) {
          const nextDeg = inDegree.get(cid) - 1;
          inDegree.set(cid, nextDeg);
          if (nextDeg === 0) {
            insertReady(allEventsById.get(cid));
          }
        }
      }
      // If cycle existed in parent references, append remaining nodes deterministically
      if (ordered.length < nodes.length) {
        const seenIds = new Set(ordered.map(e => e.eventId));
        for (const n of nodes) {
          if (!seenIds.has(n.eventId)) ordered.push(n);
        }
      }
    }

    let digestItems = '[';
    for (let i = 0; i < ordered.length; i++) {
      const e = ordered[i];
      if (i > 0) digestItems += ',';
      digestItems += `{"eventDigest":"${e.integrity.eventDigest}","eventId":${JSON.stringify(e.eventId)}}`;
    }
    digestItems += ']';
    const replayDigest = sha256Hex(digestItems);

    const snapshot = {
      workspaceId: this.workspaceId,
      epoch: manifest.epoch,
      events: ordered,
      corruptions,
      replayDigest,
    };
    if (corruptions.length === 0) {
      try {
        const latestManifestSt = fs.lstatSync(this.manifestPath);
        const latestManifestDigest = sha256Hex(fs.readFileSync(this.manifestPath));
        this._replayCache = {
          includeArchived,
          manifestRawDigest: latestManifestDigest,
          manifestSize: latestManifestSt.size,
          manifestMtimeMs: latestManifestSt.mtimeMs,
          manifestCtimeMs: latestManifestSt.ctimeMs,
          manifestIno: latestManifestSt.ino,
          segSigs,
          snapshot,
        };
      } catch (_) {
        this._replayCache = null;
      }
    }
    return {
      ...snapshot,
      events: ordered.slice(),
    };
  }

  queryEvents(filter = {}, options = {}) {
    const replay = this.replayLedger(options);
    let filtered = replay.events;
    if (filter.domain) {
      filtered = filtered.filter(e => e.domain === filter.domain);
    }
    if (filter.evidenceClass) {
      filtered = filtered.filter(e => e.evidenceClass === filter.evidenceClass);
    }
    if (filter.txId) {
      filtered = filtered.filter(e => e.context?.txId === filter.txId);
    }
    if (filter.runId) {
      filtered = filtered.filter(e => e.context?.runId === filter.runId);
    }
    if (filter.proposalId) {
      filtered = filtered.filter(e => e.context?.proposalId === filter.proposalId);
    }
    if (filter.evidenceType) {
      filtered = filtered.filter(e => e.evidenceType === filter.evidenceType);
    }
    if (filter.excludeSuperseded) {
      const supersededSet = new Set();
      for (const e of filtered) {
        for (const supId of e.supersession?.supersedesEventIds || []) {
          supersededSet.add(supId);
        }
        if (e.supersession?.supersededByEventId) {
          supersededSet.add(e.eventId);
        }
      }
      filtered = filtered.filter(e => !supersededSet.has(e.eventId));
    }
    return filtered;
  }

  /**
   * Rebuilds deterministic derived state projections from scratch from ledger events.
   */
  rebuildProjection(options = {}) {
    const replay = this.replayLedger({
      bypassSegmentCache: options.bypassSegmentCache !== false,
      ...options,
    });
    const supersededIds = new Set();
    for (const ev of replay.events) {
      for (const s of ev.supersession?.supersedesEventIds || []) {
        supersededIds.add(s);
      }
    }

    const txStates = {};
    const authoritativeVerdicts = {};
    const contradictedMemories = {};
    let telemetryCount = 0;
    let governedCount = 0;

    for (const ev of replay.events) {
      if (ev.evidenceClass === EVIDENCE_CLASSES.GOVERNED) governedCount += 1;
      else telemetryCount += 1;

      if (ev.context?.txId) {
        txStates[ev.context.txId] = {
          txId: ev.context.txId,
          lastEventId: ev.eventId,
          lastType: ev.evidenceType,
          timestampMs: ev.timestampMs,
        };
      }
      if (
        (ev.domain === 'VERDICT' || ev.domain === 'RESOLUTION') &&
        ev.execution.authoritative &&
        !supersededIds.has(ev.eventId)
      ) {
        const key = ev.context?.proposalId || ev.context?.runId || ev.eventId;
        authoritativeVerdicts[key] = {
          eventId: ev.eventId,
          verificationStatus: ev.verification.verificationStatus,
          eventDigest: ev.integrity.eventDigest,
        };
      }
      if (ev.evidenceType === 'CONTRADICTED') {
        const memKey = ev.payload?.memoryId || ev.eventId;
        contradictedMemories[memKey] = ev.eventId;
      }
    }

    const projection = {
      schemaVersion: EVIDENCE_SCHEMA_VERSION,
      workspaceId: this.workspaceId,
      epoch: replay.epoch,
      eventCount: replay.events.length,
      governedCount,
      telemetryCount,
      txStates,
      authoritativeVerdicts,
      contradictedMemories,
      replayDigest: replay.replayDigest,
    };
    projection.projectionDigest = sha256Hex(canonicalStringify(projection));
    return projection;
  }

  /**
   * Crash-safe 5-phase compaction protocol (ADR-08 & Amendment C7):
   *   1. Acquire manifest lock and seal any non-empty active segments into sealed/
   *   2. Classify events into retained Class G governed records vs droppable expired telemetry
   *   3. Fail closed if governed retention exceeds `maxLedgerBytes` quota (never drop Class G!)
   *   4. Archive sealed governed segments -> archive/, append COMPACTION_SEAL, checkpoint epoch+1, atomic swap manifest.json
   *   5. Unlink superseded sealed segment files STRICTLY AFTER manifest.json swap succeeds.
   */
  compactLedger(options = {}) {
    const retainTelemetry = options.retainTelemetry === true;
    const preserveGoverned = options.preserveGoverned !== false;
    const simulateCrashBeforeSwap = Boolean(options._simulateCrashBeforeManifestSwap);

    return this._withManifestLock('compaction', mLock => {
      const manifest = this._loadManifestUnlocked(true, mLock);

      // Phase 1: Seal current active segments before compaction snapshot
      for (const [wId, activeMeta] of Object.entries({ ...manifest.activeSegments })) {
        this._withWriterLock(wId, 'compact-seal', wLock => {
          const curPath = path.join(this.activeDir, activeMeta.filename);
          const alreadySealedPath = path.join(this.sealedDir, `${activeMeta.segmentId}.jsonl`);
          if (
            (fs.existsSync(curPath) && fs.statSync(curPath).size > 0) ||
            fs.existsSync(alreadySealedPath)
          ) {
            this._rotateActiveSegmentLocked(wId, activeMeta, manifest, mLock, wLock);
          } else {
            // Persist active-segment removal before unlinking or releasing writer lock
            // so concurrent fast-path appends cannot write into a segment being retired.
            const nextActive = { ...manifest.activeSegments };
            delete nextActive[wId];
            const cleaned = this._saveManifestLocked(
              { ...manifest, activeSegments: nextActive },
              mLock,
            );
            Object.assign(manifest, cleaned);
            this._tailCache.delete(curPath);
            this._segmentReadCache.delete(curPath);
            assertOwnershipLockHeld(wLock);
            assertNoSymlinkPath(curPath, this.ledgerDir);
            try { if (fs.existsSync(curPath)) unlinkWithWinRetry(curPath); } catch (_) {}
          }
        });
      }

      this._sweepUnreferencedOrphansLocked(manifest, mLock, {
        sweepArchive: true,
        sweepCheckpoints: true,
      });

      if (manifest.sealedSegments.length === 0) {
        return { compacted: false, reason: 'NO_SEALED_SEGMENTS', epoch: manifest.epoch };
      }

      const sourceSealed = [...manifest.sealedSegments];
      if (!options.forceCompaction && sourceSealed.every(s => s.isCompactionSeal)) {
        return { compacted: false, reason: 'ALREADY_COMPACTED_SEAL_ONLY', epoch: manifest.epoch };
      }
      const archivedToAdd = [];
      let retainedGovernedCount = 0;
      let droppedTelemetryCount = 0;

      for (const seg of sourceSealed) {
        const segPath = path.join(this.sealedDir, seg.filename);
        if (!fs.existsSync(segPath)) {
          throw new EvidenceLedgerError(
            `Cannot compact missing sealed segment ${seg.segmentId}`,
            'ERR_SEGMENT_CORRUPT',
          );
        }
        const { events, corruption } = this._readSegmentSafely(seg, this.sealedDir);
        if (corruption) {
          throw new EvidenceLedgerError(
            `Cannot compact corrupt segment ${seg.segmentId}: ${corruption.reason}`,
            'ERR_SEGMENT_CORRUPT',
          );
        }

        let hasGoverned = false;
        for (const ev of events) {
          if (ev.evidenceClass === EVIDENCE_CLASSES.GOVERNED) {
            hasGoverned = true;
            retainedGovernedCount += 1;
          } else if (!retainTelemetry) {
            droppedTelemetryCount += 1;
          }
        }

        if (preserveGoverned && !seg.isCompactionSeal && (hasGoverned || retainTelemetry)) {
          archivedToAdd.push({ seg, srcPath: segPath });
        }
      }

      const newEpoch = manifest.epoch + 1;
      const newCompactionSeq = (manifest.compactionSeq || 0) + 1;
      const archivedIds = archivedToAdd.map(item => item.seg.segmentId);

      const compactionSealEnv = buildCanonicalEnvelope(
        {
          evidenceClass: EVIDENCE_CLASSES.GOVERNED,
          domain: 'COMPACTION',
          evidenceType: 'COMPACTION_SEAL',
          workspace: { workspaceId: this.workspaceId },
          producer: { producerId: 'ledger-compactor', producerKind: 'SYSTEM' },
          execution: {
            executionMode: 'DETERMINISTIC_LOCAL',
            executionEnvironment: 'PRODUCTION_WORKSPACE',
            executionMethod: 'SYSTEM_TX',
            authoritative: true,
          },
          verification: {
            verificationStatus: 'VERIFIED',
            verificationMethod: 'SYSTEM_2PC',
            checkOutcome: 'PASSED',
            oracleDigest: sha256Hex(canonicalStringify(sourceSealed.map(s => s.segmentDigest))),
          },
          supersession: { epoch: newEpoch },
          integrity: {
            durability: {
              state: 'FSYNCED',
              durabilityClass: 'GOVERNED',
              writerId: 'compactor',
              writerSeq: newCompactionSeq,
              segmentId: `compaction-${newEpoch}`,
              prevSegmentHash: manifest.lastCompactionHash || ZERO_HASH,
            },
          },
          payload: {
            prevEpoch: manifest.epoch,
            newEpoch,
            compactionSeq: newCompactionSeq,
            archivedSegmentIds: archivedIds,
            retainedGovernedCount,
            droppedTelemetryCount,
            sourceDigests: sourceSealed.map(s => ({ segmentId: s.segmentId, segmentDigest: s.segmentDigest })),
          },
        },
        {
          workspaceId: this.workspaceId,
          trustedHandles: { system2pcProof: { verified: true } },
        },
      );

      const cpPath = path.join(this.checkpointsDir, `epoch-${newEpoch}.json`);
      const compactionSegId = `compaction-seal-e${newEpoch}-${newCompactionSeq}`;
      const compactionSegFile = `${compactionSegId}.jsonl`;
      const compactionSegPath = path.join(this.sealedDir, compactionSegFile);
      const sealCheckpointStr = canonicalStringify(compactionSealEnv);
      const sealCheckpointBytes = Buffer.byteLength(sealCheckpointStr, 'utf8');
      const sealSegStr = `${sealCheckpointStr}\n`;
      const sealSegBytes = Buffer.byteLength(sealSegStr, 'utf8');

      // Check pre-flight quota including active segments, checkpoints/epoch-*.json, and compaction-seal-e*.jsonl
      if (preserveGoverned) {
        const currentUsageForCompaction =
          getDirByteSize(this.activeDir) +
          getDirByteSize(this.archiveDir) +
          getDirByteSize(this.locksDir) +
          getDirByteSize(this.checkpointsDir);
        const estimatedArchiveAddition = archivedToAdd.reduce((sum, item) => {
          const dstPath = path.join(this.archiveDir, item.seg.filename);
          return fs.existsSync(dstPath) ? sum : sum + (item.seg.sizeBytes || 0);
        }, 0);
        const addedCpBytes = fs.existsSync(cpPath) ? 0 : sealCheckpointBytes;
        const addedSealBytes = fs.existsSync(compactionSegPath) ? 0 : sealSegBytes;
        if (
          currentUsageForCompaction +
            estimatedArchiveAddition +
            addedCpBytes +
            addedSealBytes >
          this.maxLedgerBytes
        ) {
          throw new EvidenceLedgerError(
            `ERR_COMPACTION_QUOTA_CONFLICT: Cannot compact ledger within ${this.maxLedgerBytes} byte quota without discarding required Class G governed evidence`,
            'ERR_COMPACTION_QUOTA_CONFLICT',
          );
        }
      }

      // Phase 2 & 3: Write archived governed segments & compaction checkpoint before swapping manifest
      const archivedManifestEntries = [...(manifest.archivedSegments || [])];
      for (const item of archivedToAdd) {
        const dstPath = path.join(this.archiveDir, item.seg.filename);
        if (!fs.existsSync(dstPath)) {
          writeFileAtomic(dstPath, fs.readFileSync(item.srcPath), {
            lockHandle: mLock,
            containmentRoot: this.archiveDir,
            mode: 0o644,
          });
        }
        if (!archivedManifestEntries.some(e => e.segmentId === item.seg.segmentId)) {
          archivedManifestEntries.push({
            ...item.seg,
            archivedAtEpoch: newEpoch,
          });
        }
      }

      writeFileAtomic(cpPath, sealCheckpointStr, {
        lockHandle: mLock,
        containmentRoot: this.checkpointsDir,
        mode: 0o644,
      });

      if (simulateCrashBeforeSwap) {
        throw new EvidenceLedgerError(
          'Simulated crash prior to manifest.json atomic swap during compaction',
          'ERR_SIMULATED_COMPACTION_CRASH',
        );
      }

      // Phase 4: Atomic swap of manifest.json
      writeFileAtomic(compactionSegPath, sealSegStr, {
        lockHandle: mLock,
        containmentRoot: this.sealedDir,
        mode: 0o644,
      });

      const updatedManifest = this._saveManifestLocked(
        {
          ...manifest,
          epoch: newEpoch,
          compactionSeq: newCompactionSeq,
          lastCompactionHash: compactionSealEnv.integrity.eventDigest,
          sealedSegments: [
            {
              segmentId: compactionSegId,
              filename: compactionSegFile,
              writerId: 'compactor',
              isCompactionSeal: true,
              epoch: newEpoch,
              startSeq: newCompactionSeq,
              endSeq: newCompactionSeq,
              lineCount: 1,
              sizeBytes: fs.statSync(compactionSegPath).size,
              segmentDigest: sha256Hex(fs.readFileSync(compactionSegPath)),
              lastHash: compactionSealEnv.integrity.eventDigest,
              sealedAt: new Date().toISOString(),
            },
          ],
          archivedSegments: archivedManifestEntries,
        },
        mLock,
      );

      // Optional deterministic test injection: simulate crash AFTER manifest swap BEFORE source unlink
      if (options._simulateCrashAfterManifestSwapBeforeUnlink) {
        throw new EvidenceLedgerError(
          'Simulated crash after manifest.json atomic swap before sealed cleanup',
          'ERR_SIMULATED_COMPACTION_POST_SWAP_CRASH',
        );
      }

      // Phase 5: Delete old sealed source files ONLY AFTER manifest.json swap succeeded
      assertOwnershipLockHeld(mLock);
      const cleanupFailures = [];
      for (const seg of sourceSealed) {
        const oldPath = path.join(this.sealedDir, seg.filename);
        const markerPath = path.join(this.sealedDir, `${seg.segmentId}.sealed.marker`);
        assertNoSymlinkPath(oldPath, this.ledgerDir);
        assertNoSymlinkPath(markerPath, this.ledgerDir);
        try {
          if (fs.existsSync(oldPath)) unlinkWithWinRetry(oldPath);
        } catch (cleanupErr) {
          if (cleanupErr && cleanupErr.code !== 'ENOENT') {
            cleanupFailures.push(`${seg.filename}: ${cleanupErr.message}`);
          }
        }
        try {
          if (fs.existsSync(markerPath)) unlinkWithWinRetry(markerPath);
        } catch (cleanupErr) {
          if (cleanupErr && cleanupErr.code !== 'ENOENT') {
            cleanupFailures.push(`${seg.segmentId}.sealed.marker: ${cleanupErr.message}`);
          }
        }
      }
      this._sweepUnreferencedOrphansLocked(updatedManifest, mLock, {
        sweepArchive: true,
        sweepCheckpoints: true,
      });
      this._cachedUsageBytes = null;
      this._cachedLocksDirBytes = null;
      this._cachedLocksDirStat = null;
      if (cleanupFailures.length > 0) {
        throw new EvidenceLedgerError(
          `Compaction manifest swapped to epoch ${updatedManifest.epoch}, but Phase 5 cleanup failed: ${cleanupFailures.join('; ')}`,
          'ERR_COMPACTION_CLEANUP',
        );
      }

      return {
        compacted: true,
        prevEpoch: manifest.epoch,
        epoch: updatedManifest.epoch,
        archivedCount: archivedIds.length,
        retainedGovernedCount,
        droppedTelemetryCount,
        compactionEventId: compactionSealEnv.eventId,
      };
    });
  }
}

module.exports = {
  TribunalLedger,
  EvidenceLedgerError,
  DEFAULT_MAX_SEGMENT_BYTES,
  DEFAULT_MAX_LEDGER_BYTES,
};
