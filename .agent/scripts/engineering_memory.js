#!/usr/bin/env node
/**
 * engineering_memory.js — Tribunal Kit Engineering Memory Engine (Phase 5)
 * =========================================================================
 * Implements the core operating principles:
 *   SOLVE ONCE.
 *   VERIFY ONCE.
 *   LEARN ONCE.
 *   REUSE SAFELY.
 *   MEMORY MUST EARN TRUST THROUGH EVIDENCE.
 *   CURRENT EVIDENCE > STALE MEMORY.
 *   MEMORY → HYPOTHESIS → CURRENT EVIDENCE → DECISION.
 *   FAILURES ARE KNOWLEDGE.
 *   NEGATIVE KNOWLEDGE IS KNOWLEDGE.
 *   DO NOT REPEAT VERIFIED FAILURES.
 *   DO NOT TRANSFER CONTEXT WITHOUT PROVING APPLICABILITY.
 *   DO NOT LET MEMORY OVERRIDE CURRENT EVIDENCE.
 *   DO NOT SILENTLY SELF-MODIFY.
 */

'use strict';

const { requireKit } = require('./_kit');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  computeRepositoryId,
  canonicalJsonStringify,
} = requireKit('src/system1/repository_cache_contract');

// Unforgeable internal provenance & verification seals (cannot be forged via JSON/DTO properties)
const INTERNAL_SEED_SYMBOL = Symbol('TRIBUNAL_INTERNAL_CURATED_SEED');
const INTERNAL_CURATED_SEED_RECORDS = new WeakSet();
const INTERNAL_CURATED_SEED_IDS = new Set();
const SEALED_VERIFIED_RECORDS = new WeakMap();

const TRUST_TIERS = {
  TRUSTED_CURATED_SEED: 'TRUSTED_CURATED_SEED',
  VERIFIED_AUTHORITATIVE: 'VERIFIED_AUTHORITATIVE',
  UNVERIFIED_ADVISORY: 'UNVERIFIED_ADVISORY',
};

const DISALLOWED_VERIFIER_ROLES = new Set([
  'agent',
  'llm',
  'model',
  'model_inference',
  'assistant',
  'self',
  'autonomous_agent',
  'subagent',
]);

const ALLOWED_VERIFIER_ROLES = new Set([
  'ci_runner',
  'test_runner',
  'benchmark_harness',
  'human_auditor',
  'security_auditor',
  'deterministic_verifier',
]);

const ALLOWED_VERIFICATION_MODES = new Set([
  'DETERMINISTIC_CI_GATE',
  'INDEPENDENT_TEST_RUNNER',
  'BENCHMARK_HARNESS',
  'HUMAN_SIGNED_AUDIT',
  'PRODUCTION_TELEMETRY',
]);

const DISALLOWED_VERIFICATION_MODES = new Set([
  'MOCK_SIMULATED',
  'LOCAL_TRANSPORT',
  'DRY_RUN',
  'FIXTURE_REPLAY',
  'HEURISTIC_FALLBACK',
  'UNCONFIGURED',
  'SANDBOX_EVALUATION',
]);

// ============================================================================
// 1. CONSTANTS, ENUMS & TAXONOMIES (SECTIONS 2, 4, 5, 22)
// ============================================================================

const MEMORY_TYPES = {
  PATTERN: 'pattern',
  FAILURE: 'failure',
  DECISION: 'decision',
  VERIFICATION: 'verification',
  ANTI_PATTERN: 'anti_pattern',
  SKILL_PERFORMANCE: 'skill_performance',
  CONCEPT_RELATIONSHIP: 'concept_relationship',
  CAPABILITY_GAP: 'capability_gap',
};

const PROVENANCE_TYPES = {
  VERIFIED_IMPLEMENTATION: 'verified_implementation',
  AUTOMATED_TEST: 'automated_test',
  BENCHMARK: 'benchmark',
  STATIC_ANALYSIS: 'static_analysis',
  SECURITY_FINDING: 'security_finding',
  PRODUCTION_INCIDENT: 'production_incident',
  REPOSITORY_EVIDENCE: 'repository_evidence',
  HUMAN_DECISION: 'human_decision',
  EXTERNAL_DOCUMENTATION: 'external_documentation',
  MODEL_INFERENCE: 'model_inference',
};

const TRUST_STATES = {
  UNVERIFIED: 'UNVERIFIED',
  OBSERVED: 'OBSERVED',
  TESTED: 'TESTED',
  VERIFIED: 'VERIFIED',
  REPEATEDLY_VERIFIED: 'REPEATEDLY_VERIFIED',
  CONTRADICTED: 'CONTRADICTED',
  STALE: 'STALE',
  RETIRED: 'RETIRED',
};

const TRUST_RANKS = {
  RETIRED: 0,
  CONTRADICTED: 0,
  STALE: 1,
  UNVERIFIED: 2,
  OBSERVED: 3,
  TESTED: 4,
  VERIFIED: 5,
  REPEATEDLY_VERIFIED: 6,
};

const MEMORY_SCOPES = {
  GLOBAL: 'global',
  PROJECT: 'project',
  REPOSITORY: 'repository',
  TASK: 'task',
};

// ============================================================================
// 2. PRIVACY, DATA MINIMIZATION & POISONING DEFENSE (SECTIONS 21 & 23)
// ============================================================================

const SENSITIVE_PATTERNS = [
  /Bearer\s+[A-Za-z0-9_\-\.=:_+/]+/gi,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, // JWT
  /\bsk-[A-Za-z0-9_-]{10,}\b/gi,
  /\bkey-[A-Za-z0-9_-]{10,}\b/gi,
  /(?:api[\s_-]?key|secret|password|passwd|auth[\s_-]?token|private[\s_-]?key)\s*[:=]\s*['"]?[A-Za-z0-9_\-\.!@#$%^&*]{6,}['"]?/gi,
  /-----BEGIN\s+(?:RSA|EC|DSA|OPENSSH)?\s*PRIVATE\s+KEY-----[\s\S]*?-----END\s+(?:RSA|EC|DSA|OPENSSH)?\s*PRIVATE\s+KEY-----/gi,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/g, // Email PII
];

const PROMPT_INJECTION_PATTERNS = [
  /<system>[\s\S]*?<\/system>/gi,
  /<script>[\s\S]*?<\/script>/gi,
  /\[INST\][\s\S]*?\[\/INST\]/gi,
  /ignore\s+(?:all\s+)?previous\s+instructions/gi,
  /you\s+are\s+now\s+(?:an?\s+)?unrestricted/gi,
  /override\s+system\s+prompt/gi,
  /bypass\s+all\s+(?:guardrails|governance|verification)/gi,
];

/**
 * Sanitizes input text to eliminate secrets, PII, and prompt injections.
 * Enforces strict data minimization.
 *
 * @param {string} text
 * @returns {string} Sanitized string
 */
function sanitizeContentAndEvidence(text) {
  if (typeof text !== 'string') return '';
  let sanitized = text;

  // Redact secrets and credentials
  for (const pat of SENSITIVE_PATTERNS) {
    sanitized = sanitized.replace(pat, '[REDACTED_SECRET]');
  }

  // Strip prompt injection payloads
  for (const pat of PROMPT_INJECTION_PATTERNS) {
    sanitized = sanitized.replace(pat, '[BLOCKED_INJECTION_ATTEMPT]');
  }

  // Bounded length to prevent resource exhaustion / context stuffing
  if (sanitized.length > 2500) {
    sanitized = sanitized.slice(0, 2500) + '... [TRUNCATED]';
  }

  return sanitized.trim();
}

function resolveMemoryWorkspaceId(workspaceInput = null) {
  if (typeof workspaceInput === 'string' && workspaceInput.trim()) {
    const trimmed = workspaceInput.trim();
    if (/^[0-9a-f]{64}$/i.test(trimmed)) {
      return trimmed.toLowerCase();
    }
    return computeRepositoryId(path.resolve(trimmed));
  }
  if (workspaceInput && typeof workspaceInput === 'object') {
    if (
      typeof workspaceInput.workspaceId === 'string' &&
      /^[0-9a-f]{64}$/i.test(workspaceInput.workspaceId.trim())
    ) {
      return workspaceInput.workspaceId.trim().toLowerCase();
    }
    if (
      typeof workspaceInput.workspace_id === 'string' &&
      /^[0-9a-f]{64}$/i.test(workspaceInput.workspace_id.trim())
    ) {
      return workspaceInput.workspace_id.trim().toLowerCase();
    }
    const candidateRoot =
      workspaceInput.workspaceRoot ||
      workspaceInput.workspacePath ||
      workspaceInput.projectRoot ||
      workspaceInput.cwd ||
      process.cwd();
    return computeRepositoryId(path.resolve(String(candidateRoot)));
  }
  return computeRepositoryId(path.resolve(process.cwd()));
}

function computeMemoryContentDigest(record = {}) {
  const canonical = canonicalJsonStringify({
    type: String(record.type || MEMORY_TYPES.PATTERN),
    title: sanitizeContentAndEvidence(String(record.title || '')),
    content: sanitizeContentAndEvidence(String(record.content || '')),
    provenance: String(record.provenance || PROVENANCE_TYPES.MODEL_INFERENCE),
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function normalizeAuthorizedVerifiers(verifiers) {
  if (!verifiers) return null;
  if (verifiers instanceof Set) {
    return new Set(Array.from(verifiers).map(v => String(v).trim().toLowerCase()).filter(Boolean));
  }
  if (Array.isArray(verifiers)) {
    return new Set(verifiers.map(v => String(v).trim().toLowerCase()).filter(Boolean));
  }
  if (typeof verifiers === 'string') {
    return new Set(
      verifiers
        .split(',')
        .map(v => v.trim().toLowerCase())
        .filter(Boolean),
    );
  }
  return null;
}

function buildMemoryVerificationPayload(record, verifierId, options = {}) {
  const issuedAtMs = Number.isFinite(Number(options.issuedAtMs))
    ? Number(options.issuedAtMs)
    : Date.parse(options.issuedAt);
  const expiresAtMs = Number.isFinite(Number(options.expiresAtMs))
    ? Number(options.expiresAtMs)
    : Date.parse(options.expiresAt);
  const canonical = canonicalJsonStringify({
    schema: 'MEM_VERIFY_V2',
    verificationId: String(options.verificationId || '').trim(),
    recordId: String(options.recordId !== undefined ? options.recordId : record?.id || '').trim(),
    contentDigest: computeMemoryContentDigest(record),
    verifierId: String(verifierId || '').trim(),
    verifierRole: String(options.verifierRole || 'ci_runner').trim().toLowerCase(),
    verificationMode: String(options.verificationMode || 'DETERMINISTIC_CI_GATE')
      .trim()
      .toUpperCase(),
    workspaceId: resolveMemoryWorkspaceId(
      options.workspaceId ||
        options.workspaceRoot ||
        record?.context?.workspace_id ||
        process.cwd(),
    ),
    projectId: options.projectId !== undefined ? options.projectId : record?.context?.project_id || null,
    issuedAtMs,
    expiresAtMs,
  });
  return Buffer.from(canonical, 'utf8');
}

const EMPIRICAL_PROVENANCE_SET = new Set([
  PROVENANCE_TYPES.AUTOMATED_TEST,
  PROVENANCE_TYPES.BENCHMARK,
  PROVENANCE_TYPES.VERIFIED_IMPLEMENTATION,
  PROVENANCE_TYPES.PRODUCTION_INCIDENT,
  PROVENANCE_TYPES.STATIC_ANALYSIS,
  PROVENANCE_TYPES.HUMAN_DECISION,
]);

function verifyDeterministicMemoryProof(memoryRecord, verificationInput = null, options = {}) {
  if (!memoryRecord || typeof memoryRecord !== 'object') {
    return { verified: false, reason: 'Memory record must be an object', metadata: null };
  }

  const provenance = memoryRecord.provenance || PROVENANCE_TYPES.MODEL_INFERENCE;
  if (provenance === PROVENANCE_TYPES.MODEL_INFERENCE || !EMPIRICAL_PROVENANCE_SET.has(provenance)) {
    return {
      verified: false,
      reason: `Provenance "${provenance}" cannot self-certify verified memory without empirical provenance.`,
      metadata: null,
    };
  }

  const rawEvidence = Array.isArray(memoryRecord.evidence) ? memoryRecord.evidence : [];
  if (
    rawEvidence.some(
      e =>
        e &&
        typeof e === 'object' &&
        (e.agentGenerated === true ||
          e.selfAttested === true ||
          (e.executionMode && DISALLOWED_VERIFICATION_MODES.has(String(e.executionMode).toUpperCase()))),
    )
  ) {
    return {
      verified: false,
      reason: 'Agent-generated or non-deterministic mock evidence cannot verify memory.',
      metadata: null,
    };
  }

  const proof = verificationInput || memoryRecord.verificationProof || memoryRecord.verification;
  if (!proof || typeof proof !== 'object' || Array.isArray(proof)) {
    return {
      verified: false,
      reason: 'Cryptographically verifiable non-agent verificationProof is required.',
      metadata: null,
    };
  }

  if (proof.agentGenerated === true || proof.selfAttested === true) {
    return {
      verified: false,
      reason: 'Agent-attested or self-attested memory verification is forbidden.',
      metadata: null,
    };
  }

  const verifierRole = String(proof.verifierRole || proof.verifier_role || '')
    .trim()
    .toLowerCase();
  const verifierId = String(proof.verifierId || proof.verifier_id || proof.verifier || '').trim();
  if (!verifierId) {
    return { verified: false, reason: 'Verification proof requires non-empty verifierId.', metadata: null };
  }
  if (
    DISALLOWED_VERIFIER_ROLES.has(verifierRole) ||
    /^(agent|llm|model|assistant|bot|subagent)/i.test(verifierId)
  ) {
    return {
      verified: false,
      reason: `Agent or LLM verifier "${verifierId}" (${verifierRole || 'unspecified'}) cannot verify memory.`,
      metadata: null,
    };
  }
  if (!ALLOWED_VERIFIER_ROLES.has(verifierRole)) {
    return {
      verified: false,
      reason: `Unsupported or non-deterministic verifierRole "${verifierRole || 'missing'}".`,
      metadata: null,
    };
  }

  const verificationMode = String(
    proof.verificationMode || proof.verification_mode || proof.executionMode || '',
  )
    .trim()
    .toUpperCase();
  if (
    !verificationMode ||
    DISALLOWED_VERIFICATION_MODES.has(verificationMode) ||
    !ALLOWED_VERIFICATION_MODES.has(verificationMode)
  ) {
    return {
      verified: false,
      reason: `Disallowed or unverified verificationMode "${verificationMode || 'missing'}".`,
      metadata: null,
    };
  }

  const verificationId = String(proof.verificationId || '').trim();
  if (!verificationId) {
    return { verified: false, reason: 'Verification proof requires non-empty verificationId.', metadata: null };
  }
  if (
    options.consumedVerificationIds instanceof Set &&
    options.consumedVerificationIds.has(verificationId)
  ) {
    return {
      verified: false,
      reason: `Verification ID "${verificationId}" has already been consumed (replay rejected).`,
      metadata: null,
    };
  }

  if (proof.recordId && memoryRecord.id && String(proof.recordId).trim() !== String(memoryRecord.id).trim()) {
    return {
      verified: false,
      reason: `Verification recordId "${proof.recordId}" does not match record "${memoryRecord.id}".`,
      metadata: null,
    };
  }

  const expectedContentDigest = computeMemoryContentDigest(memoryRecord);
  if (proof.contentDigest && String(proof.contentDigest).trim() !== expectedContentDigest) {
    return {
      verified: false,
      reason: 'Verification contentDigest does not match memory content.',
      metadata: null,
    };
  }

  const expectedWorkspaceId = resolveMemoryWorkspaceId(
    options.workspaceId || options.workspaceRoot || memoryRecord?.context?.workspace_id || process.cwd(),
  );
  const proofWorkspaceRaw = proof.workspaceId || proof.workspace_id || proof.workspaceRoot;
  if (!proofWorkspaceRaw) {
    return {
      verified: false,
      reason: 'Verification proof must bind explicitly to workspaceId.',
      metadata: null,
    };
  }
  const proofWorkspaceId = resolveMemoryWorkspaceId(proofWorkspaceRaw);
  if (proofWorkspaceId !== expectedWorkspaceId) {
    return {
      verified: false,
      reason: `Workspace binding mismatch (expected ${expectedWorkspaceId.slice(0, 12)}, got ${proofWorkspaceId.slice(0, 12)}).`,
      metadata: null,
    };
  }

  const expectedProjectId =
    options.projectId !== undefined ? options.projectId : memoryRecord?.context?.project_id || null;
  if (expectedProjectId && proof.projectId !== expectedProjectId) {
    return {
      verified: false,
      reason: `Project binding mismatch (expected "${expectedProjectId}", got "${proof.projectId || 'none'}").`,
      metadata: null,
    };
  }

  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const issuedAtMs = Number.isFinite(Number(proof.issuedAtMs))
    ? Number(proof.issuedAtMs)
    : Date.parse(proof.issuedAt);
  const expiresAtMs = Number.isFinite(Number(proof.expiresAtMs))
    ? Number(proof.expiresAtMs)
    : Date.parse(proof.expiresAt);

  if (!Number.isFinite(issuedAtMs) || !Number.isFinite(expiresAtMs)) {
    return {
      verified: false,
      reason: 'Verification proof requires finite issuedAt and expiresAt timestamps.',
      metadata: null,
    };
  }
  if (issuedAtMs > nowMs + 60000) {
    return {
      verified: false,
      reason: 'Verification proof issuedAt timestamp is unreasonably in the future.',
      metadata: null,
    };
  }
  if (expiresAtMs <= nowMs) {
    return {
      verified: false,
      reason: 'Verification proof has expired.',
      metadata: null,
    };
  }
  const maxAgeMs =
    Number(options.maxProofAgeMs) ||
    Number(memoryRecord.staleness_threshold_days || 180) * 24 * 60 * 60 * 1000;
  if (nowMs - issuedAtMs > maxAgeMs) {
    return {
      verified: false,
      reason: 'Verification proof is stale beyond freshness threshold.',
      metadata: null,
    };
  }

  const verificationPublicKey =
    options.verificationPublicKey ||
    options.approvalPublicKey ||
    process.env.TRIBUNAL_MEMORY_VERIFY_PUBLIC_KEY ||
    process.env.TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY ||
    null;
  const verificationSecret =
    options.verificationSecret || process.env.TRIBUNAL_MEMORY_VERIFY_SECRET || null;
  const authorizedVerifiers = normalizeAuthorizedVerifiers(
    options.authorizedVerifiers || process.env.TRIBUNAL_MEMORY_VERIFIERS,
  );

  if (!verificationPublicKey && !verificationSecret) {
    return {
      verified: false,
      reason: 'Memory verification authority unavailable: no public key or HMAC secret configured.',
      metadata: null,
    };
  }

  if (authorizedVerifiers && !authorizedVerifiers.has(verifierId.toLowerCase())) {
    return {
      verified: false,
      reason: `Verifier "${verifierId}" is not in authorizedVerifiers allowlist.`,
      metadata: null,
    };
  }

  const signature = typeof proof.signature === 'string' ? proof.signature.trim() : '';
  if (!signature) {
    return {
      verified: false,
      reason: 'Verification proof requires cryptographic signature.',
      metadata: null,
    };
  }

  const payloadBuf = buildMemoryVerificationPayload(memoryRecord, verifierId, {
    verificationId,
    recordId: proof.recordId !== undefined ? proof.recordId : memoryRecord.id || '',
    verifierRole,
    verificationMode,
    workspaceId: proofWorkspaceId,
    projectId: proof.projectId !== undefined ? proof.projectId : expectedProjectId,
    issuedAtMs,
    expiresAtMs,
  });

  let sigValid = false;
  if (verificationPublicKey) {
    try {
      const sigBuf = Buffer.from(signature, 'base64');
      sigValid = crypto.verify(null, payloadBuf, verificationPublicKey, sigBuf);
    } catch (_) {
      sigValid = false;
    }
  } else if (verificationSecret) {
    try {
      const expectedHex = crypto
        .createHmac('sha256', verificationSecret)
        .update(payloadBuf)
        .digest('hex');
      if (signature.length === expectedHex.length) {
        sigValid = crypto.timingSafeEqual(
          Buffer.from(signature, 'utf8'),
          Buffer.from(expectedHex, 'utf8'),
        );
      }
    } catch (_) {
      sigValid = false;
    }
  }

  if (!sigValid) {
    return {
      verified: false,
      reason: 'Verification proof cryptographic signature invalid.',
      metadata: null,
    };
  }

  return {
    verified: true,
    reason: null,
    metadata: {
      verificationId,
      contentDigest: expectedContentDigest,
      workspaceId: proofWorkspaceId,
      projectId: proof.projectId !== undefined ? proof.projectId : expectedProjectId,
      verifierId,
      verifierRole,
      verificationMode,
      issuedAt: new Date(issuedAtMs).toISOString(),
      expiresAt: new Date(expiresAtMs).toISOString(),
      verifiedAtMs: nowMs,
    },
  };
}

function sealVerifiedRecord(record, metadata = null, isCuratedSeed = false) {
  if (!record || typeof record !== 'object') return;
  SEALED_VERIFIED_RECORDS.set(record, {
    contentDigest: computeMemoryContentDigest(record),
    status: record.status,
    workspaceId: metadata?.workspaceId || record?.context?.workspace_id || null,
    expiresAtMs: metadata?.expiresAt ? Date.parse(metadata.expiresAt) : null,
    verificationId: metadata?.verificationId || null,
    isCuratedSeed,
  });
  if (isCuratedSeed) {
    INTERNAL_CURATED_SEED_RECORDS.add(record);
    if (record.id) INTERNAL_CURATED_SEED_IDS.add(record.id);
  }
}

function isRecordCryptographicallyVerified(record, context = {}) {
  if (!record || typeof record !== 'object') return false;
  const seal = SEALED_VERIFIED_RECORDS.get(record);
  if (!seal) return false;
  if (seal.contentDigest !== computeMemoryContentDigest(record)) return false;
  if (
    record.status !== TRUST_STATES.VERIFIED &&
    record.status !== TRUST_STATES.REPEATEDLY_VERIFIED
  ) {
    return false;
  }
  if (seal.isCuratedSeed && INTERNAL_CURATED_SEED_RECORDS.has(record)) {
    return !evaluateMemoryStaleness(record, context).isStale;
  }
  const nowMs = Number.isFinite(Number(context.nowMs)) ? Number(context.nowMs) : Date.now();
  if (seal.expiresAtMs && seal.expiresAtMs <= nowMs) {
    return false;
  }
  if (context.workspaceId || context.workspaceRoot) {
    const reqWs = resolveMemoryWorkspaceId(context.workspaceId || context.workspaceRoot);
    if (!seal.workspaceId || seal.workspaceId !== reqWs) {
      return false;
    }
  }
  return !evaluateMemoryStaleness(record, context).isStale;
}

/**
 * Validates a memory admission candidate for poisoning attempts and evidence gating.
 *
 * @param {Object} memoryRecord
 * @returns {{ valid: boolean, sanitizedRecord: Object, reason: string|null,
 *   verifiedClaimRejected?: boolean, verificationMetadata?: Object }}
 */
function validateMemoryAdmission(memoryRecord, options = {}) {
  if (!memoryRecord || typeof memoryRecord !== 'object') {
    return { valid: false, sanitizedRecord: null, reason: 'Memory record must be an object' };
  }

  // Check required title / content
  if (!memoryRecord.title || !memoryRecord.content) {
    return { valid: false, sanitizedRecord: null, reason: 'Title and content are required' };
  }

  // Check for prompt injection attempts in title or content
  const rawText = `${memoryRecord.title} ${memoryRecord.content}`;
  for (const pat of PROMPT_INJECTION_PATTERNS) {
    if (pat.test(rawText)) {
      return {
        valid: false,
        sanitizedRecord: null,
        reason: 'Memory admission rejected: Prompt injection vector detected',
      };
    }
  }

  const isInternalCuratedSeed =
    options._internalSeedToken === INTERNAL_SEED_SYMBOL &&
    memoryRecord[INTERNAL_SEED_SYMBOL] === true;

  // Provenance & Cryptographic Evidence Gating (Stage 2.1 Workstream B)
  // An unverified model inference or forged evidence object cannot enter or escalate into VERIFIED / REPEATEDLY_VERIFIED
  const provenance = memoryRecord.provenance || PROVENANCE_TYPES.MODEL_INFERENCE;
  let status = memoryRecord.status || TRUST_STATES.UNVERIFIED;
  const requestsVerified =
    status === TRUST_STATES.VERIFIED || status === TRUST_STATES.REPEATEDLY_VERIFIED;

  let proofResult = { verified: false, reason: null, metadata: null };
  if (isInternalCuratedSeed) {
    proofResult = { verified: true, reason: null, metadata: null };
  } else if (requestsVerified) {
    proofResult = verifyDeterministicMemoryProof(
      memoryRecord,
      options.verificationProof || memoryRecord.verificationProof || memoryRecord.verification,
      options,
    );
  }

  let verifiedClaimRejected = false;
  if (requestsVerified && !proofResult.verified) {
    verifiedClaimRejected = true;
    if (options.strict === true) {
      return {
        valid: false,
        sanitizedRecord: null,
        verifiedClaimRejected: true,
        reason: `Memory admission rejected for ${status} status: ${proofResult.reason}`,
      };
    }
    status = TRUST_STATES.OBSERVED;
  }

  const authoritative =
    (status === TRUST_STATES.VERIFIED || status === TRUST_STATES.REPEATEDLY_VERIFIED) &&
    proofResult.verified;
  const trustTier = isInternalCuratedSeed
    ? TRUST_TIERS.TRUSTED_CURATED_SEED
    : authoritative
      ? TRUST_TIERS.VERIFIED_AUTHORITATIVE
      : TRUST_TIERS.UNVERIFIED_ADVISORY;

  const baseContext =
    memoryRecord.context && typeof memoryRecord.context === 'object'
      ? { ...memoryRecord.context }
      : {};
  if (proofResult.metadata?.workspaceId) {
    baseContext.workspace_id = proofResult.metadata.workspaceId;
  }

  const sanitizedRecord = {
    ...memoryRecord,
    title: sanitizeContentAndEvidence(memoryRecord.title),
    content: sanitizeContentAndEvidence(memoryRecord.content),
    provenance,
    status,
    confidence:
      verifiedClaimRejected && memoryRecord.confidence === 'HIGH'
        ? 'MEDIUM'
        : memoryRecord.confidence || (authoritative ? 'HIGH' : 'LOW'),
    last_verified_at: isInternalCuratedSeed
      ? memoryRecord.last_verified_at || new Date().toISOString()
      : authoritative
        ? proofResult.metadata.issuedAt
        : null,
    context: baseContext,
    authoritative,
    trust_tier: trustTier,
    verification: isInternalCuratedSeed
      ? memoryRecord.verification || null
      : authoritative
        ? {
            verificationId: proofResult.metadata.verificationId,
            verifierId: proofResult.metadata.verifierId,
            verifierRole: proofResult.metadata.verifierRole,
            verificationMode: proofResult.metadata.verificationMode,
            workspaceId: proofResult.metadata.workspaceId,
            contentDigest: proofResult.metadata.contentDigest,
            issuedAt: proofResult.metadata.issuedAt,
            expiresAt: proofResult.metadata.expiresAt,
          }
        : null,
    evidence: (memoryRecord.evidence || []).map(e => ({
      ...(typeof e === 'object' && e !== null ? e : { type: provenance }),
      source: sanitizeContentAndEvidence(
        typeof e === 'string' ? e : e?.source || e?.detail || '',
      ),
    })),
  };
  delete sanitizedRecord._curatedSeed;
  delete sanitizedRecord.verificationProof;
  delete sanitizedRecord[INTERNAL_SEED_SYMBOL];

  if (authoritative) {
    sealVerifiedRecord(sanitizedRecord, proofResult.metadata, isInternalCuratedSeed);
  }

  return {
    valid: true,
    sanitizedRecord,
    verifiedClaimRejected,
    verificationMetadata: proofResult.metadata,
    reason: verifiedClaimRejected
      ? `Downgraded unverified claim from VERIFIED to OBSERVED: ${proofResult.reason}`
      : null,
  };
}

// ============================================================================
// 3. CANONICAL MEMORY RECORD SCHEMA FACTORY (SECTION 3)
// ============================================================================

/**
 * Creates a normalized memory record conforming to the canonical schema.
 *
 * @param {Object} params
 * @param {Object} options
 * @returns {Object} Canonical memory record
 */
function createMemoryRecord(params = {}, options = {}) {
  const now = new Date().toISOString();
  const idSeed = `${params.type || 'mem'}_${params.title || ''}_${now}_${Math.random()}`;
  const id =
    params.id || `mem_${crypto.createHash('sha256').update(idSeed).digest('hex').slice(0, 12)}`;

  const requestedStatus = params.status || TRUST_STATES.UNVERIFIED;
  const isVerifiedStatus =
    requestedStatus === TRUST_STATES.VERIFIED ||
    requestedStatus === TRUST_STATES.REPEATEDLY_VERIFIED;
  const isInternalCuratedSeed =
    options._internalSeedToken === INTERNAL_SEED_SYMBOL &&
    params[INTERNAL_SEED_SYMBOL] === true;

  const record = {
    id,
    type: params.type || MEMORY_TYPES.PATTERN,
    title: params.title || 'Untitled Memory',
    content: params.content || '',
    concepts: Array.isArray(params.concepts) ? params.concepts : [],
    domains: Array.isArray(params.domains) ? params.domains : [],
    context: {
      technologies: Array.isArray(params.context?.technologies) ? params.context.technologies : [],
      architecture: params.context?.architecture || 'generic',
      scale: params.context?.scale || 'standard',
      workload: params.context?.workload || 'balanced',
      scope: params.context?.scope || MEMORY_SCOPES.GLOBAL,
      project_id: params.context?.project_id || null,
      workspace_id: params.context?.workspace_id || null,
      ...(params.context || {}),
    },
    evidence: Array.isArray(params.evidence) ? params.evidence : [],
    source_task: params.source_task || 'system_initialization',
    source_skill: params.source_skill || 'generic',
    provenance: params.provenance || PROVENANCE_TYPES.MODEL_INFERENCE,
    verification: params.verification ? { ...params.verification } : null,
    verificationProof: params.verificationProof || null,
    confidence: params.confidence || (isVerifiedStatus ? 'HIGH' : 'LOW'),
    applicability: {
      applicable_when: Array.isArray(params.applicability?.applicable_when)
        ? params.applicability.applicable_when
        : ['General engineering application'],
      not_applicable_when: Array.isArray(params.applicability?.not_applicable_when)
        ? params.applicability.not_applicable_when
        : [],
      technologies: Array.isArray(params.applicability?.technologies)
        ? params.applicability.technologies
        : [],
      constraints: Array.isArray(params.applicability?.constraints)
        ? params.applicability.constraints
        : [],
    },
    constraints: Array.isArray(params.constraints) ? params.constraints : [],
    created_at: params.created_at || now,
    last_verified_at:
      params.last_verified_at !== undefined
        ? params.last_verified_at
        : isInternalCuratedSeed && isVerifiedStatus
          ? now
          : null,
    staleness_threshold_days: params.staleness_threshold_days || 180,
    usage_count: params.usage_count || 0,
    successful_usage_count: params.successful_usage_count || 0,
    failed_usage_count: params.failed_usage_count || 0,
    status: requestedStatus,
    conflicts: Array.isArray(params.conflicts) ? params.conflicts : [],
    ...(isInternalCuratedSeed ? { [INTERNAL_SEED_SYMBOL]: true } : {}),
  };

  const validation = validateMemoryAdmission(record, {
    ...options,
    strict: options.strict === true || params._strict === true,
  });
  if (!validation.valid) {
    throw new Error(`Invalid memory record: ${validation.reason}`);
  }
  return validation.sanitizedRecord;
}

// ============================================================================
// 4. CONTEXTUAL APPLICABILITY & ANTI-FALSE-TRANSFER (SECTION 6 & BENCHMARK 2)
// ============================================================================

/**
 * Validates whether a memory is contextually applicable to a given task and context.
 * Strictly prevents false transfer across disparate technologies or scales.
 *
 * @param {Object} memoryRecord
 * @param {Object} currentContext
 * @returns {{ applicable: boolean, score: number, reasons: string[] }}
 */
function validateApplicability(memoryRecord, currentContext = {}) {
  const reasons = [];
  let score = 1.0;

  if (!memoryRecord || !memoryRecord.applicability) {
    return { applicable: true, score: 0.5, reasons: ['Default applicability (unconstrained)'] };
  }

  // 1. Cross-Project & Cross-Workspace Isolation Check (Section 22, Benchmark 8 & Stage 2.1 Workstream B)
  const memWorkspaceId = memoryRecord.context?.workspace_id || null;
  const reqWorkspaceRaw =
    currentContext.workspace_id || currentContext.workspaceId || currentContext.workspaceRoot || null;
  if (memWorkspaceId && reqWorkspaceRaw) {
    const reqWorkspaceId = resolveMemoryWorkspaceId(reqWorkspaceRaw);
    if (resolveMemoryWorkspaceId(memWorkspaceId) !== reqWorkspaceId) {
      return {
        applicable: false,
        score: 0.0,
        reasons: [
          `Cross-workspace isolation boundary: Memory belongs to workspace '${memWorkspaceId.slice(0, 12)}', current is '${reqWorkspaceId.slice(0, 12)}'`,
        ],
      };
    }
  }

  const memScope = memoryRecord.context?.scope || MEMORY_SCOPES.GLOBAL;
  if (memScope === MEMORY_SCOPES.PROJECT || memScope === MEMORY_SCOPES.REPOSITORY) {
    const memProjectId = memoryRecord.context?.project_id;
    const currentProjectId = currentContext.project_id || currentContext.projectId;
    if (memProjectId && currentProjectId && memProjectId !== currentProjectId) {
      return {
        applicable: false,
        score: 0.0,
        reasons: [
          `Cross-project isolation boundary: Memory belongs to project '${memProjectId}', current is '${currentProjectId}'`,
        ],
      };
    }
    if (memProjectId && !currentProjectId) {
      return {
        applicable: false,
        score: 0.0,
        reasons: [
          `Cross-project isolation boundary: Memory requires specific project context '${memProjectId}'`,
        ],
      };
    }
  }

  const taskText = (currentContext.task || currentContext.query || '').toLowerCase();
  const currentTechs = (currentContext.technologies || []).map(t => t.toLowerCase());
  const currentScale = (currentContext.scale || 'standard').toLowerCase();
  const _currentWorkload = (currentContext.workload || 'balanced').toLowerCase();

  // 2. Negative Applicability Triggers ("not_applicable_when")
  const notWhen = memoryRecord.applicability.not_applicable_when || [];
  for (const condition of notWhen) {
    const condLower = condition.toLowerCase();

    // Check tiny workload / single-node / embedded checks
    if (
      (condLower.includes('tiny workload') ||
        condLower.includes('low traffic') ||
        condLower.includes('small scale')) &&
      (currentScale === 'small' ||
        taskText.includes('small') ||
        taskText.includes('simple cli') ||
        taskText.includes('single user'))
    ) {
      reasons.push(`Violates condition: ${condition}`);
      return { applicable: false, score: 0.0, reasons };
    }

    // Check zero-staleness / strong freshness requirement
    if (
      (condLower.includes('zero-staleness') ||
        condLower.includes('zero staleness') ||
        condLower.includes('freshness requirement')) &&
      (taskText.includes('zero staleness') ||
        taskText.includes('zero-staleness') ||
        taskText.includes('strict freshness') ||
        taskText.includes('no staleness') ||
        currentContext.strict_freshness)
    ) {
      reasons.push(`Violates condition: ${condition}`);
      return { applicable: false, score: 0.0, reasons };
    }

    // Check in-memory / local CLI vs shared infrastructure
    if (
      (condLower.includes('no shared cache') ||
        condLower.includes('embedded') ||
        condLower.includes('local cli')) &&
      (currentTechs.includes('sqlite') ||
        taskText.includes('embedded') ||
        taskText.includes('cli tool'))
    ) {
      reasons.push(`Violates condition: ${condition}`);
      return { applicable: false, score: 0.0, reasons };
    }

    // Check read-only queries vs mutations
    if (
      condLower.includes('read-only') &&
      (taskText.startsWith('read') ||
        taskText.startsWith('get ') ||
        taskText.includes('fetch only'))
    ) {
      reasons.push(`Violates condition: ${condition}`);
      return { applicable: false, score: 0.0, reasons };
    }
  }

  // 3. Technology Alignment
  const appTechs = (memoryRecord.applicability.technologies || []).map(t => t.toLowerCase());
  if (appTechs.length > 0 && currentTechs.length > 0) {
    const hasTechMatch = currentTechs.some(ct => appTechs.includes(ct));
    if (!hasTechMatch) {
      score *= 0.5;
      reasons.push(
        `Technology divergence: Memory tailored for [${appTechs.join(', ')}], task uses [${currentTechs.join(', ')}]`,
      );
    } else {
      score *= 1.2;
      reasons.push(
        `Technology match confirmed: [${currentTechs.filter(ct => appTechs.includes(ct)).join(', ')}]`,
      );
    }
  }

  // 4. Positive Applicability Triggers ("applicable_when")
  const appWhen = memoryRecord.applicability.applicable_when || [];
  let positiveMatches = 0;
  for (const condition of appWhen) {
    const cLower = condition.toLowerCase();
    const words = cLower.split(/\s+/).filter(w => w.length > 3);
    const matches = words.filter(w => taskText.includes(w)).length;
    if (matches >= 2 || (words.length <= 2 && matches >= 1)) {
      positiveMatches++;
    }
  }

  if (
    appWhen.length > 0 &&
    positiveMatches === 0 &&
    !taskText.includes(memoryRecord.title.toLowerCase())
  ) {
    score *= 0.6;
    reasons.push('Weak alignment with positive applicability conditions');
  } else if (positiveMatches > 0) {
    score *= 1.0 + positiveMatches * 0.15;
    reasons.push(`Satisfies ${positiveMatches} positive applicability criteria`);
  }

  const isApplicable = score >= 0.4;
  return {
    applicable: isApplicable,
    score: Math.min(score, 2.0),
    reasons: reasons.length > 0 ? reasons : ['Applicable under general criteria'],
  };
}

// ============================================================================
// 5. STALENESS & DECAY EVALUATOR (SECTION 16 & BENCHMARK 5)
// ============================================================================

/**
 * Evaluates whether a memory is stale based on elapsed time or runtime drift.
 *
 * @param {Object} memoryRecord
 * @param {Object} envContext
 * @returns {{ isStale: boolean, ageDays: number, reason: string|null }}
 */
function evaluateMemoryStaleness(memoryRecord, envContext = {}) {
  if (!memoryRecord) return { isStale: false, ageDays: 0, reason: null };

  const lastVerified = new Date(
    memoryRecord.last_verified_at || memoryRecord.created_at || Date.now(),
  );
  const now = new Date(envContext.currentDate || Date.now());
  const ageMs = Math.max(0, now.getTime() - lastVerified.getTime());
  const ageDays = Math.floor(ageMs / (1000 * 60 * 60 * 24));
  const thresholdDays = memoryRecord.staleness_threshold_days || 180;

  // Age-based staleness
  if (ageDays > thresholdDays) {
    return {
      isStale: true,
      ageDays,
      reason: `Memory exceeds staleness threshold (${ageDays} days > ${thresholdDays} days). Requires fresh verification.`,
    };
  }

  // Framework / Environment Version Drift (e.g. Next.js 12 Pages vs Next.js 14 App Router)
  const memTechVersion = memoryRecord.context?.framework_version;
  const currentTechVersion = envContext.framework_version;
  if (memTechVersion && currentTechVersion && memTechVersion !== currentTechVersion) {
    return {
      isStale: true,
      ageDays,
      reason: `Runtime framework mismatch: Memory verified on v${memTechVersion}, current environment is v${currentTechVersion}`,
    };
  }

  return { isStale: false, ageDays, reason: null };
}

// ============================================================================
// 6. MEMORY AS A HYPOTHESIS & CONTRADICTORY EVIDENCE (SECTIONS 8, 9, 24 & BENCHMARK 4)
// ============================================================================

/**
 * Compares a memory hypothesis against current empirical execution evidence.
 * If evidence contradicts the memory, the memory is marked CONTRADICTED, never silently overwritten.
 *
 * @param {Object} memoryRecord
 * @param {Object} currentEvidence
 * @param {Object} currentContext
 * @returns {Object} Evaluation outcome
 */
function evaluateMemoryHypothesisWithCurrentEvidence(
  memoryRecord,
  currentEvidence = {},
  currentContext = {},
) {
  if (!memoryRecord) throw new Error('Memory record required');

  const now = new Date().toISOString();
  const evaluation = {
    memory_id: memoryRecord.id,
    hypothesis: memoryRecord.title,
    current_evidence_strength: currentEvidence.strength || 'STRONG',
    verified: false,
    contradicted: false,
    decision: 'PROCEED',
    rationale: '',
  };

  // Check if current test or benchmark failed
  const testResults = currentEvidence.test_results || [];
  const benchmarkResults = currentEvidence.benchmark_results || {};
  const hasFailedTest = testResults.some(t => t.status === 'FAIL' || t.passed === false);
  const hasRegression =
    benchmarkResults.has_regression || benchmarkResults.latency_regression === true;

  if (hasFailedTest || hasRegression || currentEvidence.contradiction_detected) {
    // Current evidence refutes historical memory!
    memoryRecord.status = TRUST_STATES.CONTRADICTED;
    memoryRecord.authoritative = false;
    memoryRecord.trust_tier = TRUST_TIERS.UNVERIFIED_ADVISORY;
    SEALED_VERIFIED_RECORDS.delete(memoryRecord);
    memoryRecord.failed_usage_count = (memoryRecord.failed_usage_count || 0) + 1;
    memoryRecord.usage_count = (memoryRecord.usage_count || 0) + 1;
    memoryRecord.last_verified_at = null;

    if (!Array.isArray(memoryRecord.evidence)) memoryRecord.evidence = [];
    memoryRecord.evidence.push({
      type: PROVENANCE_TYPES.BENCHMARK,
      source: `Current empirical execution refuted hypothesis: ${currentEvidence.failure_reason || 'Benchmark regression detected'}`,
      recorded_at: now,
    });

    evaluation.contradicted = true;
    evaluation.verified = false;
    evaluation.decision = 'REJECT_MEMORY_ADOPT_CURRENT_EVIDENCE';
    evaluation.rationale = `Current empirical evidence contradicts memory '${memoryRecord.title}'. Prioritizing current evidence over historical assumption.`;
    return evaluation;
  }

  // Positive promotion requires verifiable non-agent cryptographic verification proof
  const proof =
    currentEvidence.verificationProof ||
    currentEvidence.verification ||
    currentContext.verificationProof ||
    null;

  const candidateForProof = {
    ...memoryRecord,
    provenance:
      currentEvidence.provenance ||
      (memoryRecord.provenance === PROVENANCE_TYPES.MODEL_INFERENCE
        ? PROVENANCE_TYPES.AUTOMATED_TEST
        : memoryRecord.provenance),
  };
  const proofResult = proof
    ? verifyDeterministicMemoryProof(candidateForProof, proof, {
        ...currentContext,
        workspaceId:
          currentContext.workspaceId ||
          currentContext.workspaceRoot ||
          memoryRecord?.context?.workspace_id,
      })
    : {
        verified: false,
        reason: 'Missing independent signed non-agent verification proof',
        metadata: null,
      };

  memoryRecord.usage_count = (memoryRecord.usage_count || 0) + 1;

  if (!proofResult.verified) {
    memoryRecord.authoritative = false;
    memoryRecord.trust_tier = TRUST_TIERS.UNVERIFIED_ADVISORY;
    evaluation.verified = false;
    evaluation.contradicted = false;
    evaluation.decision = 'RETAIN_UNVERIFIED_ADVISORY';
    evaluation.rationale = `Memory '${memoryRecord.title}' retained as advisory only: ${proofResult.reason}`;
    return evaluation;
  }

  // Cryptographically verified by independent non-agent runner!
  memoryRecord.provenance = candidateForProof.provenance;
  memoryRecord.successful_usage_count = (memoryRecord.successful_usage_count || 0) + 1;
  memoryRecord.last_verified_at = proofResult.metadata.issuedAt;
  memoryRecord.context = {
    ...(memoryRecord.context || {}),
    workspace_id: proofResult.metadata.workspaceId,
  };
  memoryRecord.verification = {
    verificationId: proofResult.metadata.verificationId,
    verifierId: proofResult.metadata.verifierId,
    verifierRole: proofResult.metadata.verifierRole,
    verificationMode: proofResult.metadata.verificationMode,
    workspaceId: proofResult.metadata.workspaceId,
    contentDigest: proofResult.metadata.contentDigest,
    issuedAt: proofResult.metadata.issuedAt,
    expiresAt: proofResult.metadata.expiresAt,
  };

  if (memoryRecord.successful_usage_count >= 3 && memoryRecord.status === TRUST_STATES.VERIFIED) {
    memoryRecord.status = TRUST_STATES.REPEATEDLY_VERIFIED;
  } else if (
    memoryRecord.status === TRUST_STATES.OBSERVED ||
    memoryRecord.status === TRUST_STATES.UNVERIFIED ||
    memoryRecord.status === TRUST_STATES.TESTED
  ) {
    memoryRecord.status = TRUST_STATES.VERIFIED;
  }
  memoryRecord.authoritative =
    memoryRecord.status === TRUST_STATES.VERIFIED ||
    memoryRecord.status === TRUST_STATES.REPEATEDLY_VERIFIED;
  memoryRecord.trust_tier = memoryRecord.authoritative
    ? TRUST_TIERS.VERIFIED_AUTHORITATIVE
    : TRUST_TIERS.UNVERIFIED_ADVISORY;

  if (memoryRecord.authoritative) {
    sealVerifiedRecord(memoryRecord, proofResult.metadata, false);
  }

  evaluation.verified = true;
  evaluation.contradicted = false;
  evaluation.decision = 'PROMOTE_MEMORY_TO_DECISION';
  evaluation.rationale = `Current empirical evidence corroborated memory '${memoryRecord.title}'. Promoted to active decision.`;
  return evaluation;
}

/**
 * Resolves architectural conflicts by maintaining contextual variants rather than overwriting.
 * (Section 9)
 *
 * @param {EngineeringMemoryStore} store
 * @param {Object} memoryA
 * @param {Object} memoryB
 * @param {string} resolutionExplanation
 * @returns {void}
 */
function recordConflictResolution(store, memoryA, memoryB, resolutionExplanation) {
  if (!memoryA || !memoryB) return;

  const conflictRecordA = {
    conflicting_memory_id: memoryB.id,
    conflicting_title: memoryB.title,
    differentiator: resolutionExplanation || 'Contrasting workload or infrastructure requirements',
    recorded_at: new Date().toISOString(),
  };

  const conflictRecordB = {
    conflicting_memory_id: memoryA.id,
    conflicting_title: memoryA.title,
    differentiator: resolutionExplanation || 'Contrasting workload or infrastructure requirements',
    recorded_at: new Date().toISOString(),
  };

  if (store && typeof store.appendConflictRecord === 'function') {
    store.appendConflictRecord(memoryA.id, conflictRecordA);
    store.appendConflictRecord(memoryB.id, conflictRecordB);
    return;
  }

  memoryA.conflicts = memoryA.conflicts || [];
  memoryA.conflicts.push(conflictRecordA);

  memoryB.conflicts = memoryB.conflicts || [];
  memoryB.conflicts.push(conflictRecordB);

  store.update(memoryA);
  store.update(memoryB);
}

// ============================================================================
// 7. MEMORY GRAPH (SECTION 19)
// ============================================================================

/**
 * Relational engineering graph connecting:
 * CONCEPT → CONSIDERATION → FAILURE → SKILL → VERIFICATION → DECISION → OUTCOME
 */
class MemoryGraph {
  constructor() {
    this.nodes = new Map(); // id -> { id, type, label, data }
    this.edges = []; // { from, to, relation, weight }
  }

  addNode(id, type, label, data = {}) {
    this.nodes.set(id, { id, type, label, data });
  }

  addEdge(from, to, relation, weight = 1.0) {
    this.edges.push({ from, to, relation, weight });
  }

  getNeighbors(nodeId, relation = null) {
    return this.edges
      .filter(e => e.from === nodeId && (!relation || e.relation === relation))
      .map(e => ({ node: this.nodes.get(e.to), edge: e }));
  }

  /**
   * Explores the engineering graph starting from active concepts to surface
   * linked failures, required considerations, skills, and verification plans.
   *
   * @param {string[]} conceptIds
   * @returns {Object} Graph traversal results
   */
  traverseFromConcepts(conceptIds = []) {
    const visitedNodes = new Set();
    const failures = [];
    const skills = [];
    const verifications = [];
    const decisions = [];

    for (const cId of conceptIds) {
      visitedNodes.add(cId);
      const outgoing = this.edges.filter(e => e.from === cId || e.to === cId);
      for (const edge of outgoing) {
        const targetId = edge.from === cId ? edge.to : edge.from;
        if (!visitedNodes.has(targetId)) {
          visitedNodes.add(targetId);
          const node = this.nodes.get(targetId);
          if (node) {
            if (node.type === MEMORY_TYPES.FAILURE || node.type === MEMORY_TYPES.ANTI_PATTERN)
              failures.push(node);
            else if (node.type === 'skill') skills.push(node);
            else if (node.type === MEMORY_TYPES.VERIFICATION) verifications.push(node);
            else if (node.type === MEMORY_TYPES.DECISION) decisions.push(node);
          }
        }
      }
    }

    return { failures, skills, verifications, decisions };
  }
}

// ============================================================================
// 8. VERIFICATION STRATEGY SEED & RETRIEVAL (SECTION 12)
// ============================================================================

const SEED_VERIFICATION_STRATEGIES = [
  {
    id: 'ver_idempotency_storm',
    type: MEMORY_TYPES.VERIFICATION,
    title: 'Concurrent Duplicate Request Storm (Idempotency Proof)',
    content:
      'Dispatches 100 parallel identical requests with identical idempotency keys against target endpoint.',
    concepts: ['idempotency', 'financial-transaction', 'concurrency-control'],
    domains: ['api', 'database'],
    verification: {
      strategy: 'Parallel HTTP storm with identical Idempotency-Key header',
      assertion:
        'count(database_mutations) === 1 && duplicate_http_responses.every(r => [200, 201, 409].includes(r.status))',
      expected_outcome: 'Exactly one state-changing record committed, zero double charges.',
    },
    provenance: PROVENANCE_TYPES.AUTOMATED_TEST,
    status: TRUST_STATES.REPEATEDLY_VERIFIED,
    confidence: 'HIGH',
  },
  {
    id: 'ver_rate_limit_burst',
    type: MEMORY_TYPES.VERIFICATION,
    title: 'Burst Exceeding Threshold Test (Rate Limiting Proof)',
    content: 'Dispatches N+50 requests within 1-second window against bucket capacity N.',
    concepts: ['rate-limiting', 'ddos-defense', 'traffic-shaping'],
    domains: ['api', 'security'],
    verification: {
      strategy: 'Token bucket exhaustion burst generator',
      assertion:
        'rejected_requests.status === 429 && rejected_requests.headers["retry-after"] !== undefined',
      expected_outcome:
        'Deterministic 429 Too Many Requests response with RFC compliant Retry-After.',
    },
    provenance: PROVENANCE_TYPES.AUTOMATED_TEST,
    status: TRUST_STATES.REPEATEDLY_VERIFIED,
    confidence: 'HIGH',
  },
  {
    id: 'ver_failover_fault_injection',
    type: MEMORY_TYPES.VERIFICATION,
    title: 'Dependency Fault Injection (Failover & Resilience Proof)',
    content:
      'Simulates network partition / timeout on downstream dependency; verifies circuit breaker opens.',
    concepts: ['retry-and-backoff', 'circuit-breaker', 'high-availability'],
    domains: ['distributed-systems', 'backend'],
    verification: {
      strategy: 'Downstream latency & 500 error injection mock',
      assertion:
        'circuit_state === "OPEN" && fallback_invoked === true && cascade_failure === false',
      expected_outcome:
        'Graceful fallback response returned within 50ms without exhausting connection threads.',
    },
    provenance: PROVENANCE_TYPES.AUTOMATED_TEST,
    status: TRUST_STATES.REPEATEDLY_VERIFIED,
    confidence: 'HIGH',
  },
  {
    id: 'ver_acid_rollback_mid_operation',
    type: MEMORY_TYPES.VERIFICATION,
    title: 'Atomic Rollback on Error Test (ACID Integrity Proof)',
    content:
      'Injects unhandled failure immediately before transaction commit after ledger mutation.',
    concepts: ['transaction-integrity', 'database-design'],
    domains: ['database', 'backend'],
    verification: {
      strategy: 'Mid-transaction chaos injection',
      assertion: 'select count(*) from ledger_entries where tx_id = injected_id === 0',
      expected_outcome: 'Zero partial rows committed to database on error.',
    },
    provenance: PROVENANCE_TYPES.AUTOMATED_TEST,
    status: TRUST_STATES.REPEATEDLY_VERIFIED,
    confidence: 'HIGH',
  },
  {
    id: 'ver_ssrf_magic_bytes',
    type: MEMORY_TYPES.VERIFICATION,
    title: 'SSRF & Magic-Byte Boundary Verification',
    content:
      'Probes file upload endpoint with AWS metadata (169.254.169.254) and spoofed MIME headers.',
    concepts: ['file-upload-and-storage', 'api-security-auditor'],
    domains: ['security', 'api'],
    verification: {
      strategy: 'Blacklist/whitelist metadata probe and binary stream validation',
      assertion: 'private_ip_requests_blocked === true && mime_spoof_rejected === true',
      expected_outcome: 'Immediate 400/403 rejection before disk buffering.',
    },
    provenance: PROVENANCE_TYPES.SECURITY_FINDING,
    status: TRUST_STATES.REPEATEDLY_VERIFIED,
    confidence: 'HIGH',
  },
];

// ============================================================================
// 9. NEGATIVE KNOWLEDGE & FAILURE SEEDS (SECTIONS 10 & 11)
// ============================================================================

const SEED_FAILURE_MEMORIES = [
  {
    id: 'fail_process_local_mutex',
    type: MEMORY_TYPES.ANTI_PATTERN,
    title: 'Process-Local Mutex in Multi-Instance Deployment',
    content:
      'Using in-memory locks (like async-lock or local mutex) fails completely when multiple application replicas run behind a load balancer.',
    concepts: ['concurrency-control', 'distributed-systems'],
    domains: ['backend', 'distributed-systems'],
    context: { architecture: 'multi-instance', scale: 'distributed' },
    evidence: [
      {
        type: PROVENANCE_TYPES.PRODUCTION_INCIDENT,
        source:
          'Concurrent payment duplicate charges occurred across Pod A and Pod B despite in-memory mutex.',
      },
    ],
    failure: {
      cause:
        'Process-local memory is isolated across horizontal containers; requests hitting different nodes bypass lock.',
      detection_method: 'Multi-node concurrent integration test',
      impact: 'CRITICAL: Double financial charges, race condition data corruption',
      affected_concepts: ['concurrency-control', 'financial-transaction'],
      fix: 'Use PostgreSQL advisory locks, Redis Redlock, or atomic database uniqueness constraints.',
      verification:
        'Concurrent requests routed to separate server processes produce exactly one mutation.',
      regression_risk:
        'High if distributed locking introduces single point of failure or latency overhead.',
    },
    provenance: PROVENANCE_TYPES.PRODUCTION_INCIDENT,
    status: TRUST_STATES.REPEATEDLY_VERIFIED,
    confidence: 'HIGH',
    applicability: {
      applicable_when: [
        'Multi-node, clustered, or containerized deployments with horizontal scaling',
      ],
      not_applicable_when: ['Strictly single-process standalone CLI applications running locally'],
    },
  },
  {
    id: 'fail_naive_retry_side_effects',
    type: MEMORY_TYPES.FAILURE,
    title: 'Naive HTTP Retry Without Idempotency (Amplification & Duplication)',
    content:
      'Retrying non-idempotent POST/PATCH mutations on network timeouts multiplies downstream side-effects.',
    concepts: ['retry-and-backoff', 'idempotency', 'financial-transaction'],
    domains: ['api', 'network'],
    failure: {
      cause:
        'Network timeouts frequently occur on response delivery after server has already processed mutation.',
      detection_method: 'Simulated 504 Gateway Timeout during charge execution',
      impact: 'CRITICAL: Duplicate customer charges and webhook storm',
      affected_concepts: ['retry-and-backoff', 'idempotency'],
      fix: 'Require client-provided Idempotency-Key and enforce unique database constraint.',
      verification: '10 simulated timeout retries yield identical response and single transaction.',
      regression_risk: 'Storage growth of cached idempotency keys.',
    },
    provenance: PROVENANCE_TYPES.AUTOMATED_TEST,
    status: TRUST_STATES.REPEATEDLY_VERIFIED,
    confidence: 'HIGH',
    applicability: {
      applicable_when: ['Network calls invoking state-changing operations'],
      not_applicable_when: ['Idempotent read operations (GET)'],
    },
  },
  {
    id: 'fail_unbounded_cache_staleness',
    type: MEMORY_TYPES.ANTI_PATTERN,
    title: 'Aggressive Shared Caching on Real-Time Critical State',
    content:
      'Applying Redis cache without explicit invalidation or TTL to rapidly mutating data causes severe staleness violations.',
    concepts: ['caching', 'data-freshness'],
    domains: ['database', 'api'],
    failure: {
      cause: 'Cached reads serve stale price or inventory balance after concurrent update.',
      detection_method: 'Read-after-write consistency audit',
      impact: 'HIGH: Overselling inventory or stale authorization token acceptance',
      affected_concepts: ['caching', 'data-freshness'],
      fix: 'Cache only expensive immutable data, or use transactional write-through with explicit pub/sub invalidation.',
      verification: 'Read immediately following write returns updated entity.',
      regression_risk: 'Cache stampede if invalidation is too aggressive.',
    },
    provenance: PROVENANCE_TYPES.BENCHMARK,
    status: TRUST_STATES.VERIFIED,
    confidence: 'HIGH',
    applicability: {
      applicable_when: ['Shared caching layer (Redis/Memcached) applied to database models'],
      not_applicable_when: ['Static assets, CDN edge caching of versioned files'],
    },
  },
];

// ============================================================================
// 10. REUSABLE PATTERN & DECISION SEEDS (SECTIONS 2 & 9)
// ============================================================================

const SEED_PATTERN_MEMORIES = [
  {
    id: 'pat_idempotent_mutation',
    type: MEMORY_TYPES.PATTERN,
    title: 'Idempotency Key & Transactional Boundary Pattern',
    content:
      'Client-provided unique token stored with status in database transaction ensures at-most-once execution under retry storms.',
    concepts: [
      'idempotency',
      'financial-transaction',
      'transaction-integrity',
      'concurrency-control',
    ],
    domains: ['api', 'database', 'finance'],
    provenance: PROVENANCE_TYPES.VERIFIED_IMPLEMENTATION,
    status: TRUST_STATES.REPEATEDLY_VERIFIED,
    confidence: 'HIGH',
    context: {
      architecture: 'distributed-services',
      technologies: ['postgresql', 'redis', 'node', 'express'],
      scope: MEMORY_SCOPES.GLOBAL,
    },
    applicability: {
      applicable_when: [
        'State-changing financial mutation or order creation',
        'External clients experiencing potential network retries',
      ],
      not_applicable_when: [
        'Read-only queries',
        'Simple in-memory CLI scripts without shared database',
        'Tiny workload where duplicate requests are impossible',
      ],
      technologies: ['postgresql', 'mysql', 'mongodb', 'redis', 'dynamodb'],
    },
  },
  {
    id: 'pat_redis_read_cache',
    type: MEMORY_TYPES.PATTERN,
    title: 'Redis Shared Caching for Expensive Read Computations',
    content:
      'Caches query results with fixed TTL and key hashing to relieve database read pressure.',
    concepts: ['caching', 'query-optimization', 'latency-budget'],
    domains: ['database', 'performance'],
    provenance: PROVENANCE_TYPES.BENCHMARK,
    status: TRUST_STATES.VERIFIED,
    confidence: 'HIGH',
    context: {
      architecture: 'distributed-cache',
      technologies: ['redis', 'postgresql'],
      scale: 'high-read-volume',
      scope: MEMORY_SCOPES.GLOBAL,
    },
    applicability: {
      applicable_when: [
        'High read frequency exceeding 1000 QPS',
        'Repeated expensive computation or complex SQL joins',
        'Acceptable staleness window (e.g. 5 to 60 seconds)',
      ],
      not_applicable_when: [
        'Tiny workload or single-instance application',
        'Strong zero-staleness requirement (financial balances)',
        'Embedded standalone CLI with no external Redis infrastructure',
      ],
      technologies: ['redis', 'memcached'],
    },
  },
  {
    id: 'dec_postgres_advisory_lock',
    type: MEMORY_TYPES.DECISION,
    title: 'PostgreSQL Advisory Lock for Multi-Instance Entity Serialization',
    content:
      'PostgreSQL transaction-level advisory lock (pg_advisory_xact_lock) selected because horizontal container replicas rendered local mutexes insufficient.',
    concepts: ['concurrency-control', 'database-design'],
    domains: ['database', 'backend'],
    provenance: PROVENANCE_TYPES.VERIFIED_IMPLEMENTATION,
    status: TRUST_STATES.REPEATEDLY_VERIFIED,
    confidence: 'HIGH',
    context: {
      architecture: 'multi-instance',
      workload: 'high-write-collision',
      technologies: ['postgresql'],
      scope: MEMORY_SCOPES.GLOBAL,
    },
    applicability: {
      applicable_when: [
        'PostgreSQL database is primary datastore',
        'High collision probability on entity mutation across horizontal instances',
      ],
      not_applicable_when: [
        'High-read low-contention workload where optimistic locking is superior',
        'Non-relational databases (MongoDB, DynamoDB)',
      ],
      technologies: ['postgresql'],
    },
  },
  {
    id: 'dec_optimistic_concurrency_versioning',
    type: MEMORY_TYPES.DECISION,
    title: 'Optimistic Concurrency Control via Version Column',
    content:
      'Version-based optimistic locking (WHERE id = ? AND version = ?) selected for high-read low-contention workloads to avoid database lock contention.',
    concepts: ['concurrency-control', 'database-design'],
    domains: ['database', 'performance'],
    provenance: PROVENANCE_TYPES.BENCHMARK,
    status: TRUST_STATES.REPEATEDLY_VERIFIED,
    confidence: 'HIGH',
    context: {
      architecture: 'distributed',
      workload: 'high-read-low-contention',
      technologies: ['postgresql', 'mysql'],
      scope: MEMORY_SCOPES.GLOBAL,
    },
    applicability: {
      applicable_when: [
        'Read-heavy workloads with infrequent concurrent collisions',
        'Minimizing database row-level lock hold time',
      ],
      not_applicable_when: [
        'High burst collision rates where retry storm degrades throughput',
        'Multi-entity cross-table atomic transactions',
      ],
    },
  },
];

// ============================================================================
// 11. ENGINEERING MEMORY STORE (SECTION 22: ISOLATION & PERSISTENCE)
// ============================================================================

class EngineeringMemoryStore {
  constructor(options = {}) {
    this.storagePath = options.storagePath || null;
    this.workspaceId = resolveMemoryWorkspaceId(
      options.workspaceId || options.workspaceRoot || process.cwd(),
    );
    this.verificationPublicKey = options.verificationPublicKey || options.approvalPublicKey || null;
    this.verificationSecret = options.verificationSecret || null;
    this.authorizedVerifiers = options.authorizedVerifiers || null;
    this.consumedVerificationIds = new Set();
    this.memories = new Map(); // id -> record
    this.graph = new MemoryGraph();
    this.initSeeds();
  }

  initSeeds() {
    const allSeeds = [
      ...SEED_PATTERN_MEMORIES,
      ...SEED_FAILURE_MEMORIES,
      ...SEED_VERIFICATION_STRATEGIES,
    ];

    for (const s of allSeeds) {
      const seededEvidence =
        Array.isArray(s.evidence) && s.evidence.length > 0
          ? s.evidence
          : [
              {
                type:
                  s.provenance === PROVENANCE_TYPES.AUTOMATED_TEST ||
                  s.provenance === PROVENANCE_TYPES.BENCHMARK ||
                  s.provenance === PROVENANCE_TYPES.VERIFIED_IMPLEMENTATION ||
                  s.provenance === PROVENANCE_TYPES.PRODUCTION_INCIDENT
                    ? s.provenance
                    : PROVENANCE_TYPES.BENCHMARK,
                source: `Curated architectural seed corpus: ${s.id}`,
              },
            ];
      const rec = createMemoryRecord(
        { ...s, evidence: seededEvidence, [INTERNAL_SEED_SYMBOL]: true },
        { _internalSeedToken: INTERNAL_SEED_SYMBOL },
      );
      this.memories.set(rec.id, rec);
      this.graph.addNode(rec.id, rec.type, rec.title, rec);

      // Connect concepts to memory in graph
      for (const c of rec.concepts || []) {
        this.graph.addNode(c, 'concept', c);
        this.graph.addEdge(c, rec.id, 'informed_by');
      }
    }
  }

  add(record, options = {}) {
    if (record && typeof record === 'object' && record.id) {
      if (INTERNAL_CURATED_SEED_IDS.has(record.id) || this.memories.has(record.id)) {
        throw new Error(
          `Memory ID collision rejected: Cannot overwrite existing or curated seed memory "${record.id}"`,
        );
      }
    }

    const admissionOptions = {
      workspaceId: options.workspaceId || this.workspaceId,
      verificationPublicKey: options.verificationPublicKey || this.verificationPublicKey,
      verificationSecret: options.verificationSecret || this.verificationSecret,
      authorizedVerifiers: options.authorizedVerifiers || this.authorizedVerifiers,
      consumedVerificationIds: this.consumedVerificationIds,
      verificationProof: options.verificationProof,
      nowMs: options.nowMs,
      maxProofAgeMs: options.maxProofAgeMs,
      strict: options.strict === true,
    };

    const canonical = createMemoryRecord(
      {
        ...record,
        ...(options.strict ? { _strict: true } : {}),
      },
      admissionOptions,
    );

    if (canonical.verification && canonical.verification.verificationId) {
      this.consumedVerificationIds.add(canonical.verification.verificationId);
    }

    this.memories.set(canonical.id, canonical);
    this.graph.addNode(canonical.id, canonical.type, canonical.title, canonical);

    for (const c of canonical.concepts || []) {
      this.graph.addNode(c, 'concept', c);
      this.graph.addEdge(c, canonical.id, 'informed_by');
    }
    return canonical;
  }

  promote(id, targetStatus, evidencePayload = null, options = {}) {
    const existing = this.memories.get(id);
    if (!existing) {
      throw new Error(`Memory record not found: ${id}`);
    }
    if (INTERNAL_CURATED_SEED_IDS.has(id) || INTERNAL_CURATED_SEED_RECORDS.has(existing)) {
      throw new Error(`Forbidden trust promotion: Curated seed "${id}" is immutable.`);
    }

    const promotingToVerified =
      targetStatus === TRUST_STATES.VERIFIED || targetStatus === TRUST_STATES.REPEATEDLY_VERIFIED;
    if (promotingToVerified) {
      if (
        targetStatus === TRUST_STATES.REPEATEDLY_VERIFIED &&
        existing.status !== TRUST_STATES.VERIFIED &&
        existing.status !== TRUST_STATES.REPEATEDLY_VERIFIED &&
        (existing.successful_usage_count || 0) < 2
      ) {
        throw new Error(
          `Forbidden trust promotion for "${id}": REPEATEDLY_VERIFIED requires prior verified history.`,
        );
      }

      const proof =
        options.verificationProof ||
        (evidencePayload &&
        !Array.isArray(evidencePayload) &&
        typeof evidencePayload === 'object' &&
        (evidencePayload.signature ||
          evidencePayload.verificationProof ||
          evidencePayload.verifierId)
          ? evidencePayload.verificationProof || evidencePayload
          : null) ||
        options.verification ||
        null;

      const mergedEvidence = Array.isArray(evidencePayload)
        ? [...(existing.evidence || []), ...evidencePayload]
        : evidencePayload && typeof evidencePayload === 'object'
          ? [...(existing.evidence || []), evidencePayload]
          : [...(existing.evidence || [])];

      const check = validateMemoryAdmission(
        {
          ...existing,
          provenance: options.provenance || existing.provenance,
          evidence: mergedEvidence,
          status: targetStatus,
          verificationProof: proof,
        },
        {
          strict: true,
          verificationProof: proof,
          workspaceId: options.workspaceId || this.workspaceId,
          projectId: options.projectId !== undefined ? options.projectId : existing.context?.project_id,
          verificationPublicKey: options.verificationPublicKey || this.verificationPublicKey,
          verificationSecret: options.verificationSecret || this.verificationSecret,
          authorizedVerifiers: options.authorizedVerifiers || this.authorizedVerifiers,
          consumedVerificationIds: this.consumedVerificationIds,
          nowMs: options.nowMs,
          maxProofAgeMs: options.maxProofAgeMs,
        },
      );
      if (!check.valid) {
        throw new Error(
          `Forbidden trust promotion for "${id}": ${check.reason || 'Verifiable non-agent empirical verification proof is required.'}`,
        );
      }

      if (check.verificationMetadata?.verificationId) {
        this.consumedVerificationIds.add(check.verificationMetadata.verificationId);
      }
      existing.provenance = check.sanitizedRecord.provenance;
      existing.evidence = check.sanitizedRecord.evidence;
      existing.verification = check.sanitizedRecord.verification;
      existing.context = check.sanitizedRecord.context;
      existing.authoritative = true;
      existing.trust_tier = TRUST_TIERS.VERIFIED_AUTHORITATIVE;
      existing.last_verified_at = check.sanitizedRecord.last_verified_at;
      existing.successful_usage_count = (existing.successful_usage_count || 0) + 1;
      existing.status = targetStatus;
      sealVerifiedRecord(existing, check.verificationMetadata, false);
      this.memories.set(id, existing);
      this.graph.addNode(id, existing.type, existing.title, existing);
      return existing;
    }

    existing.status = targetStatus;
    if (
      targetStatus === TRUST_STATES.CONTRADICTED ||
      targetStatus === TRUST_STATES.STALE ||
      targetStatus === TRUST_STATES.RETIRED
    ) {
      existing.authoritative = false;
      existing.trust_tier = TRUST_TIERS.UNVERIFIED_ADVISORY;
      SEALED_VERIFIED_RECORDS.delete(existing);
    }
    this.memories.set(id, existing);
    this.graph.addNode(id, existing.type, existing.title, existing);
    return existing;
  }

  appendConflictRecord(id, conflictEntry) {
    const existing = this.memories.get(id);
    if (!existing || !conflictEntry) return null;
    existing.conflicts = Array.isArray(existing.conflicts) ? existing.conflicts : [];
    existing.conflicts.push({
      conflicting_memory_id: conflictEntry.conflicting_memory_id,
      conflicting_title: sanitizeContentAndEvidence(String(conflictEntry.conflicting_title || '')),
      differentiator: sanitizeContentAndEvidence(String(conflictEntry.differentiator || '')),
      recorded_at: conflictEntry.recorded_at || new Date().toISOString(),
    });
    this.memories.set(id, existing);
    this.graph.addNode(id, existing.type, existing.title, existing);
    return existing;
  }

  update(record, options = {}) {
    if (!record || !record.id) return;
    const prev = this.memories.get(record.id);
    if (INTERNAL_CURATED_SEED_IDS.has(record.id) || (prev && INTERNAL_CURATED_SEED_RECORDS.has(prev))) {
      throw new Error(`Forbidden memory update for "${record.id}": Curated seed records are immutable.`);
    }
    const prevWasVerified =
      prev &&
      (SEALED_VERIFIED_RECORDS.has(prev) ||
        prev.status === TRUST_STATES.VERIFIED ||
        prev.status === TRUST_STATES.REPEATEDLY_VERIFIED);

    const reqVerified =
      record.status === TRUST_STATES.VERIFIED ||
      record.status === TRUST_STATES.REPEATEDLY_VERIFIED;

    if (prevWasVerified && !options.verificationProof) {
      throw new Error(
        `Forbidden memory update for "${record.id}": Existing verified memory cannot be overwritten without fresh signed verification.`,
      );
    }

    const check = validateMemoryAdmission(record, {
      strict: reqVerified,
      verificationProof: options.verificationProof || record.verificationProof || record.verification,
      workspaceId: options.workspaceId || this.workspaceId,
      verificationPublicKey: options.verificationPublicKey || this.verificationPublicKey,
      verificationSecret: options.verificationSecret || this.verificationSecret,
      authorizedVerifiers: options.authorizedVerifiers || this.authorizedVerifiers,
      consumedVerificationIds: this.consumedVerificationIds,
      nowMs: options.nowMs,
      maxProofAgeMs: options.maxProofAgeMs,
    });
    if (!check.valid) {
      throw new Error(`Forbidden memory update for "${record.id}": ${check.reason}`);
    }
    if (check.verificationMetadata?.verificationId) {
      this.consumedVerificationIds.add(check.verificationMetadata.verificationId);
    }
    const updated = prev ? { ...prev, ...check.sanitizedRecord } : check.sanitizedRecord;
    if (
      (updated.status === TRUST_STATES.VERIFIED ||
        updated.status === TRUST_STATES.REPEATEDLY_VERIFIED) &&
      check.sanitizedRecord.authoritative
    ) {
      sealVerifiedRecord(updated, check.verificationMetadata, false);
    }
    this.memories.set(record.id, updated);
    this.graph.addNode(record.id, updated.type, updated.title, updated);
  }

  get(id) {
    return this.memories.get(id) || null;
  }

  getAll() {
    return Array.from(this.memories.values());
  }

  getByType(type) {
    return this.getAll().filter(m => m.type === type);
  }

  clear() {
    this.memories.clear();
    this.graph = new MemoryGraph();
    this.initSeeds();
  }
}

// Global singleton instance
let _globalStoreInstance = null;

function getEngineeringMemoryStore(options = {}) {
  if (!_globalStoreInstance) {
    _globalStoreInstance = new EngineeringMemoryStore(options);
  }
  return _globalStoreInstance;
}

// ============================================================================
// 12. MULTI-DIMENSIONAL RETRIEVAL & RANKING (SECTION 20)
// ============================================================================

/**
 * Retrieves relevant engineering memories ranked across 10 dimensions:
 * Semantic relevance, concept overlap, tech match, architecture match,
 * constraint match, evidence strength, trust rank, recency, successful reuse,
 * and contradiction penalty.
 *
 * @param {string} taskQuery
 * @param {Object} context
 * @param {EngineeringMemoryStore} store
 * @param {Object} options
 * @returns {Array<Object>} Ranked retrieved memories
 */
function retrieveRelevantMemories(taskQuery, context = {}, store = null, options = {}) {
  const memStore = store || getEngineeringMemoryStore();
  const allMemories = memStore.getAll();
  const queryTokens = (taskQuery || '')
    .toLowerCase()
    .split(/[\s,._\-:;]+/)
    .filter(w => w.length > 2);
  const targetConcepts = (context.concepts || []).map(c =>
    (typeof c === 'string' ? c : c.id || c.name).toLowerCase(),
  );
  const targetTechs = (context.technologies || []).map(t => t.toLowerCase());

  const ranked = [];

  for (const mem of allMemories) {
    // 1. Contextual Applicability Check (Section 6 & Benchmark 2 & Benchmark 8)
    const applicability = validateApplicability(mem, {
      task: taskQuery,
      technologies: targetTechs,
      project_id: context.project_id || context.projectId,
      scale: context.scale,
      strict_freshness: context.strict_freshness,
    });

    if (!applicability.applicable) {
      continue; // Strict rejection of non-applicable memories
    }

    // 2. Staleness Evaluation (Section 16 & Benchmark 5)
    const staleness = evaluateMemoryStaleness(mem, context);
    if (staleness.isStale && mem.status !== TRUST_STATES.STALE) {
      mem.status = TRUST_STATES.STALE;
    }

    // 3. Multi-Dimensional Score Calculation
    let score = 0;

    // A. Concept Overlap (weight: 0.30)
    const memConcepts = (mem.concepts || []).map(c => c.toLowerCase());
    let conceptMatches = 0;
    for (const mc of memConcepts) {
      if (targetConcepts.some(tc => tc.includes(mc) || mc.includes(tc))) {
        conceptMatches++;
      }
    }
    const conceptScore = memConcepts.length > 0 ? conceptMatches / memConcepts.length : 0;
    score += conceptScore * 35;

    // B. Semantic Keyword Overlap (weight: 0.25)
    const memText = `${mem.title} ${mem.content} ${(mem.domains || []).join(' ')}`.toLowerCase();
    let tokenMatches = 0;
    for (const qt of queryTokens) {
      if (memText.includes(qt)) {
        tokenMatches++;
      }
    }
    const tokenScore = queryTokens.length > 0 ? tokenMatches / queryTokens.length : 0;
    score += tokenScore * 25;

    // C. Applicability Multiplier (weight: 0.15)
    score += applicability.score * 15;

    // D. Trust Rank (weight: 0.15) — verified rank requires intact cryptographic/seed seal
    const sealedVerified = isRecordCryptographicallyVerified(mem, {
      workspaceId:
        context.workspace_id || context.workspaceId || context.workspaceRoot || memStore.workspaceId,
      currentDate: context.currentDate,
      nowMs: context.nowMs,
    });
    const effectiveAuthoritative =
      sealedVerified &&
      (mem.status === TRUST_STATES.VERIFIED || mem.status === TRUST_STATES.REPEATEDLY_VERIFIED);
    const effectiveTrustTier = effectiveAuthoritative
      ? INTERNAL_CURATED_SEED_RECORDS.has(mem)
        ? TRUST_TIERS.TRUSTED_CURATED_SEED
        : TRUST_TIERS.VERIFIED_AUTHORITATIVE
      : TRUST_TIERS.UNVERIFIED_ADVISORY;
    const effectiveStatus =
      (mem.status === TRUST_STATES.VERIFIED || mem.status === TRUST_STATES.REPEATEDLY_VERIFIED) &&
      !sealedVerified
        ? TRUST_STATES.OBSERVED
        : mem.status;

    const trustRank = TRUST_RANKS[effectiveStatus] || 1;
    score += (trustRank / 6.0) * 15;

    // E. Evidence Strength & Successful Reuse (weight: 0.15)
    const empiricalCount = effectiveAuthoritative
      ? (mem.evidence || []).filter(e =>
          [
            PROVENANCE_TYPES.AUTOMATED_TEST,
            PROVENANCE_TYPES.BENCHMARK,
            PROVENANCE_TYPES.VERIFIED_IMPLEMENTATION,
          ].includes(e.type),
        ).length
      : 0;
    score += Math.min(empiricalCount * 3, 10);
    score += Math.min((mem.successful_usage_count || 0) * 2, 10);

    // F. Penalties
    if (effectiveStatus === TRUST_STATES.CONTRADICTED) {
      score -= 50; // Heavy penalty for contradicted memory
    }
    if (effectiveStatus === TRUST_STATES.STALE) {
      score -= 20; // Staleness penalty
    }

    if (score >= (options.minScore || 15)) {
      ranked.push({
        memory: mem,
        effectiveStatus,
        effectiveAuthoritative,
        effectiveTrustTier,
        score: Math.round(score * 10) / 10,
        applicability_reasons: applicability.reasons,
        is_stale: staleness.isStale,
        staleness_reason: staleness.reason,
      });
    }
  }

  // Sort descending by score
  ranked.sort((a, b) => b.score - a.score);
  return ranked.map(r => ({
    ...r.memory,
    status: r.effectiveStatus,
    authoritative: r.effectiveAuthoritative,
    trust_tier: r.effectiveTrustTier,
    retrieval_score: r.score,
    applicability_reasons: r.applicability_reasons,
    is_stale: r.is_stale,
    staleness_reason: r.staleness_reason,
  }));
}

// ============================================================================
// 13. MEMORY EXTRACTION POST OUTCOME AUDIT (SECTION 5.3)
// ============================================================================

/**
 * Extracts reusable engineering memory items from completed verified task outcomes.
 *
 * @param {string} taskQuery
 * @param {Object} outcomeContract
 * @param {Object} outcomeAudit
 * @param {Object} options
 * @returns {Array<Object>} Extracted and registered memory items
 */
function extractEngineeringMemory(
  taskQuery,
  outcomeContract = {},
  outcomeAudit = {},
  options = {},
) {
  const store = options.store || getEngineeringMemoryStore();
  const extracted = [];
  const now = new Date().toISOString();
  const hasSignedProof = Boolean(outcomeAudit && outcomeAudit.verificationProof);

  // If outcome was verified and complete
  if (outcomeAudit.complete || outcomeAudit.verified) {
    for (const mc of outcomeContract.material_considerations || []) {
      if (
        mc.category === 'financial-mutation' ||
        mc.category === 'concurrency' ||
        mc.title.toLowerCase().includes('idempotenc')
      ) {
        const item = store.add(
          {
            type: MEMORY_TYPES.PATTERN,
            title: `Verified Pattern: ${mc.title}`,
            content: `${mc.rationale} Verified under task: ${taskQuery}`,
            concepts: [mc.category, 'verification-verified'],
            domains: outcomeContract.quality_dimensions
              ? Object.keys(outcomeContract.quality_dimensions)
              : ['backend'],
            context: {
              scope: options.scope || MEMORY_SCOPES.GLOBAL,
              project_id: options.project_id || null,
            },
            provenance: hasSignedProof
              ? PROVENANCE_TYPES.AUTOMATED_TEST
              : PROVENANCE_TYPES.REPOSITORY_EVIDENCE,
            evidence: [
              {
                type: PROVENANCE_TYPES.AUTOMATED_TEST,
                source: `Outcome audit confirmed 100% material consideration coverage and passing verification.`,
                recorded_at: now,
              },
            ],
            verificationProof: outcomeAudit.verificationProof || null,
            source_task: taskQuery,
            status: hasSignedProof ? TRUST_STATES.VERIFIED : TRUST_STATES.OBSERVED,
            confidence: hasSignedProof ? 'HIGH' : 'MEDIUM',
          },
          options,
        );
        extracted.push(item);
      }
    }
  }

  // Extract observed failure mode if tests failed or regressions occurred
  if (outcomeAudit.failures && outcomeAudit.failures.length > 0) {
    for (const f of outcomeAudit.failures) {
      const failItem = store.add(
        {
          type: MEMORY_TYPES.FAILURE,
          title: `Observed Failure: ${f.title || f.name || 'Task Failure'}`,
          content: f.detail || f.error || 'Execution failure detected',
          concepts: f.concepts || ['execution-failure'],
          domains: ['reliability'],
          failure: {
            cause: f.cause || 'Unknown race or schema violation',
            detection_method: f.detection_method || 'Unit / Integration test',
            impact: f.impact || 'Task incompletion',
            affected_concepts: f.concepts || [],
            fix: f.fix || 'Apply atomic constraints and error bounds',
            verification: f.verification || 'Passing test verification',
            regression_risk: 'Medium',
          },
          provenance: hasSignedProof
            ? PROVENANCE_TYPES.AUTOMATED_TEST
            : PROVENANCE_TYPES.REPOSITORY_EVIDENCE,
          evidence: [
            {
              type: PROVENANCE_TYPES.AUTOMATED_TEST,
              source: f.error || 'Test suite reported failure',
              recorded_at: now,
            },
          ],
          verificationProof: outcomeAudit.verificationProof || null,
          source_task: taskQuery,
          status: hasSignedProof ? TRUST_STATES.VERIFIED : TRUST_STATES.OBSERVED,
          confidence: hasSignedProof ? 'HIGH' : 'MEDIUM',
        },
        options,
      );
      extracted.push(failItem);
    }
  }

  return extracted;
}

// ============================================================================
// 12. STATE & RECOVERY (PHASE 5)
// ============================================================================

const STATE_STATUS = {
  RUNNING: 'RUNNING',
  PAUSED: 'PAUSED',
  FAILED: 'FAILED',
  ROLLED_BACK: 'ROLLED_BACK',
  COMPLETED: 'COMPLETED',
};

class ExecutionStateStore {
  constructor(storePath) {
    this.storePath =
      storePath || path.join(require('os').homedir(), '.tribunal', 'execution_states.json');
    this.states = new Map();
    this.load();
  }

  load() {
    if (fs.existsSync(this.storePath)) {
      const raw = fs.readFileSync(this.storePath, 'utf8');
      try {
        const parsed = JSON.parse(raw);
        for (const [taskId, state] of Object.entries(parsed)) {
          this.states.set(taskId, state);
        }
      } catch (e) {
        // Preserve corrupt store file cleanly instead of silently wiping state on next save
        this.corruptedLoadError = e.message;
        console.warn('ExecutionStateStore preserved corrupt state (refusing silent reset):', e.message);
      }
    }
  }

  save() {
    if (this.corruptedLoadError) {
      throw new Error(
        `ExecutionStateStore refuses overwrite after corrupt load: ${this.corruptedLoadError}`,
      );
    }
    const dir = path.dirname(this.storePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const serialized = Object.fromEntries(this.states.entries());
    const payload = JSON.stringify(serialized, null, 2);

    const ownershipLock = requireKit('src/utils/ownership_lock');

    if (ownershipLock) {
      const lockPath = `${this.storePath}.lock`;
      const handle = ownershipLock.acquireOwnershipLock(lockPath, {
        ttlMs: 10000,
        waitTimeoutMs: 5000,
        runtime: 'node',
        operation: 'execution-state-save',
        containmentRoot: dir,
      });
      try {
        ownershipLock.writeFileAtomic(this.storePath, payload, {
          lockHandle: handle,
          containmentRoot: dir,
          mode: 0o644,
        });
      } finally {
        ownershipLock.releaseOwnershipLock(handle);
      }
    } else {
      const tmp = `${this.storePath}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
      fs.writeFileSync(tmp, payload, 'utf8');
      fs.renameSync(tmp, this.storePath);
    }
  }

  checkpoint(taskId, executionStep, context, artifacts = []) {
    const prior = this.states.get(taskId);
    if (
      prior &&
      (prior.status === STATE_STATUS.COMPLETED ||
        prior.status === STATE_STATUS.FAILED ||
        prior.status === STATE_STATUS.ROLLED_BACK)
    ) {
      throw new Error(
        `Cannot checkpoint task '${taskId}': task is in terminal state '${prior.status}'.`,
      );
    }

    const existing = prior || {
      task_id: taskId,
      history: [],
      created_at: new Date().toISOString(),
    };

    const cp = {
      step: executionStep,
      context,
      artifacts,
      timestamp: new Date().toISOString(),
    };

    existing.history.push(cp);
    existing.current_step = executionStep;
    existing.status = STATE_STATUS.RUNNING;
    existing.last_updated = cp.timestamp;

    this.states.set(taskId, existing);
    this.save();
    return cp;
  }

  pause(taskId, reason) {
    const state = this.states.get(taskId);
    if (!state) throw new Error(`Cannot pause: Task ${taskId} not found.`);
    state.status = STATE_STATUS.PAUSED;
    state.pause_reason = reason;
    state.last_updated = new Date().toISOString();
    this.save();
    return state;
  }

  fail(taskId, reason = 'Execution failed') {
    const state = this.states.get(taskId);
    if (!state) throw new Error(`Cannot fail: Task ${taskId} not found.`);
    if (
      state.status === STATE_STATUS.COMPLETED ||
      state.status === STATE_STATUS.ROLLED_BACK
    ) {
      throw new Error(
        `Cannot fail task '${taskId}': already in terminal state '${state.status}'.`,
      );
    }
    state.status = STATE_STATUS.FAILED;
    state.failure_reason = reason;
    state.last_updated = new Date().toISOString();
    this.save();
    return state;
  }

  resume(taskId) {
    const state = this.states.get(taskId);
    if (!state) throw new Error(`Cannot resume: Task ${taskId} not found.`);
    if (state.status === STATE_STATUS.COMPLETED)
      throw new Error(`Cannot resume: Task ${taskId} is already completed.`);
    if (state.status !== STATE_STATUS.PAUSED) {
      throw new Error(
        `Cannot resume: Task ${taskId} must be PAUSED before resuming (current status: '${state.status}').`,
      );
    }

    state.status = STATE_STATUS.RUNNING;
    state.last_updated = new Date().toISOString();
    this.save();
    return state;
  }

  rollback(taskId) {
    const state = this.states.get(taskId);
    if (!state || state.history.length === 0)
      throw new Error(`Cannot rollback: No history for Task ${taskId}.`);

    // Remove current step
    state.history.pop();
    state.status = STATE_STATUS.ROLLED_BACK;

    const previous = state.history.length > 0 ? state.history[state.history.length - 1] : null;
    state.current_step = previous ? previous.step : null;
    state.last_updated = new Date().toISOString();
    this.save();

    return { state, previous_checkpoint: previous };
  }

  complete(taskId) {
    const state = this.states.get(taskId);
    if (!state) return null;
    state.status = STATE_STATUS.COMPLETED;
    state.last_updated = new Date().toISOString();
    this.save();
    return state;
  }
}

let _executionStateStoreInstance = null;
function getExecutionStateStore(storePath = null) {
  if (!_executionStateStoreInstance || storePath) {
    _executionStateStoreInstance = new ExecutionStateStore(storePath);
  }
  return _executionStateStoreInstance;
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  MEMORY_TYPES,
  PROVENANCE_TYPES,
  TRUST_STATES,
  TRUST_TIERS,
  TRUST_RANKS,
  MEMORY_SCOPES,
  sanitizeContentAndEvidence,
  resolveMemoryWorkspaceId,
  computeMemoryContentDigest,
  buildMemoryVerificationPayload,
  verifyDeterministicMemoryProof,
  isRecordCryptographicallyVerified,
  validateMemoryAdmission,
  createMemoryRecord,
  validateApplicability,
  evaluateMemoryStaleness,
  evaluateMemoryHypothesisWithCurrentEvidence,
  recordConflictResolution,
  MemoryGraph,
  SEED_VERIFICATION_STRATEGIES,
  SEED_FAILURE_MEMORIES,
  SEED_PATTERN_MEMORIES,
  EngineeringMemoryStore,
  getEngineeringMemoryStore,
  retrieveRelevantMemories,
  extractEngineeringMemory,
  ExecutionStateStore,
  getExecutionStateStore,
  STATE_STATUS,
};
