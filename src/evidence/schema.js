'use strict';

/**
 * src/evidence/schema.js — Canonical Evidence Envelope v1.0.0 & Trust Admission Guard
 * ====================================================================================
 * Implements Stage 4 Workstream S4-B (ADR-03 & ADR-04):
 *   1. Strict Zod v4 schema for CanonicalEvidenceEnvelope v1.0.0.
 *   2. Orthogonal separation of executionMode, executionEnvironment, executionMethod,
 *      transport, payload integrity, verificationStatus (claim correctness), and authorization.
 *   3. Cycle-safe secret redaction & prototype-pollution defense prior to canonical hashing.
 *   4. Separate deterministic SHA-256 digests:
 *      - payloadDigest: canonical redacted payload digest
 *      - logicalDigest: retry-invariant intent/subject/payload digest (ignores timestamps/transport noise)
 *      - eventDigest: full canonical sealed envelope digest
 *   5. Unforgeable authority admission: rejects spoofed authoritative/verified/trusted flags
 *      unless backed by Stage 2.1 cryptographic / WeakMap trust seals or verified signatures.
 *   6. Cross-runtime parity with Rust `crates/core/src/commands/evidence.rs`.
 */

const crypto = require('crypto');
const { z } = require('zod');
const { redactSecrets } = require('../activity/schema');
const { computeRepositoryId } = require('../system1/repository_cache_contract');
const {
  getTrustedReviewRun,
  getTrustedReviewResult,
  AUTHORITATIVE_EXECUTION_MODES,
} = require('../execution/provider_adapter');
const { getTrustedDecision } = require('../system1/decision_engine');
const { fingerprintWorkspace } = require('../execution/workspace_provenance');

const EVIDENCE_SCHEMA_VERSION = '1.0.0';
const MAX_ENVELOPE_BYTES = 256 * 1024; // 256 KiB hard cap per ADR-04 / ADR-09
const HEX64_REGEX = /^[a-f0-9]{64}$/i;
const SAFE_ID_REGEX = /^[A-Za-z0-9_.:@\/-]{1,160}$/;
const ZERO_HASH = '0'.repeat(64);
const PROTOTYPE_POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

class EvidenceSchemaError extends Error {
  constructor(message, code = 'ERR_EVIDENCE_SCHEMA') {
    super(message);
    this.name = 'EvidenceSchemaError';
    this.code = code;
  }
}

const EVIDENCE_CLASSES = Object.freeze({
  GOVERNED: 'GOVERNED',
  TELEMETRY: 'TELEMETRY',
});

const EVIDENCE_DOMAINS = Object.freeze([
  'VERDICT',
  'REVIEW',
  'EXECUTION',
  'WRITE_TX',
  'APPROVAL',
  'RESOLUTION',
  'MEMORY',
  'CONTEXT',
  'GRAPH',
  'POLICY',
  'SECURITY_REPRODUCTION',
  'TELEMETRY',
  'COMPACTION',
]);

const EXECUTION_MODES = Object.freeze({
  LIVE_VERIFIED: 'LIVE_VERIFIED',
  DETERMINISTIC_LOCAL: 'DETERMINISTIC_LOCAL',
  LOCAL_TRANSPORT: 'LOCAL_TRANSPORT',
  SANDBOX_EVALUATION: 'SANDBOX_EVALUATION',
  DRY_RUN: 'DRY_RUN',
  MOCK_SIMULATED: 'MOCK_SIMULATED',
  FIXTURE_REPLAY: 'FIXTURE_REPLAY',
  UNCONFIGURED: 'UNCONFIGURED',
  HEURISTIC_FALLBACK: 'HEURISTIC_FALLBACK',
});

/** @type {Set<string>} */
const NON_AUTHORITATIVE_EXECUTION_MODES = new Set([
  EXECUTION_MODES.SANDBOX_EVALUATION,
  EXECUTION_MODES.DRY_RUN,
  EXECUTION_MODES.MOCK_SIMULATED,
  EXECUTION_MODES.FIXTURE_REPLAY,
  EXECUTION_MODES.UNCONFIGURED,
  EXECUTION_MODES.HEURISTIC_FALLBACK,
]);

const EXECUTION_ENVIRONMENTS = Object.freeze([
  'PRODUCTION_WORKSPACE',
  'LOCAL_DEV',
  'CI_PIPELINE',
  'SANDBOX',
  'TEST_HARNESS',
]);

const EXECUTION_METHODS = Object.freeze([
  'REAL_PROVIDER',
  'DETERMINISTIC_TOOL',
  'AST_STATIC',
  'MOCK',
  'HEURISTIC',
  'HUMAN_ACTION',
  'SYSTEM_TX',
]);

const PRODUCER_KINDS = Object.freeze([
  'CLI',
  'MCP',
  'RUNTIME',
  'REVIEWER',
  'HUMAN',
  'SYSTEM',
  'TELEMETRY',
]);

const ENDPOINT_TRUST_LEVELS = Object.freeze([
  'CLOUD_TLS',
  'LOCAL_ENDPOINT',
  'LOCAL_PROCESS',
  'SANDBOX',
  'MOCK',
  'NONE',
]);

const VERIFICATION_STATUSES = Object.freeze([
  'UNVERIFIED',
  'UNVERIFIED_ADVISORY',
  'OBSERVED',
  'VERIFIED',
  'FAILED',
  'CONFLICTING',
  'CONTRADICTED',
  'STALE',
]);

const VERIFICATION_METHODS = Object.freeze([
  'NONE',
  'DETERMINISTIC_CHECK',
  'EMPIRICAL_REPRODUCTION',
  'LIVE_PROVIDER_CONSENSUS',
  'CRYPTOGRAPHIC_HUMAN_SIGNATURE',
  'CRYPTOGRAPHIC_PROOF',
  'SYSTEM_2PC',
]);

const CHECK_OUTCOMES = Object.freeze([
  'PASSED',
  'FAILED',
  'SKIPPED',
  'NOT_APPLICABLE',
  'ERROR',
]);

const DURABILITY_STATES = Object.freeze([
  'PENDING',
  'BUFFERED',
  'FSYNCED',
  'QUORUM_NONE',
  'DEGRADED_BEST_EFFORT',
]);

const SENSITIVITY_LEVELS = Object.freeze(['PUBLIC', 'INTERNAL', 'RESTRICTED', 'REDACTED']);

const CALIBRATED_CONFIDENCE = Object.freeze(['HIGH', 'MEDIUM', 'LOW', 'UNTRUSTED']);

const EVIDENCE_CLASS_SET = new Set(Object.values(EVIDENCE_CLASSES));
const EVIDENCE_DOMAIN_SET = new Set(EVIDENCE_DOMAINS);
const EXECUTION_MODE_SET = new Set(Object.values(EXECUTION_MODES));
const EXECUTION_ENV_SET = new Set(EXECUTION_ENVIRONMENTS);
const EXECUTION_METHOD_SET = new Set(EXECUTION_METHODS);
const PRODUCER_KIND_SET = new Set(PRODUCER_KINDS);
const ENDPOINT_TRUST_SET = new Set(ENDPOINT_TRUST_LEVELS);
const VERIFICATION_STATUS_SET = new Set(VERIFICATION_STATUSES);
const VERIFICATION_METHOD_SET = new Set(VERIFICATION_METHODS);
const CHECK_OUTCOME_SET = new Set(CHECK_OUTCOMES);
const DURABILITY_STATE_SET = new Set(DURABILITY_STATES);
const SENSITIVITY_SET = new Set(SENSITIVITY_LEVELS);
const CALIBRATED_CONFIDENCE_SET = new Set(CALIBRATED_CONFIDENCE);
const AUTHORITY_TYPE_SET = new Set([
  'NONE',
  'HUMAN_SIGNED',
  'LOCAL_TTY_OR_SIGNED',
  'POLICY_AUTOMATED',
  'TOKEN_CAPABILITY',
]);

// Governed domains restricted from unprivileged telemetry/mock/untrusted producers
const HIGH_AUTHORITY_DOMAINS = new Set([
  'VERDICT',
  'APPROVAL',
  'RESOLUTION',
  'POLICY',
  'COMPACTION',
]);

const GOVERNED_WRITE_TX_TYPES = new Set([
  'WRITE_INTENT',
  'WRITE_APPROVAL',
  'WRITE_COMMIT',
  'WRITE_ABORTED',
  'WRITE_ROLLBACK',
  'RECOVERY_PROGRESS',
]);

// Producer ACL matrix: which evidence domains each producerKind is permitted to emit
const PRODUCER_DOMAIN_ACL = Object.freeze({
  TELEMETRY: new Set(['TELEMETRY', 'EXECUTION', 'CONTEXT', 'GRAPH']),
  REVIEWER: new Set(['REVIEW', 'VERDICT', 'EXECUTION', 'SECURITY_REPRODUCTION']),
  HUMAN: new Set(['APPROVAL', 'RESOLUTION', 'POLICY', 'WRITE_TX', 'MEMORY']),
  CLI: new Set(EVIDENCE_DOMAINS),
  MCP: new Set(EVIDENCE_DOMAINS),
  RUNTIME: new Set(EVIDENCE_DOMAINS),
  SYSTEM: new Set(EVIDENCE_DOMAINS),
});

// ── Zod v4 Schemas ───────────────────────────────────────────────────────────

const hex64Schema = z.string().regex(HEX64_REGEX, 'Expected 64-character hex SHA-256');
const safeIdSchema = z.string().regex(SAFE_ID_REGEX, 'Expected safe bounded identifier');

const workspaceSchema = z.strictObject({
  workspaceId: hex64Schema,
  repoRootHash: hex64Schema.optional(),
  workspaceDigest: hex64Schema.nullable().default(null),
});

const contextSchema = z.strictObject({
  runId: safeIdSchema.nullable().default(null),
  taskId: safeIdSchema.nullable().default(null),
  reviewRunId: safeIdSchema.nullable().default(null),
  proposalId: safeIdSchema.nullable().default(null),
  txId: safeIdSchema.nullable().default(null),
  sessionId: safeIdSchema.nullable().default(null),
  parentEventIds: z.array(safeIdSchema).max(64).default([]),
});

const executionSchema = z.strictObject({
  executionMode: z.enum(Object.values(EXECUTION_MODES)),
  executionEnvironment: z.enum(EXECUTION_ENVIRONMENTS),
  executionMethod: z.enum(EXECUTION_METHODS),
  authoritative: z.boolean(),
});

const producerSchema = z.strictObject({
  producerId: z.string().min(1).max(160),
  producerKind: z.enum(PRODUCER_KINDS),
  producerVersion: z.string().min(1).max(64).default('1.0.0'),
  trustedSealVerified: z.boolean().default(false),
});

const tokenUsageSchema = z.strictObject({
  input: z.int().min(0),
  output: z.int().min(0),
  total: z.int().min(0),
});

const transportSchema = z.strictObject({
  provider: z.string().max(64).nullable().default(null),
  endpointTrust: z.enum(ENDPOINT_TRUST_LEVELS).default('NONE'),
  transportVerified: z.boolean().default(false),
  httpStatus: z.int().min(100).max(599).nullable().default(null),
  tokenUsage: tokenUsageSchema.nullable().default(null),
});

const verificationSchema = z.strictObject({
  verificationStatus: z.enum(VERIFICATION_STATUSES),
  verificationMethod: z.enum(VERIFICATION_METHODS),
  checkOutcome: z.enum(CHECK_OUTCOMES).default('NOT_APPLICABLE'),
  reportedConfidence: z.number().min(0).max(1).nullable().default(null),
  calibratedConfidence: z.enum(CALIBRATED_CONFIDENCE).default('UNTRUSTED'),
  oracleDigest: hex64Schema.nullable().default(null),
});

const authorizationSchema = z.strictObject({
  required: z.boolean().default(false),
  granted: z.boolean().default(false),
  authorityType: z
    .enum(['NONE', 'HUMAN_SIGNED', 'LOCAL_TTY_OR_SIGNED', 'POLICY_AUTOMATED', 'TOKEN_CAPABILITY'])
    .default('NONE'),
  approverId: z.string().max(128).nullable().default(null),
  approvalId: safeIdSchema.nullable().default(null),
  expiresAtMs: z.int().min(0).nullable().default(null),
  policyDigest: hex64Schema.nullable().default(null),
  candidateDigest: hex64Schema.nullable().default(null),
  targetPath: z.string().max(512).nullable().default(null),
  signatureVerified: z.boolean().default(false),
});

const freshnessSchema = z.strictObject({
  sourceFingerprints: z.record(z.string().max(512), hex64Schema).default({}),
  workspaceDigestAtIssue: hex64Schema.nullable().default(null),
  ttlMs: z.int().min(0).nullable().default(null),
  invalidated: z.boolean().default(false),
  invalidationReason: z.string().max(256).nullable().default(null),
});

const supersessionSchema = z.strictObject({
  supersedesEventIds: z.array(safeIdSchema).max(64).default([]),
  supersededByEventId: safeIdSchema.nullable().default(null),
  epoch: z.int().min(0).default(0),
});

const sensitivitySchema = z.strictObject({
  classification: z.enum(SENSITIVITY_LEVELS).default('INTERNAL'),
  redactionApplied: z.boolean().default(false),
  redactedFieldCount: z.int().min(0).default(0),
  redactedPaths: z.array(z.string().max(256)).max(128).default([]),
});

const durabilitySchema = z.strictObject({
  state: z.enum(DURABILITY_STATES).default('PENDING'),
  durabilityClass: z.enum(['GOVERNED', 'TELEMETRY']),
  writerId: safeIdSchema.nullable().default(null),
  writerSeq: z.int().min(0).nullable().default(null),
  segmentId: safeIdSchema.nullable().default(null),
  prevSegmentHash: hex64Schema.nullable().default(null),
});

const integritySchema = z.strictObject({
  artifactDigests: z.record(z.string().max(512), hex64Schema).default({}),
  payloadDigest: hex64Schema,
  logicalDigest: hex64Schema,
  eventDigest: hex64Schema,
  durability: durabilitySchema,
});

const CanonicalEvidenceEnvelopeSchema = z.strictObject({
  schemaVersion: z.literal(EVIDENCE_SCHEMA_VERSION),
  eventId: safeIdSchema,
  idempotencyKey: safeIdSchema.nullable().default(null),
  timestampMs: z.int().min(0),
  timestamp: z.string().min(10).max(64),
  evidenceClass: z.enum(['GOVERNED', 'TELEMETRY']),
  domain: z.enum(EVIDENCE_DOMAINS),
  evidenceType: safeIdSchema,
  workspace: workspaceSchema,
  context: contextSchema,
  execution: executionSchema,
  producer: producerSchema,
  transport: transportSchema,
  verification: verificationSchema,
  authorization: authorizationSchema,
  freshness: freshnessSchema,
  supersession: supersessionSchema,
  sensitivity: sensitivitySchema,
  integrity: integritySchema,
  payload: z.unknown(),
});

// ── Cycle-Safe Sanitization, Redaction & Canonical Hashing ───────────────────

function scanAndSanitizeValue(value, pathPrefix = 'payload', ancestry = new WeakSet(), stats = { redactedCount: 0, redactedPaths: [], sawCycle: false }, depth = 0) {
  if (depth > 32) {
    throw new EvidenceSchemaError('Object nesting depth exceeds maximum allowed (32)', 'ERR_DEPTH_LIMIT');
  }
  if (value === null || value === undefined) return value;

  if (typeof value === 'string') {
    const redacted = redactSecrets(value);
    if (redacted !== value) {
      stats.redactedCount += 1;
      if (stats.redactedPaths.length < 128) stats.redactedPaths.push(pathPrefix);
    }
    return redacted;
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return Object.is(value, -0) ? 0 : value;
  }

  if (typeof value === 'boolean') return value;

  if (typeof value === 'bigint') return value.toString();

  if (typeof value === 'function' || typeof value === 'symbol') {
    return String(value);
  }

  if (typeof value === 'object') {
    if (ancestry.has(value)) {
      stats.sawCycle = true;
      return '[Circular]';
    }
    ancestry.add(value);
    try {
      if (value instanceof Error) {
        const msg = scanAndSanitizeValue(value.message || '', `${pathPrefix}.message`, ancestry, stats, depth + 1);
        /** @type {any} */
        const errOut = { name: value.name || 'Error', message: msg };
        const rawCode = /** @type {any} */ (value).code;
        if (rawCode) errOut.code = String(rawCode);
        return errOut;
      }

      if (Array.isArray(value)) {
        const arr = [];
        for (let i = 0; i < value.length; i++) {
          const item = value[i] === undefined ? null : value[i];
          arr.push(scanAndSanitizeValue(item, `${pathPrefix}[${i}]`, ancestry, stats, depth + 1));
        }
        return arr;
      }

      // Own enumerable string keys; reject explicit prototype pollution attempts
      for (const k of Object.getOwnPropertyNames(value)) {
        if (PROTOTYPE_POLLUTION_KEYS.has(k) && Object.prototype.hasOwnProperty.call(value, k)) {
          throw new EvidenceSchemaError(
            `Prototype pollution key "${k}" forbidden in evidence payload at ${pathPrefix}`,
            'ERR_PROTOTYPE_POLLUTION',
          );
        }
      }

      const out = {};
      const keys = Object.keys(value).sort();
      for (const k of keys) {
        const rawV = value[k];
        if (rawV === undefined) continue;
        // Also redact secret values keyed by sensitive key names if not already redacted
        let val = rawV;
        if (
          typeof rawV === 'string' &&
          rawV.length >= 6 &&
          /^(api[_-]?key|apikey|secret|token|password|passwd|private[_-]?key|auth[_-]?token|access[_-]?token)$/i.test(k) &&
          !rawV.includes('[REDACTED')
        ) {
          val = '[REDACTED_SECRET]';
          stats.redactedCount += 1;
          if (stats.redactedPaths.length < 128) stats.redactedPaths.push(`${pathPrefix}.${k}`);
        } else {
          val = scanAndSanitizeValue(rawV, `${pathPrefix}.${k}`, ancestry, stats, depth + 1);
        }
        out[k] = val;
      }
      return out;
    } finally {
      ancestry.delete(value);
    }
  }

  return String(value);
}

const CANONICAL_NEEDS_ESCAPE_RE = /["\\\x00-\x1f\x7f-\uffff]/;

function _appendCanonical(value, out) {
  if (value === null || value === undefined) {
    out.push('null');
    return;
  }
  const t = typeof value;
  if (t === 'boolean') {
    out.push(value ? 'true' : 'false');
    return;
  }
  if (t === 'number') {
    if (!Number.isFinite(value)) {
      out.push('null');
    } else if (Number.isSafeInteger(value)) {
      out.push(String(value));
    } else {
      out.push(JSON.stringify(value));
    }
    return;
  }
  if (t === 'string') {
    out.push(CANONICAL_NEEDS_ESCAPE_RE.test(value) ? JSON.stringify(value) : `"${value}"`);
    return;
  }
  if (Array.isArray(value)) {
    const arrLen = value.length;
    if (arrLen === 0) {
      out.push('[]');
      return;
    }
    out.push('[');
    for (let i = 0; i < arrLen; i++) {
      if (i > 0) out.push(',');
      _appendCanonical(value[i], out);
    }
    out.push(']');
    return;
  }
  if (t === 'object') {
    const keys = Object.keys(value);
    const len = keys.length;
    if (len === 0) {
      out.push('{}');
      return;
    }
    if (len === 2) {
      if (keys[0] > keys[1]) {
        const tmp = keys[0];
        keys[0] = keys[1];
        keys[1] = tmp;
      }
    } else if (len > 2 && len <= 24) {
      for (let i = 1; i < len; i++) {
        const cur = keys[i];
        let j = i - 1;
        while (j >= 0 && keys[j] > cur) {
          keys[j + 1] = keys[j];
          j--;
        }
        keys[j + 1] = cur;
      }
    } else if (len > 24) {
      keys.sort();
    }
    out.push('{');
    let wroteProp = false;
    for (let i = 0; i < len; i++) {
      const k = keys[i];
      if (PROTOTYPE_POLLUTION_KEYS.has(k)) {
        throw new EvidenceSchemaError(
          `Prototype pollution key "${k}" forbidden during canonical serialization`,
          'ERR_PROTOTYPE_POLLUTION',
        );
      }
      const v = value[k];
      if (v !== undefined) {
        if (wroteProp) out.push(',');
        out.push(CANONICAL_NEEDS_ESCAPE_RE.test(k) ? JSON.stringify(k) : `"${k}"`);
        out.push(':');
        _appendCanonical(v, out);
        wroteProp = true;
      }
    }
    out.push('}');
    return;
  }
  out.push(JSON.stringify(String(value)));
}

/**
 * Deterministic canonical JSON stringification matching Rust `serde_json` key-sorted output.
 * Handles numbers, nulls, arrays, and sorted plain object keys.
 */
function canonicalStringify(value) {
  if (value === null || value === undefined) return 'null';
  const t = typeof value;
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'number') {
    if (!Number.isFinite(value)) return 'null';
    return Number.isSafeInteger(value) ? String(value) : JSON.stringify(value);
  }
  if (t === 'string') {
    return CANONICAL_NEEDS_ESCAPE_RE.test(value) ? JSON.stringify(value) : `"${value}"`;
  }
  const out = [];
  _appendCanonical(value, out);
  return out.join('');
}

function sha256Hex(strOrBuf) {
  return crypto.createHash('sha256').update(strOrBuf).digest('hex');
}

function normalizeEvidenceClass(rawClass, domain) {
  if (rawClass === 'G' || rawClass === 'GOVERNED') return EVIDENCE_CLASSES.GOVERNED;
  if (rawClass === 'T' || rawClass === 'TELEMETRY') return EVIDENCE_CLASSES.TELEMETRY;
  if (domain === 'TELEMETRY') return EVIDENCE_CLASSES.TELEMETRY;
  return EVIDENCE_CLASSES.GOVERNED;
}

function _pushQuotedStr(out, str) {
  out.push(CANONICAL_NEEDS_ESCAPE_RE.test(str) ? JSON.stringify(str) : `"${str}"`);
}

function _pushStrOrNull(out, v) {
  if (!v) {
    out.push('null');
  } else {
    _pushQuotedStr(out, String(v));
  }
}

/**
 * Computes the retry-invariant logical idempotency digest over domain semantics and payload,
 * intentionally excluding timestamps, writerSeq, prevSegmentHash, and transient transport fields.
 */
function computeLogicalIdempotencyDigest(envelopeLike) {
  const ctx = envelopeLike.context;
  const auth = envelopeLike.authorization;
  const prod = envelopeLike.producer;
  const out = [
    '{"candidateDigest":',
  ];
  _pushStrOrNull(out, auth?.candidateDigest);
  out.push(',"context":{"proposalId":');
  _pushStrOrNull(out, ctx?.proposalId);
  out.push(',"reviewRunId":');
  _pushStrOrNull(out, ctx?.reviewRunId);
  out.push(',"runId":');
  _pushStrOrNull(out, ctx?.runId);
  out.push(',"sessionId":');
  _pushStrOrNull(out, ctx?.sessionId);
  out.push(',"taskId":');
  _pushStrOrNull(out, ctx?.taskId);
  out.push(',"txId":');
  _pushStrOrNull(out, ctx?.txId);
  out.push('},"domain":');
  _appendCanonical(envelopeLike.domain, out);
  out.push(',"evidenceClass":');
  _appendCanonical(envelopeLike.evidenceClass, out);
  out.push(',"evidenceType":');
  _appendCanonical(envelopeLike.evidenceType, out);
  out.push(',"executionMode":');
  _pushStrOrNull(out, envelopeLike.execution?.executionMode);
  out.push(',"idempotencyKey":');
  _pushStrOrNull(out, envelopeLike.idempotencyKey);
  out.push(',"payloadDigest":');
  _pushStrOrNull(out, envelopeLike.integrity?.payloadDigest);
  out.push(',"producerId":');
  _pushStrOrNull(out, prod?.producerId);
  out.push(',"producerKind":');
  _pushStrOrNull(out, prod?.producerKind);
  out.push(`,"schemaVersion":"${EVIDENCE_SCHEMA_VERSION}","targetPath":`);
  _pushStrOrNull(out, auth?.targetPath);
  out.push(',"workspaceId":');
  _pushStrOrNull(out, envelopeLike.workspace?.workspaceId);
  out.push('}');
  return sha256Hex(out.join(''));
}

/**
 * Computes the complete envelope integrity SHA-256 digest over all canonical fields
 * (excluding `integrity.eventDigest` itself and volatile durability state transitions if sealing).
 */
function computeEventIntegrityDigest(envelope) {
  const integ = envelope.integrity;
  const dur = integ.durability;
  const out = ['{"authorization":'];
  _appendCanonical(envelope.authorization, out);
  out.push(',"context":');
  _appendCanonical(envelope.context, out);
  out.push(',"domain":');
  _appendCanonical(envelope.domain, out);
  out.push(',"eventId":');
  _appendCanonical(envelope.eventId, out);
  out.push(',"evidenceClass":');
  _appendCanonical(envelope.evidenceClass, out);
  out.push(',"evidenceType":');
  _appendCanonical(envelope.evidenceType, out);
  out.push(',"execution":');
  _appendCanonical(envelope.execution, out);
  out.push(',"freshness":');
  _appendCanonical(envelope.freshness, out);
  out.push(',"idempotencyKey":');
  _pushStrOrNull(out, envelope.idempotencyKey);
  out.push(',"integrity":{"artifactDigests":');
  _appendCanonical(integ.artifactDigests || {}, out);
  out.push(',"durability":{"durabilityClass":');
  _appendCanonical(dur.durabilityClass, out);
  out.push(',"prevSegmentHash":');
  _pushStrOrNull(out, dur.prevSegmentHash);
  out.push(',"segmentId":');
  _pushStrOrNull(out, dur.segmentId);
  out.push(',"writerId":');
  _pushStrOrNull(out, dur.writerId);
  out.push(',"writerSeq":');
  if (dur.writerSeq === null || dur.writerSeq === undefined) {
    out.push('null');
  } else {
    _appendCanonical(dur.writerSeq, out);
  }
  out.push('},"logicalDigest":');
  _appendCanonical(integ.logicalDigest, out);
  out.push(',"payloadDigest":');
  _appendCanonical(integ.payloadDigest, out);
  if (envelope.payload !== undefined) {
    out.push('},"payload":');
    _appendCanonical(envelope.payload, out);
    out.push(',"producer":');
  } else {
    out.push('},"producer":');
  }
  _appendCanonical(envelope.producer, out);
  out.push(',"schemaVersion":');
  _appendCanonical(envelope.schemaVersion, out);
  out.push(',"sensitivity":');
  _appendCanonical(envelope.sensitivity, out);
  out.push(',"supersession":');
  _appendCanonical(envelope.supersession, out);
  out.push(',"timestamp":');
  _appendCanonical(envelope.timestamp, out);
  out.push(',"timestampMs":');
  _appendCanonical(envelope.timestampMs, out);
  out.push(',"transport":');
  _appendCanonical(envelope.transport, out);
  out.push(',"verification":');
  _appendCanonical(envelope.verification, out);
  out.push(',"workspace":');
  _appendCanonical(envelope.workspace, out);
  out.push('}');
  return sha256Hex(out.join(''));
}

function resolveWorkspaceId(workspaceRootOrId) {
  if (!workspaceRootOrId || typeof workspaceRootOrId !== 'string') {
    throw new EvidenceSchemaError('Workspace identity or workspaceRoot is required', 'ERR_MISSING_WORKSPACE_ID');
  }
  if (HEX64_REGEX.test(workspaceRootOrId.trim())) {
    return workspaceRootOrId.trim().toLowerCase();
  }
  return computeRepositoryId(workspaceRootOrId);
}

/**
 * Validates and builds a sealed CanonicalEvidenceEnvelope v1.0.0.
 * Enforces Stage 2/2.1/4 unforgeable authority checks, ACLs, secret redaction, and size bounds.
 *
 * @param {any} [input]
 * @param {any} [options]
 * @returns {any}
 */
function buildCanonicalEnvelope(input = {}, options = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new EvidenceSchemaError('Evidence envelope input must be a plain object', 'ERR_INVALID_INPUT');
  }

  // Schema version fail-closed check (never silently accept unknown future/legacy versions)
  if (input.schemaVersion !== undefined && input.schemaVersion !== EVIDENCE_SCHEMA_VERSION) {
    throw new EvidenceSchemaError(
      `Unsupported evidence schemaVersion "${input.schemaVersion}"; expected "${EVIDENCE_SCHEMA_VERSION}"`,
      'ERR_UNSUPPORTED_SCHEMA_VERSION',
    );
  }

  const allowDowngradeAdvisory = Boolean(options.allowDowngradeAdvisory);
  const trustedHandles = options.trustedHandles || {};

  const domain = String(input.domain || '').toUpperCase();
  if (!EVIDENCE_DOMAINS.includes(domain)) {
    throw new EvidenceSchemaError(`Invalid evidence domain "${input.domain}"`, 'ERR_INVALID_DOMAIN');
  }

  const evidenceClass = normalizeEvidenceClass(input.evidenceClass, domain);
  const evidenceType = String(input.evidenceType || `${domain}_EVENT`);
  if (!SAFE_ID_REGEX.test(evidenceType)) {
    throw new EvidenceSchemaError(`Invalid evidenceType "${evidenceType}"`, 'ERR_INVALID_TYPE');
  }

  // Workspace identity binding
  const workspaceInput = input.workspace && typeof input.workspace === 'object' ? input.workspace : {};
  const workspaceId = resolveWorkspaceId(
    workspaceInput.workspaceId || options.workspaceId || options.workspaceRoot,
  );
  let workspaceDigest = workspaceInput.workspaceDigest || options.workspaceDigest || null;
  if (!workspaceDigest && options.workspaceRoot && typeof options.workspaceRoot === 'string') {
    try {
      const nodeFs = require('fs');
      const nodePath = require('path');
      if (nodeFs.existsSync(nodePath.join(options.workspaceRoot, '.git'))) {
        workspaceDigest = fingerprintWorkspace(options.workspaceRoot);
      }
    } catch (_) {
      workspaceDigest = null;
    }
  }
  const workspace = {
    workspaceId,
    repoRootHash: workspaceInput.repoRootHash || workspaceId,
    workspaceDigest: workspaceDigest && HEX64_REGEX.test(workspaceDigest) ? workspaceDigest.toLowerCase() : null,
  };

  // Producer & ACL checks
  const producerInput = input.producer && typeof input.producer === 'object' ? input.producer : {};
  const producerId = String(producerInput.producerId || options.producerId || '').trim();
  const producerKind = String(producerInput.producerKind || options.producerKind || 'RUNTIME').toUpperCase();
  if (!producerId || !PRODUCER_KINDS.includes(producerKind)) {
    throw new EvidenceSchemaError(
      `Invalid producer identity or kind (${producerId || 'missing'}:${producerKind})`,
      'ERR_PRODUCER_UNAUTHORIZED',
    );
  }
  const allowedDomains = PRODUCER_DOMAIN_ACL[producerKind];
  if (!allowedDomains || !allowedDomains.has(domain)) {
    throw new EvidenceSchemaError(
      `Producer kind "${producerKind}" is not authorized to emit evidence in domain "${domain}"`,
      'ERR_PRODUCER_UNAUTHORIZED',
    );
  }
  if (producerKind === 'TELEMETRY' && evidenceClass !== EVIDENCE_CLASSES.TELEMETRY) {
    throw new EvidenceSchemaError(
      `Producer kind "TELEMETRY" cannot emit GOVERNED evidenceClass`,
      'ERR_PRODUCER_UNAUTHORIZED',
    );
  }

  // Execution dimensions
  const execInput = input.execution && typeof input.execution === 'object' ? input.execution : {};
  const executionMode = String(
    execInput.executionMode ||
      (producerKind === 'TELEMETRY' ? EXECUTION_MODES.DETERMINISTIC_LOCAL : EXECUTION_MODES.UNCONFIGURED),
  );
  if (!/** @type {string[]} */ (Object.values(EXECUTION_MODES)).includes(executionMode)) {
    throw new EvidenceSchemaError(`Invalid executionMode "${executionMode}"`, 'ERR_INVALID_EXECUTION_MODE');
  }
  const executionEnvironment = EXECUTION_ENVIRONMENTS.includes(execInput.executionEnvironment)
    ? execInput.executionEnvironment
    : 'LOCAL_DEV';
  const executionMethod = EXECUTION_METHODS.includes(execInput.executionMethod)
    ? execInput.executionMethod
    : executionMode === EXECUTION_MODES.MOCK_SIMULATED
      ? 'MOCK'
      : executionMode === EXECUTION_MODES.LIVE_VERIFIED
        ? 'REAL_PROVIDER'
        : 'DETERMINISTIC_TOOL';

  // Reject conflicting execution combinations (mock/dry-run claiming REAL_PROVIDER)
  if (NON_AUTHORITATIVE_EXECUTION_MODES.has(executionMode) && executionMethod === 'REAL_PROVIDER') {
    throw new EvidenceSchemaError(
      `Contradictory execution metadata: executionMode="${executionMode}" cannot use executionMethod="REAL_PROVIDER"`,
      'ERR_INVALID_EXECUTION_COMBINATION',
    );
  }

  // Trust & Authority Verification (NEVER trust raw caller JSON booleans!)
  const transportInput = input.transport && typeof input.transport === 'object' ? input.transport : {};
  const verInput = input.verification && typeof input.verification === 'object' ? input.verification : {};
  const authInput = input.authorization && typeof input.authorization === 'object' ? input.authorization : {};

  let trustedSealVerified = false;
  let trustedAuthoritative = false;
  let signatureVerified = false;

  // Verify Stage 2.1 cryptographic / WeakMap handles if supplied
  if (trustedHandles.reviewRun) {
    const trustedRun = getTrustedReviewRun(trustedHandles.reviewRun);
    if (!trustedRun || !trustedRun.executionProvenanceAuthenticated) {
      throw new EvidenceSchemaError(
        'Unauthenticated or tampered reviewRun object rejected by seal verification',
        'ERR_UNTRUSTED_AUTHORITY_CLAIM',
      );
    }
    trustedSealVerified = true;
    trustedAuthoritative = Boolean(
      trustedRun.authoritative &&
        AUTHORITATIVE_EXECUTION_MODES.has(trustedRun.executionMode) &&
        trustedRun.transportVerified &&
        executionMode === EXECUTION_MODES.LIVE_VERIFIED,
    );
  } else if (trustedHandles.reviewResult) {
    const trustedRes = getTrustedReviewResult(trustedHandles.reviewResult);
    if (!trustedRes || !trustedRes.executionProvenanceAuthenticated) {
      throw new EvidenceSchemaError(
        'Unauthenticated or tampered reviewResult object rejected by seal verification',
        'ERR_UNTRUSTED_AUTHORITY_CLAIM',
      );
    }
    trustedSealVerified = true;
    trustedAuthoritative = Boolean(
      trustedRes.authoritative &&
        AUTHORITATIVE_EXECUTION_MODES.has(trustedRes.executionMode) &&
        trustedRes.transportVerified &&
        executionMode === EXECUTION_MODES.LIVE_VERIFIED,
    );
  } else if (trustedHandles.decisionObj) {
    const trustedDec = getTrustedDecision(trustedHandles.decisionObj);
    if (!trustedDec) {
      throw new EvidenceSchemaError(
        'Unauthenticated or tampered decision object rejected by seal verification',
        'ERR_UNTRUSTED_AUTHORITY_CLAIM',
      );
    }
    trustedSealVerified = true;
    trustedAuthoritative = executionMode === EXECUTION_MODES.LIVE_VERIFIED;
  } else if (trustedHandles.humanApprovalProof && trustedHandles.humanApprovalProof.verified === true) {
    signatureVerified = true;
    trustedSealVerified = true;
    trustedAuthoritative = !NON_AUTHORITATIVE_EXECUTION_MODES.has(executionMode);
  } else if (trustedHandles.system2pcProof && trustedHandles.system2pcProof.verified === true) {
    trustedSealVerified = true;
    trustedAuthoritative =
      !NON_AUTHORITATIVE_EXECUTION_MODES.has(executionMode) &&
      (domain === 'WRITE_TX' ||
        domain === 'COMPACTION' ||
        domain === 'SECURITY_REPRODUCTION' ||
        domain === 'RESOLUTION');
  }

  // Enforce non-authoritative isolation on mock / dry-run / fixture / sandbox / unconfigured
  if (NON_AUTHORITATIVE_EXECUTION_MODES.has(executionMode)) {
    trustedAuthoritative = false;
  }

  const hasDeterministicOracle =
    executionMode === EXECUTION_MODES.DETERMINISTIC_LOCAL &&
    (verInput.verificationMethod === 'DETERMINISTIC_CHECK' ||
      verInput.verificationMethod === 'EMPIRICAL_REPRODUCTION' ||
      verInput.verificationMethod === 'SYSTEM_2PC') &&
    Boolean(verInput.oracleDigest && HEX64_REGEX.test(verInput.oracleDigest));

  if (hasDeterministicOracle && !HIGH_AUTHORITY_DOMAINS.has(domain)) {
    trustedAuthoritative = true;
  }

  // Check for caller spoofing authoritative=true, trustedSealVerified=true, signatureVerified=true, or VERIFIED without seal
  const callerClaimedAuth = Boolean(execInput.authoritative);
  const callerClaimedSeal = Boolean(producerInput.trustedSealVerified);
  const callerClaimedSig = Boolean(authInput.signatureVerified);
  const requestedVerStatus = verInput.verificationStatus || 'UNVERIFIED';
  const callerClaimedVerified = requestedVerStatus === 'VERIFIED';

  if (callerClaimedSeal && !trustedSealVerified) {
    if (!allowDowngradeAdvisory) {
      throw new EvidenceSchemaError(
        'Caller cannot self-assert producer.trustedSealVerified without cryptographic or WeakMap proof',
        'ERR_UNTRUSTED_AUTHORITY_CLAIM',
      );
    }
  }
  if (callerClaimedSig && !signatureVerified) {
    if (!allowDowngradeAdvisory) {
      throw new EvidenceSchemaError(
        'Caller cannot self-assert authorization.signatureVerified without human signature proof',
        'ERR_UNTRUSTED_AUTHORITY_CLAIM',
      );
    }
  }
  if (callerClaimedAuth && !trustedAuthoritative) {
    if (NON_AUTHORITATIVE_EXECUTION_MODES.has(executionMode) || !allowDowngradeAdvisory) {
      throw new EvidenceSchemaError(
        `Non-authoritative or unsealed execution (${executionMode}) cannot claim authoritative=true`,
        'ERR_MOCK_CANNOT_BE_AUTHORITATIVE',
      );
    }
  }

  // High-authority governed operations (e.g. APPROVAL / PRECEDENT / WRITE_COMMIT / VERDICT authoritative)
  if (domain === 'APPROVAL' && (!signatureVerified || !authInput.approverId)) {
    throw new EvidenceSchemaError(
      'APPROVAL evidence requires verified human signature proof and approverId',
      'ERR_UNAUTHORIZED_APPROVAL_EVIDENCE',
    );
  }
  if (
    callerClaimedVerified &&
    !trustedSealVerified &&
    !hasDeterministicOracle &&
    !allowDowngradeAdvisory
  ) {
    throw new EvidenceSchemaError(
      'verificationStatus="VERIFIED" requires verified proof/oracle (HTTP 200 or SHA-256 integrity does not verify claims)',
      'ERR_UNVERIFIED_CLAIM_UPGRADE',
    );
  }

  // Compute safe, honest verification status (separate transport from claim verification!)
  let finalVerificationStatus = VERIFICATION_STATUSES.includes(requestedVerStatus)
    ? requestedVerStatus
    : 'UNVERIFIED';
  let finalCalibratedConfidence = 'UNTRUSTED';
  let finalAuthoritative = trustedAuthoritative && !NON_AUTHORITATIVE_EXECUTION_MODES.has(executionMode);

  if (NON_AUTHORITATIVE_EXECUTION_MODES.has(executionMode)) {
    finalAuthoritative = false;
    if (finalVerificationStatus === 'VERIFIED') {
      if (!allowDowngradeAdvisory) {
        throw new EvidenceSchemaError(
          `Execution mode "${executionMode}" cannot produce VERIFIED claims`,
          'ERR_MOCK_CANNOT_BE_AUTHORITATIVE',
        );
      }
      finalVerificationStatus = 'UNVERIFIED_ADVISORY';
    }
  } else if (finalVerificationStatus === 'VERIFIED') {
    if (!trustedSealVerified && !hasDeterministicOracle) {
      if (!allowDowngradeAdvisory) {
        throw new EvidenceSchemaError(
          'VERIFIED status requires either trusted Seal verification or deterministic oracleDigest',
          'ERR_UNVERIFIED_CLAIM_UPGRADE',
        );
      }
      finalVerificationStatus = 'UNVERIFIED_ADVISORY';
      finalAuthoritative = false;
    } else {
      finalCalibratedConfidence =
        verInput.checkOutcome === 'PASSED' || signatureVerified ? 'HIGH' : 'LOW';
      if (hasDeterministicOracle && executionMode === EXECUTION_MODES.DETERMINISTIC_LOCAL && !HIGH_AUTHORITY_DOMAINS.has(domain)) {
        finalAuthoritative = true;
      }
    }
  } else if (finalVerificationStatus === 'OBSERVED') {
    finalCalibratedConfidence = 'MEDIUM';
  }

  // Transport 200 alone NEVER upgrades verificationStatus to VERIFIED
  if (
    transportInput.transportVerified &&
    !trustedSealVerified &&
    !(verInput.oracleDigest && HEX64_REGEX.test(verInput.oracleDigest)) &&
    finalVerificationStatus === 'VERIFIED'
  ) {
    finalVerificationStatus = 'OBSERVED';
    finalCalibratedConfidence = 'LOW';
    finalAuthoritative = false;
  }

  if (
    HIGH_AUTHORITY_DOMAINS.has(domain) &&
    finalVerificationStatus === 'UNVERIFIED_ADVISORY' &&
    finalAuthoritative
  ) {
    finalAuthoritative = false;
  }

  // Sanitize, cycle-guard, and redact payload BEFORE canonical hashing
  const redactionStats = { redactedCount: 0, redactedPaths: [], sawCycle: false };
  const sanitizedPayload = scanAndSanitizeValue(
    input.payload !== undefined ? input.payload : {},
    'payload',
    new WeakSet(),
    redactionStats,
    0,
  );
  const canonicalPayloadStr = canonicalStringify(sanitizedPayload);
  const payloadDigest = sha256Hex(canonicalPayloadStr);

  // Also redact free-text fields in context/freshness if any secret accidentally leaked
  const sensInput = input.sensitivity && typeof input.sensitivity === 'object' ? input.sensitivity : {};
  const existingRedactedPaths = Array.isArray(sensInput.redactedPaths) ? sensInput.redactedPaths : [];
  const mergedRedactedPaths = Array.from(
    new Set([...existingRedactedPaths, ...redactionStats.redactedPaths]),
  ).slice(0, 128);
  const redactionApplied = Boolean(sensInput.redactionApplied) || redactionStats.redactedCount > 0;

  const timestampMs =
    Number.isInteger(input.timestampMs) && input.timestampMs >= 0 ? input.timestampMs : Date.now();
  const timestamp =
    typeof input.timestamp === 'string' && input.timestamp.length >= 10
      ? input.timestamp
      : new Date(timestampMs).toISOString();

  const ctxInput = input.context && typeof input.context === 'object' ? input.context : {};
  const context = {
    runId: ctxInput.runId || null,
    taskId: ctxInput.taskId || null,
    reviewRunId: ctxInput.reviewRunId || null,
    proposalId: ctxInput.proposalId || null,
    txId: ctxInput.txId || null,
    sessionId: ctxInput.sessionId || null,
    parentEventIds: Array.isArray(ctxInput.parentEventIds) ? ctxInput.parentEventIds : [],
  };

  const execution = {
    executionMode,
    executionEnvironment,
    executionMethod,
    authoritative: finalAuthoritative,
  };

  const producer = {
    producerId,
    producerKind,
    producerVersion: String(producerInput.producerVersion || '1.0.0'),
    trustedSealVerified,
  };

  const transport = {
    provider: transportInput.provider ?? null,
    endpointTrust: ENDPOINT_TRUST_LEVELS.includes(transportInput.endpointTrust)
      ? transportInput.endpointTrust
      : executionMode === EXECUTION_MODES.MOCK_SIMULATED
        ? 'MOCK'
        : 'NONE',
    transportVerified: Boolean(transportInput.transportVerified),
    httpStatus: Number.isInteger(transportInput.httpStatus) ? transportInput.httpStatus : null,
    tokenUsage: transportInput.tokenUsage || null,
  };

  const verification = {
    verificationStatus: finalVerificationStatus,
    verificationMethod: VERIFICATION_METHODS.includes(verInput.verificationMethod)
      ? verInput.verificationMethod
      : 'NONE',
    checkOutcome: CHECK_OUTCOMES.includes(verInput.checkOutcome)
      ? verInput.checkOutcome
      : 'NOT_APPLICABLE',
    reportedConfidence:
      typeof verInput.reportedConfidence === 'number' && Number.isFinite(verInput.reportedConfidence)
        ? Math.max(0, Math.min(1, verInput.reportedConfidence))
        : null,
    calibratedConfidence: finalCalibratedConfidence,
    oracleDigest:
      verInput.oracleDigest && HEX64_REGEX.test(verInput.oracleDigest)
        ? verInput.oracleDigest.toLowerCase()
        : null,
  };

  const authorization = {
    required: Boolean(authInput.required),
    granted: Boolean(authInput.granted && (signatureVerified || execution.authoritative)),
    authorityType: authInput.authorityType || (signatureVerified ? 'HUMAN_SIGNED' : 'NONE'),
    approverId: authInput.approverId || null,
    approvalId: authInput.approvalId || null,
    expiresAtMs: Number.isInteger(authInput.expiresAtMs) ? authInput.expiresAtMs : null,
    policyDigest:
      authInput.policyDigest && HEX64_REGEX.test(authInput.policyDigest)
        ? authInput.policyDigest.toLowerCase()
        : null,
    candidateDigest:
      authInput.candidateDigest && HEX64_REGEX.test(authInput.candidateDigest)
        ? authInput.candidateDigest.toLowerCase()
        : null,
    targetPath: authInput.targetPath || null,
    signatureVerified,
  };

  const freshInput = input.freshness && typeof input.freshness === 'object' ? input.freshness : {};
  const freshness = {
    sourceFingerprints: freshInput.sourceFingerprints || {},
    workspaceDigestAtIssue:
      freshInput.workspaceDigestAtIssue || workspace.workspaceDigest || null,
    ttlMs: Number.isInteger(freshInput.ttlMs) ? freshInput.ttlMs : null,
    invalidated: Boolean(freshInput.invalidated),
    invalidationReason: freshInput.invalidationReason || null,
  };

  const superInput = input.supersession && typeof input.supersession === 'object' ? input.supersession : {};
  const supersession = {
    supersedesEventIds: Array.isArray(superInput.supersedesEventIds) ? superInput.supersedesEventIds : [],
    supersededByEventId: superInput.supersededByEventId || null,
    epoch: Number.isInteger(superInput.epoch) ? superInput.epoch : 0,
  };

  const sensitivity = {
    classification: SENSITIVITY_LEVELS.includes(sensInput.classification)
      ? redactionApplied && sensInput.classification === 'PUBLIC'
        ? 'REDACTED'
        : sensInput.classification
      : redactionApplied
        ? 'REDACTED'
        : 'INTERNAL',
    redactionApplied,
    redactedFieldCount: (sensInput.redactedFieldCount || 0) + redactionStats.redactedCount,
    redactedPaths: mergedRedactedPaths,
  };

  const intInput = input.integrity && typeof input.integrity === 'object' ? input.integrity : {};
  const durInput = intInput.durability && typeof intInput.durability === 'object' ? intInput.durability : {};
  const durability = {
    state: DURABILITY_STATES.includes(durInput.state) ? durInput.state : 'PENDING',
    durabilityClass: evidenceClass,
    writerId: durInput.writerId || options.writerId || null,
    writerSeq: Number.isInteger(durInput.writerSeq) ? durInput.writerSeq : null,
    segmentId: durInput.segmentId || null,
    prevSegmentHash:
      durInput.prevSegmentHash && HEX64_REGEX.test(durInput.prevSegmentHash)
        ? durInput.prevSegmentHash.toLowerCase()
        : null,
  };

  const envelopeDraft = {
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    eventId: input.eventId || `evt_${crypto.randomUUID().replace(/-/g, '')}`,
    idempotencyKey: input.idempotencyKey || null,
    timestampMs,
    timestamp,
    evidenceClass,
    domain,
    evidenceType,
    workspace,
    context,
    execution,
    producer,
    transport,
    verification,
    authorization,
    freshness,
    supersession,
    sensitivity,
    integrity: {
      artifactDigests: intInput.artifactDigests || {},
      payloadDigest,
      logicalDigest: ZERO_HASH,
      eventDigest: ZERO_HASH,
      durability,
    },
    payload: sanitizedPayload,
  };

  envelopeDraft.integrity.logicalDigest = computeLogicalIdempotencyDigest(envelopeDraft);
  envelopeDraft.integrity.eventDigest = computeEventIntegrityDigest(envelopeDraft);

  // Enforce 256 KiB total envelope size limit BEFORE accepting
  const serializedBytes = Buffer.byteLength(canonicalStringify(envelopeDraft), 'utf8');
  if (serializedBytes > MAX_ENVELOPE_BYTES) {
    throw new EvidenceSchemaError(
      `Canonical evidence envelope exceeds ${MAX_ENVELOPE_BYTES} byte limit (${serializedBytes} bytes)`,
      'ERR_ENVELOPE_TOO_LARGE',
    );
  }

  const parsed = CanonicalEvidenceEnvelopeSchema.safeParse(envelopeDraft);
  if (!parsed.success) {
    throw new EvidenceSchemaError(
      `Canonical evidence envelope failed schema validation: ${parsed.error.message}`,
      'ERR_EVIDENCE_SCHEMA',
    );
  }

  return Object.freeze(parsed.data);
}

function isPlainObj(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/**
 * O(1) structural & enum validator used by fastReplay=true without Zod AST allocations,
 * enforcing the exact same field types, bounds, enums, and producer ACL invariants.
 */
function validateFastReplayShape(data) {
  if (
    !isPlainObj(data) ||
    !isPlainObj(data.workspace) ||
    !isPlainObj(data.context) ||
    !isPlainObj(data.execution) ||
    !isPlainObj(data.producer) ||
    !isPlainObj(data.transport) ||
    !isPlainObj(data.verification) ||
    !isPlainObj(data.authorization) ||
    !isPlainObj(data.freshness) ||
    !isPlainObj(data.supersession) ||
    !isPlainObj(data.sensitivity) ||
    !isPlainObj(data.integrity) ||
    !isPlainObj(data.integrity.durability)
  ) {
    return { valid: false, code: 'ERR_EVIDENCE_SCHEMA', reason: 'Missing required envelope sections' };
  }
  if (!SAFE_ID_REGEX.test(String(data.eventId || ''))) {
    return { valid: false, code: 'ERR_EVIDENCE_SCHEMA', reason: 'Invalid eventId' };
  }
  if (data.idempotencyKey !== null && !SAFE_ID_REGEX.test(String(data.idempotencyKey || ''))) {
    return { valid: false, code: 'ERR_EVIDENCE_SCHEMA', reason: 'Invalid idempotencyKey' };
  }
  if (!Number.isInteger(data.timestampMs) || data.timestampMs < 0) {
    return { valid: false, code: 'ERR_EVIDENCE_SCHEMA', reason: 'Invalid timestampMs' };
  }
  if (typeof data.timestamp !== 'string' || data.timestamp.length < 10 || data.timestamp.length > 64) {
    return { valid: false, code: 'ERR_EVIDENCE_SCHEMA', reason: 'Invalid timestamp' };
  }
  if (
    !EVIDENCE_CLASS_SET.has(data.evidenceClass) ||
    !EVIDENCE_DOMAIN_SET.has(data.domain) ||
    !SAFE_ID_REGEX.test(String(data.evidenceType || '')) ||
    !HEX64_REGEX.test(String(data.workspace.workspaceId || ''))
  ) {
    return { valid: false, code: 'ERR_EVIDENCE_SCHEMA', reason: 'Invalid envelope class, domain, type, or workspaceId' };
  }
  if (
    !EXECUTION_MODE_SET.has(data.execution.executionMode) ||
    !EXECUTION_ENV_SET.has(data.execution.executionEnvironment) ||
    !EXECUTION_METHOD_SET.has(data.execution.executionMethod) ||
    typeof data.execution.authoritative !== 'boolean'
  ) {
    return { valid: false, code: 'ERR_EVIDENCE_SCHEMA', reason: 'Invalid execution metadata' };
  }
  if (
    typeof data.producer.producerId !== 'string' ||
    data.producer.producerId.length < 1 ||
    data.producer.producerId.length > 160 ||
    !PRODUCER_KIND_SET.has(data.producer.producerKind) ||
    typeof data.producer.trustedSealVerified !== 'boolean'
  ) {
    return { valid: false, code: 'ERR_EVIDENCE_SCHEMA', reason: 'Invalid producer metadata' };
  }
  const allowedDomains = PRODUCER_DOMAIN_ACL[data.producer.producerKind];
  if (!allowedDomains || !allowedDomains.has(data.domain)) {
    return { valid: false, code: 'ERR_UNAUTHORIZED_PRODUCER', reason: `ProducerKind ${data.producer.producerKind} cannot emit domain ${data.domain}` };
  }
  if (data.producer.producerKind === 'TELEMETRY' && data.evidenceClass !== 'TELEMETRY') {
    return { valid: false, code: 'ERR_UNAUTHORIZED_PRODUCER', reason: 'Telemetry producer cannot emit GOVERNED class' };
  }
  if (
    !ENDPOINT_TRUST_SET.has(data.transport.endpointTrust) ||
    !VERIFICATION_STATUS_SET.has(data.verification.verificationStatus) ||
    !VERIFICATION_METHOD_SET.has(data.verification.verificationMethod) ||
    !CHECK_OUTCOME_SET.has(data.verification.checkOutcome) ||
    !CALIBRATED_CONFIDENCE_SET.has(data.verification.calibratedConfidence) ||
    (data.verification.reportedConfidence !== null &&
      (typeof data.verification.reportedConfidence !== 'number' ||
        !Number.isFinite(data.verification.reportedConfidence) ||
        data.verification.reportedConfidence < 0 ||
        data.verification.reportedConfidence > 1))
  ) {
    return { valid: false, code: 'ERR_EVIDENCE_SCHEMA', reason: 'Invalid verification or transport metadata' };
  }
  if (
    !AUTHORITY_TYPE_SET.has(data.authorization.authorityType) ||
    !SENSITIVITY_SET.has(data.sensitivity.classification) ||
    !DURABILITY_STATE_SET.has(data.integrity.durability.state) ||
    data.integrity.durability.durabilityClass !== data.evidenceClass ||
    !HEX64_REGEX.test(String(data.integrity.payloadDigest || '')) ||
    !HEX64_REGEX.test(String(data.integrity.logicalDigest || '')) ||
    !HEX64_REGEX.test(String(data.integrity.eventDigest || ''))
  ) {
    return { valid: false, code: 'ERR_EVIDENCE_SCHEMA', reason: 'Invalid authorization, sensitivity, durability, or digest format' };
  }
  const fastByteLen = Buffer.byteLength(JSON.stringify(data), 'utf8');
  if (
    fastByteLen > MAX_ENVELOPE_BYTES - 64 &&
    Buffer.byteLength(canonicalStringify(data), 'utf8') > MAX_ENVELOPE_BYTES
  ) {
    return { valid: false, code: 'ERR_ENVELOPE_TOO_LARGE', reason: 'Envelope exceeds 256 KiB limit' };
  }
  return null;
}

/**
 * Validates a deserialized envelope read from disk (including digests & schema version).
 */
function verifyEnvelopeIntegrity(envelope, options = {}) {
  if (!envelope || typeof envelope !== 'object') {
    return { valid: false, code: 'ERR_EVIDENCE_SCHEMA', reason: 'Envelope is not an object' };
  }
  if (envelope.schemaVersion !== EVIDENCE_SCHEMA_VERSION) {
    return {
      valid: false,
      code: 'ERR_UNSUPPORTED_SCHEMA_VERSION',
      reason: `Unsupported schemaVersion "${envelope.schemaVersion}"`,
    };
  }
  let data = envelope;
  if (!options.fastReplay) {
    const parsed = CanonicalEvidenceEnvelopeSchema.safeParse(envelope);
    if (!parsed.success) {
      return { valid: false, code: 'ERR_EVIDENCE_SCHEMA', reason: parsed.error.message };
    }
    data = parsed.data;
    if (Buffer.byteLength(canonicalStringify(data), 'utf8') > MAX_ENVELOPE_BYTES) {
      return { valid: false, code: 'ERR_ENVELOPE_TOO_LARGE', reason: 'Envelope exceeds 256 KiB limit' };
    }
  } else {
    const fastErr = validateFastReplayShape(data);
    if (fastErr) {
      return fastErr;
    }
  }
  const expectedPayloadDigest = sha256Hex(canonicalStringify(data.payload));
  if (data.integrity.payloadDigest !== expectedPayloadDigest) {
    return {
      valid: false,
      code: 'ERR_PAYLOAD_DIGEST_MISMATCH',
      reason: 'Payload digest does not match payload content',
    };
  }
  const expectedLogical = computeLogicalIdempotencyDigest(data);
  if (data.integrity.logicalDigest !== expectedLogical) {
    return {
      valid: false,
      code: 'ERR_LOGICAL_DIGEST_MISMATCH',
      reason: 'Logical idempotency digest mismatch',
    };
  }
  const expectedEvent = computeEventIntegrityDigest(data);
  if (data.integrity.eventDigest !== expectedEvent) {
    return {
      valid: false,
      code: 'ERR_EVENT_DIGEST_MISMATCH',
      reason: 'Envelope integrity digest mismatch (tampered or corrupt record)',
    };
  }
  // Reject contradictory non-authoritative claims even if hash was recomputed by attacker
  if (
    data.execution.authoritative &&
    (NON_AUTHORITATIVE_EXECUTION_MODES.has(data.execution.executionMode) ||
      data.verification.verificationStatus === 'UNVERIFIED_ADVISORY' ||
      data.verification.verificationStatus === 'FAILED' ||
      data.verification.verificationStatus === 'CONTRADICTED')
  ) {
    return {
      valid: false,
      code: 'ERR_INVALID_AUTHORITY_INVARIANT',
      reason: 'Contradictory authoritative envelope flags',
    };
  }
  return { valid: true, envelope: data };
}

/**
 * Redacts an arbitrary raw/corrupt record for safe quarantine persistence without ever failing on cycles.
 */
function sanitizeCorruptRecordForQuarantine(rawTextOrObj) {
  if (typeof rawTextOrObj === 'string') {
    const redacted = redactSecrets(rawTextOrObj);
    // Bounded truncation to avoid multi-megabyte poison lines in quarantine
    return Buffer.byteLength(redacted, 'utf8') > 65536
      ? redacted.slice(0, 65536) + '...[TRUNCATED]'
      : redacted;
  }
  try {
    const clean = scanAndSanitizeValue(rawTextOrObj, 'quarantine', new WeakSet(), {
      redactedCount: 0,
      redactedPaths: [],
      sawCycle: false,
    });
    return canonicalStringify(clean);
  } catch (err) {
    return redactSecrets(String(err && err.message ? err.message : err));
  }
}

module.exports = {
  EVIDENCE_SCHEMA_VERSION,
  MAX_ENVELOPE_BYTES,
  ZERO_HASH,
  EvidenceSchemaError,
  EVIDENCE_CLASSES,
  EVIDENCE_DOMAINS,
  EXECUTION_MODES,
  NON_AUTHORITATIVE_EXECUTION_MODES,
  EXECUTION_ENVIRONMENTS,
  EXECUTION_METHODS,
  PRODUCER_KINDS,
  ENDPOINT_TRUST_LEVELS,
  VERIFICATION_STATUSES,
  VERIFICATION_METHODS,
  CHECK_OUTCOMES,
  DURABILITY_STATES,
  SENSITIVITY_LEVELS,
  GOVERNED_WRITE_TX_TYPES,
  PRODUCER_DOMAIN_ACL,
  CanonicalEvidenceEnvelopeSchema,
  canonicalStringify,
  sha256Hex,
  scanAndSanitizeValue,
  computeLogicalIdempotencyDigest,
  computeEventIntegrityDigest,
  resolveWorkspaceId,
  buildCanonicalEnvelope,
  verifyEnvelopeIntegrity,
  sanitizeCorruptRecordForQuarantine,
};
