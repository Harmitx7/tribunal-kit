'use strict';

/**
 * ownership_lock.js — Cross-Runtime Ownership-Safe File Locking & Atomic Persistence Primitive
 * ============================================================================================
 * Implements Stage 4 Workstream S4-A & Decision Amendment C/22 #4:
 *   1. Exclusive O_CREAT | O_EXCL ('wx') lock acquisition with structured owner payload:
 *      { version, runtime, pid, host, procStartTime, nonce, generation, acquiredAtMs, heartbeatMs, ttlMs, operation }
 *   2. Never breaks locks on TTL/mtime alone: verifies PID liveness AND OS process start time
 *      (detecting PID recycling vs genuinely live paused holders).
 *   3. Serializes stale recovery under <lockPath>.recovery.lock, re-verifying the dead holder's
 *      exact nonce/generation before unlinking and incrementing generation on takeover.
 *   4. Compare-before-release & pre-write ownership verification using owner nonce (never blind unlinkSync).
 *   5. Unique per-attempt temp files (<target>.tmp.<pid>.<nonce>) with fsyncSync before atomic rename.
 *   6. Ancestor & target symlink rejection (fail-closed containment).
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { performance } = require('perf_hooks');
const { execFileSync } = require('child_process');
const { assertContainedPath } = require('./path_containment');

class OwnershipLockError extends Error {
  constructor(message, code = 'ERR_OWNERSHIP_LOCK') {
    super(message);
    this.name = 'OwnershipLockError';
    this.code = code;
  }
}

const LOCK_SCHEMA_VERSION = 1;
const DEFAULT_TTL_MS = 10000;
const DEFAULT_WAIT_TIMEOUT_MS = 15000;
const CACHED_HOSTNAME = os.hostname();
const IN_FLIGHT_INIT_GRACE_MS = 1500;
const WINDOWS_START_TIME_TOLERANCE_MS = 3000;

let _cachedSelfStartTime = null;
let _hardLinkSupported = null;

function sleepSyncMs(ms) {
  const waitMs = Math.max(1, Math.min(2000, Math.floor(ms)));
  try {
    const buf = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(buf, 0, 0, waitMs);
  } catch (_) {
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      // synchronous fallback only if Atomics.wait is disabled in environment
    }
  }
}

function isTransientWinFsErr(err) {
  return (
    process.platform === 'win32' &&
    Boolean(err) &&
    (err.code === 'EPERM' || err.code === 'EACCES' || err.code === 'EBUSY')
  );
}

function isSameLockPath(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function _matchesExpectedLockState(cur, expectedOrVerify) {
  if (cur.status === 'ABSENT') {
    return 'ABSENT';
  }
  if (cur.status === 'TRANSIENT_CONTENTION') {
    return 'TRANSIENT';
  }
  const expectedOwner = expectedOrVerify.expectedOwner || null;
  if (expectedOwner) {
    if (cur.status !== 'VALID') {
      return 'MISMATCH';
    }
    if (
      cur.record.nonce !== expectedOwner.nonce ||
      (expectedOwner.pid !== undefined && cur.record.pid !== expectedOwner.pid) ||
      (expectedOwner.generation !== undefined && cur.record.generation !== expectedOwner.generation) ||
      (expectedOwner.procStartTime &&
        cur.record.procStartTime &&
        cur.record.procStartTime !== expectedOwner.procStartTime)
    ) {
      return 'MISMATCH';
    }
    if (process.platform !== 'win32' && expectedOrVerify.expectedInoDev) {
      if (
        cur.dev !== expectedOrVerify.expectedInoDev.dev ||
        cur.ino !== expectedOrVerify.expectedInoDev.ino
      ) {
        return 'MISMATCH';
      }
    }
    return 'MATCH';
  }
  if (expectedOrVerify.expectedEmptyMtimeMs !== undefined) {
    if (
      cur.status === 'EMPTY_OR_CORRUPT' &&
      Math.floor(cur.mtimeMs || 0) === Math.floor(expectedOrVerify.expectedEmptyMtimeMs || 0)
    ) {
      return 'MATCH';
    }
    return 'MISMATCH';
  }
  return 'MATCH';
}

function unlinkWithWinRetry(targetPath, verifyOrExpected = null) {
  for (let i = 0; i < 8; i++) {
    if (typeof verifyOrExpected === 'function') {
      const check = verifyOrExpected(i);
      if (check === 'RETRY') {
        if (i === 7) {
          return false;
        }
        sleepSyncMs(6 + i * 5);
        continue;
      }
      if (!check) {
        return false;
      }
    } else if (verifyOrExpected && typeof verifyOrExpected === 'object') {
      const cur = readLockRecord(targetPath);
      const match = _matchesExpectedLockState(cur, verifyOrExpected);
      if (match === 'ABSENT' || match === 'MISMATCH') {
        return false;
      }
      if (match === 'TRANSIENT') {
        if (i === 7) {
          throw new OwnershipLockError(
            `Transient Windows contention prevented owner verification before unlink at ${targetPath}`,
            'ERR_LOCK_CONTENDED',
          );
        }
        sleepSyncMs(6 + i * 5);
        continue;
      }
    }
    try {
      fs.unlinkSync(targetPath);
      return true;
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return false;
      }
      if (!isTransientWinFsErr(err) || i === 7) {
        throw err;
      }
      sleepSyncMs(6 + i * 5);
    }
  }
  return false;
}

function readLinuxProcStartTicks(pid) {
  const statPath = pid === process.pid ? '/proc/self/stat' : `/proc/${pid}/stat`;
  try {
    const raw = fs.readFileSync(statPath, 'utf8');
    const closeParen = raw.lastIndexOf(')');
    if (closeParen === -1) return null;
    const tail = raw.slice(closeParen + 1).trim();
    const fields = tail.split(/\s+/);
    // Field 3 (state) is index 0 after ')'; field 22 (starttime) is index 19.
    const startTicks = fields[19];
    return startTicks && /^\d+$/.test(startTicks) ? startTicks : null;
  } catch (_) {
    return null;
  }
}

function readDarwinProcStart(pid) {
  try {
    const out = execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    }).trim();
    return out || null;
  } catch (_) {
    return null;
  }
}

const WIN_PROC_TIMES_PY = [
  'import sys, ctypes, ctypes.wintypes as w',
  'k = ctypes.WinDLL("kernel32")',
  'h = k.OpenProcess(0x1000, False, int(sys.argv[1]))',
  'ft = w.FILETIME()',
  'et = w.FILETIME()',
  'kt = w.FILETIME()',
  'ut = w.FILETIME()',
  'ok = bool(h) and bool(k.GetProcessTimes(h, ctypes.byref(ft), ctypes.byref(et), ctypes.byref(kt), ctypes.byref(ut)))',
  'if h: k.CloseHandle(h)',
  'v = (ft.dwHighDateTime << 32) | ft.dwLowDateTime',
  'print((v - 116444736000000000) // 10000 if ok and v else "")',
].join('\n');

function readWindowsProcStartMs(pid) {
  const pidNum = Number(pid);
  if (!Number.isInteger(pidNum) || pidNum <= 0) {
    return null;
  }
  if (pidNum === process.pid) {
    return getSelfProcStartTime();
  }
  try {
    const pyOut = execFileSync('python', ['-S', '-c', WIN_PROC_TIMES_PY, String(pidNum)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: 4000,
    }).trim();
    if (pyOut && /^\d+$/.test(pyOut) && Number(pyOut) > 0) {
      return pyOut;
    }
  } catch (_) {}

  try {
    const cmd = `(Get-Process -Id ${pidNum} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`;
    const out = execFileSync('powershell', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', cmd], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: 10000,
    }).trim();
    if (!out) return null;
    const ms = Date.parse(out);
    return Number.isFinite(ms) ? String(ms) : null;
  } catch (_) {
    return null;
  }
}

function getSelfProcStartTime() {
  const procCacheSym = Symbol.for('tribunal.ownershipLock.selfProcStart');
  const shared = process[procCacheSym];
  if (shared && shared.pid === process.pid && shared.val) {
    _cachedSelfStartTime = shared.val;
    return _cachedSelfStartTime;
  }
  if (_cachedSelfStartTime !== null) {
    return _cachedSelfStartTime;
  }
  const plat = process.platform;
  if (plat === 'linux') {
    _cachedSelfStartTime = readLinuxProcStartTicks(process.pid);
  } else if (plat === 'darwin') {
    _cachedSelfStartTime = readDarwinProcStart(process.pid);
  } else if (plat === 'win32') {
    // performance.timeOrigin captures V8/process epoch creation without spawning PowerShell
    // or drifting across OS sleep, matching Win32 CreationTime well within tolerance (~120ms vs 3000ms).
    const originMs = Number.isFinite(performance && performance.timeOrigin)
      ? Math.round(performance.timeOrigin)
      : Math.round(Date.now() - process.uptime() * 1000);
    _cachedSelfStartTime = String(originMs);
  }
  if (!_cachedSelfStartTime) {
    _cachedSelfStartTime = String(Math.round(Date.now() - process.uptime() * 1000));
  }
  try {
    process[procCacheSym] = { pid: process.pid, val: _cachedSelfStartTime };
  } catch (_) {}
  return _cachedSelfStartTime;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return 'DEAD';
  }
  try {
    process.kill(pid, 0);
    return 'ALIVE';
  } catch (err) {
    if (err && err.code === 'ESRCH') {
      return 'DEAD';
    }
    if (err && err.code === 'EPERM') {
      return 'EPERM';
    }
    return 'UNKNOWN';
  }
}

function inspectProcessStartTime(pid) {
  const plat = process.platform;
  if (plat === 'linux') {
    return readLinuxProcStartTicks(pid);
  }
  if (plat === 'darwin') {
    return readDarwinProcStart(pid);
  }
  if (plat === 'win32') {
    if (pid === process.pid) {
      return getSelfProcStartTime();
    }
    return readWindowsProcStartMs(pid);
  }
  return null;
}

const ISO_8601_UTC_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})$/i;

function normalizeWindowsStartMs(value) {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  if (!s) return null;
  if (/^-?\d+$/.test(s)) {
    const num = Number(s);
    return Number.isSafeInteger(num) ? num : null;
  }
  if (ISO_8601_UTC_RE.test(s)) {
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? Math.round(ms) : null;
  }
  return null;
}

function isSameProcessIdentity(recordedStartTime, liveStartTime, options = {}) {
  if (!recordedStartTime || !liveStartTime) {
    return false;
  }
  const recStr = String(recordedStartTime).trim();
  const liveStr = String(liveStartTime).trim();
  if (recStr === liveStr) {
    return true;
  }
  const platform = options.platform || process.platform;
  if (platform === 'win32') {
    const recNum = normalizeWindowsStartMs(recStr);
    const liveNum = normalizeWindowsStartMs(liveStr);
    if (recNum !== null && liveNum !== null) {
      return Math.abs(liveNum - recNum) <= WINDOWS_START_TIME_TOLERANCE_MS;
    }
  }
  return false;
}

const WIN_RESERVED_DEVICE_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

function _hasSafeLexicalContainment(targetPath, containmentRoot, resolvedTarget, resolvedRoot) {
  if (typeof targetPath !== 'string' || !targetPath.trim() || targetPath.includes('\0')) {
    return false;
  }
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(targetPath)) {
    return false;
  }
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (!rel || rel === '.' || rel === '..' || path.isAbsolute(rel) || rel.startsWith(`..${path.sep}`) || rel.startsWith('../')) {
    return false;
  }
  const rootWithSep = resolvedRoot.endsWith(path.sep) ? resolvedRoot : `${resolvedRoot}${path.sep}`;
  const targetNorm = process.platform === 'win32' ? resolvedTarget.toLowerCase() : resolvedTarget;
  const rootNorm = process.platform === 'win32' ? rootWithSep.toLowerCase() : rootWithSep;
  if (!targetNorm.startsWith(rootNorm)) {
    return false;
  }
  const segments = rel.split(path.sep).filter(Boolean);
  for (const seg of segments) {
    if (seg === '..' || WIN_RESERVED_DEVICE_RE.test(seg)) {
      return false;
    }
  }
  return segments;
}

function _assertNoSymlinkPathWithInfo(targetPath, containmentRoot = null) {
  const resolvedTarget = path.resolve(targetPath);
  const parentDir = path.dirname(resolvedTarget);
  let parentExisted = null;

  if (containmentRoot) {
    const resolvedRoot = path.resolve(containmentRoot);
    let segments = _hasSafeLexicalContainment(targetPath, containmentRoot, resolvedTarget, resolvedRoot);
    if (!segments) {
      // Fallback handles invalid syntax/traversal/reserved names and alias roots (e.g. /tmp vs /private/tmp)
      assertContainedPath(resolvedTarget, resolvedRoot, {
        operation: 'lexical',
        allowRoot: false,
      });
      const rel = path.relative(resolvedRoot, resolvedTarget);
      segments = rel.split(path.sep).filter(Boolean);
    }

    try {
      const rootLst = fs.lstatSync(resolvedRoot);
      if (rootLst.isSymbolicLink()) {
        throw new OwnershipLockError('Symlink detected at containment root', 'ERR_SYMLINK_ANCESTOR');
      }
      if (isSameLockPath(parentDir, resolvedRoot)) {
        parentExisted = true;
      }
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
      if (isSameLockPath(parentDir, resolvedRoot)) {
        parentExisted = false;
      }
    }

    let cursor = resolvedRoot;
    for (const seg of segments) {
      cursor = path.join(cursor, seg);
      try {
        const lst = fs.lstatSync(cursor);
        if (lst.isSymbolicLink()) {
          throw new OwnershipLockError(
            `Symlink prohibited along lock/storage path segment "${seg}"`,
            'ERR_SYMLINK_LOCK',
          );
        }
        if (isSameLockPath(cursor, parentDir)) {
          parentExisted = true;
        }
      } catch (err) {
        if (
          !err ||
          (err.code !== 'ENOENT' &&
            err.code !== 'EPERM' &&
            err.code !== 'EACCES' &&
            err.code !== 'EBUSY')
        ) {
          throw err;
        }
        if (isSameLockPath(cursor, parentDir) && err.code === 'ENOENT') {
          parentExisted = false;
        }
      }
    }
    if (parentExisted === null) {
      parentExisted = fs.existsSync(parentDir);
    }
    return { resolvedTarget, parentExisted };
  }

  // Even without a containmentRoot, walk the full ancestor chain from filesystem root down to target.
  const parsedRoot = path.parse(resolvedTarget).root;
  const relFromRoot = resolvedTarget.slice(parsedRoot.length);
  const ancestorSegments = relFromRoot.split(path.sep).filter(Boolean);
  let cursor = parsedRoot;
  if (isSameLockPath(cursor, parentDir)) {
    parentExisted = fs.existsSync(parentDir);
  }
  for (const seg of ancestorSegments) {
    cursor = path.join(cursor, seg);
    if (process.platform === 'darwin' && (cursor === '/var' || cursor === '/tmp')) {
      if (isSameLockPath(cursor, parentDir)) {
        parentExisted = true;
      }
      continue;
    }
    try {
      const lst = fs.lstatSync(cursor);
      if (lst.isSymbolicLink()) {
        throw new OwnershipLockError(
          `Symlink prohibited at lock/storage path "${path.basename(cursor)}"`,
          'ERR_SYMLINK_LOCK',
        );
      }
      if (isSameLockPath(cursor, parentDir)) {
        parentExisted = true;
      }
    } catch (err) {
      if (err instanceof OwnershipLockError) throw err;
      if (
        !err ||
        (err.code !== 'ENOENT' &&
          err.code !== 'EPERM' &&
          err.code !== 'EACCES' &&
          err.code !== 'EBUSY')
      ) {
        throw err;
      }
      if (isSameLockPath(cursor, parentDir) && err.code === 'ENOENT') {
        parentExisted = false;
      }
    }
  }
  if (parentExisted === null) {
    parentExisted = fs.existsSync(parentDir);
  }
  return { resolvedTarget, parentExisted };
}

function assertNoSymlinkPath(targetPath, containmentRoot = null) {
  return _assertNoSymlinkPathWithInfo(targetPath, containmentRoot).resolvedTarget;
}

function assertLockLeafNotSymlink(lockPath) {
  for (let i = 0; i < 4; i++) {
    try {
      const lst = fs.lstatSync(lockPath);
      if (lst.isSymbolicLink()) {
        throw new OwnershipLockError(
          'Security Violation: Symlink detected at lock path',
          'ERR_SYMLINK_LOCK',
        );
      }
      return;
    } catch (err) {
      if (err instanceof OwnershipLockError) throw err;
      if (isTransientWinFsErr(err) && i < 3) {
        sleepSyncMs(5 + i * 5);
        continue;
      }
      if (
        !err ||
        (err.code !== 'ENOENT' &&
          err.code !== 'EPERM' &&
          err.code !== 'EACCES' &&
          err.code !== 'EBUSY')
      ) {
        throw err;
      }
      return;
    }
  }
}

function readLockRecord(lockPath) {
  let lst;
  try {
    lst = fs.lstatSync(lockPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { status: 'ABSENT', record: null, mtimeMs: 0, size: 0 };
    }
    if (isTransientWinFsErr(err)) {
      return { status: 'TRANSIENT_CONTENTION', record: null, mtimeMs: Date.now(), size: 0 };
    }
    throw err;
  }

  if (lst.isSymbolicLink()) {
    return { status: 'SYMLINK', record: null, mtimeMs: lst.mtimeMs, size: lst.size };
  }

  let raw;
  try {
    raw = fs.readFileSync(lockPath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { status: 'ABSENT', record: null, mtimeMs: 0, size: 0 };
    }
    if (isTransientWinFsErr(err)) {
      return { status: 'TRANSIENT_CONTENTION', record: null, mtimeMs: Date.now(), size: 0 };
    }
    throw err;
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return { status: 'EMPTY_OR_CORRUPT', record: null, mtimeMs: lst.mtimeMs, size: lst.size };
  }

  try {
    const parsed = JSON.parse(trimmed);
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.nonce !== 'string' ||
      !parsed.nonce ||
      !Number.isInteger(parsed.pid)
    ) {
      return { status: 'EMPTY_OR_CORRUPT', record: null, mtimeMs: lst.mtimeMs, size: lst.size };
    }
    return {
      status: 'VALID',
      record: parsed,
      mtimeMs: lst.mtimeMs,
      size: lst.size,
      dev: lst.dev,
      ino: lst.ino,
    };
  } catch (_) {
    return { status: 'EMPTY_OR_CORRUPT', record: null, mtimeMs: lst.mtimeMs, size: lst.size };
  }
}

function evaluateLockLiveness(lockState, options = {}) {
  const ttlMs = Number.isFinite(options.ttlMs) ? options.ttlMs : DEFAULT_TTL_MS;
  const nowMs = Date.now();
  const processInspector = options.processInspector || inspectProcessStartTime;
  const pidChecker = options.pidChecker || isPidAlive;

  if (lockState.status === 'ABSENT') {
    return { state: 'ABSENT', stale: false };
  }
  if (lockState.status === 'TRANSIENT_CONTENTION') {
    return { state: 'IN_FLIGHT_INIT', stale: false };
  }
  if (lockState.status === 'SYMLINK') {
    return { state: 'SYMLINK', stale: false };
  }

  if (lockState.status === 'EMPTY_OR_CORRUPT') {
    const fileAgeMs = nowMs - (lockState.mtimeMs || nowMs);
    if (fileAgeMs < IN_FLIGHT_INIT_GRACE_MS) {
      return { state: 'IN_FLIGHT_INIT', stale: false };
    }
    if (fileAgeMs >= Math.max(ttlMs, IN_FLIGHT_INIT_GRACE_MS)) {
      return { state: 'CORRUPT_EXPIRED', stale: true };
    }
    return { state: 'ACTIVE_UNEXPIRED', stale: false };
  }

  const rec = lockState.record;
  const recTtl = Number.isFinite(rec.ttlMs) && rec.ttlMs > 0 ? rec.ttlMs : ttlMs;
  const lastBeatMs =
    Number.isFinite(rec.heartbeatMs) && rec.heartbeatMs > 0
      ? rec.heartbeatMs
      : Number.isFinite(rec.acquiredAtMs)
        ? rec.acquiredAtMs
        : lockState.mtimeMs;
  const ageMs = nowMs - lastBeatMs;

  // Same-host check FIRST: if holder is on THIS host and kernel proves the PID is DEAD
  // (e.g. SIGKILL crash), allow immediate recovery without forcing a full TTL blackout.
  const currentHost = os.hostname();
  const normalize = h => String(h || '').trim();
  const sameHost = (() => {
    const a = normalize(rec.host);
    const b = normalize(currentHost);
    if (!a) return true;
    if (process.platform === 'win32') return a.toLowerCase() === b.toLowerCase();
    return a === b || a.replace(/\.local$/i, '') === b.replace(/\.local$/i, '');
  })();

  if (!sameHost) {
    return ageMs < recTtl
      ? { state: 'ACTIVE_UNEXPIRED', stale: false, ageMs, recTtl }
      : { state: 'REMOTE_HOST_UNPROVABLE', stale: false, ageMs, recTtl };
  }

  const alive = pidChecker(rec.pid);
  if (alive === 'DEAD') {
    return { state: 'DEAD_PID', stale: true, ageMs, recTtl };
  }

  if (ageMs < recTtl) {
    return { state: 'ACTIVE_UNEXPIRED', stale: false, ageMs, recTtl };
  }

  // TTL expired & PID exists or EPERM -> check start time identity before concluding recycled vs live
  if (alive === 'ALIVE') {
    if (!rec.procStartTime) {
      return { state: 'ALIVE_NO_START_IDENTITY', stale: false, ageMs, recTtl };
    }
    const liveStart = processInspector(rec.pid);
    if (!liveStart) {
      // Fail closed if process identity cannot be confirmed dead/recycled
      return { state: 'ALIVE_UNINSPECTABLE', stale: false, ageMs, recTtl };
    }
    if (isSameProcessIdentity(rec.procStartTime, liveStart)) {
      return { state: 'ALIVE_SAME_PROCESS', stale: false, ageMs, recTtl };
    }
    return { state: 'PID_RECYCLED', stale: true, ageMs, recTtl, liveStart };
  }

  return { state: 'ALIVE_EPERM_FAIL_CLOSED', stale: false, ageMs, recTtl };
}

function buildOwnerRecord(options = {}, generation = 1) {
  const nowMs = Date.now();
  return {
    version: LOCK_SCHEMA_VERSION,
    runtime: options.runtime || 'node',
    pid: process.pid,
    host: CACHED_HOSTNAME,
    procStartTime: options.procStartTime || getSelfProcStartTime(),
    nonce: crypto.randomBytes(16).toString('hex'),
    generation,
    acquiredAtMs: nowMs,
    heartbeatMs: nowMs,
    ttlMs: Number.isFinite(options.ttlMs) && options.ttlMs > 0 ? options.ttlMs : DEFAULT_TTL_MS,
    operation: options.operation || 'lock',
    ...(options.metadata && typeof options.metadata === 'object' ? { metadata: options.metadata } : {}),
  };
}

function tryCreateExclusiveLockFile(lockPath, ownerRecord, durableLock = false) {
  const payload = JSON.stringify(ownerRecord, null, 2);
  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_EXCL |
    (fs.constants.O_NOFOLLOW || 0);
  const fd = fs.openSync(lockPath, flags, 0o600);
  let inoDev = null;
  try {
    const fstat = fs.fstatSync(fd);
    inoDev = { dev: fstat.dev, ino: fstat.ino };
    if (process.platform !== 'win32') {
      const lstat = fs.lstatSync(lockPath);
      if (lstat.isSymbolicLink() || fstat.ino !== lstat.ino || fstat.dev !== lstat.dev) {
        throw new OwnershipLockError(
          `Security Violation: Lock path changed during exclusive open at ${lockPath}`,
          'ERR_SYMLINK_LOCK',
        );
      }
    }
    fs.writeSync(fd, payload, 0, 'utf8');
    if (durableLock) {
      fs.fsyncSync(fd);
    }
  } catch (err) {
    try {
      fs.closeSync(fd);
    } catch (_) {}
    try {
      unlinkWithWinRetry(lockPath, { expectedOwner: ownerRecord });
    } catch (_) {}
    throw err;
  }
  fs.closeSync(fd);
  if (durableLock) {
    syncDirBestEffort(path.dirname(lockPath));
  }
  return inoDev;
}

function _unlinkStaleReclaimSafely(reclaimPath, staleState, options = {}) {
  const guardPath = `${reclaimPath}.guard`;
  const guardOwner = buildOwnerRecord({ operation: 'reclaim-guard', ttlMs: 5000 }, 1);
  let acquiredGuard = false;
  try {
    tryCreateExclusiveLockFile(guardPath, guardOwner, false);
    acquiredGuard = true;
  } catch (gErr) {
    if (gErr && gErr.code === 'EEXIST') {
      const gState = readLockRecord(guardPath);
      const gEval = evaluateLockLiveness(gState, {
        ttlMs: 5000,
        pidChecker: options.pidChecker,
        processInspector: options.processInspector,
      });
      if (
        gEval.stale &&
        (gEval.state === 'DEAD_PID' || gEval.state === 'PID_RECYCLED' || gEval.state === 'CORRUPT_EXPIRED')
      ) {
        try {
          unlinkWithWinRetry(
            guardPath,
            gState.status === 'VALID'
              ? { expectedOwner: gState.record }
              : { expectedEmptyMtimeMs: gState.mtimeMs },
          );
        } catch (_) {}
      }
    }
    return false;
  }

  try {
    const curReclaim = readLockRecord(reclaimPath);
    if (curReclaim.status === 'ABSENT') {
      return false;
    }
    const sameStale =
      (staleState.status === 'VALID' &&
        curReclaim.status === 'VALID' &&
        curReclaim.record.nonce === staleState.record.nonce &&
        curReclaim.record.generation === staleState.record.generation) ||
      (staleState.status === 'EMPTY_OR_CORRUPT' &&
        curReclaim.status === 'EMPTY_OR_CORRUPT' &&
        Math.floor(curReclaim.mtimeMs || 0) === Math.floor(staleState.mtimeMs || 0));
    if (!sameStale) {
      return false;
    }
    return unlinkWithWinRetry(
      reclaimPath,
      curReclaim.status === 'VALID'
        ? { expectedOwner: curReclaim.record }
        : { expectedEmptyMtimeMs: curReclaim.mtimeMs },
    );
  } finally {
    if (acquiredGuard) {
      try {
        unlinkWithWinRetry(guardPath, { expectedOwner: guardOwner });
      } catch (_) {}
    }
  }
}

function _atomicTakeoverRecoveryLock(recoveryLockPath, targetOwner, expectedState, reclaimPath, reclaimOwner, durableLock) {
  const parentDir = path.dirname(recoveryLockPath);
  const tmpPath = `${recoveryLockPath}.takeover.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_EXCL |
    (fs.constants.O_NOFOLLOW || 0);
  const fd = fs.openSync(tmpPath, flags, 0o600);
  try {
    fs.writeSync(fd, JSON.stringify(targetOwner, null, 2), 0, 'utf8');
    if (durableLock) {
      fs.fsyncSync(fd);
    }
  } catch (err) {
    try { fs.closeSync(fd); } catch (_) {}
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
    throw err;
  }
  fs.closeSync(fd);

  let replaced = false;
  try {
    for (let r = 0; r < 8; r++) {
      const claimCur = readLockRecord(reclaimPath);
      if (claimCur.status !== 'VALID' || claimCur.record.nonce !== reclaimOwner.nonce) {
        return false;
      }
      const targetCur = readLockRecord(recoveryLockPath);
      if (targetCur.status === 'SYMLINK') {
        throw new OwnershipLockError(
          'Security Violation: Symlink detected at recovery lock path',
          'ERR_SYMLINK_LOCK',
        );
      }
      const sameTarget =
        targetCur.status === 'ABSENT' ||
        (expectedState.status === 'VALID' &&
          targetCur.status === 'VALID' &&
          targetCur.record.nonce === expectedState.record.nonce &&
          targetCur.record.generation === expectedState.record.generation) ||
        (expectedState.status === 'EMPTY_OR_CORRUPT' &&
          targetCur.status === 'EMPTY_OR_CORRUPT' &&
          Math.floor(targetCur.mtimeMs || 0) === Math.floor(expectedState.mtimeMs || 0));
      if (!sameTarget) {
        return false;
      }
      try {
        fs.renameSync(tmpPath, recoveryLockPath);
        replaced = true;
        if (durableLock) {
          syncDirBestEffort(parentDir);
        }
        return true;
      } catch (renameErr) {
        if (!isTransientWinFsErr(renameErr) || r === 7) {
          throw renameErr;
        }
        sleepSyncMs(6 + r * 5);
      }
    }
    return false;
  } finally {
    if (!replaced) {
      try {
        if (fs.existsSync(tmpPath)) unlinkWithWinRetry(tmpPath);
      } catch (_) {}
    }
  }
}

function tryAcquireRecoveryLock(recoveryLockPath, containmentRoot = null, options = {}) {
  if (options.parentVerified === true) {
    assertLockLeafNotSymlink(recoveryLockPath);
  } else {
    assertNoSymlinkPath(recoveryLockPath, containmentRoot);
  }
  const durableLock = options.durableLock === true;
  let minGen = Number.isInteger(options.minGeneration) && options.minGeneration > 0 ? options.minGeneration : 1;

  let state = readLockRecord(recoveryLockPath);
  if (state.status === 'SYMLINK') {
    throw new OwnershipLockError('Security Violation: Symlink detected at recovery lock path', 'ERR_SYMLINK_LOCK');
  }

  if (state.status === 'ABSENT') {
    // Check active/stale reclaim markers so an in-progress takeover never races a gen=1 reset
    try {
      const parentDir = path.dirname(recoveryLockPath);
      const recPrefix = `${path.basename(recoveryLockPath)}.reclaim.`;
      if (fs.existsSync(parentDir)) {
        const entries = fs.readdirSync(parentDir);
        for (const name of entries) {
          if (!name.startsWith(recPrefix) || name.endsWith('.guard')) continue;
          const markerPath = path.join(parentDir, name);
          const mState = readLockRecord(markerPath);
          if (mState.status === 'ABSENT') continue;
          const mEval = evaluateLockLiveness(mState, {
            ttlMs: 5000,
            pidChecker: options.pidChecker,
            processInspector: options.processInspector,
          });
          if (!mEval.stale) {
            return null;
          }
          if (
            mEval.state === 'DEAD_PID' ||
            mEval.state === 'PID_RECYCLED' ||
            mEval.state === 'CORRUPT_EXPIRED'
          ) {
            const targetNextGen = mState.record?.metadata?.targetNextGen;
            if (Number.isInteger(targetNextGen) && targetNextGen > minGen) {
              minGen = targetNextGen;
            } else if (mState.record && Number.isInteger(mState.record.generation) && mState.record.generation > minGen) {
              minGen = mState.record.generation;
            }
            _unlinkStaleReclaimSafely(markerPath, mState, options);
          } else {
            return null;
          }
        }
      }
    } catch (_) {}

    const recOwner = buildOwnerRecord({ operation: 'stale-lock-recovery', ttlMs: 5000 }, minGen);
    try {
      tryCreateExclusiveLockFile(recoveryLockPath, recOwner, durableLock);
      return { lockPath: recoveryLockPath, owner: recOwner };
    } catch (err) {
      if (!err || err.code !== 'EEXIST') {
        if (isTransientWinFsErr(err)) return null;
        throw err;
      }
      state = readLockRecord(recoveryLockPath);
      if (state.status === 'SYMLINK') {
        throw new OwnershipLockError('Security Violation: Symlink detected at recovery lock path', 'ERR_SYMLINK_LOCK');
      }
    }
  }

  // Serialize reclamation of a dead recovery lock using an immutable claim marker keyed by target nonce/mtime
  const evalRes = evaluateLockLiveness(state, {
    ttlMs: 5000,
    pidChecker: options.pidChecker,
    processInspector: options.processInspector,
  });
  if (
    !evalRes.stale ||
    (evalRes.state !== 'DEAD_PID' && evalRes.state !== 'PID_RECYCLED' && evalRes.state !== 'CORRUPT_EXPIRED')
  ) {
    return null;
  }

  const claimTag =
    state.status === 'VALID'
      ? state.record.nonce.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32)
      : `corrupt_${Math.floor(state.mtimeMs || 0)}`;
  const reclaimPath = `${recoveryLockPath}.reclaim.${claimTag}`;
  const stateGen = state.record && Number.isInteger(state.record.generation) ? state.record.generation : 1;
  const targetNextGen = Math.max(stateGen + 1, minGen);
  const reclaimOwner = buildOwnerRecord(
    { operation: 'recovery-reclaim', ttlMs: 5000, metadata: { targetNextGen } },
    targetNextGen,
  );
  let hasClaim = false;
  try {
    tryCreateExclusiveLockFile(reclaimPath, reclaimOwner, false);
    hasClaim = true;
  } catch (claimErr) {
    if (claimErr && claimErr.code === 'EEXIST') {
      const cState = readLockRecord(reclaimPath);
      const cEval = evaluateLockLiveness(cState, {
        ttlMs: 5000,
        pidChecker: options.pidChecker,
        processInspector: options.processInspector,
      });
      if (
        cEval.stale &&
        (cEval.state === 'DEAD_PID' || cEval.state === 'PID_RECYCLED' || cEval.state === 'CORRUPT_EXPIRED')
      ) {
        _unlinkStaleReclaimSafely(reclaimPath, cState, options);
      }
    }
    return null;
  }

  try {
    const checkAgain = readLockRecord(recoveryLockPath);
    const sameDeadTarget =
      (state.status === 'VALID' &&
        checkAgain.status === 'VALID' &&
        checkAgain.record.nonce === state.record.nonce &&
        checkAgain.record.generation === state.record.generation) ||
      (state.status === 'EMPTY_OR_CORRUPT' &&
        checkAgain.status === 'EMPTY_OR_CORRUPT' &&
        Math.floor(checkAgain.mtimeMs || 0) === Math.floor(state.mtimeMs || 0));
    if (!sameDeadTarget) {
      return null;
    }

    const prevGen = checkAgain.record && Number.isInteger(checkAgain.record.generation)
      ? checkAgain.record.generation
      : 1;
    const nextGen = Math.max(prevGen + 1, minGen);
    const retryOwner = buildOwnerRecord({ operation: 'stale-lock-recovery', ttlMs: 5000 }, nextGen);
    try {
      const replaced = _atomicTakeoverRecoveryLock(
        recoveryLockPath,
        retryOwner,
        checkAgain,
        reclaimPath,
        reclaimOwner,
        durableLock,
      );
      return replaced ? { lockPath: recoveryLockPath, owner: retryOwner } : null;
    } catch (rErr) {
      if (rErr && (rErr.code === 'EEXIST' || isTransientWinFsErr(rErr))) return null;
      throw rErr;
    }
  } finally {
    if (hasClaim) {
      try {
        unlinkWithWinRetry(reclaimPath, { expectedOwner: reclaimOwner });
      } catch (_) {}
    }
  }
}

function acquireRecoveryLockBounded(recoveryLockPath, containmentRoot, options = {}, maxWaitMs = 1000) {
  const recDeadline = Date.now() + maxWaitMs;
  let observedMinGen = Number.isInteger(options.minGeneration) && options.minGeneration > 0 ? options.minGeneration : 1;
  while (true) {
    const curState = readLockRecord(recoveryLockPath);
    if (curState.status === 'VALID' && Number.isInteger(curState.record.generation)) {
      observedMinGen = Math.max(observedMinGen, curState.record.generation);
    }
    const rec = tryAcquireRecoveryLock(recoveryLockPath, containmentRoot, {
      ...options,
      minGeneration: observedMinGen,
    });
    if (rec) return rec;
    const rem = recDeadline - Date.now();
    if (rem <= 0) return null;
    sleepSyncMs(Math.min(rem, 8 + Math.floor(Math.random() * 12)));
  }
}

function releaseRecoveryLock(recoveryHandle) {
  if (!recoveryHandle || !recoveryHandle.lockPath) return;
  try {
    unlinkWithWinRetry(recoveryHandle.lockPath, { expectedOwner: recoveryHandle.owner });
  } catch (_) {}
}

/**
 * Acquires an exclusive ownership lock at `lockPath`.
 *
 * @param {string} lockPath
 * @param {Object} [options]
 * @returns {Object} Lock handle { lockPath, recoveryLockPath, owner }
 */
function acquireOwnershipLock(lockPath, options = {}) {
  if (!lockPath || typeof lockPath !== 'string') {
    throw new OwnershipLockError('Lock path must be a non-empty string', 'ERR_INVALID_LOCK_PATH');
  }

  const containmentRoot = options.containmentRoot ? path.resolve(options.containmentRoot) : null;
  const { resolvedTarget: resolvedLockPath, parentExisted } = _assertNoSymlinkPathWithInfo(lockPath, containmentRoot);
  if (!parentExisted) {
    fs.mkdirSync(path.dirname(resolvedLockPath), { recursive: true });
    assertNoSymlinkPath(resolvedLockPath, containmentRoot);
  }

  const recoveryLockPath = `${resolvedLockPath}.recovery.lock`;
  const ttlMs = Number.isFinite(options.ttlMs) && options.ttlMs > 0 ? options.ttlMs : DEFAULT_TTL_MS;
  const waitTimeoutMs =
    Number.isFinite(options.waitTimeoutMs) && options.waitTimeoutMs >= 0
      ? options.waitTimeoutMs
      : DEFAULT_WAIT_TIMEOUT_MS;
  const allowStaleRecovery = options.allowStaleRecovery !== false;
  const pollMinMs = Number.isFinite(options.pollMinMs) ? options.pollMinMs : 5;
  const pollMaxMs = Number.isFinite(options.pollMaxMs) ? options.pollMaxMs : 35;

  const deadline = Date.now() + waitTimeoutMs;
  let attempt = 0;
  let maxObservedGen = 0;
  let minRecoveryGen = 1;

  while (true) {
    attempt++;
    if (attempt > 1) {
      assertLockLeafNotSymlink(resolvedLockPath);
    }
    const candidate = buildOwnerRecord(options, Math.max(1, maxObservedGen + 1));

    let createTransientErr = null;
    try {
      const inoDev = tryCreateExclusiveLockFile(resolvedLockPath, candidate, options.durableLock === true);
      const monoNow = process.hrtime.bigint();
      return {
        lockPath: resolvedLockPath,
        recoveryLockPath,
        containmentRoot,
        owner: candidate,
        inoDev,
        acquiredMonoNs: monoNow,
        heartbeatMonoNs: monoNow,
        released: false,
      };
    } catch (err) {
      if (
        err &&
        (err.code === 'EEXIST' ||
          (process.platform === 'win32' && (err.code === 'EPERM' || err.code === 'EACCES' || err.code === 'EBUSY')))
      ) {
        if (err.code !== 'EEXIST') {
          createTransientErr = err;
        }
      } else {
        throw err;
      }
    }

    if (createTransientErr) {
      const remTransient = deadline - Date.now();
      if (remTransient <= 0) {
        throw createTransientErr;
      }
      sleepSyncMs(Math.min(remTransient, 10 + Math.floor(Math.random() * 15)));
      continue;
    }

    const currentState = readLockRecord(resolvedLockPath);
    if (currentState.status === 'SYMLINK') {
      throw new OwnershipLockError(
        'Security Violation: Symlink detected at lock path',
        'ERR_SYMLINK_LOCK',
      );
    }

    if (currentState.status === 'ABSENT') {
      continue;
    }

    if (currentState.status === 'VALID' && Number.isInteger(currentState.record.generation)) {
      maxObservedGen = Math.max(maxObservedGen, currentState.record.generation);
    }

    const liveness = evaluateLockLiveness(currentState, {
      ttlMs,
      processInspector: options.processInspector,
      pidChecker: options.pidChecker,
    });

    if (allowStaleRecovery && liveness.stale) {
      const recCheck = readLockRecord(recoveryLockPath);
      if (recCheck.status === 'VALID' && Number.isInteger(recCheck.record.generation)) {
        minRecoveryGen = Math.max(minRecoveryGen, recCheck.record.generation);
      }
      const recLock = tryAcquireRecoveryLock(recoveryLockPath, containmentRoot, {
        pidChecker: options.pidChecker,
        processInspector: options.processInspector,
        durableLock: options.durableLock === true,
        parentVerified: true,
        minGeneration: minRecoveryGen,
      });
      if (recLock) {
        if (Number.isInteger(recLock.owner.generation)) {
          minRecoveryGen = Math.max(minRecoveryGen, recLock.owner.generation);
        }
        try {
          const recheck = readLockRecord(resolvedLockPath);
          if (recheck.status === 'SYMLINK') {
            throw new OwnershipLockError(
              'Security Violation: Symlink detected at lock path during recovery',
              'ERR_SYMLINK_LOCK',
            );
          }

          if (recheck.status === 'VALID' && Number.isInteger(recheck.record.generation)) {
            maxObservedGen = Math.max(maxObservedGen, recheck.record.generation);
          }

          if (recheck.status !== 'ABSENT') {
            const recheckLiveness = evaluateLockLiveness(recheck, {
              ttlMs,
              processInspector: options.processInspector,
              pidChecker: options.pidChecker,
            });
            const sameCandidate =
              (currentState.status === 'VALID' &&
                recheck.status === 'VALID' &&
                recheck.record.nonce === currentState.record.nonce &&
                recheck.record.generation === currentState.record.generation) ||
              (currentState.status === 'EMPTY_OR_CORRUPT' &&
                recheck.status === 'EMPTY_OR_CORRUPT');

            if (sameCandidate && recheckLiveness.stale) {
              const prevGen = Math.max(
                recheck.record && Number.isInteger(recheck.record.generation)
                  ? recheck.record.generation
                  : 1,
                maxObservedGen,
              );
              maxObservedGen = prevGen;
              const recoveredOwner = buildOwnerRecord(options, prevGen + 1);
              const removedStale = unlinkWithWinRetry(
                resolvedLockPath,
                recheck.status === 'VALID'
                  ? { expectedOwner: recheck.record }
                  : { expectedEmptyMtimeMs: recheck.mtimeMs },
              );
              if (removedStale || readLockRecord(resolvedLockPath).status === 'ABSENT') {
                try {
                  const inoDev = tryCreateExclusiveLockFile(resolvedLockPath, recoveredOwner, options.durableLock === true);
                  const monoNow = process.hrtime.bigint();
                  return {
                    lockPath: resolvedLockPath,
                    recoveryLockPath,
                    containmentRoot,
                    owner: recoveredOwner,
                    inoDev,
                    acquiredMonoNs: monoNow,
                    heartbeatMonoNs: monoNow,
                    recoveredFrom: {
                      state: recheckLiveness.state,
                      previousNonce: recheck.record ? recheck.record.nonce : null,
                      previousPid: recheck.record ? recheck.record.pid : null,
                      previousGeneration: prevGen,
                    },
                    released: false,
                  };
                } catch (raceErr) {
                  if (!raceErr || (raceErr.code !== 'EEXIST' && !isTransientWinFsErr(raceErr))) {
                    throw raceErr;
                  }
                }
              }
            }
          }
        } finally {
          releaseRecoveryLock(recLock);
        }
      }
    }

    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      if (liveness.state === 'ALIVE_SAME_PROCESS') {
        throw new OwnershipLockError(
          `Could not acquire concurrency lock: live holder PID ${currentState.record.pid} still owns lock (TTL expired but holder process is alive).`,
          'ERR_LOCK_HELD_BY_LIVE_PROCESS',
        );
      }
      if (liveness.state === 'REMOTE_HOST_UNPROVABLE') {
        throw new OwnershipLockError(
          `Could not acquire concurrency lock: lock held by remote host "${currentState.record.host}" (cross-host break refused).`,
          'ERR_LOCK_HELD_REMOTE_HOST',
        );
      }
      if (
        liveness.state === 'ALIVE_NO_START_IDENTITY' ||
        liveness.state === 'ALIVE_UNINSPECTABLE' ||
        liveness.state === 'ALIVE_EPERM_FAIL_CLOSED'
      ) {
        throw new OwnershipLockError(
          `Could not acquire concurrency lock: holder PID ${currentState.record ? currentState.record.pid : 'unknown'} could not be proved dead (${liveness.state}).`,
          'ERR_LOCK_LIVENESS_UNVERIFIED',
        );
      }
      const prefix =
        options.conflictMessage || 'Could not acquire concurrency lock: Active transaction lock found';
      throw new OwnershipLockError(
        `${prefix} at ${resolvedLockPath} (state=${liveness.state})`,
        'ERR_LOCK_TIMEOUT',
      );
    }

    const baseBackoff = Math.min(pollMaxMs, pollMinMs + attempt * 2);
    const jitter = Math.floor(Math.random() * Math.max(2, Math.floor(baseBackoff * 0.5)));
    sleepSyncMs(Math.min(remainingMs, baseBackoff + jitter));
  }
}

function assertOwnershipLockHeld(handle) {
  if (!handle || !handle.lockPath || !handle.owner || handle.released) {
    throw new OwnershipLockError('Lock handle is invalid or already released', 'ERR_LOCK_LOST');
  }
  let cur = readLockRecord(handle.lockPath);
  for (let i = 0; i < 4 && cur.status === 'TRANSIENT_CONTENTION'; i++) {
    sleepSyncMs(5 + i * 5);
    cur = readLockRecord(handle.lockPath);
  }
  if (cur.status !== 'VALID') {
    throw new OwnershipLockError(
      `ERR_LOCK_LOST: Ownership lock lost (${cur.status}) at ${handle.lockPath}`,
      'ERR_LOCK_LOST',
    );
  }
  if (
    cur.record.nonce !== handle.owner.nonce ||
    cur.record.pid !== handle.owner.pid ||
    cur.record.generation !== handle.owner.generation
  ) {
    throw new OwnershipLockError(
      `ERR_LOCK_LOST: Ownership lock nonce/generation mismatch at ${handle.lockPath} (expected nonce=${handle.owner.nonce}, actual=${cur.record.nonce})`,
      'ERR_LOCK_LOST',
    );
  }
  return cur.record;
}

function refreshOwnershipLock(handle) {
  if (!handle || !handle.lockPath || !handle.owner || handle.released) {
    throw new OwnershipLockError('Cannot refresh released or invalid lock handle', 'ERR_LOCK_LOST');
  }
  const waitMs = Math.min(2000, Math.max(250, Math.floor((handle.owner.ttlMs || DEFAULT_TTL_MS) / 2)));
  const recLock = acquireRecoveryLockBounded(handle.recoveryLockPath, handle.containmentRoot, {}, waitMs);
  if (!recLock) {
    assertOwnershipLockHeld(handle);
    throw new OwnershipLockError(
      `Cannot refresh ownership lock while recovery lock is contended at ${handle.recoveryLockPath}`,
      'ERR_LOCK_CONTENDED',
    );
  }
  try {
    assertOwnershipLockHeld(handle);
    const updated = {
      ...handle.owner,
      heartbeatMs: Date.now(),
    };
    const tmpPath = `${handle.lockPath}.hb.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
    const flags =
      fs.constants.O_WRONLY |
      fs.constants.O_CREAT |
      fs.constants.O_EXCL |
      (fs.constants.O_NOFOLLOW || 0);
    const fd = fs.openSync(tmpPath, flags, 0o600);
    let nextInoDev = null;
    try {
      const fstat = fs.fstatSync(fd);
      nextInoDev = { dev: fstat.dev, ino: fstat.ino };
      fs.writeSync(fd, JSON.stringify(updated, null, 2), 0, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      for (let r = 0; r < 8; r++) {
        assertOwnershipLockHeld(handle);
        assertLockLeafNotSymlink(handle.lockPath);
        try {
          fs.renameSync(tmpPath, handle.lockPath);
          syncDirBestEffort(path.dirname(handle.lockPath));
          handle.owner = updated;
          if (nextInoDev) handle.inoDev = nextInoDev;
          handle.heartbeatMonoNs = process.hrtime.bigint();
          return updated;
        } catch (renameErr) {
          if (!isTransientWinFsErr(renameErr) || r === 7) {
            throw renameErr;
          }
          sleepSyncMs(6 + r * 5);
        }
      }
      return updated;
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) unlinkWithWinRetry(tmpPath);
      } catch (_) {}
      throw err;
    }
  } finally {
    releaseRecoveryLock(recLock);
  }
}

function _verifyAndUnlinkHeldLock(handle, options = {}) {
  const recoveryLockPath = handle.recoveryLockPath || `${handle.lockPath}.recovery.lock`;

  let abortOutcome = null;
  let mismatchErr = null;
  const removed = unlinkWithWinRetry(handle.lockPath, attemptIdx => {
    if (options.insideRecoveryLock !== true && fs.existsSync(recoveryLockPath)) {
      abortOutcome = { released: false, reason: 'RECOVERY_CONTENDED' };
      return false;
    }

    const cur = readLockRecord(handle.lockPath);
    if (cur.status === 'TRANSIENT_CONTENTION') {
      if (attemptIdx < 7) {
        return 'RETRY';
      }
      abortOutcome =
        options.insideRecoveryLock !== true
          ? { released: false, reason: 'RECOVERY_CONTENDED' }
          : { released: false, reason: 'TRANSIENT_CONTENTION' };
      return false;
    }
    if (cur.status === 'ABSENT') {
      handle.released = true;
      abortOutcome = { released: false, reason: 'ABSENT' };
      return false;
    }
    if (cur.status !== 'VALID') {
      abortOutcome = { released: false, reason: cur.status };
      return false;
    }
    if (
      cur.record.nonce !== handle.owner.nonce ||
      cur.record.pid !== handle.owner.pid ||
      cur.record.generation !== handle.owner.generation ||
      cur.record.procStartTime !== handle.owner.procStartTime ||
      (process.platform !== 'win32' &&
        handle.inoDev &&
        (cur.dev !== handle.inoDev.dev || cur.ino !== handle.inoDev.ino))
    ) {
      handle.released = true;
      mismatchErr = new OwnershipLockError(
        `Refusing to release lock owned by another holder (expected nonce=${handle.owner.nonce}, found=${cur.record.nonce})`,
        'ERR_LOCK_NOT_OWNED',
      );
      abortOutcome = { released: false, reason: 'OWNER_MISMATCH', error: mismatchErr.message };
      return false;
    }
    return true;
  });

  if (mismatchErr && options.throwOnMismatch) {
    throw mismatchErr;
  }
  if (abortOutcome) {
    return abortOutcome;
  }
  handle.released = true;
  return removed
    ? { released: true, reason: 'RELEASED' }
    : { released: false, reason: 'ABSENT' };
}

function releaseOwnershipLock(handle, options = {}) {
  if (!handle || !handle.lockPath) {
    return { released: false, reason: 'INVALID_HANDLE' };
  }
  if (handle.released) {
    return { released: false, reason: 'ALREADY_RELEASED' };
  }

  const recoveryLockPath = handle.recoveryLockPath || `${handle.lockPath}.recovery.lock`;
  const ownerTtl = Number.isFinite(handle.owner && handle.owner.ttlMs) ? handle.owner.ttlMs : DEFAULT_TTL_MS;
  const lastBeat = Number((handle.owner && (handle.owner.heartbeatMs || handle.owner.acquiredAtMs)) || 0);
  const ageMs = lastBeat > 0 ? Date.now() - lastBeat : Infinity;
  const lastBeatMonoNs = handle.heartbeatMonoNs || handle.acquiredMonoNs || 0n;
  const monoAgeMs =
    lastBeatMonoNs > 0n
      ? Number(process.hrtime.bigint() - lastBeatMonoNs) / 1e6
      : Infinity;
  const maxFastMs = Math.min(500, Math.floor(ownerTtl * 0.1));
  const minTtlMarginMs = 2000;
  // Safe fast-path: fresh long-TTL lock with wide margin (>=2s remaining on both clocks)
  // and no recovery contender skips extra .recovery.lock disk churn, escalating automatically
  // if a .recovery.lock appears concurrently before unlink.
  if (
    options.strictRelease !== true &&
    options.forceSafeRelease !== true &&
    ownerTtl >= 10000 &&
    ageMs >= 0 &&
    ageMs < maxFastMs &&
    monoAgeMs >= 0 &&
    monoAgeMs < maxFastMs &&
    ownerTtl - ageMs >= minTtlMarginMs &&
    ownerTtl - monoAgeMs >= minTtlMarginMs
  ) {
    const fastOut = _verifyAndUnlinkHeldLock(handle, { ...options, insideRecoveryLock: false });
    if (fastOut.reason !== 'RECOVERY_CONTENDED') {
      return fastOut;
    }
  }

  const recLock = acquireRecoveryLockBounded(
    recoveryLockPath,
    handle.containmentRoot || null,
    {
      pidChecker: options.pidChecker,
      processInspector: options.processInspector,
      parentVerified: true,
    },
    Number.isFinite(options.releaseWaitMs) ? options.releaseWaitMs : 2000,
  );
  if (!recLock) {
    // Recheck read-only: if lock is already absent or taken over by another owner, fail safely without unlink
    let curFallback = readLockRecord(handle.lockPath);
    for (let i = 0; i < 3 && curFallback.status === 'TRANSIENT_CONTENTION'; i++) {
      sleepSyncMs(5 + i * 5);
      curFallback = readLockRecord(handle.lockPath);
    }
    if (curFallback.status === 'ABSENT') {
      handle.released = true;
      return { released: false, reason: 'ABSENT' };
    }
    if (
      curFallback.status === 'VALID' &&
      (curFallback.record.nonce !== handle.owner.nonce ||
        curFallback.record.pid !== handle.owner.pid ||
        curFallback.record.generation !== handle.owner.generation)
    ) {
      handle.released = true;
      const err = new OwnershipLockError(
        `Refusing to release lock owned by another holder (expected nonce=${handle.owner.nonce}, found=${curFallback.record.nonce})`,
        'ERR_LOCK_NOT_OWNED',
      );
      if (options.throwOnMismatch) throw err;
      return { released: false, reason: 'OWNER_MISMATCH', error: err.message };
    }
    throw new OwnershipLockError(
      `Failed to serialize lock release under contended recovery lock at ${recoveryLockPath}`,
      'ERR_LOCK_RELEASE_CONTENDED',
    );
  }

  try {
    return _verifyAndUnlinkHeldLock(handle, { ...options, insideRecoveryLock: true });
  } finally {
    releaseRecoveryLock(recLock);
  }
}

function syncDirBestEffort(dirPath) {
  if (process.platform === 'win32') return;
  try {
    const fd = fs.openSync(dirPath, fs.constants.O_RDONLY);
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch (_) {}
}

/**
 * Atomically writes `data` to `targetPath` using a unique temp path + fsyncSync + rename,
 * optionally asserting lock ownership immediately before rename.
 */
function writeFileAtomic(targetPath, data, options = {}) {
  const containmentRoot = options.containmentRoot ? path.resolve(options.containmentRoot) : null;
  const { resolvedTarget, parentExisted } = _assertNoSymlinkPathWithInfo(targetPath, containmentRoot);
  const parentDir = path.dirname(resolvedTarget);
  if (!parentExisted) {
    fs.mkdirSync(parentDir, { recursive: true });
    assertNoSymlinkPath(resolvedTarget, containmentRoot);
  }

  const mode = options.mode !== undefined ? options.mode : 0o644;
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), options.encoding || 'utf8');

  if (options.lockHandle) {
    if (!options.lockHandle.lockPath || !options.lockHandle.owner || options.lockHandle.released) {
      assertOwnershipLockHeld(options.lockHandle);
    } else if (buf.length > 65536) {
      // Check lock on disk before slow large temp write; rename loop re-verifies right before renameSync.
      assertOwnershipLockHeld(options.lockHandle);
    }
  }

  const attemptNonce = crypto.randomBytes(8).toString('hex');
  const tmpPath = `${resolvedTarget}.tmp.${process.pid}.${attemptNonce}`;
  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_EXCL |
    (fs.constants.O_NOFOLLOW || 0);

  let fd;
  try {
    fd = fs.openSync(tmpPath, flags, mode);
    let offset = 0;
    while (offset < buf.length) {
      offset += fs.writeSync(fd, buf, offset, buf.length - offset);
    }
    if (options.fsync !== false) {
      fs.fsyncSync(fd);
    }
    fs.closeSync(fd);
    fd = null;

    let renamed = false;
    for (let r = 0; r < 10; r++) {
      if (options.lockHandle) {
        assertOwnershipLockHeld(options.lockHandle);
      }
      assertLockLeafNotSymlink(resolvedTarget);
      try {
        fs.renameSync(tmpPath, resolvedTarget);
        renamed = true;
        break;
      } catch (renameErr) {
        const transientWin =
          process.platform === 'win32' &&
          renameErr &&
          (renameErr.code === 'EPERM' || renameErr.code === 'EACCES' || renameErr.code === 'EBUSY');
        if (!transientWin || r === 9) {
          throw renameErr;
        }
        sleepSyncMs(8 + r * 5);
      }
    }
    if (renamed) {
      syncDirBestEffort(parentDir);
    }
  } catch (err) {
    if (fd !== null && fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch (_) {}
    }
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch (_) {}
    throw err;
  }

  return resolvedTarget;
}

/**
 * Atomically creates a brand-new immutable file without overwriting any existing target.
 * Uses a private exclusive temp file + kernel hard-link (EEXIST on collision) so create-once
 * stores like CaseMemory remain atomic and crash-safe without extra lockfile disk churn.
 */
function _fallbackLockedCreate(resolvedTarget, buf, containmentRoot, mode, fsyncOpt, existingTmpPath = null) {
  const lockPath = `${resolvedTarget}.lock`;
  const recoveryLockPath = `${lockPath}.recovery.lock`;
  let handle = null;
  let usedFullAcquire = false;
  try {
    assertLockLeafNotSymlink(lockPath);
    const candidate = buildOwnerRecord(
      { runtime: 'node', ttlMs: 10000, operation: 'exclusive-atomic-fallback' },
      1,
    );
    try {
      const inoDev = tryCreateExclusiveLockFile(lockPath, candidate, false);
      const monoNow = process.hrtime.bigint();
      handle = {
        lockPath,
        recoveryLockPath,
        containmentRoot,
        owner: candidate,
        inoDev,
        acquiredMonoNs: monoNow,
        heartbeatMonoNs: monoNow,
        released: false,
      };
    } catch (fastLockErr) {
      if (
        fastLockErr &&
        (fastLockErr.code === 'EEXIST' || isTransientWinFsErr(fastLockErr))
      ) {
        usedFullAcquire = true;
        handle = acquireOwnershipLock(lockPath, {
          ttlMs: 10000,
          waitTimeoutMs: 5000,
          runtime: 'node',
          operation: 'exclusive-atomic-fallback',
          containmentRoot,
        });
      } else {
        throw fastLockErr;
      }
    }

    try {
      const targetLst = fs.lstatSync(resolvedTarget);
      if (targetLst.isSymbolicLink()) {
        throw new OwnershipLockError(
          `Symlink prohibited at target path "${path.basename(resolvedTarget)}"`,
          'ERR_SYMLINK_LOCK',
        );
      }
      throw new OwnershipLockError(`Target already exists at ${resolvedTarget}`, 'EEXIST');
    } catch (statErr) {
      if (!statErr || statErr.code !== 'ENOENT') {
        throw statErr;
      }
    }

    let tmpPath = existingTmpPath;
    let ownsTmp = false;
    let fd = null;
    if (!tmpPath) {
      const attemptNonce = crypto.randomBytes(8).toString('hex');
      tmpPath = `${resolvedTarget}.tmp.${process.pid}.${attemptNonce}`;
      ownsTmp = true;
    }
    const flags =
      fs.constants.O_WRONLY |
      fs.constants.O_CREAT |
      fs.constants.O_EXCL |
      (fs.constants.O_NOFOLLOW || 0);

    try {
      if (ownsTmp) {
        fd = fs.openSync(tmpPath, flags, mode);
        let offset = 0;
        while (offset < buf.length) {
          offset += fs.writeSync(fd, buf, offset, buf.length - offset);
        }
        if (fsyncOpt !== false) {
          fs.fsyncSync(fd);
        }
        fs.closeSync(fd);
        fd = null;
      }

      let renamed = false;
      for (let r = 0; r < 10; r++) {
        assertOwnershipLockHeld(handle);
        try {
          const preRenameLst = fs.lstatSync(resolvedTarget);
          if (preRenameLst.isSymbolicLink()) {
            throw new OwnershipLockError(
              `Symlink prohibited at target path "${path.basename(resolvedTarget)}"`,
              'ERR_SYMLINK_LOCK',
            );
          }
          throw new OwnershipLockError(`Target already exists at ${resolvedTarget}`, 'EEXIST');
        } catch (statErr) {
          if (!statErr || statErr.code !== 'ENOENT') {
            throw statErr;
          }
        }
        try {
          fs.renameSync(tmpPath, resolvedTarget);
          renamed = true;
          break;
        } catch (renameErr) {
          if (!isTransientWinFsErr(renameErr) || r === 9) {
            throw renameErr;
          }
          sleepSyncMs(8 + r * 5);
        }
      }
      if (renamed && fsyncOpt !== false) {
        syncDirBestEffort(path.dirname(resolvedTarget));
      }
    } catch (err) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch (_) {}
      }
      if (ownsTmp) {
        try {
          if (fs.existsSync(tmpPath)) {
            unlinkWithWinRetry(tmpPath);
          }
        } catch (_) {}
      }
      throw err;
    }
  } finally {
    if (handle) {
      if (usedFullAcquire) {
        releaseOwnershipLock(handle);
      } else {
        _verifyAndUnlinkHeldLock(handle);
      }
    }
  }
}

function writeFileExclusiveAtomic(targetPath, data, options = {}) {
  const containmentRoot = options.containmentRoot ? path.resolve(options.containmentRoot) : null;
  const { resolvedTarget, parentExisted } = _assertNoSymlinkPathWithInfo(targetPath, containmentRoot);
  const parentDir = path.dirname(resolvedTarget);
  if (!parentExisted) {
    fs.mkdirSync(parentDir, { recursive: true });
    assertNoSymlinkPath(resolvedTarget, containmentRoot);
  }

  const mode = options.mode !== undefined ? options.mode : 0o644;
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), options.encoding || 'utf8');

  const attemptNonce = crypto.randomBytes(8).toString('hex');
  const tmpPath = `${resolvedTarget}.tmp.${process.pid}.${attemptNonce}`;
  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_EXCL |
    (fs.constants.O_NOFOLLOW || 0);

  let fd;
  try {
    fd = fs.openSync(tmpPath, flags, mode);
    let offset = 0;
    while (offset < buf.length) {
      offset += fs.writeSync(fd, buf, offset, buf.length - offset);
    }
    if (options.fsync !== false) {
      fs.fsyncSync(fd);
    }
    fs.closeSync(fd);
    fd = null;

    if (_hardLinkSupported === false) {
      // Never expose half-written target files via direct open: rename atomically under short ownership lock.
      _fallbackLockedCreate(resolvedTarget, buf, containmentRoot, mode, options.fsync, tmpPath);
      return resolvedTarget;
    }

    try {
      fs.linkSync(tmpPath, resolvedTarget);
      _hardLinkSupported = true;
    } catch (linkErr) {
      if (
        linkErr &&
        (linkErr.code === 'EXDEV' ||
          linkErr.code === 'ENOSYS' ||
          linkErr.code === 'EPERM')
      ) {
        if (linkErr.code === 'ENOSYS') {
          _hardLinkSupported = false;
        }
        _fallbackLockedCreate(resolvedTarget, buf, containmentRoot, mode, options.fsync, tmpPath);
      } else {
        throw linkErr;
      }
    }
    if (options.fsync !== false) {
      syncDirBestEffort(parentDir);
    }
  } finally {
    if (fd !== null && fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch (_) {}
    }
    try {
      unlinkWithWinRetry(tmpPath);
    } catch (_) {}
  }
  return resolvedTarget;
}

module.exports = {
  LOCK_SCHEMA_VERSION,
  DEFAULT_TTL_MS,
  DEFAULT_WAIT_TIMEOUT_MS,
  OwnershipLockError,
  getSelfProcStartTime,
  isPidAlive,
  inspectProcessStartTime,
  normalizeWindowsStartMs,
  isSameProcessIdentity,
  assertNoSymlinkPath,
  readLockRecord,
  evaluateLockLiveness,
  acquireOwnershipLock,
  assertOwnershipLockHeld,
  refreshOwnershipLock,
  releaseOwnershipLock,
  syncDirBestEffort,
  unlinkWithWinRetry,
  writeFileAtomic,
  writeFileExclusiveAtomic,
};
