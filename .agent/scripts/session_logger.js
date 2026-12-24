const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let ownershipLockLib = null;
try {
  ownershipLockLib = require('../../src/utils/ownership_lock');
} catch (_) {
  ownershipLockLib = null;
}

let evidenceLib = null;
try {
  evidenceLib = require('../../src/evidence');
} catch (_) {
  evidenceLib = null;
}

/**
 * Event-Sourced Durable Session Logger (Stage 4 Migration Adapter)
 * Bridges session lifecycle events safely with ownership locking & corrupt-line quarantine.
 */

const SESSION_DIR = path.resolve(process.cwd(), '.agent', '.tribunal');
const SESSION_FILE = path.join(SESSION_DIR, 'session.jsonl');

function getSessionFile(options = {}) {
  if (options && options.sessionFile) {
    return path.resolve(options.sessionFile);
  }
  if (process.env.TRIBUNAL_SESSION_LOG_PATH) {
    return path.resolve(process.env.TRIBUNAL_SESSION_LOG_PATH);
  }
  return path.resolve(process.cwd(), '.agent', '.tribunal', 'session.jsonl');
}

function getQuarantineDir(sessionFile) {
  return path.join(path.dirname(sessionFile || getSessionFile()), 'quarantine');
}

let _lastReadDiagnostics = { corruptLines: 0, warnings: [] };

/**
 * Generate a unique event ID
 */
function generateEventId() {
  return 'evt_' + crypto.randomBytes(8).toString('hex');
}

function _quarantineCorruptLine(line, lineNumber, errorMsg, sessionFile) {
  try {
    const qDir = getQuarantineDir(sessionFile);
    fs.mkdirSync(qDir, { recursive: true });
    const sanitized = evidenceLib?.sanitizeCorruptRecordForQuarantine
      ? evidenceLib.sanitizeCorruptRecordForQuarantine(line)
      : String(line).slice(0, 4096);
    const qFile = path.join(
      qDir,
      `session-corrupt-L${lineNumber}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.json`,
    );
    const body = JSON.stringify(
      { lineNumber, error: String(errorMsg || 'Parse failure'), sample: sanitized },
      null,
      2,
    );
    if (ownershipLockLib) {
      ownershipLockLib.writeFileAtomic(qFile, body, { mode: 0o600 });
    } else {
      fs.writeFileSync(qFile, body, 'utf8');
    }
  } catch (_) {}
}

const _workspaceLedgerCache = new Map();

function _resolveActiveLedger(options = {}, forRead = false) {
  if (options.ledger) return options.ledger;
  if (!evidenceLib || !evidenceLib.TribunalLedger) return null;
  if (options.legacyOnly) return null;
  if (!forRead && options.sessionFile) return null;
  if (forRead && options.sessionFile && !options.workspaceRoot) return null;
  const wsRoot = path.resolve(options.workspaceRoot || process.cwd());
  const manifestPath = path.join(wsRoot, '.tribunal', 'ledger', 'manifest.json');
  if (!fs.existsSync(manifestPath)) return null;
  if (!_workspaceLedgerCache.has(wsRoot)) {
    _workspaceLedgerCache.set(
      wsRoot,
      new evidenceLib.TribunalLedger({ workspaceRoot: wsRoot, allowTelemetryDegrade: true }),
    );
  }
  return _workspaceLedgerCache.get(wsRoot);
}

/**
 * Append an event to the canonical TribunalLedger (Class T telemetry) when active,
 * or to explicit legacy session.jsonl under OwnershipLock when running standalone/legacy.
 * @param {string} type - The event type (e.g., 'ToolRequested', 'AgentDispatched')
 * @param {object} payload - The event payload
 * @param {string} source - The source of the event ('harness-manager', 'worker', etc.)
 * @param {string} [sessionId] - Optional session ID to tie events together
 * @param {object} [options] - Optional ledger bridge or target file overrides
 */
function appendEvent(type, payload = {}, source = 'system', sessionId = 'default', options = {}) {
  const event = {
    timestamp: new Date().toISOString(),
    eventId: generateEventId(),
    sessionId,
    type,
    source,
    payload,
  };

  const sessionFile = getSessionFile(options);
  const explicitTarget = Boolean(options.sessionFile || process.env.TRIBUNAL_SESSION_LOG_PATH);
  const activeLedger = explicitTarget ? null : _resolveActiveLedger(options, true);
  const cutoverToLedgerOnly = Boolean(activeLedger && !explicitTarget && !options.writeLegacyJsonl);

  if (!cutoverToLedgerOnly) {
    const sessionDir = path.dirname(sessionFile);
    const lockPath = `${sessionFile}.lock`;
    if (!fs.existsSync(sessionDir)) {
      fs.mkdirSync(sessionDir, { recursive: true });
    }

    const line = JSON.stringify(event) + '\n';
    const lockHandle = ownershipLockLib
      ? ownershipLockLib.acquireOwnershipLock(lockPath, {
          ttlMs: 10000,
          waitTimeoutMs: 5000,
          runtime: 'node',
          operation: 'session-logger-append',
          containmentRoot: sessionDir,
        })
      : null;

    try {
      const fd = fs.openSync(
        sessionFile,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW || 0),
        0o644,
      );
      try {
        fs.writeSync(fd, line, 0, 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
    } finally {
      if (lockHandle && ownershipLockLib) {
        ownershipLockLib.releaseOwnershipLock(lockHandle);
      }
    }
  }

  if (activeLedger) {
    try {
      activeLedger.appendEvent({
        evidenceClass: 'TELEMETRY',
        domain: 'TELEMETRY',
        evidenceType: `SESSION_${String(type || 'EVENT').toUpperCase().replace(/[^A-Z0-9_]/g, '_')}`,
        idempotencyKey: `session:${event.eventId}`,
        workspace: { workspaceId: activeLedger.workspaceId },
        context: { sessionId },
        execution: {
          executionMode: 'DETERMINISTIC_LOCAL',
          executionEnvironment: 'LOCAL_DEV',
          executionMethod: 'SYSTEM_TX',
          authoritative: false,
        },
        producer: { producerId: String(source || 'session-logger'), producerKind: 'TELEMETRY' },
        verification: {
          verificationStatus: 'OBSERVED',
          verificationMethod: 'DETERMINISTIC_CHECK',
          checkOutcome: 'PASSED',
        },
        payload: event,
      });
    } catch (_) {}
  }

  return event.eventId;
}

/**
 * Read all events from legacy session log + TribunalLedger SESSION_* telemetry (deduplicated),
 * quarantining any corrupt lines rather than dropping silently.
 * @returns {Array<object>} Array of parsed events
 */
function readEvents(options = {}) {
  const sessionFile = getSessionFile(options);
  _lastReadDiagnostics = { corruptLines: 0, warnings: [] };
  const events = [];
  const seenEventIds = new Set();

  if (fs.existsSync(sessionFile)) {
    const content = fs.readFileSync(sessionFile, 'utf8');
    const lines = content.split('\n');

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        events.push(parsed);
        if (parsed && parsed.eventId) seenEventIds.add(parsed.eventId);
      } catch (e) {
        _lastReadDiagnostics.corruptLines += 1;
        const msg = `Corrupt JSONL at line ${i + 1}: ${e.message}`;
        _lastReadDiagnostics.warnings.push(msg);
        _quarantineCorruptLine(trimmed, i + 1, e.message, sessionFile);
        if (options.strict) {
          throw new Error(`ERR_SESSION_LOG_CORRUPT: ${msg}`);
        }
      }
    }
  }

  const activeLedger =
    options.sessionFile || process.env.TRIBUNAL_SESSION_LOG_PATH
      ? _resolveActiveLedger({ ...options, workspaceRoot: options.workspaceRoot }, true)
      : _resolveActiveLedger(options, true);
  if (activeLedger) {
    try {
      const ledgerEvents = activeLedger.queryEvents({ evidenceClass: 'TELEMETRY', domain: 'TELEMETRY' });
      for (const le of ledgerEvents) {
        if (le.evidenceType && le.evidenceType.startsWith('SESSION_') && le.payload && typeof le.payload === 'object') {
          const inner = le.payload;
          if (!inner.eventId || !seenEventIds.has(inner.eventId)) {
            events.push(inner);
            if (inner.eventId) seenEventIds.add(inner.eventId);
          }
        }
      }
    } catch (err) {
      if (options.strict) throw err;
    }
  }

  return events;
}

function getLastReadDiagnostics() {
  return { ..._lastReadDiagnostics, warnings: [..._lastReadDiagnostics.warnings] };
}

/**
 * Rehydrate session state by folding over the event stream
 * @returns {object} Rehydrated state
 */
function rehydrateState() {
  const events = readEvents();
  const state = {
    currentSessionId: 'default',
    sessions: {},
    toolsExecuted: 0,
    errorsEncountered: 0,
  };

  for (const evt of events) {
    if (!state.sessions[evt.sessionId]) {
      state.sessions[evt.sessionId] = {
        startedAt: null,
        endedAt: null,
        events: [],
        status: 'active',
      };
    }

    const sess = state.sessions[evt.sessionId];
    sess.events.push(evt);

    if (evt.type === 'SessionStarted') {
      sess.startedAt = evt.timestamp;
      state.currentSessionId = evt.sessionId;
    } else if (evt.type === 'SessionEnded') {
      sess.endedAt = evt.timestamp;
      sess.status = 'completed';
    } else if (evt.type === 'ToolCompleted') {
      state.toolsExecuted++;
    } else if (evt.type === 'ErrorEncountered') {
      state.errorsEncountered++;
      sess.status = 'error';
    }
  }

  return state;
}

module.exports = {
  appendEvent,
  readEvents,
  rehydrateState,
  getLastReadDiagnostics,
  SESSION_FILE,
};
