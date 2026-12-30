'use strict';

/**
 * test/unit/stage4_persistence_consolidation.test.js
 * ===================================================
 * Stage 4 Acceptance & Adversarial Verification Suite (ADR10-T01 through T17):
 *   - Ownership lock invariants (TTL live refusal, PID recycle, compare-before-release, corrupt preservation)
 *   - Multi-process concurrent JS memory writes (zero lost writes, zero orphan tmp/lock)
 *   - CanonicalEvidenceEnvelope v1.0.0 security, WeakSet cycles, redaction, 256 KiB cap, schema fail-closed
 *   - Segmented ledger writer isolation, rotation, quota (Class G fail closed / Class T degrade), torn tail vs mid-segment corruption
 *   - Pre-side-effect idempotency reservations, retry deduplication vs equivocation rejection
 *   - Crash-safe compaction, concurrent reader snapshot isolation, deterministic causal replay
 *   - Real child-process termination (SIGKILL) crash recovery & external user edit preservation (ERR_UNKNOWN_FS_STATE)
 *   - ControlledWriteService cross-restart token persistence & replay rejection
 *   - Storage migration adapters (EvidenceBus, CaseMemory, negative_memory, session_logger, ExecutionStateStore, StoreRegistry)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '../..');

const {
  acquireOwnershipLock,
  inspectProcessStartTime,
  releaseOwnershipLock,
  readLockRecord,
  refreshOwnershipLock,
} = require('../../src/utils/ownership_lock');
const { _memoryStore } = require('../../src/commands/memory');
const TransactionManager = require('../../src/execution/transaction_manager');
const { ControlledWriteService, ReviewExecutor } = require('../../src/execution');
const { startLocalReviewServer } = require('../helpers/local_review_server');
const { CorrectionRunEngine } = require('../../src/execution/correction_run_engine');
const { EvidenceBus } = require('../../src/execution/evidence_bus');
const { CaseMemory } = require('../../src/intelligence/case_memory');
const { recordRejection, loadRejections } = require('../../src/evolution/negative_memory');
const sessionLogger = require('../../.agent/scripts/session_logger');
const { ExecutionStateStore } = require('../../.agent/scripts/engineering_memory');
const {
  EVIDENCE_SCHEMA_VERSION,
  TribunalLedger,
  STORE_CLASSIFICATION_TABLE,
  STORE_ROLES,
  getStoreClassification,
  buildCanonicalEnvelope,
  verifyEnvelopeIntegrity,
  canonicalStringify,
} = require('../../src/evidence');

function makeTempDir(prefix = 'tk-s4-test-') {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function makeVerifiedExecInput(wsRoot, idempotencyKey, payload, overrides = {}) {
  return {
    schemaVersion: '1.0.0',
    idempotencyKey,
    evidenceClass: overrides.evidenceClass || 'GOVERNED',
    domain: overrides.domain || 'EXECUTION',
    evidenceType: overrides.evidenceType || 'CHECK_RUN',
    workspace: { workspaceId: overrides.workspaceId || wsRoot },
    context: overrides.context || { runId: 'run-s4-test' },
    execution: {
      executionMode: overrides.executionMode || 'DETERMINISTIC_LOCAL',
      executionEnvironment: 'TEST_HARNESS',
      executionMethod: overrides.executionMethod || 'DETERMINISTIC_TOOL',
      authoritative: overrides.authoritative !== undefined ? overrides.authoritative : true,
    },
    producer: overrides.producer || { producerId: 'stage4-test', producerKind: 'RUNTIME' },
    verification: overrides.verification || {
      verificationStatus: 'VERIFIED',
      verificationMethod: 'DETERMINISTIC_CHECK',
      checkOutcome: 'PASSED',
      oracleDigest: 'a'.repeat(64),
    },
    payload,
  };
}

function runNodeAsync(args, envExtra = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, args, {
      cwd: REPO_ROOT,
      env: { ...process.env, ...envExtra },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d.toString(); });
    child.stderr.on('data', d => { stderr += d.toString(); });
    child.on('close', code => resolve({ code, stdout, stderr }));
  });
}

describe('Stage 4 — Canonical Persistence, Durable Evidence & Transaction Consolidation', () => {
  jest.setTimeout(60000);

  const cleanupDirs = [];
  afterEach(() => {
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop();
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }
  });

  // ── S4-A: Cross-Runtime Ownership & Lock Invariants ──────────────────────────
  describe('S4-A: Ownership Lock & Memory Concurrency', () => {
    test('T17a: refuses to break lock when TTL expired but holder PID is still alive', () => {
      const dir = makeTempDir('tk-s4-lock-');
      cleanupDirs.push(dir);
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], { stdio: 'ignore' });
      try {
        const lockPath = path.join(dir, 'live.lock');
        fs.writeFileSync(
          lockPath,
          JSON.stringify({
            version: 1,
            runtime: 'node',
            pid: child.pid,
            host: os.hostname(),
            procStartTime: inspectProcessStartTime(child.pid), // the format differs per system
            nonce: 'live-holder-nonce',
            generation: 1,
            acquiredAtMs: Date.now() - 60000,
            heartbeatMs: Date.now() - 60000,
            ttlMs: 100,
            operation: 'hold',
          }),
        );

        expect(() => acquireOwnershipLock(lockPath, { ttlMs: 100, waitTimeoutMs: 100 })).toThrow(
          /live holder|could not be proved dead/i,
        );
        expect(readLockRecord(lockPath).record.nonce).toBe('live-holder-nonce');
      } finally {
        try { child.kill('SIGKILL'); } catch (_) {}
      }
    });

    test('T17b: recovers recycled PID lock safely, increments generation, and compare-before-release protects successor', () => {
      const dir = makeTempDir('tk-s4-rec-');
      cleanupDirs.push(dir);
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], { stdio: 'ignore' });
      try {
        const lockPath = path.join(dir, 'recycle.lock');
        fs.writeFileSync(
          lockPath,
          JSON.stringify({
            version: 1,
            runtime: 'node',
            pid: child.pid,
            host: os.hostname(),
            procStartTime: String(Date.now() - 3600 * 1000), // 1 hour ago -> recycled!
            nonce: 'dead-recycled-nonce',
            generation: 4,
            acquiredAtMs: Date.now() - 3600 * 1000,
            heartbeatMs: Date.now() - 3600 * 1000,
            ttlMs: 100,
            operation: 'old',
          }),
        );

        const rec = acquireOwnershipLock(lockPath, { ttlMs: 100, waitTimeoutMs: 500 });
        expect(rec.owner.generation).toBe(5);
        expect(rec.owner.pid).toBe(process.pid);

        // Heartbeat refresh while holding
        const hb = refreshOwnershipLock(rec);
        expect(hb.heartbeatMs).toBeGreaterThanOrEqual(rec.owner.acquiredAtMs);

        // Simulate successor taking over lock; stale handle release MUST NOT delete successor lock
        fs.writeFileSync(
          lockPath,
          JSON.stringify({ ...rec.owner, nonce: 'successor-owner', generation: 6 }),
        );
        const rel = releaseOwnershipLock(rec);
        expect(rel.released).toBe(false);
        expect(rel.reason).toBe('OWNER_MISMATCH');
        expect(readLockRecord(lockPath).record.nonce).toBe('successor-owner');
      } finally {
        try { child.kill('SIGKILL'); } catch (_) {}
      }
    });

    test('T17c: preserves corrupt .memory.idx byte-for-byte instead of overwriting', () => {
      const ws = makeTempDir('tk-s4-mem-corrupt-');
      cleanupDirs.push(ws);
      const agentDir = path.join(ws, '.agent');
      const idxPath = path.join(agentDir, 'history', 'memory', '.memory.idx');
      fs.mkdirSync(path.dirname(idxPath), { recursive: true });
      const rawCorrupt = '{ "version": 1, "entries": [BROKEN';
      fs.writeFileSync(idxPath, rawCorrupt, 'utf8');

      expect(() => _memoryStore(agentDir, 'semantic', 'should not overwrite', [])).toThrow(
        /Corrupted memory index/,
      );
      expect(fs.readFileSync(idxPath, 'utf8')).toBe(rawCorrupt);
    });

    test('T04: 8 concurrent Node CLI processes writing 3 memories each retain 24/24 entries with zero orphan temps', async () => {
      const ws = makeTempDir('tk-s4-m8js-');
      cleanupDirs.push(ws);
      fs.mkdirSync(path.join(ws, '.agent', 'history', 'memory'), { recursive: true });

      const jobs = [];
      for (let w = 0; w < 8; w++) {
        for (let i = 0; i < 3; i++) {
          const content = `parallel-mem-w${w}-i${i}-${crypto.randomBytes(3).toString('hex')}`;
          jobs.push(
            runNodeAsync(
              [
                path.join(REPO_ROOT, 'bin/wrapper.js'),
                'memory',
                'store',
                '--type',
                'semantic',
                '--content',
                content,
                '--path',
                ws,
                '--quiet',
              ],
              { TRIBUNAL_FORCE_JS: '1' },
            ),
          );
        }
      }
      const res = await Promise.all(jobs);
      expect(res.every(r => r.code === 0)).toBe(true);
      const memDir = path.join(ws, '.agent', 'history', 'memory');
      const parsed = JSON.parse(fs.readFileSync(path.join(memDir, '.memory.idx'), 'utf8'));
      expect(parsed.entries.length).toBe(24);
      const remnants = fs.readdirSync(memDir).filter(f => f.includes('.tmp.') || f.endsWith('.lock'));
      expect(remnants).toEqual([]);
    });
  });

  // ── S4-B: Canonical Evidence Envelope v1.0.0 & Authority Guards ──────────────
  describe('S4-B: Canonical Evidence Contract & Trust Boundaries', () => {
    test('T01-T03: blocks mock authority, HTTP 200 upgrade, and spoofed seal booleans', () => {
      const ws = makeTempDir('tk-s4-env-');
      cleanupDirs.push(ws);

      // T01: MOCK_SIMULATED cannot claim authoritative=true or VERIFIED
      expect(() =>
        buildCanonicalEnvelope(
          {
            evidenceClass: 'GOVERNED',
            domain: 'VERDICT',
            evidenceType: 'REVIEW_VERDICT',
            workspace: { workspaceId: ws },
            execution: {
              executionMode: 'MOCK_SIMULATED',
              executionEnvironment: 'TEST_HARNESS',
              executionMethod: 'MOCK',
              authoritative: true,
            },
            producer: { producerId: 'mock-prov', producerKind: 'REVIEWER' },
            verification: { verificationStatus: 'VERIFIED', verificationMethod: 'NONE' },
            payload: { ok: true },
          },
          { workspaceRoot: ws },
        ),
      ).toThrow(/ERR_MOCK_CANNOT_BE_AUTHORITATIVE|Non-authoritative/);

      // T02: HTTP 200 + SHA-256 transportVerified does NOT upgrade claim verificationStatus to VERIFIED
      expect(() =>
        buildCanonicalEnvelope(
          {
            evidenceClass: 'GOVERNED',
            domain: 'REVIEW',
            evidenceType: 'REVIEW_RES',
            workspace: { workspaceId: ws },
            execution: {
              executionMode: 'LIVE_VERIFIED',
              executionEnvironment: 'PRODUCTION_WORKSPACE',
              executionMethod: 'REAL_PROVIDER',
              authoritative: false,
            },
            producer: { producerId: 'provider', producerKind: 'REVIEWER' },
            transport: {
              provider: 'openai',
              endpointTrust: 'CLOUD_TLS',
              transportVerified: true,
              httpStatus: 200,
            },
            verification: {
              verificationStatus: 'VERIFIED',
              verificationMethod: 'LIVE_PROVIDER_CONSENSUS',
            },
            payload: { summary: 'looks good' },
          },
          { workspaceRoot: ws },
        ),
      ).toThrow();

      // T03: Spoofing trustedSealVerified / signatureVerified / TELEMETRY->GOVERNED fails closed
      expect(() =>
        buildCanonicalEnvelope(
          {
            evidenceClass: 'GOVERNED',
            domain: 'APPROVAL',
            evidenceType: 'WRITE_APPROVAL',
            workspace: { workspaceId: ws },
            execution: {
              executionMode: 'DETERMINISTIC_LOCAL',
              executionEnvironment: 'LOCAL_DEV',
              executionMethod: 'HUMAN_ACTION',
              authoritative: true,
            },
            producer: { producerId: 'spoof', producerKind: 'HUMAN', trustedSealVerified: true },
            authorization: { approverId: 'alice', signatureVerified: true },
            verification: { verificationStatus: 'VERIFIED', verificationMethod: 'CRYPTOGRAPHIC_HUMAN_SIGNATURE' },
            payload: {},
          },
          { workspaceRoot: ws },
        ),
      ).toThrow();
    });

    test('T15 & T16: handles cyclic objects safely, redacts secrets before hashing, rejects unknown versions & >256KiB', () => {
      const ws = makeTempDir('tk-s4-redact-');
      cleanupDirs.push(ws);

      const cyc = {
        secret: 'sk-ant-api03-verysecretvalue123456',
        nested: { bearer: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123456789' },
      };
      cyc.self = cyc;

      const env = buildCanonicalEnvelope(
        {
          evidenceClass: 'TELEMETRY',
          domain: 'TELEMETRY',
          evidenceType: 'DIAG',
          workspace: { workspaceId: ws },
          execution: {
            executionMode: 'DETERMINISTIC_LOCAL',
            executionEnvironment: 'TEST_HARNESS',
            executionMethod: 'DETERMINISTIC_TOOL',
            authoritative: false,
          },
          producer: { producerId: 'tel', producerKind: 'TELEMETRY' },
          verification: { verificationStatus: 'OBSERVED', verificationMethod: 'DETERMINISTIC_CHECK', checkOutcome: 'PASSED' },
          payload: cyc,
        },
        { workspaceRoot: ws },
      );

      expect(verifyEnvelopeIntegrity(env).valid).toBe(true);
      expect(env.payload.self).toBe('[Circular]');
      const serialized = canonicalStringify(env);
      expect(serialized).not.toContain('verysecretvalue123456');
      expect(serialized).not.toContain('eyJhbGciOiJIUzI1NiIs');
      expect(env.sensitivity.redactionApplied).toBe(true);

      // Schema version fail closed
      expect(() =>
        buildCanonicalEnvelope({
          schemaVersion: '99.0.0',
          domain: 'EXECUTION',
          workspace: { workspaceId: ws },
          producer: { producerId: 'x', producerKind: 'RUNTIME' },
          payload: {},
        }),
      ).toThrow(/ERR_UNSUPPORTED_SCHEMA_VERSION|Unsupported/);

      // 256 KiB cap
      expect(() =>
        buildCanonicalEnvelope(
          makeVerifiedExecInput(ws, 'big-env', { blob: 'A'.repeat(270 * 1024) }),
          { workspaceRoot: ws },
        ),
      ).toThrow(/262144|ERR_ENVELOPE_TOO_LARGE|exceeds/);
    });

    test('Cross-runtime Golden Vector JSON conforms to CanonicalEvidenceEnvelope schema v1.0.0', () => {
      const vectorsPath = path.join(REPO_ROOT, 'test', 'fixtures', 'evidence_golden_vectors.json');
      const vectors = JSON.parse(fs.readFileSync(vectorsPath, 'utf8'));
      expect(vectors.length).toBe(5);
      expect(vectors[4].integrity.logicalDigest).toBe(vectors[0].integrity.logicalDigest);
      expect(vectors[4].integrity.eventDigest).not.toBe(vectors[0].integrity.eventDigest);
      for (const v of vectors) {
        expect(v.schemaVersion).toBe(EVIDENCE_SCHEMA_VERSION);
        expect(verifyEnvelopeIntegrity(v).valid).toBe(true);
      }
    });
  });

  // ── S4-C & S4-E: Segmented Ledger, Idempotency, Compaction & Replay ──────────
  describe('S4-C/E: Durable Segmented Ledger, Compaction & Snapshot Isolation', () => {
    test('T05-T14: idempotency reservation, equivocation, quota, torn tail, mid corruption, compaction & replay', () => {
      const ws = makeTempDir('tk-s4-ledger-');
      cleanupDirs.push(ws);

      const ledgerA = new TribunalLedger({ workspaceRoot: ws, writerId: 'writer-1', maxSegmentBytes: 2400 });
      const ledgerB = new TribunalLedger({ workspaceRoot: ws, writerId: 'writer-2', maxSegmentBytes: 2400 });

      const r1 = ledgerA.appendEvent(makeVerifiedExecInput(ws, 'idem-1', { step: 1, text: 'X'.repeat(500) }));
      const r2 = ledgerB.appendEvent(makeVerifiedExecInput(ws, 'idem-2', { step: 2, text: 'Y'.repeat(500) }));
      expect(r1.writerSeq).toBe(0);
      expect(r2.writerSeq).toBe(0);

      // Retry with different timestamp still deduplicates via logicalDigest
      const retryInput = {
        ...makeVerifiedExecInput(ws, 'idem-1', { step: 1, text: 'X'.repeat(500) }),
        timestampMs: Date.now() + 9000,
      };
      const dup = ledgerA.appendEvent(retryInput);
      expect(dup.deduplicated).toBe(true);
      expect(dup.eventId).toBe(r1.eventId);

      // Equivocation with same key & different payload fails closed
      expect(() =>
        ledgerA.appendEvent(makeVerifiedExecInput(ws, 'idem-1', { step: 999 })),
      ).toThrow(/Equivocation/);

      // Append enough events to trigger rotation
      for (let i = 0; i < 4; i++) {
        ledgerA.appendEvent(makeVerifiedExecInput(ws, `rot-${i}`, { i, pad: 'Z'.repeat(650) }));
      }
      expect(fs.readdirSync(ledgerA.sealedDir).some(f => f.endsWith('.jsonl'))).toBe(true);

      // Deterministic projection rebuild twice -> identical digest
      const p1 = ledgerA.rebuildProjection();
      const p2 = ledgerA.rebuildProjection();
      expect(p1.projectionDigest).toBe(p2.projectionDigest);

      // Snapshot read & compaction crash recovery
      expect(() => ledgerA.compactLedger({ _simulateCrashBeforeManifestSwap: true })).toThrow(
        /Simulated crash/,
      );
      expect(ledgerA.rebuildProjection().governedCount).toBe(6);

      const compacted = ledgerA.compactLedger({ retainTelemetry: false });
      expect(compacted.compacted).toBe(true);
      expect(compacted.epoch).toBe(1);
      expect(ledgerA.rebuildProjection().governedCount).toBe(7);

      // Quota fail-closed for Class G events & during compaction if maxLedgerBytes cannot fit Class G archives
      const tightLedger = new TribunalLedger({
        workspaceRoot: ws,
        ledgerDir: ledgerA.ledgerDir,
        maxLedgerBytes: 600,
      });
      expect(() =>
        tightLedger.appendEvent(makeVerifiedExecInput(ws, 'tight-fail', { n: 2 })),
      ).toThrow(/quota/i);

      // Add a governed sealed event so compaction has active/sealed content exceeding tight quota
      const wsQuota = makeTempDir('tk-s4-comp-quota-');
      cleanupDirs.push(wsQuota);
      const bigLedger = new TribunalLedger({ workspaceRoot: wsQuota, writerId: 'w1', maxSegmentBytes: 400 });
      bigLedger.appendEvent(makeVerifiedExecInput(wsQuota, 'cq-1', { pad: 'Q'.repeat(300) }));
      bigLedger.appendEvent(makeVerifiedExecInput(wsQuota, 'cq-2', { pad: 'R'.repeat(300) }));
      const tightCompactor = new TribunalLedger({
        workspaceRoot: wsQuota,
        ledgerDir: bigLedger.ledgerDir,
        maxLedgerBytes: 900,
      });
      expect(() => tightCompactor.compactLedger({ retainTelemetry: false })).toThrow(
        /ERR_COMPACTION_QUOTA_CONFLICT|cannot compact/i,
      );
    });

    test('T06 & T11 & T14: torn-tail truncation with secret redaction, mid-segment fail-closed, Class T quota degrade, cross-workspace & manifest tamper rejection', () => {
      const ws = makeTempDir('tk-s4-corrupt-');
      cleanupDirs.push(ws);

      const ledger = new TribunalLedger({ workspaceRoot: ws, writerId: 'w-torn', maxLedgerBytes: 120000 });
      const e1 = ledger.appendEvent(makeVerifiedExecInput(ws, 'torn-ok-1', { ok: 1 }));
      const e2 = ledger.appendEvent(makeVerifiedExecInput(ws, 'torn-ok-2', { ok: 2 }));
      expect(e1.accepted).toBe(true);
      expect(e2.accepted).toBe(true);

      const manifest = JSON.parse(fs.readFileSync(ledger.manifestPath, 'utf8'));
      const activeFile = path.join(ledger.activeDir, manifest.activeSegments['w-torn'].filename);

      // Append an interrupted torn tail containing an API key secret without newline
      fs.appendFileSync(activeFile, '{"partial":"sk-ant-api03-tornsecret999999999"', 'utf8');

      // Next writer open recovers torn tail via truncation & quarantines redacted sample
      const recovered = ledger.appendEvent(makeVerifiedExecInput(ws, 'torn-ok-3', { ok: 3 }));
      expect(recovered.accepted).toBe(true);
      const qFiles = fs.readdirSync(ledger.quarantineDir).filter(f => f.startsWith('torn-tail'));
      expect(qFiles.length).toBeGreaterThanOrEqual(1);
      const qContent = fs.readFileSync(path.join(ledger.quarantineDir, qFiles[0]), 'utf8');
      expect(qContent).not.toContain('tornsecret999999999');

      // Mid-segment corruption fails closed (does not silently skip)
      const activeRaw = fs.readFileSync(activeFile, 'utf8').split('\n');
      activeRaw[0] = '{"corrupted_mid_line":true';
      fs.writeFileSync(activeFile, activeRaw.join('\n'), 'utf8');
      expect(() => ledger.appendEvent(makeVerifiedExecInput(ws, 'after-mid', { ok: 4 }))).toThrow(
        /Mid-segment corruption|ERR_SEGMENT_CORRUPT/,
      );

      // Class T telemetry degrades gracefully on tight quota instead of throwing
      const wsTel = makeTempDir('tk-s4-telquota-');
      cleanupDirs.push(wsTel);
      const telLedger = new TribunalLedger({ workspaceRoot: wsTel, writerId: 'w-tel', maxLedgerBytes: 900 });
      const dropped = telLedger.appendEvent({
        evidenceClass: 'TELEMETRY',
        domain: 'TELEMETRY',
        evidenceType: 'METRIC',
        idempotencyKey: 'tel-drop-1',
        workspace: { workspaceId: wsTel },
        execution: {
          executionMode: 'DETERMINISTIC_LOCAL',
          executionEnvironment: 'TEST_HARNESS',
          executionMethod: 'DETERMINISTIC_TOOL',
          authoritative: false,
        },
        producer: { producerId: 'tel', producerKind: 'TELEMETRY' },
        verification: { verificationStatus: 'OBSERVED', verificationMethod: 'DETERMINISTIC_CHECK', checkOutcome: 'PASSED' },
        payload: { big: 'T'.repeat(700) },
      });
      expect(dropped.accepted).toBe(false);
      expect(dropped.degraded).toBe(true);
      expect(dropped.code).toBe('TELEMETRY_DROPPED_QUOTA');

      // Cross-workspace ledger isolation
      const otherWs = makeTempDir('tk-s4-otherws-');
      cleanupDirs.push(otherWs);
      const wrongWsLedger = new TribunalLedger({ workspaceRoot: otherWs, ledgerDir: telLedger.ledgerDir });
      expect(() => wrongWsLedger.replayLedger()).toThrow(/workspace|ERR_CROSS_WORKSPACE_POLLUTION/i);

      // Tampered manifest fails closed
      const mf = JSON.parse(fs.readFileSync(telLedger.manifestPath, 'utf8'));
      mf.epoch = 999;
      fs.writeFileSync(telLedger.manifestPath, JSON.stringify(mf), 'utf8');
      expect(() => telLedger.replayLedger()).toThrow(/ERR_MANIFEST_CORRUPT|digest mismatch/i);
    });

    test('T08 & T14-sym: concurrent reader snapshot isolation during compaction and symlink lock rejection', async () => {
      const ws = makeTempDir('tk-s4-snap-');
      cleanupDirs.push(ws);
      const ledger = new TribunalLedger({ workspaceRoot: ws, writerId: 'w-snap', maxSegmentBytes: 1800 });

      for (let i = 0; i < 6; i++) {
        ledger.appendEvent(makeVerifiedExecInput(ws, `snap-${i}`, { i, pad: 'S'.repeat(450) }));
      }

      // Symlink lock test (only enforce when OS permits symlink creation without admin elevation)
      const symTarget = path.join(ws, 'symlink-target.txt');
      fs.writeFileSync(symTarget, 'x', 'utf8');
      const symLock = path.join(ws, 'symlink.lock');
      let symlinkSupported = false;
      try {
        fs.symlinkSync(symTarget, symLock);
        symlinkSupported = true;
      } catch (_) {}
      if (symlinkSupported) {
        expect(() => acquireOwnershipLock(symLock)).toThrow(/symlink|ERR_SYMLINK/i);
      }

      // Interleave snapshot replays & queries around live writes + compaction
      const snapBefore = ledger.replayLedger();
      expect(snapBefore.events.length).toBe(6);

      const comp = ledger.compactLedger({ retainTelemetry: false });
      expect(comp.compacted).toBe(true);

      const snapAfter = ledger.replayLedger();
      // 6 original governed events + 1 COMPACTION_SEAL event
      expect(snapAfter.events.length).toBe(7);
      const seals = ledger.queryEvents({ domain: 'COMPACTION', evidenceType: 'COMPACTION_SEAL' });
      expect(seals.length).toBe(1);
    });
  });

  // ── S4-D: Subprocess Crash Termination (SIGKILL) & Transaction Recovery ──────
  describe('S4-D: Subprocess Crash Recovery & Cross-Restart Continuity', () => {
    test('T09a: real child process SIGKILL after target write before ledger commit rolls back cleanly', async () => {
      const ws = makeTempDir('tk-s4-sigkill-');
      cleanupDirs.push(ws);
      const targetFile = path.join(ws, 'src', 'app.js');
      fs.mkdirSync(path.dirname(targetFile), { recursive: true });
      fs.writeFileSync(targetFile, 'const v = "INITIAL";\n', 'utf8');

      // Spawn child that executes TX commit but pauses before ledger commit so we can kill it!
      const script = `
        const path = require('path');
        const TransactionManager = require(${JSON.stringify(path.join(REPO_ROOT, 'src/execution/transaction_manager'))});
        const tx = new TransactionManager({
          workspace: ${JSON.stringify(ws)},
          onPhaseForTest(phase) {
            if (phase === 'AFTER_FS_APPLIED_BEFORE_LEDGER_COMMIT') {
              process.stdout.write('READY_FOR_KILL\\n');
              setTimeout(() => {}, 30000);
            }
          }
        });
        tx.begin();
        tx.prepareWrite('src/app.js', 'const v = "UNCOMMITTED_WRITE";\\n');
        tx.validate();
        tx.commit();
      `;
      const child = spawn(process.execPath, ['-e', script], {
        cwd: REPO_ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Child did not reach crash point')), 10000);
        child.stdout.on('data', d => {
          if (d.toString().includes('READY_FOR_KILL')) {
            clearTimeout(timer);
            resolve();
          }
        });
      });

      child.kill('SIGKILL');
      await new Promise(r => child.on('close', r));

      // Verify on disk file was mutated before crash, then new process recovers pre-TX content cleanly!
      expect(fs.readFileSync(targetFile, 'utf8')).toBe('const v = "UNCOMMITTED_WRITE";\n');

      const recTx = new TransactionManager({ workspace: ws });
      recTx.recover();
      expect(fs.readFileSync(targetFile, 'utf8')).toBe('const v = "INITIAL";\n');
      expect(fs.existsSync(recTx.walPath)).toBe(false);
    });

    test('T09b: preserves unknown external user edit on post-write rollback (ERR_UNKNOWN_FS_STATE)', () => {
      const ws = makeTempDir('tk-s4-ext-edit-');
      cleanupDirs.push(ws);
      const f1 = path.join(ws, 'a.js');
      const f2 = path.join(ws, 'b.js');
      fs.writeFileSync(f1, 'A_ORIG', 'utf8');
      fs.writeFileSync(f2, 'B_ORIG', 'utf8');

      const tx = new TransactionManager({
        workspace: ws,
        onPhaseForTest(phase, info) {
          // Simulate external user editing a.js right after commit wrote a.js, BEFORE commit reaches b.js
          if (phase === 'AFTER_TARGET_WRITE' && info.index === 0) {
            fs.writeFileSync(f1, 'USER_EXTERNAL_EDIT_DO_NOT_OVERWRITE', 'utf8');
          }
          if (phase === 'AFTER_TARGET_WRITE' && info.index === 1) {
            throw new Error('INDUCED_MID_BATCH_FAILURE');
          }
        },
      });
      tx.begin();
      tx.prepareWrite('a.js', 'A_TX');
      tx.prepareWrite('b.js', 'B_TX');
      tx.validate();

      expect(() => tx.commit()).toThrow(/ERR_UNKNOWN_FS_STATE|preserving user edit/);
      // External user edit MUST remain intact!
      expect(fs.readFileSync(f1, 'utf8')).toBe('USER_EXTERNAL_EDIT_DO_NOT_OVERWRITE');
    });

    test('T09c: ControlledWriteService persists pending/consumed tokens across restart and rejects replay', async () => {
      const ws = makeTempDir('tk-s4-cws-restart-');
      cleanupDirs.push(ws);
      const reviewServer = await startLocalReviewServer(() => ({
        verdict: 'APPROVED',
        confidence: 0.98,
        findings: [],
      }));
      try {
        const reviewExecutor = new ReviewExecutor({
          provider: reviewServer.createProvider(),
          repoRoot: REPO_ROOT,
        });

        const svc1 = new ControlledWriteService({
          workspaceRoot: ws,
          approvalSecret: 'restart-test-secret',
          authorizedApprovers: ['human_alice'],
          reviewExecutor,
        });

        const reqRes = await svc1.requestWrite({
          requestId: 'req-cws-restart',
          workspaceId: ws,
          requiresHumanApproval: true,
          files: [{ path: 'out.txt', operation: 'CREATE', content: 'persisted across restart' }],
          reason: 'Stage 4 restart continuity',
        });
        expect(reqRes.status).toBe('HUMAN_APPROVAL_REQUIRED');

        // New service instance simulating process restart must hydrate token seamlessly!
        const svc2 = new ControlledWriteService({
          workspaceRoot: ws,
          approvalSecret: 'restart-test-secret',
          authorizedApprovers: ['human_alice'],
          reviewExecutor,
        });
        const preview = svc2.previewWrite(reqRes.token);
        expect(preview.files[0].path).toBe('out.txt');

        const sig = svc2.generateApprovalSignature(reqRes.token, 'human_alice');
        svc2.approveWrite(reqRes.token, 'human_alice', sig);

        // Another process restart cannot replay the consumed approval token
        const svc3 = new ControlledWriteService({
          workspaceRoot: ws,
          approvalSecret: 'restart-test-secret',
          authorizedApprovers: ['human_alice'],
          reviewExecutor,
        });
        expect(() => svc3.approveWrite(reqRes.token, 'human_alice', sig)).toThrow(
          /Approval not required or already approved|Replay Violation/,
        );

        const committed = await svc3.commitWrite(reqRes.token);
        expect(committed.status).toBe('COMMITTED');
        expect(fs.readFileSync(path.join(ws, 'out.txt'), 'utf8')).toBe('persisted across restart');

        // Replay commit after restart rejected!
        const svc4 = new ControlledWriteService({ workspaceRoot: ws });
        await expect(svc4.commitWrite(reqRes.token)).rejects.toThrow(/Invalid or expired token/);
      } finally {
        await reviewServer.close();
      }
    });

    test('T09d: real child SIGKILL AFTER ledger commit before cleanup preserves committed write; repeated interrupted recovery is idempotent', async () => {
      const ws = makeTempDir('tk-s4-sigkill-postcommit-');
      cleanupDirs.push(ws);
      const targetFile = path.join(ws, 'src', 'committed.js');
      fs.mkdirSync(path.dirname(targetFile), { recursive: true });
      fs.writeFileSync(targetFile, 'const v = "BEFORE";\n', 'utf8');

      const script = `
        const TransactionManager = require(${JSON.stringify(path.join(REPO_ROOT, 'src/execution/transaction_manager'))});
        const tx = new TransactionManager({
          workspace: ${JSON.stringify(ws)},
          onPhaseForTest(phase) {
            if (phase === 'AFTER_LEDGER_COMMIT_BEFORE_CLEANUP') {
              process.stdout.write('READY_POST_COMMIT_KILL\\n');
              setTimeout(() => {}, 30000);
            }
          }
        });
        tx.begin();
        tx.prepareWrite('src/committed.js', 'const v = "COMMITTED_BEFORE_CLEANUP";\\n');
        tx.validate();
        tx.commit();
      `;
      const child = spawn(process.execPath, ['-e', script], {
        cwd: REPO_ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Child did not reach post-commit phase')), 10000);
        child.stdout.on('data', d => {
          if (d.toString().includes('READY_POST_COMMIT_KILL')) {
            clearTimeout(timer);
            resolve();
          }
        });
      });

      child.kill('SIGKILL');
      await new Promise(r => child.on('close', r));

      // Recovery sees WRITE_COMMIT in ledger and honors the committed write instead of blindly rolling back
      const recTx = new TransactionManager({ workspace: ws });
      recTx.recover();
      expect(fs.readFileSync(targetFile, 'utf8')).toBe('const v = "COMMITTED_BEFORE_CLEANUP";\n');
      expect(fs.existsSync(recTx.walPath)).toBe(false);

      // Idempotent recovery: SIGKILL leaves uncommitted WAL, interrupt midway through recover(), then recover again
      const wsCrashRec = makeTempDir('tk-s4-idemp-rec-');
      cleanupDirs.push(wsCrashRec);
      const f = path.join(wsCrashRec, 'f.txt');
      fs.writeFileSync(f, 'ORIG', 'utf8');
      const script2 = `
        const TransactionManager = require(${JSON.stringify(path.join(REPO_ROOT, 'src/execution/transaction_manager'))});
        const tx = new TransactionManager({
          workspace: ${JSON.stringify(wsCrashRec)},
          onPhaseForTest(phase) {
            if (phase === 'AFTER_FS_APPLIED_BEFORE_LEDGER_COMMIT') {
              process.stdout.write('READY_FOR_IDEMP_KILL\\n');
              setTimeout(() => {}, 30000);
            }
          }
        });
        tx.begin();
        tx.prepareWrite('f.txt', 'DIRTY');
        tx.validate();
        tx.commit();
      `;
      const child2 = spawn(process.execPath, ['-e', script2], {
        cwd: REPO_ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Child2 did not reach crash point')), 10000);
        child2.stdout.on('data', d => {
          if (d.toString().includes('READY_FOR_IDEMP_KILL')) {
            clearTimeout(timer);
            resolve();
          }
        });
      });
      child2.kill('SIGKILL');
      await new Promise(r => child2.on('close', r));

      const txRecInterrupt = new TransactionManager({
        workspace: wsCrashRec,
        onPhaseForTest(phase) {
          if (phase === 'DURING_RECOVERY_BEFORE_RESTORE') {
            throw new Error('CRASH_DURING_RECOVERY');
          }
        },
      });
      expect(() => txRecInterrupt.recover()).toThrow(/CRASH_DURING_RECOVERY/);

      const txRecFinal = new TransactionManager({ workspace: wsCrashRec });
      txRecFinal.recover();
      expect(fs.readFileSync(f, 'utf8')).toBe('ORIG');
      expect(fs.existsSync(txRecFinal.walPath)).toBe(false);
    });

    test('T09e: TransactionManager unified WAL ledger hooks & CorrectionRunEngine GOVERNANCE_PENDING cross-restart flow', async () => {
      const ws = makeTempDir('tk-s4-wal-cre-');
      cleanupDirs.push(ws);
      const agentDir = path.join(ws, '.agent');
      const walTarget = path.join(ws, 'mod.js');
      fs.writeFileSync(walTarget, 'module.exports = 1;\n', 'utf8');

      // TransactionManager unified WAL mode writes durable locked checkpoints & ledger WRITE_INTENT / WRITE_COMMIT
      const wal = new TransactionManager({ agentDir, workspaceRoot: ws });
      const { txId } = wal.beginTransaction('cand-s4-1', { reason: 'unit test' });
      wal.checkpointFile(txId, walTarget);
      wal.prepareTransaction(txId);
      fs.writeFileSync(walTarget, 'module.exports = 2;\n', 'utf8');
      wal.commitTransaction(txId);

      const walEvents = wal.ledger.queryEvents({ domain: 'WRITE_TX', txId });
      expect(walEvents.map(e => e.evidenceType)).toEqual(['WRITE_INTENT', 'WRITE_COMMIT']);

      // CorrectionRunEngine: HUMAN_APPROVAL_REQUIRED persists GOVERNANCE_PENDING across restart and commits post-approval
      const reviewServer = await startLocalReviewServer(() => ({
        verdict: 'APPROVED',
        confidence: 0.98,
        findings: [],
      }));
      try {
        const reviewExecutor = new ReviewExecutor({
          provider: reviewServer.createProvider(),
          repoRoot: REPO_ROOT,
        });
        const cws1 = new ControlledWriteService({
          workspaceRoot: ws,
          approvalSecret: 'cre-secret-123',
          authorizedApprovers: ['human_reviewer'],
          reviewExecutor,
        });
        const fpFn = () => 'static-ws-fp-1';
        const cre1 = new CorrectionRunEngine({
          workspace: ws,
          controlledWriteService: cws1,
          fingerprintWorkspace: fpFn,
        });
        const runId = cre1.createRun(
          { id: 'F-1', category: 'Logic', file: 'target.txt', severity: 'HIGH', message: 'Fix logic' },
          { workspaceId: ws, requiresHumanApproval: true },
          { verdict: 'CHANGES_REQUIRED' },
        );
        await cre1.planCorrection(runId, { summary: 'Patch target' });
        const execRes = await cre1.executeCorrection(runId, [
          { path: 'target.txt', operation: 'CREATE', content: 'approved content' },
        ]);
        expect(execRes.status).toBe('GOVERNANCE_PENDING');
        expect(execRes.requiresHumanApproval).toBe(true);

        // New engine instance approves token and completes commitApprovedCorrection
        const cws2 = new ControlledWriteService({
          workspaceRoot: ws,
          approvalSecret: 'cre-secret-123',
          authorizedApprovers: ['human_reviewer'],
          reviewExecutor,
        });
        const sig = cws2.generateApprovalSignature(execRes.token, 'human_reviewer');
        cws2.approveWrite(execRes.token, 'human_reviewer', sig);

        const cre2 = new CorrectionRunEngine({
          workspace: ws,
          controlledWriteService: cws2,
          fingerprintWorkspace: fpFn,
        });
        const done = await cre2.commitApprovedCorrection(runId);
        expect(done.status).toBe('CORRECTION_APPLIED');
        expect(fs.readFileSync(path.join(ws, 'target.txt'), 'utf8')).toBe('approved content');
      } finally {
        await reviewServer.close();
      }
    });
  });

  // ── S4-F: Store Classification & Migration Adapters ──────────────────────────
  describe('S4-F: Migration Adapters & Canonical Classification Registry', () => {
    test('T13: EvidenceBus no longer fabricates confidence=1.0, CaseMemory/negative_memory/session_logger/ExecutionStateStore harden persistence', () => {
      const ws = makeTempDir('tk-s4-adapters-');
      cleanupDirs.push(ws);

      // Registry classifies every store without dropping Stage 5 markers
      expect(STORE_CLASSIFICATION_TABLE.length).toBeGreaterThanOrEqual(10);
      expect(getStoreClassification('tribunal_ledger').role).toBe(STORE_ROLES.AUTHORITATIVE);
      expect(getStoreClassification('evidence_bus').role).toBe(STORE_ROLES.MIGRATION_ADAPTER);

      // EvidenceBus bridges to ledger as UNVERIFIED_ADVISORY and never defaults confidence=1.0
      const bus = new EvidenceBus({ workspaceRoot: ws });
      const ev = bus.emit('sess-1', { agentId: 'tester', type: 'FINDING', content: 'Advisory claim' });
      expect(ev.confidence).toBe(0);
      expect(ev.reportedConfidence).toBeNull();
      expect(ev.verificationStatus).toBe('UNVERIFIED_ADVISORY');
      expect(ev.authoritative).toBe(false);

      // CaseMemory rejects hash-tampered records fail-closed instead of returning them
      const cm = new CaseMemory({ workspace: ws });
      cm.storeCase({ caseId: 'CASE-1', finalVerdict: 'RESOLVED' });
      const caseFile = path.join(ws, '.agent', 'intelligence', 'cases', 'CASE-1.json');
      const raw = JSON.parse(fs.readFileSync(caseFile, 'utf8'));
      raw.finalVerdict = 'TAMPERED';
      fs.writeFileSync(caseFile, JSON.stringify(raw), 'utf8');
      expect(cm.getCase('CASE-1')).toBeNull();

      // negative_memory preserves corrupt buffer rather than wiping silently
      const agentDir = path.join(ws, '.agent');
      recordRejection(agentDir, 'skill-a', 1, ['edit1'], 'failed gate');
      expect(loadRejections(agentDir).length).toBe(1);
      const negFile = path.join(agentDir, 'history', 'skill-optimization', 'rejected-buffer.json');
      fs.writeFileSync(negFile, '{ corrupt array', 'utf8');
      expect(() => recordRejection(agentDir, 'skill-a', 2, ['edit2'], 'r')).toThrow(/Corrupt/);

      // session_logger quarantines corrupt lines rather than dropping silently
      const sessFile = path.join(ws, '.agent', '.tribunal', 'session.jsonl');
      sessionLogger.appendEvent('ToolRequested', { tool: 'test' }, 'unit', 's1', { sessionFile: sessFile });
      fs.appendFileSync(sessFile, '{ bad line sk-ant-secret1234567890123\n', 'utf8');
      const evs = sessionLogger.readEvents({ sessionFile: sessFile });
      expect(evs.length).toBe(1);
      expect(sessionLogger.getLastReadDiagnostics().corruptLines).toBe(1);

      // ExecutionStateStore refuses overwrite after corrupt load
      const stateFile = path.join(ws, '.agent', 'execution_states.json');
      fs.writeFileSync(stateFile, '{ corrupt state', 'utf8');
      const est = new ExecutionStateStore(stateFile);
      expect(() => est.save()).toThrow(/refuses overwrite/);
    });
  });
});
