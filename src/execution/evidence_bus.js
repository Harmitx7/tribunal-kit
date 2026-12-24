'use strict';

/**
 * evidence_bus.js — Shared Evidence Envelope & Immutable Event Store
 * ==================================================================
 * Stage 2: Shared Evidence Envelope
 *
 * Guarantees:
 * 1. Immutable event-sourced record of all agent findings, artifacts, and metrics.
 * 2. Cryptographic provenance hashing (SHA-256) per evidence event.
 * 3. Session isolation to guarantee zero cross-run state pollution.
 * 4. Deterministic querying by session, file path, line range, agent, or severity.
 */

const crypto = require('crypto');
const { TribunalLedger } = require('../evidence/ledger');

const VALID_EVIDENCE_TYPES = Object.freeze(
  new Set(['FINDING', 'ARTIFACT', 'METRIC', 'OBSERVATION']),
);

function computeSha256(data) {
  return crypto
    .createHash('sha256')
    .update(data || '', 'utf8')
    .digest('hex');
}

/**
 * Deep freezes an object and all nested properties recursively.
 * @param {any} obj
 * @returns {any}
 */
function deepFreeze(obj) {
  if (obj === null || typeof obj !== 'object' || Object.isFrozen(obj)) {
    return obj;
  }
  Object.freeze(obj);
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      deepFreeze(obj[key]);
    }
  }
  return obj;
}

/**
 * Deterministically sorts object keys for canonical JSON serialization.
 * @param {any} val
 * @returns {any}
 */
function canonicalizeJson(val) {
  if (val === null || typeof val !== 'object') {
    return val;
  }
  if (Array.isArray(val)) {
    return val.map(canonicalizeJson);
  }
  const sorted = {};
  for (const k of Object.keys(val).sort()) {
    sorted[k] = canonicalizeJson(val[k]);
  }
  return sorted;
}

/**
 * Normalizes line range representation into consistent object or string.
 * @param {string|number|{start:number, end:number}} range
 * @returns {{ start: number, end: number }|string|null}
 */
function normalizeLineRange(range) {
  if (!range) return null;
  if (
    typeof range === 'object' &&
    typeof range.start === 'number' &&
    typeof range.end === 'number'
  ) {
    return { start: range.start, end: range.end };
  }
  if (typeof range === 'number') {
    return { start: range, end: range };
  }
  if (typeof range === 'string') {
    const trimmed = range.trim();
    const dashMatch = trimmed.match(/^(\d+)\s*[-:]\s*(\d+)$/);
    if (dashMatch) {
      return { start: parseInt(dashMatch[1], 10), end: parseInt(dashMatch[2], 10) };
    }
    const singleMatch = trimmed.match(/^(\d+)$/);
    if (singleMatch) {
      const num = parseInt(singleMatch[1], 10);
      return { start: num, end: num };
    }
    return trimmed;
  }
  return null;
}

class EvidenceSession {
  /**
   * @param {string} sessionId
   * @param {EvidenceBus} bus
   */
  constructor(sessionId, bus) {
    this.sessionId = sessionId;
    this.bus = bus;
  }

  recordFinding(task, finding) {
    return this.bus.recordFinding(this.sessionId, task, finding);
  }

  recordArtifact(task, artifact) {
    return this.bus.recordArtifact(this.sessionId, task, artifact);
  }

  recordMetric(task, name, value, metadata) {
    return this.bus.recordMetric(this.sessionId, task, name, value, metadata);
  }

  recordObservation(task, observation) {
    return this.bus.recordObservation(this.sessionId, task, observation);
  }

  subscribe(listener) {
    return this.bus.subscribe(this.sessionId, listener);
  }

  admitToLedger(eventIdOrItem, admissionOptions = {}) {
    return this.bus.admitGovernedEvidence(this.sessionId, eventIdOrItem, admissionOptions);
  }

  markTaskFailure(taskId, reason = 'Task execution failed') {
    return this.bus.markTaskFailure(this.sessionId, taskId, reason);
  }

  invalidateStaleCandidates(activeCandidateDigest) {
    return this.bus.invalidateStaleCandidates(this.sessionId, activeCandidateDigest);
  }

  cancel(reason = 'Session cancelled') {
    return this.bus.cancelSession(this.sessionId, reason);
  }

  dispose() {
    return this.bus.disposeSession(this.sessionId);
  }

  getState() {
    return this.bus.getSessionState(this.sessionId);
  }

  query(filters = {}) {
    return this.bus.query({ ...filters, sessionId: this.sessionId });
  }

  getFindings(options = {}) {
    return this.bus.getFindings(this.sessionId, options);
  }

  getArtifacts(options = {}) {
    return this.bus.getArtifacts(this.sessionId, options);
  }

  getMetrics(options = {}) {
    return this.bus.getMetrics(this.sessionId, options);
  }

  getEphemeralObservations(options = {}) {
    return this.bus.getEphemeralObservations(this.sessionId, options);
  }

  getAdmittedEvidence() {
    return this.bus.getAdmittedEvidence(this.sessionId);
  }

  clear() {
    this.bus.clearSession(this.sessionId);
  }
}

class EvidenceBus {
  constructor(options = {}) {
    /** @type {Map<string, Array<Object>>} sessionId -> event list */
    this._sessions = new Map();
    /** @type {Map<string, { byType: Map<string, Array<Object>>, byTaskId: Map<string, Array<Object>> }>} */
    this._indexes = new Map();
    /** @type {Map<string, { state: string, reason: string|null, updatedAt: number }>} */
    this._sessionStates = new Map();
    /** @type {Map<string, Set<Function>>} */
    this._subscribers = new Map();
    /** @type {Set<Function>} */
    this._globalSubscribers = new Set();
    /** @type {Map<string, Set<string>>} sessionId -> Set<taskId> */
    this._failedTasks = new Map();
    /** @type {Set<string>} */
    this._staleCandidateDigests = new Set();
    /** @type {Map<string, Map<string, Object>>} sessionId -> (eventId -> admitted record) */
    this._admittedEvidence = new Map();

    this.workspaceRoot = options.workspaceRoot || null;
    this.ledger =
      options.ledger ||
      (!options.disableLedger && options.workspaceRoot
        ? new TribunalLedger({ workspaceRoot: options.workspaceRoot, ledgerDir: options.ledgerDir })
        : null);
    this.strictLedger = options.strictLedger === true;
    this.lastLedgerError = null;
  }

  attachLedger(ledger) {
    this.ledger = ledger;
    return this;
  }

  _ensureSessionState(sessionId, { allowCancelled = false } = {}) {
    const existing = this._sessionStates.get(sessionId);
    if (existing) {
      if (existing.state === 'DISPOSED') {
        throw new Error(`EVIDENCE_BUS_ERROR: Session "${sessionId}" has already been disposed.`);
      }
      if (!allowCancelled && existing.state === 'CANCELLED') {
        throw new Error(
          `EVIDENCE_BUS_ERROR: Session "${sessionId}" was cancelled (${existing.reason || 'aborted'}); refusing new evidence.`,
        );
      }
      return existing;
    }
    const created = { state: 'ACTIVE', reason: null, updatedAt: Date.now() };
    this._sessionStates.set(sessionId, created);
    return created;
  }

  _ensureSessionBuckets(sessionId) {
    if (!this._sessions.has(sessionId)) {
      this._sessions.set(sessionId, []);
    }
    if (!this._indexes.has(sessionId)) {
      this._indexes.set(sessionId, { byType: new Map(), byTaskId: new Map() });
    }
    return {
      list: this._sessions.get(sessionId),
      idx: this._indexes.get(sessionId),
    };
  }

  /**
   * Subscribes to newly emitted events (optionally scoped to a specific sessionId).
   * Returns an unsubscribe callback.
   */
  subscribe(sessionIdOrListener, maybeListener) {
    const isGlobal = typeof sessionIdOrListener === 'function';
    const listener = isGlobal ? sessionIdOrListener : maybeListener;
    if (typeof listener !== 'function') {
      throw new Error('EVIDENCE_BUS_ERROR: Subscriber listener must be a function.');
    }
    if (isGlobal) {
      this._globalSubscribers.add(listener);
      return () => this._globalSubscribers.delete(listener);
    }
    const sessionId = String(sessionIdOrListener || '');
    if (!sessionId) {
      throw new Error('EVIDENCE_BUS_ERROR: sessionId must be non-empty when subscribing.');
    }
    if (this._sessionStates.get(sessionId)?.state === 'DISPOSED') {
      throw new Error(`EVIDENCE_BUS_ERROR: Cannot subscribe to disposed session "${sessionId}".`);
    }
    if (!this._subscribers.has(sessionId)) {
      this._subscribers.set(sessionId, new Set());
    }
    this._subscribers.get(sessionId).add(listener);
    return () => {
      const set = this._subscribers.get(sessionId);
      if (set) set.delete(listener);
    };
  }

  /**
   * Creates a session-isolated interface.
   * @param {string} [sessionId]
   * @returns {EvidenceSession}
   */
  createSession(sessionId) {
    const id = sessionId || `sess_${crypto.randomBytes(8).toString('hex')}`;
    this._ensureSessionState(id, { allowCancelled: true });
    this._ensureSessionBuckets(id);
    return new EvidenceSession(id, this);
  }

  getSessionState(sessionId) {
    return this._sessionStates.get(sessionId)?.state || (this._sessions.has(sessionId) ? 'ACTIVE' : 'UNKNOWN');
  }

  markTaskFailure(sessionId, taskId, reason = 'Task execution failed') {
    if (!sessionId || !taskId) return false;
    if (!this._failedTasks.has(sessionId)) {
      this._failedTasks.set(sessionId, new Map());
    }
    this._failedTasks.get(sessionId).set(taskId, reason);
    return true;
  }

  invalidateCandidate(candidateDigest) {
    if (typeof candidateDigest === 'string' && candidateDigest.trim()) {
      this._staleCandidateDigests.add(candidateDigest.trim());
    }
  }

  invalidateStaleCandidates(sessionId, activeCandidateDigest) {
    const events = this._sessions.get(sessionId) || [];
    let staleCount = 0;
    for (const ev of events) {
      if (
        ev.candidateDigest &&
        activeCandidateDigest &&
        ev.candidateDigest !== activeCandidateDigest
      ) {
        this._staleCandidateDigests.add(ev.candidateDigest);
        staleCount++;
      }
    }
    return staleCount;
  }

  cancelSession(sessionId, reason = 'Session cancelled') {
    if (!sessionId || typeof sessionId !== 'string') {
      throw new Error('EVIDENCE_BUS_ERROR: sessionId must be a non-empty string.');
    }
    const cur = this._sessionStates.get(sessionId);
    if (cur && cur.state === 'DISPOSED') {
      throw new Error(`EVIDENCE_BUS_ERROR: Cannot cancel disposed session "${sessionId}".`);
    }
    this._sessionStates.set(sessionId, {
      state: 'CANCELLED',
      reason: String(reason || 'Session cancelled'),
      updatedAt: Date.now(),
    });
    return true;
  }

  disposeSession(sessionId) {
    if (!sessionId || typeof sessionId !== 'string') return false;
    this._sessions.delete(sessionId);
    this._indexes.delete(sessionId);
    this._subscribers.delete(sessionId);
    this._failedTasks.delete(sessionId);
    this._admittedEvidence.delete(sessionId);
    this._sessionStates.set(sessionId, {
      state: 'DISPOSED',
      reason: 'Session disposed',
      updatedAt: Date.now(),
    });
    return true;
  }

  /**
   * Appends an immutable observation item to a session.
   * Ephemeral observations/metrics never block on disk ledger I/O and direct emit()
   * NEVER produces `authoritative: true`; durable ledger admission via
   * `admitGovernedEvidence()` is mandatory before any observation becomes authoritative.
   *
   * @param {string} sessionId
   * @param {Object} rawItem
   * @returns {Object} Sealed evidence item with provenance
   */
  emit(sessionId, rawItem) {
    if (!sessionId || typeof sessionId !== 'string') {
      throw new Error('EVIDENCE_BUS_ERROR: sessionId must be a non-empty string.');
    }
    if (!rawItem || typeof rawItem !== 'object') {
      throw new Error('EVIDENCE_BUS_ERROR: Evidence item must be an object.');
    }
    this._ensureSessionState(sessionId);

    const type =
      rawItem.type && VALID_EVIDENCE_TYPES.has(rawItem.type.toUpperCase())
        ? rawItem.type.toUpperCase()
        : 'OBSERVATION';
    const isEphemeral =
      type === 'METRIC' || type === 'OBSERVATION' || rawItem.ephemeral === true;
    const candidateDigest =
      typeof rawItem.candidateDigest === 'string' && rawItem.candidateDigest.trim()
        ? rawItem.candidateDigest.trim()
        : null;
    if (candidateDigest && this._staleCandidateDigests.has(candidateDigest)) {
      throw new Error(
        `EVIDENCE_BUS_ERROR: Candidate "${candidateDigest}" has already been invalidated as stale.`,
      );
    }

    const timestamp = rawItem.timestamp || Date.now();
    const id = rawItem.id || `ev_${crypto.randomBytes(8).toString('hex')}`;
    const taskId = rawItem.taskId || 'unknown_task';
    const agentId = rawItem.agentId || 'unknown_agent';
    const content =
      rawItem.content !== undefined ? rawItem.content : rawItem.description || rawItem.text || '';

    const lineRange = normalizeLineRange(rawItem.lineRange);
    const filePath =
      typeof rawItem.filePath === 'string' ? rawItem.filePath.replace(/\\/g, '/') : undefined;

    // Defensive clone of content and metadata to prevent external mutation leaks
    let clonedContent;
    try {
      clonedContent =
        typeof content === 'object' && content !== null
          ? JSON.parse(JSON.stringify(content))
          : content;
    } catch (_) {
      clonedContent = String(content);
    }

    let clonedMetadata;
    try {
      clonedMetadata =
        rawItem.metadata && typeof rawItem.metadata === 'object'
          ? JSON.parse(JSON.stringify(rawItem.metadata))
          : {};
    } catch (_) {
      clonedMetadata = {};
    }

    // Do NOT fabricate confidence=1.0 or authoritative=true on in-memory emissions
    const reportedConfidence =
      typeof rawItem.confidence === 'number' && Number.isFinite(rawItem.confidence)
        ? Math.max(0, Math.min(1, rawItem.confidence))
        : null;
    const verificationStatus = 'UNVERIFIED_ADVISORY';
    const authoritative = false;

    const canonicalPayload = canonicalizeJson({
      sessionId,
      taskId,
      agentId,
      type,
      category: rawItem.category || 'OTHER',
      severity: rawItem.severity || 'INFO',
      confidence: reportedConfidence !== null ? reportedConfidence : 0.0,
      reportedConfidence,
      verificationStatus,
      authoritative,
      filePath,
      lineRange,
      content: clonedContent,
      metadata: clonedMetadata,
      timestamp,
    });

    const provenanceHash = computeSha256(JSON.stringify(canonicalPayload));

    const sealed = deepFreeze({
      id,
      sessionId,
      taskId,
      agentId,
      type,
      evidenceTier: isEphemeral ? 'EPHEMERAL' : 'CANDIDATE_OBSERVATION',
      ephemeral: isEphemeral,
      category: rawItem.category || 'OTHER',
      severity: rawItem.severity || 'INFO',
      ...(filePath ? { filePath } : {}),
      ...(lineRange !== null ? { lineRange } : {}),
      ...(candidateDigest ? { candidateDigest } : {}),
      confidence: reportedConfidence !== null ? reportedConfidence : 0.0,
      reportedConfidence,
      verificationStatus,
      authoritative,
      admittedToLedger: false,
      ledgerEventId: null,
      content: clonedContent,
      metadata: clonedMetadata,
      provenanceHash,
      timestamp,
    });

    const { list, idx } = this._ensureSessionBuckets(sessionId);
    list.push(sealed);
    if (!idx.byType.has(type)) idx.byType.set(type, []);
    idx.byType.get(type).push(sealed);
    if (!idx.byTaskId.has(taskId)) idx.byTaskId.set(taskId, []);
    idx.byTaskId.get(taskId).push(sealed);

    // Bridge non-ephemeral candidate findings/artifacts asynchronously/advisory to configured ledger
    // while keeping ephemeral telemetry/metrics purely low-latency in-memory unless opted in.
    const shouldMirrorToLedger =
      this.ledger && (!isEphemeral || rawItem.persistEphemeralToLedger === true);
    if (shouldMirrorToLedger) {
      try {
        const isTelemetry = isEphemeral;
        this.ledger.appendEvent(
          {
            evidenceClass: isTelemetry ? 'TELEMETRY' : 'GOVERNED',
            domain: isTelemetry ? 'TELEMETRY' : 'EXECUTION',
            evidenceType: `BUS_${type}`,
            idempotencyKey: `bus:${sessionId}:${id}`,
            workspace: { workspaceId: this.ledger.workspaceId },
            context: { sessionId, taskId },
            execution: {
              executionMode: rawItem.executionMode || 'UNCONFIGURED',
              executionEnvironment: 'LOCAL_DEV',
              executionMethod: 'HEURISTIC',
              authoritative: false,
            },
            producer: {
              producerId: String(agentId || 'evidence-bus'),
              producerKind: isTelemetry ? 'TELEMETRY' : 'RUNTIME',
            },
            verification: {
              verificationStatus: 'UNVERIFIED_ADVISORY',
              verificationMethod: 'NONE',
              checkOutcome: 'NOT_APPLICABLE',
              reportedConfidence,
            },
            payload: {
              id,
              type,
              category: sealed.category,
              severity: sealed.severity,
              filePath: filePath || null,
              lineRange,
              content: clonedContent,
              metadata: clonedMetadata,
              provenanceHash,
            },
          },
          { allowDowngradeAdvisory: true },
        );
      } catch (ledgerErr) {
        this.lastLedgerError = ledgerErr ? ledgerErr.message : String(ledgerErr);
        const code = ledgerErr && ledgerErr.code;
        const fatal =
          this.strictLedger ||
          code === 'ERR_MANIFEST_CORRUPT' ||
          code === 'ERR_CORRUPT_LEDGER' ||
          code === 'ERR_SEGMENT_CORRUPT' ||
          code === 'ERR_EQUIVOCATION' ||
          code === 'ERR_CROSS_WORKSPACE_POLLUTION' ||
          code === 'ERR_LEDGER_QUOTA_EXCEEDED';
        if (fatal) {
          throw ledgerErr;
        }
        console.warn(`[evidence_bus] Advisory ledger mirror failed: ${this.lastLedgerError}`);
      }
    }

    const sessionSubs = this._subscribers.get(sessionId);
    if (sessionSubs && sessionSubs.size > 0) {
      for (const listener of sessionSubs) {
        try {
          listener(sealed);
        } catch (_) {}
      }
    }
    if (this._globalSubscribers.size > 0) {
      for (const listener of this._globalSubscribers) {
        try {
          listener(sealed);
        } catch (_) {}
      }
    }

    return sealed;
  }

  /**
   * Explicitly admits a non-stale, non-cancelled candidate observation into the durable
   * TribunalLedger as governed authoritative evidence. Throws fail-closed if no ledger is
   * attached, the session is cancelled/disposed, the task failed, candidate is stale, or
   * TribunalLedger rejects the authoritative proof.
   */
  admitGovernedEvidence(sessionId, eventIdOrItem, admissionOptions = {}) {
    if (!this.ledger) {
      throw new Error(
        'EVIDENCE_BUS_ERROR: Authoritative evidence promotion requires an attached durable TribunalLedger.',
      );
    }
    const sessState = this._sessionStates.get(sessionId);
    if (sessState && (sessState.state === 'DISPOSED' || sessState.state === 'CANCELLED')) {
      throw new Error(
        `EVIDENCE_BUS_ERROR: Cannot admit evidence from ${sessState.state.toLowerCase()} session "${sessionId}".`,
      );
    }
    const events = this._sessions.get(sessionId) || [];
    const item =
      typeof eventIdOrItem === 'string'
        ? events.find(e => e.id === eventIdOrItem)
        : eventIdOrItem;
    if (!item || typeof item !== 'object') {
      throw new Error('EVIDENCE_BUS_ERROR: Candidate evidence item not found in session.');
    }
    if (item.ephemeral) {
      throw new Error(
        'EVIDENCE_BUS_ERROR: Ephemeral telemetry/observations cannot be directly promoted without governed finding/check framing.',
      );
    }
    const failedMap = this._failedTasks.get(sessionId);
    if (failedMap && failedMap.has(item.taskId)) {
      throw new Error(
        `EVIDENCE_BUS_ERROR: Cannot admit evidence from failed/partial task "${item.taskId}".`,
      );
    }
    if (item.candidateDigest && this._staleCandidateDigests.has(item.candidateDigest)) {
      throw new Error(
        `EVIDENCE_BUS_ERROR: Stale candidate observation (${item.candidateDigest}) cannot be admitted.`,
      );
    }
    if (
      admissionOptions.expectedCandidateDigest &&
      item.candidateDigest &&
      item.candidateDigest !== admissionOptions.expectedCandidateDigest
    ) {
      throw new Error(
        `EVIDENCE_BUS_ERROR: Candidate digest mismatch (${item.candidateDigest} != ${admissionOptions.expectedCandidateDigest}).`,
      );
    }

    const execution = admissionOptions.execution || {
      executionMode: 'DETERMINISTIC_LOCAL',
      executionEnvironment: 'PRODUCTION_WORKSPACE',
      executionMethod: 'DETERMINISTIC_TOOL',
      authoritative: true,
    };
    const verification = admissionOptions.verification || {
      verificationStatus: 'VERIFIED',
      verificationMethod: 'DETERMINISTIC_CHECK',
      checkOutcome: 'PASSED',
      oracleDigest: admissionOptions.oracleDigest || item.provenanceHash,
    };

    const res = this.ledger.appendEvent(
      {
        evidenceClass: 'GOVERNED',
        domain: admissionOptions.domain || 'REVIEW',
        evidenceType: admissionOptions.evidenceType || `GOVERNED_${item.type}`,
        idempotencyKey: admissionOptions.idempotencyKey || `bus:admit:${sessionId}:${item.id}`,
        workspace: { workspaceId: this.ledger.workspaceId },
        context: {
          sessionId,
          taskId: item.taskId,
          ...(admissionOptions.reviewRunId ? { reviewRunId: admissionOptions.reviewRunId } : {}),
        },
        execution,
        producer: admissionOptions.producer || {
          producerId: String(item.agentId || 'evidence-bus'),
          producerKind: 'REVIEWER',
        },
        verification,
        payload: {
          sourceEventId: item.id,
          type: item.type,
          category: item.category,
          severity: item.severity,
          filePath: item.filePath || null,
          lineRange: item.lineRange || null,
          candidateDigest: item.candidateDigest || null,
          provenanceHash: item.provenanceHash,
          content: item.content,
        },
      },
      {
        trustedHandles: admissionOptions.trustedHandles,
      },
    );

    if (!res?.envelope?.execution?.authoritative) {
      throw new Error('EVIDENCE_BUS_ERROR: Durable ledger did not grant authoritative admission.');
    }

    const admittedRecord = deepFreeze({
      ...item,
      evidenceTier: 'GOVERNED_ADMITTED',
      verificationStatus: res.envelope.verification.verificationStatus,
      authoritative: true,
      admittedToLedger: true,
      ledgerEventId: res.eventId,
      ledgerDigest: res.eventDigest,
    });
    if (!this._admittedEvidence.has(sessionId)) {
      this._admittedEvidence.set(sessionId, new Map());
    }
    this._admittedEvidence.get(sessionId).set(item.id, admittedRecord);
    return admittedRecord;
  }

  /**
   * Records a validated AgentFinding into the session envelope.
   * @param {string} sessionId
   * @param {Object} task
   * @param {Object} finding
   * @returns {Object} Sealed evidence item
   */
  recordFinding(sessionId, task, finding) {
    return this.emit(sessionId, {
      type: 'FINDING',
      taskId: task.taskId,
      agentId: task.agentId,
      category: finding.category || 'CORRECTNESS',
      severity: finding.severity || 'MEDIUM',
      filePath: finding.filePath,
      lineRange: finding.lineRange,
      content: {
        findingId: finding.findingId,
        description: finding.description,
        evidence: finding.evidence,
      },
      confidence: finding.confidence,
      metadata: {
        findingId: finding.findingId,
      },
    });
  }

  /**
   * Records an artifact output into the session envelope.
   * @param {string} sessionId
   * @param {Object} task
   * @param {Object} artifact
   * @returns {Object} Sealed evidence item
   */
  recordArtifact(sessionId, task, artifact) {
    return this.emit(sessionId, {
      type: 'ARTIFACT',
      taskId: task.taskId,
      agentId: task.agentId,
      category: artifact.category || 'ARTIFACT',
      filePath: artifact.filePath || artifact.path,
      content: artifact.content || artifact.description || artifact,
      metadata: artifact.metadata || {},
    });
  }

  /**
   * Records an execution metric.
   * @param {string} sessionId
   * @param {Object} task
   * @param {string} name
   * @param {number} value
   * @param {Object} [metadata]
   * @returns {Object}
   */
  recordMetric(sessionId, task, name, value, metadata = {}) {
    return this.emit(sessionId, {
      type: 'METRIC',
      taskId: task.taskId,
      agentId: task.agentId,
      category: 'TELEMETRY',
      content: { name, value },
      metadata,
    });
  }

  /**
   * Records an arbitrary observation.
   * @param {string} sessionId
   * @param {Object} task
   * @param {string|Object} observation
   * @returns {Object}
   */
  recordObservation(sessionId, task, observation) {
    return this.emit(sessionId, {
      type: 'OBSERVATION',
      taskId: task.taskId,
      agentId: task.agentId,
      content: observation,
    });
  }

  /**
   * Queries events within a session or globally.
   *
   * @param {Object} filters
   * @param {string} [filters.sessionId]
   * @param {string} [filters.agentId]
   * @param {string} [filters.taskId]
   * @param {string} [filters.type]
   * @param {string} [filters.category]
   * @param {string} [filters.severity]
   * @param {string} [filters.filePath]
   * @param {number} [filters.minConfidence]
   * @returns {Array<Object>}
   */
  query(filters = {}) {
    let pool = [];
    const upperType = filters.type ? filters.type.toUpperCase() : null;
    if (filters.sessionId) {
      const idx = this._indexes.get(filters.sessionId);
      if (idx && upperType && idx.byType.has(upperType)) {
        pool = idx.byType.get(upperType);
      } else if (idx && filters.taskId && idx.byTaskId.has(filters.taskId)) {
        pool = idx.byTaskId.get(filters.taskId);
      } else {
        pool = this._sessions.get(filters.sessionId) || [];
      }
    } else if (upperType) {
      for (const idx of this._indexes.values()) {
        const subset = idx.byType.get(upperType);
        if (subset) pool.push(...subset);
      }
    } else {
      for (const sessionEvents of this._sessions.values()) {
        pool.push(...sessionEvents);
      }
    }

    const includeStale = filters.includeStale === true;
    const includeFailed = filters.includeFailed === true;

    return pool.filter(item => {
      if (filters.agentId && item.agentId !== filters.agentId) return false;
      if (filters.taskId && item.taskId !== filters.taskId) return false;
      if (upperType && item.type !== upperType) return false;
      if (filters.category && item.category !== filters.category.toUpperCase()) return false;
      if (filters.severity && item.severity !== filters.severity.toUpperCase()) return false;
      if (filters.ephemeralOnly && !item.ephemeral) return false;
      if (filters.excludeEphemeral && item.ephemeral) return false;
      if (!includeStale && item.candidateDigest && this._staleCandidateDigests.has(item.candidateDigest)) {
        return false;
      }
      if (!includeFailed && !item.ephemeral && this._failedTasks.get(item.sessionId)?.has(item.taskId)) {
        return false;
      }
      if (filters.filePath) {
        const norm = filters.filePath.replace(/\\/g, '/');
        if (!item.filePath || item.filePath.toLowerCase() !== norm.toLowerCase()) return false;
      }
      if (typeof filters.minConfidence === 'number' && item.confidence < filters.minConfidence) {
        return false;
      }
      return true;
    });
  }

  getFindings(sessionId, options = {}) {
    return this.query({ ...options, sessionId, type: 'FINDING' });
  }

  getArtifacts(sessionId, options = {}) {
    return this.query({ ...options, sessionId, type: 'ARTIFACT' });
  }

  getMetrics(sessionId, options = {}) {
    return this.query({ ...options, sessionId, type: 'METRIC' });
  }

  getEphemeralObservations(sessionId, options = {}) {
    return this.query({ ...options, sessionId, ephemeralOnly: true });
  }

  getAdmittedEvidence(sessionId) {
    if (sessionId) {
      const m = this._admittedEvidence.get(sessionId);
      return m ? Array.from(m.values()) : [];
    }
    const all = [];
    for (const m of this._admittedEvidence.values()) {
      all.push(...m.values());
    }
    return all;
  }

  clearSession(sessionId) {
    this._sessions.delete(sessionId);
    this._indexes.delete(sessionId);
    this._failedTasks.delete(sessionId);
    this._admittedEvidence.delete(sessionId);
    this._sessionStates.delete(sessionId);
  }

  clearAll() {
    this._sessions.clear();
    this._indexes.clear();
    this._sessionStates.clear();
    this._subscribers.clear();
    this._globalSubscribers.clear();
    this._failedTasks.clear();
    this._staleCandidateDigests.clear();
    this._admittedEvidence.clear();
  }
}

module.exports = {
  EvidenceBus,
  EvidenceSession,
  VALID_EVIDENCE_TYPES,
  normalizeLineRange,
  deepFreeze,
  canonicalizeJson,
};
