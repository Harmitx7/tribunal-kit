'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { assertWithinRoot, validateResourceId } = require('../security/boundary');
const {
  acquireOwnershipLock,
  releaseOwnershipLock,
  readLockRecord,
  evaluateLockLiveness,
  assertOwnershipLockHeld,
  assertNoSymlinkPath,
  syncDirBestEffort,
  unlinkWithWinRetry,
  writeFileAtomic,
} = require('../utils/ownership_lock');
const { TribunalLedger } = require('../evidence');

const ABSENT_SENTINEL = '__ABSENT__';

const TX_STATES = Object.freeze({
  BEGIN: 'BEGIN',
  PREPARE: 'PREPARE',
  COMMIT: 'COMMIT',
  ABORT: 'ABORT',
  CONFLICT_EXTERNAL_EDIT_PRESERVED: 'CONFLICT_EXTERNAL_EDIT_PRESERVED',
});

function sha256Digest(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function sha256FileOrAbsent(filePath) {
  if (!fs.existsSync(filePath)) return ABSENT_SENTINEL;
  return sha256Digest(fs.readFileSync(filePath));
}

function sha256BufferOrAbsent(action, data, encoding = 'utf8') {
  if (action === 'DELETE') return ABSENT_SENTINEL;
  const buf = Buffer.isBuffer(data)
    ? data
    : Buffer.from(String(data || ''), /** @type {BufferEncoding} */ (encoding || 'utf8'));
  return sha256Digest(buf);
}

/**
 * Validates that no path segment between workspace root and target is a symlink.
 * Set `includeLeaf = true` to also reject symlinks at the leaf path itself.
 *
 * @param {string} workspaceRoot
 * @param {string} targetPath
 * @param {boolean} [includeLeaf=false]
 */
function assertNoSymlinkAncestors(workspaceRoot, targetPath, includeLeaf = false) {
  const canonicalRoot = path.resolve(workspaceRoot);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(canonicalRoot, resolvedTarget);

  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(
      `Security Violation: Target "${targetPath}" escapes workspace root "${workspaceRoot}".`,
    );
  }
  if (!rel) return;

  const parts = rel.split(path.sep).filter(Boolean);
  const limit = includeLeaf ? parts.length : Math.max(0, parts.length - 1);
  let curr = canonicalRoot;

  for (let i = 0; i < limit; i++) {
    curr = path.join(curr, parts[i]);
    if (fs.existsSync(curr)) {
      const st = fs.lstatSync(curr);
      if (st.isSymbolicLink()) {
        throw new Error(
          `Security Violation: Symlink directory traversal detected at "${parts[i]}". Symlink parent directories are strictly prohibited.`,
        );
      }
    }
  }
}

/**
 * Atomically writes and fsyncs raw bytes or UTF-8 text for durable transaction artifacts.
 */
function writeDurableRaw(filePath, content, encoding = 'utf8', lockHandle = null, containmentRoot = null) {
  const buf = Buffer.isBuffer(content)
    ? content
    : Buffer.from(String(content), /** @type {BufferEncoding} */ (encoding || 'utf8'));
  writeFileAtomic(filePath, buf, {
    mode: 0o666,
    lockHandle: lockHandle || undefined,
    ...(containmentRoot ? { containmentRoot } : {}),
  });
}

/**
 * Atomically writes and fsyncs JSON data to physical storage for durable WAL records.
 * @param {string} filePath
 * @param {any} data
 * @param {Object|null} [lockHandle=null]
 */
function writeAndSyncJson(filePath, data, lockHandle = null) {
  writeDurableRaw(filePath, JSON.stringify(data, null, 2), 'utf8', lockHandle);
}

/**
 * Shared rollback snapshot verification and atomic restore/unlink primitive.
 */
function restoreSnapshotTarget({
  filePath,
  existedBefore,
  snapshotPath,
  expectedHash = null,
  lockHandle = null,
  workspaceRoot = null,
  corruptErrorMsg = null,
  symlinkErrorMsg = null,
}) {
  if (lockHandle) {
    assertOwnershipLockHeld(lockHandle);
  }
  const containment = workspaceRoot || path.dirname(filePath);
  if (!existedBefore) {
    if (workspaceRoot) {
      assertNoSymlinkAncestors(workspaceRoot, filePath, true);
    }
    if (fs.existsSync(filePath)) {
      try {
        assertNoSymlinkPath(filePath, containment);
      } catch (symErr) {
        if (symlinkErrorMsg) throw new Error(symlinkErrorMsg);
        throw symErr;
      }
      unlinkWithWinRetry(filePath);
      return true;
    }
    return false;
  }
  if (snapshotPath && fs.existsSync(snapshotPath)) {
    const snapBuf = fs.readFileSync(snapshotPath);
    if (expectedHash && expectedHash !== ABSENT_SENTINEL) {
      const snapSha = sha256Digest(snapBuf);
      if (snapSha !== expectedHash) {
        throw new Error(
          corruptErrorMsg || `ERR_UNDO_BACKUP_CORRUPT: Backup digest mismatch for "${filePath}".`,
        );
      }
    }
    writeDurableRaw(filePath, snapBuf, 'utf8', lockHandle, workspaceRoot || null);
    return true;
  }
  return false;
}

/**
 * Phase 2B / Stage 5B: Unified Transaction Manager
 * Consolidates declarative multi-file transactions (.agent/transactions/) and
 * imperative checkpoint WAL journals (.agent/evolution/wal/) onto one engine.
 * Lifecycle: PREPARE -> VALIDATE -> COMMIT / ROLLBACK (declarative) and
 *            BEGIN -> CHECKPOINT -> PREPARE -> COMMIT / ABORT (imperative).
 */
class TransactionManager {
  constructor(options = {}) {
    const opts = /** @type {any} */ (options || {});
    const resolvedAgentDir = opts.agentDir
      ? path.resolve(opts.agentDir)
      : path.join(path.resolve(opts.workspace || opts.workspaceRoot || process.cwd()), '.agent');
    const inferredWorkspace =
      opts.workspace ||
      opts.workspaceRoot ||
      (opts.agentDir
        ? path.basename(resolvedAgentDir) === '.agent'
          ? path.dirname(resolvedAgentDir)
          : resolvedAgentDir
        : process.cwd());

    this.workspace = path.resolve(inferredWorkspace);
    this.workspaceRoot = this.workspace;
    this.agentDir = resolvedAgentDir;
    this.txDir = path.join(this.agentDir, 'transactions');
    this.preservedDir = path.join(this.txDir, 'preserved');
    this.lockPath = path.join(this.txDir, 'tx.lock');
    this.walPath = path.join(this.txDir, 'wal.json');
    this.undoDir = path.join(this.txDir, 'undo');
    // Preserved multi-TX checkpoint WAL store (.agent/evolution/wal/) for historical recovery & RSIE
    this.walDir = path.join(this.agentDir, 'evolution', 'wal');
    this.snapshotsDir = path.join(this.walDir, 'snapshots');
    this.walLockPath = path.join(this.walDir, 'wal.lock');
    this.lockWaitMs = opts.lockWaitMs !== undefined ? opts.lockWaitMs : 50;
    this.walLockWaitMs = opts.walLockWaitMs !== undefined ? opts.walLockWaitMs : 5000;
    this.lockTtlMs = opts.lockTtlMs !== undefined ? opts.lockTtlMs : 15000;
    this.lockHandle = null;
    this._onPhaseForTest = typeof opts.onPhaseForTest === 'function' ? opts.onPhaseForTest : null;

    const hasExplicitScope = Boolean(
      opts.workspace || opts.workspaceRoot || opts.agentDir || opts.ledger || opts.ledgerDir || opts.durable,
    );
    this.ledger =
      opts.ledger ||
      (!opts.disableLedger && hasExplicitScope
        ? new TribunalLedger({
            workspaceRoot: this.workspace,
            ledgerDir: opts.ledgerDir,
          })
        : null);

    this.activeTxId = null;
    this.operations = []; // Array of { action: 'WRITE'|'DELETE', path, data, encoding }
    this.state = 'IDLE';
  }

  _emitTxLedgerEvent(evidenceType, txId, payload, suffixOrOpts = null) {
    if (!this.ledger || !txId) return null;
    const opts =
      typeof suffixOrOpts === 'string'
        ? { suffix: suffixOrOpts }
        : suffixOrOpts && typeof suffixOrOpts === 'object'
          ? suffixOrOpts
          : {};
    const prefix = opts.idempotencyPrefix || 'tx';
    const idem = `${prefix}:${txId}:${evidenceType}${opts.suffix ? `:${opts.suffix}` : ''}`;
    const res = this.ledger.appendEvent(
      {
        evidenceClass: 'GOVERNED',
        domain: 'WRITE_TX',
        evidenceType,
        idempotencyKey: idem,
        workspace: { workspaceId: this.ledger.workspaceId },
        context: { txId },
        execution: {
          executionMode: 'DETERMINISTIC_LOCAL',
          executionEnvironment: 'PRODUCTION_WORKSPACE',
          executionMethod: 'SYSTEM_TX',
          authoritative: true,
        },
        producer: { producerId: opts.producerId || 'transaction-manager', producerKind: 'SYSTEM' },
        verification: {
          verificationStatus: 'VERIFIED',
          verificationMethod: 'SYSTEM_2PC',
          checkOutcome: evidenceType === 'WRITE_ABORTED' ? 'FAILED' : 'PASSED',
          oracleDigest: sha256Digest(JSON.stringify(payload || {})),
        },
        payload,
      },
      { trustedHandles: { system2pcProof: { verified: true } } },
    );
    return res;
  }

  _validateContainedTarget(targetFilePath, includeLeaf = true) {
    const candidate = path.isAbsolute(String(targetFilePath || ''))
      ? path.resolve(targetFilePath)
      : path.resolve(this.workspace, String(targetFilePath || ''));
    const contained = assertWithinRoot(this.workspace, candidate);
    assertNoSymlinkAncestors(this.workspace, contained, includeLeaf);
    return contained;
  }

  _withWalLock(operation, fn) {
    if (!fs.existsSync(this.snapshotsDir)) {
      fs.mkdirSync(this.snapshotsDir, { recursive: true });
    }
    const handle = acquireOwnershipLock(this.walLockPath, {
      ttlMs: this.lockTtlMs,
      waitTimeoutMs: this.walLockWaitMs,
      runtime: 'node',
      operation: `wal:${operation}`,
      containmentRoot: this.walDir,
    });
    try {
      return fn(handle);
    } finally {
      try {
        releaseOwnershipLock(handle);
      } catch (_) {}
    }
  }

  _getWalJournalPath(txId) {
    validateResourceId(txId);
    return assertWithinRoot(this.walDir, path.join(this.walDir, `${txId}.wal.json`));
  }

  _hasCommittedInLedger(txId) {
    if (!this.ledger || !txId) return false;
    // Fail closed on corrupt ledger segments/manifest rather than rolling back a potentially committed TX.
    const committed = this.ledger.queryEvents(
      { domain: 'WRITE_TX', evidenceType: 'WRITE_COMMIT', txId },
      { strict: true },
    );
    return committed.length > 0;
  }

  _isLocked() {
    return readLockRecord(this.lockPath).status !== 'ABSENT';
  }

  _isStaleLock() {
    const state = readLockRecord(this.lockPath);
    if (state.status === 'ABSENT') return false;
    return evaluateLockLiveness(state, { ttlMs: this.lockTtlMs }).stale;
  }

  _readWalSafe() {
    if (!fs.existsSync(this.walPath)) return null;
    try {
      return JSON.parse(fs.readFileSync(this.walPath, 'utf8'));
    } catch (_) {
      return null;
    }
  }

  _preserveConflictUndo(txId, wal, mapping) {
    const safeId = txId ? validateResourceId(String(txId)) : `tx_${Date.now()}`;
    const outDir = assertWithinRoot(this.preservedDir, path.join(this.preservedDir, safeId));
    assertNoSymlinkPath(this.preservedDir, this.txDir);
    fs.mkdirSync(outDir, { recursive: true });
    assertNoSymlinkPath(outDir, this.preservedDir);
    if (wal) {
      writeDurableRaw(path.join(outDir, 'wal.json'), JSON.stringify(wal, null, 2), 'utf8', this.lockHandle, outDir);
    }
    if (mapping) {
      writeDurableRaw(path.join(outDir, 'mapping.json'), JSON.stringify(mapping, null, 2), 'utf8', this.lockHandle, outDir);
    }
    if (fs.existsSync(this.undoDir)) {
      for (const f of fs.readdirSync(this.undoDir)) {
        const src = path.join(this.undoDir, f);
        assertNoSymlinkPath(src, this.undoDir);
        const st = fs.lstatSync(src);
        if (st.isFile()) {
          writeDurableRaw(path.join(outDir, f), fs.readFileSync(src), null, this.lockHandle, outDir);
        }
      }
    }
    syncDirBestEffort(outDir);
  }

  _applyUndoLog(options = {}) {
    const mode = options.mode || 'ROLLBACK'; // 'ROLLBACK' | 'RECOVER'
    const wal = options.wal !== undefined ? options.wal : this._readWalSafe();

    // If ledger already sealed WRITE_COMMIT before WAL cleanup, finalize committed TX without rollback!
    if (wal && wal.id && (wal.state === 'COMMITTED' || this._hasCommittedInLedger(wal.id))) {
      fs.rmSync(this.undoDir, { recursive: true, force: true });
      if (fs.existsSync(this.walPath)) {
        assertNoSymlinkPath(this.walPath, this.txDir);
        unlinkWithWinRetry(this.walPath);
      }
      return { finalizedCommitted: true };
    }

    // Pre-flight check: inspect ALL remaining targets for external modification before restoring any file
    const pendingRestores = [];
    if (fs.existsSync(this.undoDir)) {
      const mapPath = path.join(this.undoDir, 'mapping.json');
      if (fs.existsSync(mapPath)) {
        const mapping = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
        const entries = Object.entries(mapping).reverse();

        for (const [realPath, backupName] of entries) {
          assertWithinRoot(this.workspace, realPath, { checkSymlinks: false });
          assertNoSymlinkAncestors(this.workspace, realPath);
          if (fs.lstatSync(realPath, { throwIfNoEntry: false })?.isSymbolicLink()) {
            throw new Error(
              `Security Violation: Symlink target forbidden during transaction rollback: "${realPath}". Refusing to skip or restore through symlink.`,
            );
          }

          if (wal && wal.recoveryProgress && wal.recoveryProgress[realPath] === 'RESTORED') {
            continue;
          }

          if (wal && wal.phases && wal.phases[realPath] === 'PRE_MISMATCH') {
            continue;
          }

          const liveHash = sha256FileOrAbsent(realPath);
          const preHash = wal?.preHashes?.[realPath] || null;
          const intendedPostHash = wal?.intendedPostHashes?.[realPath] || null;
          const actualPostHash = wal?.actualPostHashes?.[realPath] || null;
          const phase = wal?.phases?.[realPath] || null;

          const isPostAppliedTracked =
            wal &&
            (wal.state === 'FS_APPLIED' ||
              (wal.state === 'COMMITTING' && phase === 'POST_APPLIED') ||
              Boolean(wal.actualPostHashes && realPath in wal.actualPostHashes));

          if (
            wal &&
            isPostAppliedTracked &&
            preHash !== null &&
            liveHash !== preHash &&
            liveHash !== actualPostHash &&
            liveHash !== intendedPostHash
          ) {
            wal.state = TX_STATES.CONFLICT_EXTERNAL_EDIT_PRESERVED;
            wal.conflictPath = realPath;
            if (!wal.recoveryProgress) wal.recoveryProgress = {};
            wal.recoveryProgress[realPath] = TX_STATES.CONFLICT_EXTERNAL_EDIT_PRESERVED;
            wal.error = `ERR_UNKNOWN_FS_STATE: External modification detected at "${realPath}" during ${mode.toLowerCase()}; preserving user edit without blind overwrite.`;
            this._preserveConflictUndo(wal.id, wal, mapping);
            writeAndSyncJson(this.walPath, wal, this.lockHandle);
            throw Object.assign(new Error(wal.error), {
              code: 'ERR_UNKNOWN_FS_STATE',
              isConflictPreserved: true,
            });
          }

          pendingRestores.push({ realPath, backupName, preHash });
        }

        for (const { realPath, backupName, preHash } of pendingRestores) {
          if (wal) {
            if (!wal.recoveryProgress) wal.recoveryProgress = {};
            wal.recoveryProgress[realPath] = 'PRE_RESTORE';
            writeAndSyncJson(this.walPath, wal, this.lockHandle);
            if (this._onPhaseForTest) {
              this._onPhaseForTest('DURING_RECOVERY_BEFORE_RESTORE', { txId: wal.id, path: realPath, wal });
            }
          }

          const isAbsentBackup = backupName === '__DELETED__' || backupName === ABSENT_SENTINEL;
          const backupPath = isAbsentBackup ? null : path.join(this.undoDir, backupName);
          if (!isAbsentBackup) {
            assertWithinRoot(this.undoDir, backupPath);
          }
          restoreSnapshotTarget({
            filePath: realPath,
            existedBefore: !isAbsentBackup,
            snapshotPath: backupPath,
            expectedHash: preHash,
            lockHandle: this.lockHandle,
            workspaceRoot: this.workspace,
            corruptErrorMsg: `ERR_UNDO_BACKUP_CORRUPT: Backup digest mismatch for "${realPath}".`,
          });

          if (wal) {
            wal.recoveryProgress[realPath] = 'RESTORED';
            writeAndSyncJson(this.walPath, wal, this.lockHandle);
          }
        }
      }
    }

    if (wal && wal.id && !options.skipLedgerAbort) {
      this._emitTxLedgerEvent('WRITE_ABORTED', wal.id, {
        txId: wal.id,
        targets: wal.operations || [],
      });
    }

    // Clean up only AFTER rollback + terminal ledger event completed
    fs.rmSync(this.undoDir, { recursive: true, force: true });
    if (fs.existsSync(this.walPath)) {
      assertNoSymlinkPath(this.walPath, this.txDir);
      unlinkWithWinRetry(this.walPath);
    }
    return { finalizedCommitted: false };
  }

  recover(options = {}) {
    const hasExistingWalOrUndo = fs.existsSync(this.walPath) || fs.existsSync(this.undoDir);
    if (!this._isLocked() && !hasExistingWalOrUndo) {
      return;
    }

    const performRecovery = () => {
      if (fs.existsSync(this.walPath)) {
        const wal = this._readWalSafe();
        if (wal && wal.state === TX_STATES.CONFLICT_EXTERNAL_EDIT_PRESERVED) {
          const preservedWal = wal.id
            ? path.join(this.preservedDir, String(wal.id), 'wal.json')
            : null;
          if (!preservedWal || !fs.existsSync(preservedWal)) {
            let mapping = null;
            const mapPath = path.join(this.undoDir, 'mapping.json');
            if (fs.existsSync(mapPath)) {
              try {
                mapping = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
              } catch (_) {}
            }
            this._preserveConflictUndo(wal.id, wal, mapping);
          }
          if (fs.existsSync(this.undoDir)) {
            fs.rmSync(this.undoDir, { recursive: true, force: true });
          }
          if (fs.existsSync(this.walPath)) {
            assertNoSymlinkPath(this.walPath, this.txDir);
            unlinkWithWinRetry(this.walPath);
          }
          return;
        }
        if (!wal || (wal.state !== 'COMMITTED' && !(wal.id && this._hasCommittedInLedger(wal.id)))) {
          this._applyUndoLog({ mode: 'RECOVER', wal });
        } else {
          // Transaction committed before crash; clean up undo and wal without rollback
          if (fs.existsSync(this.undoDir))
            fs.rmSync(this.undoDir, { recursive: true, force: true });
          if (fs.existsSync(this.walPath)) {
            assertNoSymlinkPath(this.walPath, this.txDir);
            unlinkWithWinRetry(this.walPath);
          }
        }
      } else if (fs.existsSync(this.undoDir)) {
        this._applyUndoLog({ mode: 'RECOVER', wal: null });
      }
    };

    if (this.lockHandle && !this.lockHandle.released) {
      assertOwnershipLockHeld(this.lockHandle);
      performRecovery();
      return;
    }

    let recHandle = null;
    try {
      fs.mkdirSync(this.txDir, { recursive: true });
      recHandle = acquireOwnershipLock(this.lockPath, {
        ttlMs: this.lockTtlMs,
        waitTimeoutMs: options.waitTimeoutMs !== undefined ? options.waitTimeoutMs : 0,
        allowStaleRecovery: options.allowStaleRecovery !== false,
        runtime: 'node',
        operation: 'transaction-recovery',
        containmentRoot: this.txDir,
        conflictMessage: 'Active transaction lock found. Cannot safely recover while another process holds the lock',
      });
    } catch (err) {
      if (err && err.code && err.code.startsWith('ERR_SYMLINK')) throw err;
      throw new Error(
        `Active transaction lock found. Cannot safely recover while another process holds the lock. (${err.message})`,
      );
    }

    this.lockHandle = recHandle;
    try {
      performRecovery();
    } finally {
      this.lockHandle = null;
      releaseOwnershipLock(recHandle);
    }
  }

  begin() {
    if (this.state !== 'IDLE' && this.state !== 'ROLLED_BACK') {
      throw new Error('Transaction already active in memory.');
    }
    this.recover();

    if (!fs.existsSync(this.txDir)) fs.mkdirSync(this.txDir, { recursive: true });

    try {
      this.lockHandle = acquireOwnershipLock(this.lockPath, {
        ttlMs: this.lockTtlMs,
        waitTimeoutMs: this.lockWaitMs,
        allowStaleRecovery: true,
        runtime: 'node',
        operation: 'transaction-begin',
        containmentRoot: this.txDir,
        conflictMessage: 'Could not acquire concurrency lock for transaction: Active transaction lock found',
      });
    } catch (err) {
      if (err && err.code && err.code.startsWith('ERR_SYMLINK')) throw err;
      throw new Error(
        `Could not acquire concurrency lock for transaction: Active transaction lock found (${err.message})`,
      );
    }

    this.activeTxId = `TX-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    this.operations = [];
    this.state = 'PREPARING';
  }

  prepareWrite(targetPath, data, encoding = 'utf8') {
    if (this.state !== 'PREPARING')
      throw new Error('Can only prepare operations in PREPARING state.');
    const resolvedPath = assertWithinRoot(this.workspace, targetPath);
    this.operations.push({ action: 'WRITE', path: resolvedPath, data, encoding });
  }

  prepareDelete(targetPath) {
    if (this.state !== 'PREPARING')
      throw new Error('Can only prepare operations in PREPARING state.');
    const resolvedPath = assertWithinRoot(this.workspace, targetPath);
    this.operations.push({ action: 'DELETE', path: resolvedPath });
  }

  validate() {
    if (this.state !== 'PREPARING') throw new Error('Can only validate from PREPARING state.');
    this.state = 'VALIDATING';

    if (this.lockHandle) {
      assertOwnershipLockHeld(this.lockHandle);
    }
    if (fs.existsSync(this.undoDir)) fs.rmSync(this.undoDir, { recursive: true, force: true });
    fs.mkdirSync(this.undoDir, { recursive: true });

    const mapping = {};
    const preHashes = {};
    const intendedPostHashes = {};
    const stagedNames = {};

    for (let i = 0; i < this.operations.length; i++) {
      const op = this.operations[i];
      assertWithinRoot(this.workspace, op.path);
      intendedPostHashes[op.path] = sha256BufferOrAbsent(op.action, op.data, op.encoding);

      if (op.action === 'WRITE') {
        const stagedName = `staged_${i}_${path.basename(op.path)}`;
        const buf = Buffer.isBuffer(op.data)
          ? op.data
          : Buffer.from(op.data, op.encoding || 'utf8');
        writeFileAtomic(path.join(this.undoDir, stagedName), buf, {
          mode: 0o644,
          lockHandle: this.lockHandle || undefined,
        });
        stagedNames[op.path] = stagedName;
      }

      // Retain earliest pre-transaction backup & hash for each unique path
      if (op.path in mapping) {
        continue;
      }
      if (fs.existsSync(op.path)) {
        try {
          const lstat = fs.lstatSync(op.path);
          if (lstat.isSymbolicLink()) {
            const real = fs.realpathSync(op.path);
            assertWithinRoot(this.workspace, real);
          }
        } catch (e) {
          if (
            e.message.includes('Security Violation') ||
            e.message.includes('Path security violation')
          )
            throw e;
        }
        const backupName = `backup_${i}_${path.basename(op.path)}`;
        const backupPath = path.join(this.undoDir, backupName);
        if (this.lockHandle) {
          assertOwnershipLockHeld(this.lockHandle);
        }
        writeDurableRaw(backupPath, fs.readFileSync(op.path), null, this.lockHandle);
        mapping[op.path] = backupName;
        preHashes[op.path] = sha256FileOrAbsent(backupPath);
      } else {
        mapping[op.path] = '__DELETED__';
        preHashes[op.path] = ABSENT_SENTINEL;
      }
    }

    writeAndSyncJson(path.join(this.undoDir, 'mapping.json'), mapping, this.lockHandle);

    const wal = {
      id: this.activeTxId,
      state: 'VALIDATED',
      timestamp: new Date().toISOString(),
      operations: this.operations.map(op => ({ action: op.action, path: op.path })),
      preHashes,
      intendedPostHashes,
      actualPostHashes: {},
      stagedNames,
      phases: {},
      recoveryProgress: {},
    };
    writeAndSyncJson(this.walPath, wal, this.lockHandle);

    if (this.ledger) {
      this._emitTxLedgerEvent('WRITE_INTENT', this.activeTxId, {
        txId: this.activeTxId,
        targets: wal.operations,
        preHashes,
        intendedPostHashes,
      });
    }
  }

  /**
   * Records post-write SHA-256 for either the active declarative transaction (1 arg: targetPath)
   * or an imperative checkpoint WAL transaction (2 args: txId, targetFilePath).
   */
  recordPostState(txIdOrTargetPath, maybeTargetPath) {
    if (maybeTargetPath !== undefined) {
      return this._withWalLock('record-post', handle => {
        const journalPath = this._getWalJournalPath(txIdOrTargetPath);
        if (!fs.existsSync(journalPath)) {
          throw new Error(`Transaction ${txIdOrTargetPath} does not exist.`);
        }
        const resolvedPath = this._validateContainedTarget(maybeTargetPath, true);
        const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
        const cp = [...journal.checkpoints].reverse().find(c => c.filePath === resolvedPath);
        if (!cp) {
          throw new Error(`No checkpoint found for "${resolvedPath}" in transaction ${txIdOrTargetPath}.`);
        }
        cp.postRecorded = true;
        cp.expectedPostHash = fs.existsSync(resolvedPath)
          ? sha256Digest(fs.readFileSync(resolvedPath))
          : null;
        journal.updatedAt = new Date().toISOString();
        writeDurableRaw(journalPath, JSON.stringify(journal, null, 2), 'utf8', handle);
        return { filePath: resolvedPath, expectedPostHash: cp.expectedPostHash };
      });
    }

    const resolvedPath = assertWithinRoot(this.workspace, txIdOrTargetPath);
    const wal = this._readWalSafe();
    if (!wal) {
      throw new Error('Cannot record post state without active WAL.');
    }
    if (!wal.actualPostHashes) wal.actualPostHashes = {};
    if (!wal.phases) wal.phases = {};
    wal.actualPostHashes[resolvedPath] = sha256FileOrAbsent(resolvedPath);
    wal.phases[resolvedPath] = 'POST_APPLIED';
    writeAndSyncJson(this.walPath, wal, this.lockHandle);
    return { path: resolvedPath, actualPostHash: wal.actualPostHashes[resolvedPath] };
  }

  /**
   * Begins an imperative checkpointed WAL transaction (.agent/evolution/wal/).
   */
  beginTransaction(candidateId, metadata = {}) {
    return this._withWalLock('begin', handle => {
      const txId = `tx_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const createdAt = new Date().toISOString();
      const record = {
        txId,
        candidateId,
        state: TX_STATES.BEGIN,
        createdAt,
        updatedAt: createdAt,
        metadata,
        checkpoints: [],
        error: null,
      };
      writeDurableRaw(this._getWalJournalPath(txId), JSON.stringify(record, null, 2), 'utf8', handle);
      this._emitTxLedgerEvent(
        'WRITE_INTENT',
        txId,
        { txId, candidateId, metadata, createdAt },
        { idempotencyPrefix: 'wal' },
      );
      return { txId, state: TX_STATES.BEGIN, createdAt };
    });
  }

  /**
   * Checkpoints a file before modification in an imperative WAL transaction.
   */
  checkpointFile(txId, targetFilePath, options = {}) {
    return this._withWalLock('checkpoint', handle => {
      const journalPath = this._getWalJournalPath(txId);
      if (!fs.existsSync(journalPath)) {
        throw new Error(`Transaction ${txId} does not exist.`);
      }
      const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
      if (
        journal.state === TX_STATES.COMMIT ||
        journal.state === TX_STATES.ABORT ||
        journal.state === TX_STATES.CONFLICT_EXTERNAL_EDIT_PRESERVED
      ) {
        throw new Error(`Cannot checkpoint in sealed transaction ${txId} (state: ${journal.state}).`);
      }

      const resolvedPath = this._validateContainedTarget(targetFilePath, true);
      const exists = fs.existsSync(resolvedPath);
      const snapshotContent = exists ? fs.readFileSync(resolvedPath) : null;
      const originalHash = snapshotContent !== null ? sha256Digest(snapshotContent) : null;

      const snapshotId = `snap_${crypto.randomBytes(6).toString('hex')}`;
      const snapshotFile = path.join(this.snapshotsDir, `${snapshotId}.bak`);
      if (snapshotContent !== null) {
        writeDurableRaw(snapshotFile, snapshotContent, 'utf8', handle, this.snapshotsDir);
      }

      journal.checkpoints.push({
        snapshotId,
        filePath: resolvedPath,
        existedBefore: exists,
        originalHash,
        intendedPostHash: options.intendedPostHash || null,
        expectedPostHash: null,
        postRecorded: false,
        snapshotFile: exists ? snapshotFile : null,
        timestamp: new Date().toISOString(),
      });
      journal.updatedAt = new Date().toISOString();
      writeDurableRaw(journalPath, JSON.stringify(journal, null, 2), 'utf8', handle, this.walDir);
      return { snapshotId, filePath: resolvedPath, originalHash };
    });
  }

  /**
   * Transitions an imperative WAL transaction from BEGIN to PREPARE.
   */
  prepareTransaction(txId, verificationSummary = {}) {
    return this._withWalLock('prepare', handle => {
      const journalPath = this._getWalJournalPath(txId);
      if (!fs.existsSync(journalPath)) {
        throw new Error(`Transaction ${txId} does not exist.`);
      }
      const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
      if (journal.state !== TX_STATES.BEGIN) {
        throw new Error(`Cannot PREPARE transaction ${txId} from state "${journal.state}".`);
      }
      journal.state = TX_STATES.PREPARE;
      journal.verificationSummary = verificationSummary;
      journal.updatedAt = new Date().toISOString();
      writeDurableRaw(journalPath, JSON.stringify(journal, null, 2), 'utf8', handle);
      return { txId, state: TX_STATES.PREPARE };
    });
  }

  /**
   * Commits an imperative WAL transaction after PREPARE + optional ledger sealing.
   */
  commitTransaction(txId) {
    return this._withWalLock('commit', handle => {
      const journalPath = this._getWalJournalPath(txId);
      if (!fs.existsSync(journalPath)) {
        throw new Error(`Transaction ${txId} does not exist.`);
      }
      const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
      if (journal.state !== TX_STATES.PREPARE) {
        throw new Error(
          `Cannot COMMIT transaction ${txId}: transaction must be PREPARED before commit (current state "${journal.state}").`,
        );
      }
      const committedAt = new Date().toISOString();
      this._emitTxLedgerEvent(
        'WRITE_COMMIT',
        txId,
        {
          txId,
          candidateId: journal.candidateId,
          committedAt,
          checkpointsCount: journal.checkpoints?.length || 0,
        },
        { idempotencyPrefix: 'wal' },
      );
      journal.state = TX_STATES.COMMIT;
      journal.committedAt = committedAt;
      journal.updatedAt = committedAt;
      writeDurableRaw(journalPath, JSON.stringify(journal, null, 2), 'utf8', handle);
      return { txId, state: TX_STATES.COMMIT, committedAt: journal.committedAt };
    });
  }

  /**
   * Rolls back checkpointed files in reverse order for an imperative WAL transaction.
   */
  rollbackTransaction(txId, reason = 'Transaction aborted') {
    return this._withWalLock('rollback', handle =>
      this._rollbackImperativeUnlocked(txId, reason, handle),
    );
  }

  _rollbackImperativeUnlocked(txId, reason = 'Transaction aborted', handle = null) {
    const journalPath = this._getWalJournalPath(txId);
    if (!fs.existsSync(journalPath)) {
      throw new Error(`Transaction ${txId} does not exist.`);
    }
    const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
    if (journal.state === TX_STATES.COMMIT || this._hasCommittedInLedger(txId)) {
      if (journal.state !== TX_STATES.COMMIT) {
        journal.state = TX_STATES.COMMIT;
        journal.committedAt = journal.committedAt || new Date().toISOString();
        journal.updatedAt = new Date().toISOString();
        writeDurableRaw(journalPath, JSON.stringify(journal, null, 2), 'utf8', handle);
      }
      return { txId, state: TX_STATES.COMMIT, restoredFiles: [] };
    }
    if (journal.state === TX_STATES.ABORT) {
      return { txId, state: TX_STATES.ABORT, restoredFiles: [], alreadyAborted: true };
    }
    if (journal.state === TX_STATES.CONFLICT_EXTERNAL_EDIT_PRESERVED) {
      throw new Error(
        journal.error ||
          `ERR_UNKNOWN_FS_STATE: WAL rollback conflict preserved at "${journal.conflictPath || 'unknown'}".`,
      );
    }

    // Pre-flight check ALL remaining checkpoints before restoring or unlinking any target file
    let journalDirty = false;
    for (let i = journal.checkpoints.length - 1; i >= 0; i--) {
      const cp = journal.checkpoints[i];
      if (cp.rollbackStatus === 'RESTORED') {
        continue;
      }
      this._validateContainedTarget(cp.filePath, true);
      const currentHash = fs.existsSync(cp.filePath)
        ? sha256Digest(fs.readFileSync(cp.filePath))
        : null;
      const expectedOriginalHash = cp.existedBefore ? cp.originalHash : null;
      if (cp.rollbackStatus === 'RESTORING' && currentHash === expectedOriginalHash) {
        cp.rollbackStatus = 'RESTORED';
        journalDirty = true;
        continue;
      }
      const unrecordedPrepareConflict =
        !cp.postRecorded &&
        journal.state === TX_STATES.PREPARE &&
        currentHash !== expectedOriginalHash;
      const unrecordedIntendedConflict =
        !cp.postRecorded &&
        cp.intendedPostHash != null &&
        currentHash !== expectedOriginalHash &&
        currentHash !== cp.intendedPostHash;
      if (
        (cp.postRecorded && currentHash !== cp.expectedPostHash) ||
        unrecordedPrepareConflict ||
        unrecordedIntendedConflict
      ) {
        const expectedDesc = cp.postRecorded
          ? cp.expectedPostHash
          : cp.intendedPostHash != null
            ? cp.intendedPostHash
            : expectedOriginalHash;
        journal.state = TX_STATES.CONFLICT_EXTERNAL_EDIT_PRESERVED;
        journal.conflictPath = cp.filePath;
        journal.error = `ERR_UNKNOWN_FS_STATE: WAL rollback conflict at "${cp.filePath}" (expected ${expectedDesc}, found ${currentHash}). Preserving external edits without overwrite.`;
        journal.updatedAt = new Date().toISOString();
        writeDurableRaw(journalPath, JSON.stringify(journal, null, 2), 'utf8', handle, this.walDir);
        throw new Error(journal.error);
      }
      if (cp.existedBefore && cp.snapshotFile && fs.existsSync(cp.snapshotFile) && cp.originalHash) {
        const snapSha = sha256Digest(fs.readFileSync(cp.snapshotFile));
        if (snapSha !== cp.originalHash) {
          throw new Error(
            `WAL rollback integrity error: Snapshot "${cp.snapshotFile}" SHA-256 mismatch.`,
          );
        }
      }
    }
    if (journalDirty) {
      journal.updatedAt = new Date().toISOString();
      writeDurableRaw(journalPath, JSON.stringify(journal, null, 2), 'utf8', handle);
    }

    const restoredFiles = [];
    for (let i = journal.checkpoints.length - 1; i >= 0; i--) {
      const cp = journal.checkpoints[i];
      if (cp.rollbackStatus === 'RESTORED') {
        continue;
      }
      this._validateContainedTarget(cp.filePath, true);
      cp.rollbackStatus = 'RESTORING';
      journal.updatedAt = new Date().toISOString();
      writeDurableRaw(journalPath, JSON.stringify(journal, null, 2), 'utf8', handle);
      const didRestore = restoreSnapshotTarget({
        filePath: cp.filePath,
        existedBefore: cp.existedBefore,
        snapshotPath: cp.snapshotFile,
        expectedHash: cp.originalHash,
        lockHandle: handle,
        workspaceRoot: this.workspace,
        corruptErrorMsg: `WAL rollback integrity error: Snapshot "${cp.snapshotFile}" SHA-256 mismatch.`,
        symlinkErrorMsg: `Security Violation: Refusing to unlink symlink during WAL rollback: ${cp.filePath}`,
      });
      cp.rollbackStatus = 'RESTORED';
      journal.updatedAt = new Date().toISOString();
      writeDurableRaw(journalPath, JSON.stringify(journal, null, 2), 'utf8', handle);
      if (didRestore) restoredFiles.push(cp.filePath);
    }

    this._emitTxLedgerEvent(
      'WRITE_ABORTED',
      txId,
      {
        txId,
        candidateId: journal.candidateId,
        targets: (journal.checkpoints || []).map(cp => cp.filePath),
      },
      { idempotencyPrefix: 'wal' },
    );
    journal.state = TX_STATES.ABORT;
    journal.error = reason;
    journal.abortedAt = new Date().toISOString();
    journal.updatedAt = journal.abortedAt;
    writeDurableRaw(journalPath, JSON.stringify(journal, null, 2), 'utf8', handle);
    return { txId, state: TX_STATES.ABORT, restoredFiles };
  }

  /**
   * Scans .agent/evolution/wal/*.wal.json for dangling uncommitted transactions and recovers them.
   */
  recoverPendingTransactions() {
    if (!fs.existsSync(this.walDir)) return [];
    return this._withWalLock('recover', handle => {
      const files = fs.readdirSync(this.walDir).filter(f => f.endsWith('.wal.json'));
      const recovered = [];
      for (const f of files) {
        const p = path.join(this.walDir, f);
        try {
          const journal = JSON.parse(fs.readFileSync(p, 'utf8'));
          if (journal.state === TX_STATES.BEGIN || journal.state === TX_STATES.PREPARE) {
            if (this._hasCommittedInLedger(journal.txId)) {
              journal.state = TX_STATES.COMMIT;
              journal.committedAt = journal.committedAt || new Date().toISOString();
              journal.updatedAt = new Date().toISOString();
              writeDurableRaw(p, JSON.stringify(journal, null, 2), 'utf8', handle);
              recovered.push({ txId: journal.txId, state: TX_STATES.COMMIT, recovered: true });
            } else {
              const res = this._rollbackImperativeUnlocked(
                journal.txId,
                'Recovered dangling transaction on startup',
                handle,
              );
              recovered.push({ txId: journal.txId, state: res.state, recovered: true });
            }
          }
        } catch (err) {
          recovered.push({
            txId: f.replace(/\.wal\.json$/, ''),
            state: 'RECOVERY_ERROR',
            recovered: false,
            error: err && err.message ? err.message : String(err),
          });
        }
      }
      return recovered;
    });
  }

  /**
   * Retrieves an imperative WAL transaction record by ID.
   */
  getTransaction(txId) {
    const p = this._getWalJournalPath(txId);
    if (!fs.existsSync(p)) return null;
    try {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch {
      return null;
    }
  }

  /**
   * Lists all imperative WAL transaction journals, sorted newest first.
   */
  listTransactions() {
    if (!fs.existsSync(this.walDir)) return [];
    try {
      return fs
        .readdirSync(this.walDir)
        .filter(f => f.endsWith('.wal.json'))
        .map(f => {
          try {
            return JSON.parse(fs.readFileSync(path.join(this.walDir, f), 'utf8'));
          } catch {
            return null;
          }
        })
        .filter(Boolean)
        .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    } catch {
      return [];
    }
  }

  commit() {
    if (this.state !== 'VALIDATING') throw new Error('Must validate before committing.');
    this.state = 'COMMITTING';

    try {
      if (this.lockHandle) {
        assertOwnershipLockHeld(this.lockHandle);
      }
      const wal = this._readWalSafe() || {
        id: this.activeTxId,
        state: 'COMMITTING',
        operations: this.operations.map(op => ({ action: op.action, path: op.path })),
        preHashes: {},
        intendedPostHashes: {},
        actualPostHashes: {},
        phases: {},
        recoveryProgress: {},
      };
      wal.state = 'COMMITTING';
      if (!wal.phases) wal.phases = {};
      if (!wal.actualPostHashes) wal.actualPostHashes = {};
      writeAndSyncJson(this.walPath, wal, this.lockHandle);

      const touchedBeforeCommit = new Map();
      for (let i = 0; i < this.operations.length; i++) {
        const op = this.operations[i];
        assertWithinRoot(this.workspace, op.path);
        assertNoSymlinkAncestors(this.workspace, op.path);

        // Pre-write / intra-tx hash check: validate against preHashes first, then expected current hash for repeat op
        const expectedBefore = touchedBeforeCommit.get(op.path) ?? (wal.preHashes && op.path in wal.preHashes ? wal.preHashes[op.path] : undefined);
        if (expectedBefore !== undefined) {
          const liveBefore = sha256FileOrAbsent(op.path);
          if (liveBefore !== expectedBefore) {
            wal.phases[op.path] = 'PRE_MISMATCH';
            writeAndSyncJson(this.walPath, wal, this.lockHandle);
            throw new Error(
              `ERR_PRE_HASH_MISMATCH: "${op.path}" changed externally after validate() before commit().`,
            );
          }
        }

        wal.phases[op.path] = 'PRE_APPLY';
        writeAndSyncJson(this.walPath, wal, this.lockHandle);
        if (this._onPhaseForTest) {
          this._onPhaseForTest('BEFORE_TARGET_WRITE', { txId: this.activeTxId, index: i, path: op.path, wal });
        }

        if (this.lockHandle) {
          assertOwnershipLockHeld(this.lockHandle);
        }

        if (op.action === 'WRITE') {
          const dir = path.dirname(op.path);
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          assertWithinRoot(this.workspace, dir);
          assertNoSymlinkAncestors(this.workspace, dir);

          // Fail-closed against writing through symlinks (TOCTOU protection)
          const existedTarget = fs.existsSync(op.path);
          if (existedTarget) {
            const lstat = fs.lstatSync(op.path);
            if (lstat.isSymbolicLink()) {
              throw new Error(
                `Security Violation: Symlink write target forbidden: "${op.path}". Direct writes through symlinks are prohibited.`,
              );
            }
          }

          // Handle-bound file open with O_NOFOLLOW
          const openFlags =
            fs.constants.O_WRONLY |
            fs.constants.O_CREAT |
            fs.constants.O_TRUNC |
            (fs.constants.O_NOFOLLOW || 0);

          let fd = null;
          try {
            fd = fs.openSync(op.path, openFlags, 0o666);
            const fstat = fs.fstatSync(fd);
            if (!fstat.isFile()) {
              throw new Error(`Security Violation: Target "${op.path}" is not a regular file.`);
            }

            // Post-open verification: Verify canonical target did not escape workspace root (junction/symlink defense)
            const canonicalTarget =
              typeof fs.realpathSync.native === 'function'
                ? fs.realpathSync.native(op.path)
                : fs.realpathSync(op.path);
            assertWithinRoot(this.workspace, canonicalTarget);

            const buf = Buffer.isBuffer(op.data)
              ? op.data
              : Buffer.from(op.data, op.encoding || 'utf8');
            let offset = 0;
            while (offset < buf.length) {
              offset += fs.writeSync(fd, buf, offset, buf.length - offset, offset);
            }
            fs.fsyncSync(fd); // Flush to physical storage for transaction durability
          } finally {
            if (fd !== null) {
              fs.closeSync(fd);
            }
          }
          if (!existedTarget && typeof syncDirBestEffort === 'function') {
            syncDirBestEffort(dir);
          }
        } else if (op.action === 'DELETE') {
          assertWithinRoot(this.workspace, op.path);
          assertNoSymlinkAncestors(this.workspace, op.path, true);
          const lstat = fs.lstatSync(op.path, { throwIfNoEntry: false });
          if (lstat) {
            if (lstat.isSymbolicLink()) {
              throw new Error(
                `Security Violation: Symlink delete target forbidden: "${op.path}". Direct deletes of symlinks are prohibited.`,
              );
            }
            assertNoSymlinkPath(op.path, this.workspace);
            unlinkWithWinRetry(op.path);
          }
        }

        const postHash = sha256FileOrAbsent(op.path);
        touchedBeforeCommit.set(op.path, postHash);
        wal.actualPostHashes[op.path] = postHash;
        wal.phases[op.path] = 'POST_APPLIED';
        writeAndSyncJson(this.walPath, wal, this.lockHandle);

        if (this._onPhaseForTest) {
          this._onPhaseForTest('AFTER_TARGET_WRITE', { txId: this.activeTxId, index: i, path: op.path, wal });
        }
      }

      wal.state = 'FS_APPLIED';
      writeAndSyncJson(this.walPath, wal, this.lockHandle);
      if (this._onPhaseForTest) {
        this._onPhaseForTest('AFTER_FS_APPLIED_BEFORE_LEDGER_COMMIT', { txId: this.activeTxId, wal });
      }

      if (this.ledger) {
        this._emitTxLedgerEvent('WRITE_COMMIT', this.activeTxId, {
          txId: this.activeTxId,
          targets: wal.operations,
          actualPostHashes: wal.actualPostHashes,
        });
      }
      if (this._onPhaseForTest) {
        this._onPhaseForTest('AFTER_LEDGER_COMMIT_BEFORE_CLEANUP', { txId: this.activeTxId, wal });
      }

      wal.state = 'COMMITTED';
      writeAndSyncJson(this.walPath, wal, this.lockHandle);

      // Clean up undo & wal ONLY AFTER terminal commit finality is persisted
      fs.rmSync(this.undoDir, { recursive: true, force: true });
      if (fs.existsSync(this.walPath)) {
        assertNoSymlinkPath(this.walPath, this.txDir);
        unlinkWithWinRetry(this.walPath);
      }

      this.state = 'IDLE';
      this.activeTxId = null;
      this.operations = [];
      this._releaseLock();
    } catch (err) {
      let rollbackErr = null;
      let rollbackOutcome = null;
      try {
        rollbackOutcome = this.rollback();
      } catch (rErr) {
        rollbackErr = rErr;
      }
      if (rollbackOutcome && rollbackOutcome.finalizedCommitted) {
        return;
      }
      if (rollbackErr) {
        throw new Error(
          `Transaction failed during commit (${err.message}) and rollback preserved external conflict: ${rollbackErr.message}`,
        );
      }
      throw new Error(`Transaction failed during commit and was rolled back: ${err.message}`);
    }
  }

  rollback() {
    if (this.state === 'IDLE' || this.state === 'ROLLED_BACK') return { finalizedCommitted: false };
    this.state = 'ROLLING_BACK';

    let rollbackError = null;
    let outcome = { finalizedCommitted: false };
    try {
      outcome = this._applyUndoLog({ mode: 'ROLLBACK' });
    } catch (e) {
      rollbackError = e;
      console.error(`CRITICAL: Rollback failed for TX ${this.activeTxId}`, e);
    }

    const preservedConflict = Boolean(rollbackError && rollbackError.isConflictPreserved);
    this.state = rollbackError
      ? preservedConflict
        ? TX_STATES.CONFLICT_EXTERNAL_EDIT_PRESERVED
        : 'ROLLBACK_FAILED'
      : outcome.finalizedCommitted
        ? 'IDLE'
        : 'ROLLED_BACK';
    if (!rollbackError || preservedConflict) {
      this.activeTxId = null;
      this.operations = [];
      this._releaseLock();
    }
    if (rollbackError) {
      throw rollbackError;
    }
    return outcome;
  }

  _releaseLock() {
    try {
      if (this.lockHandle) {
        releaseOwnershipLock(this.lockHandle);
        this.lockHandle = null;
      }
    } catch (_) {}
  }
}

TransactionManager.TX_STATES = TX_STATES;
TransactionManager.TransactionManager = TransactionManager;
module.exports = TransactionManager;
