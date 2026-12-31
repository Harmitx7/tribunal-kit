'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const {
  acquireOwnershipLock,
  releaseOwnershipLock,
  readLockRecord,
  evaluateLockLiveness,
  inspectProcessStartTime,
  normalizeWindowsStartMs,
  isSameProcessIdentity,
  assertNoSymlinkPath,
  unlinkWithWinRetry,
} = require('../../src/utils/ownership_lock');
const {
  _memoryStore,
  _memoryRecall,
  _memoryDelete,
  _memoryGc,
  _exportMemoryProjectionToLedger,
} = require('../../src/commands/memory');
const { TribunalLedger } = require('../../src/evidence/ledger');
const { CaseMemory } = require('../../src/intelligence/case_memory');
const TransactionManager = require('../../src/execution/transaction_manager');

const { TX_STATES } = TransactionManager;

function makeTempDir(prefix = 'tk-s6-') {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function makeExecInput(wsRoot, idempotencyKey, payload, overrides = {}) {
  const isTel = overrides.evidenceClass === 'TELEMETRY';
  return {
    schemaVersion: '1.0.0',
    idempotencyKey,
    evidenceClass: overrides.evidenceClass || 'GOVERNED',
    domain: overrides.domain || (isTel ? 'TELEMETRY' : 'EXECUTION'),
    evidenceType: overrides.evidenceType || (isTel ? 'METRIC' : 'CHECK_RUN'),
    workspace: { workspaceId: overrides.workspaceId || wsRoot },
    context: overrides.context || { runId: 'run-s6-test' },
    execution: {
      executionMode: 'DETERMINISTIC_LOCAL',
      executionEnvironment: 'TEST_HARNESS',
      executionMethod: 'DETERMINISTIC_TOOL',
      authoritative: isTel ? false : overrides.authoritative !== undefined ? overrides.authoritative : true,
    },
    producer: overrides.producer || {
      producerId: isTel ? 'tel-test' : 'stage6-test',
      producerKind: isTel ? 'TELEMETRY' : 'RUNTIME',
    },
    verification: overrides.verification || {
      verificationStatus: isTel ? 'OBSERVED' : 'VERIFIED',
      verificationMethod: 'DETERMINISTIC_CHECK',
      checkOutcome: 'PASSED',
      oracleDigest: 'a'.repeat(64),
    },
    payload,
  };
}

describe('Stage 6C / 6E / 6F — Platform Hardening & Persistence Closures', () => {
  jest.setTimeout(60000);
  const cleanupDirs = [];

  afterEach(() => {
    jest.restoreAllMocks();
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop();
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (_) {}
    }
  });

  // ── Stage 6C: JS Memory Fixes & SCEN-10/11 ──────────────────────────────────
  describe('Stage 6C: 1-hop relation boost & tombstone export idempotency', () => {
    test('memoryRecall accumulates 1-hop boosts in separate Map without 2-hop order-dependent cascade', () => {
      const wsForward = makeTempDir('tk-s6c-fwd-');
      const wsReverse = makeTempDir('tk-s6c-rev-');
      cleanupDirs.push(wsForward, wsReverse);

      const agentFwd = path.join(wsForward, '.agent');
      const agentRev = path.join(wsReverse, '.agent');

      // Forward order: id=1 -> id=2 -> id=3
      _memoryStore(agentFwd, 'semantic', 'alpha primary anchor rule', ['alpha'], null, {
        relations: ['2'],
      });
      _memoryStore(agentFwd, 'semantic', 'middle bridge token', ['middle'], null, {
        relations: ['3'],
      });
      _memoryStore(agentFwd, 'semantic', 'tail endpoint token', ['tail'], null, {
        relations: [],
      });

      // Reverse order: id=1(tail) <- id=2(middle) <- id=3(alpha)
      _memoryStore(agentRev, 'semantic', 'tail endpoint token', ['tail'], null, {
        relations: [],
      });
      _memoryStore(agentRev, 'semantic', 'middle bridge token', ['middle'], null, {
        relations: ['1'],
      });
      _memoryStore(agentRev, 'semantic', 'alpha primary anchor rule', ['alpha'], null, {
        relations: ['2'],
      });

      const resFwd = _memoryRecall(agentFwd, 'alpha middle tail', 4000, { updateAccessStats: false });
      const resRev = _memoryRecall(agentRev, 'alpha middle tail', 4000, { updateAccessStats: false });

      const scoreByContentFwd = Object.fromEntries(resFwd.results.map(r => [r.content, r.score]));
      const scoreByContentRev = Object.fromEntries(resRev.results.map(r => [r.content, r.score]));

      expect(scoreByContentFwd['tail endpoint token']).toBeCloseTo(
        scoreByContentRev['tail endpoint token'],
        10,
      );
      expect(scoreByContentFwd['middle bridge token']).toBeCloseTo(
        scoreByContentRev['middle bridge token'],
        10,
      );
      expect(scoreByContentFwd['alpha primary anchor rule']).toBeCloseTo(
        scoreByContentRev['alpha primary anchor rule'],
        10,
      );
    });

    test('SCEN-10: exportMemoryProjectionToLedger skips synced tombstones and avoids duplicate MEMORY_DELETED', () => {
      const ws = makeTempDir('tk-s6c-tomb-');
      cleanupDirs.push(ws);
      const agentDir = path.join(ws, '.agent');
      const ledger = new TribunalLedger({ workspaceRoot: ws });

      const m1 = _memoryStore(agentDir, 'semantic', 'Keep semantic rule', ['keep']);
      const m2 = _memoryStore(agentDir, 'semantic', 'Delete target rule', ['drop']);

      _exportMemoryProjectionToLedger(agentDir, ledger);
      expect(_memoryDelete(agentDir, m2.id)).toBe(true);

      const exp1 = _exportMemoryProjectionToLedger(agentDir, ledger);
      expect(exp1.tombstonesCount).toBe(1);

      const exp2 = _exportMemoryProjectionToLedger(agentDir, ledger);
      expect(exp2.tombstonesCount).toBe(0);

      // Simulate interrupted tombstone sync (synced=false on disk even though MEMORY_DELETED already in ledger)
      const tombPath = path.join(agentDir, 'history', 'memory', '.memory.tombstones.json');
      const tombDoc = JSON.parse(fs.readFileSync(tombPath, 'utf8'));
      tombDoc.tombstones[0].synced = false;
      fs.writeFileSync(tombPath, JSON.stringify(tombDoc, null, 2), 'utf8');

      const exp3 = _exportMemoryProjectionToLedger(agentDir, ledger);
      expect(exp3.tombstonesCount).toBe(0);
      const healedTombDoc = JSON.parse(fs.readFileSync(tombPath, 'utf8'));
      expect(healedTombDoc.tombstones[0].synced).toBe(true);

      const delEvents = ledger.queryEvents({ domain: 'MEMORY', evidenceType: 'MEMORY_DELETED' });
      expect(delEvents).toHaveLength(1);
      expect(delEvents[0].payload.id).toBe(m2.id);
      expect(m1.id).toBe(1);
    });

    test('SCEN-11: corrupt .memory.tombstones.json fails closed without mutating .memory.idx', () => {
      const ws = makeTempDir('tk-s6c-corrupt-tomb-');
      cleanupDirs.push(ws);
      const agentDir = path.join(ws, '.agent');
      const m1 = _memoryStore(agentDir, 'semantic', 'Durable memory', ['dur']);
      const idxPath = path.join(agentDir, 'history', 'memory', '.memory.idx');
      const tombPath = path.join(agentDir, 'history', 'memory', '.memory.tombstones.json');
      const idxBefore = fs.readFileSync(idxPath, 'utf8');

      fs.writeFileSync(tombPath, '{ bad tombstone json', 'utf8');
      expect(() => _memoryDelete(agentDir, m1.id)).toThrow();
      expect(fs.readFileSync(idxPath, 'utf8')).toBe(idxBefore);
      expect(fs.readFileSync(tombPath, 'utf8')).toBe('{ bad tombstone json');
      expect(() => _memoryGc(agentDir)).not.toThrow();
    });
  });

  // ── Stage 6E: OwnershipLock Hardening ───────────────────────────────────────
  describe('Stage 6E: OwnershipLock race & Windows/POSIX hardening', () => {
    test('RACE-6E-01: unlinkWithWinRetry verifies owner nonce and fast-path escalates on recovery lock', () => {
      const dir = makeTempDir('tk-s6e-r1-');
      cleanupDirs.push(dir);
      const lockPath = path.join(dir, 'shared.lock');

      const h = acquireOwnershipLock(lockPath, { ttlMs: 12000, waitTimeoutMs: 500, containmentRoot: dir });
      const successor = { ...h.owner, nonce: 'successor-nonce-123', generation: h.owner.generation + 1 };
      fs.writeFileSync(lockPath, JSON.stringify(successor, null, 2), 'utf8');

      expect(unlinkWithWinRetry(lockPath, { expectedOwner: h.owner })).toBe(false);
      expect(readLockRecord(lockPath).record.nonce).toBe('successor-nonce-123');
      h.released = true;

      // Fast-path escalation when recovery lock appears before release
      const lock2 = path.join(dir, 'fast.lock');
      const h2 = acquireOwnershipLock(lock2, { ttlMs: 12000, waitTimeoutMs: 500, containmentRoot: dir });
      fs.writeFileSync(
        `${lock2}.recovery.lock`,
        JSON.stringify({
          version: 1,
          runtime: 'node',
          pid: 999999994,
          host: os.hostname(),
          procStartTime: '1',
          nonce: 'dead-rec-fast',
          generation: 2,
          acquiredAtMs: Date.now() - 20000,
          heartbeatMs: Date.now() - 20000,
          ttlMs: 50,
          operation: 'stale-lock-recovery',
        }),
        'utf8',
      );
      const rel = releaseOwnershipLock(h2);
      expect(rel.released).toBe(true);
      expect(fs.existsSync(lock2)).toBe(false);
      expect(fs.existsSync(`${lock2}.recovery.lock`)).toBe(false);
    });

    test('RACE-6E-02: dead recovery lock takeover keeps generation monotonic and checks reclaim nonce', () => {
      const dir = makeTempDir('tk-s6e-r2-');
      cleanupDirs.push(dir);
      const lockPath = path.join(dir, 'mono.lock');
      const recPath = `${lockPath}.recovery.lock`;
      const past = Date.now() - 20000;

      fs.writeFileSync(
        lockPath,
        JSON.stringify({
          version: 1,
          runtime: 'node',
          pid: 999999993,
          host: os.hostname(),
          procStartTime: '1',
          nonce: 'dead-main',
          generation: 4,
          acquiredAtMs: past,
          heartbeatMs: past,
          ttlMs: 50,
          operation: 'crashed',
        }),
        'utf8',
      );
      fs.writeFileSync(
        recPath,
        JSON.stringify({
          version: 1,
          runtime: 'node',
          pid: 999999992,
          host: os.hostname(),
          procStartTime: '1',
          nonce: 'dead-rec',
          generation: 3,
          acquiredAtMs: past,
          heartbeatMs: past,
          ttlMs: 50,
          operation: 'stale-lock-recovery',
        }),
        'utf8',
      );
      // Plant a stale reclaim marker for dead-rec that has a different nonce than expected
      const staleReclaim = `${recPath}.reclaim.dead-rec`;
      fs.writeFileSync(
        staleReclaim,
        JSON.stringify({
          version: 1,
          runtime: 'node',
          pid: 999999991,
          host: os.hostname(),
          procStartTime: '1',
          nonce: 'fresh-reclaim-nonce',
          generation: 6,
          acquiredAtMs: past,
          heartbeatMs: past,
          ttlMs: 50,
          operation: 'recovery-reclaim',
        }),
        'utf8',
      );

      // Mismatched expected owner must NOT unlink reclaim marker
      expect(
        unlinkWithWinRetry(staleReclaim, {
          expectedOwner: { nonce: 'wrong-nonce', pid: 999999991, generation: 6 },
        }),
      ).toBe(false);
      expect(fs.existsSync(staleReclaim)).toBe(true);

      const acquired = acquireOwnershipLock(lockPath, {
        ttlMs: 5000,
        waitTimeoutMs: 1000,
        containmentRoot: dir,
      });
      expect(acquired.owner.generation).toBeGreaterThanOrEqual(5);
      expect(releaseOwnershipLock(acquired).released).toBe(true);
      expect(fs.existsSync(recPath)).toBe(false);
    });

    test('readLockRecord maps EBUSY to TRANSIENT_CONTENTION on win32 and mixed-case drive root works', () => {
      const dir = makeTempDir('tk-s6e-win-');
      cleanupDirs.push(dir);
      const lockPath = path.join(dir, 'busy.lock');

      if (process.platform === 'win32') {
        const busyErr = Object.assign(new Error('EBUSY resource busy'), { code: 'EBUSY' });
        jest.spyOn(fs, 'lstatSync').mockImplementationOnce(() => {
          throw busyErr;
        });
        expect(readLockRecord(lockPath).status).toBe('TRANSIENT_CONTENTION');

        // Mixed-case drive letter containmentRoot
        const altCaseRoot =
          dir[0] === dir[0].toLowerCase()
            ? dir[0].toUpperCase() + dir.slice(1)
            : dir[0].toLowerCase() + dir.slice(1);
        const h = acquireOwnershipLock(lockPath, {
          ttlMs: 5000,
          waitTimeoutMs: 500,
          containmentRoot: altCaseRoot,
        });
        expect(releaseOwnershipLock(h).released).toBe(true);
      }

      // Ancestor symlink rejection when containmentRoot is null
      const realParent = path.join(dir, 'real_dir');
      const linkParent = path.join(dir, 'link_dir');
      fs.mkdirSync(realParent, { recursive: true });
      let symOk = false;
      try {
        fs.symlinkSync(realParent, linkParent, 'dir');
        symOk = true;
      } catch (_) {}
      if (symOk) {
        const deepTarget = path.join(linkParent, 'nested', 'deep.lock');
        expect(() => assertNoSymlinkPath(deepTarget, null)).toThrow(/ERR_SYMLINK|Symlink/i);
      }
    });
  });

  // ── Stage 6F: 12 Persistence Closures ───────────────────────────────────────
  describe('Stage 6F: Ledger, CaseMemory & TransactionManager closures', () => {
    test('SCEN-01 & SCEN-05: _findCommittedInSegments scans all writers & archive; ABORTED blocks replay unless allowed', () => {
      const ws = makeTempDir('tk-s6f-01-');
      cleanupDirs.push(ws);
      const ledgerW1 = new TribunalLedger({ workspaceRoot: ws, writerId: 'writer-one' });
      const res1 = ledgerW1.appendEvent(makeExecInput(ws, 'cross-w-key', { step: 1 }));

      // Simulate crash before COMMITTED was written in idem record
      const idemFiles = fs.readdirSync(ledgerW1.locksDir).filter(f => f.startsWith('idem-') && f.endsWith('.json'));
      const recPath = path.join(ledgerW1.locksDir, idemFiles[0]);
      const rec = JSON.parse(fs.readFileSync(recPath, 'utf8'));
      rec.status = 'RESERVED';
      rec.eventId = null;
      fs.writeFileSync(recPath, JSON.stringify(rec, null, 2), 'utf8');

      // Different writerId recovers across writer-one's active segment
      const ledgerW2 = new TribunalLedger({ workspaceRoot: ws, writerId: 'writer-two' });
      const dedupActive = ledgerW2.appendEvent(makeExecInput(ws, 'cross-w-key', { step: 1 }));
      expect(dedupActive.deduplicated).toBe(true);
      expect(dedupActive.eventId).toBe(res1.eventId);

      // Compact so event moves to archivedSegments, reset idem to RESERVED, recover via archive scan
      ledgerW2.compactLedger({ retainTelemetry: false });
      rec.status = 'RESERVED';
      rec.eventId = null;
      fs.writeFileSync(recPath, JSON.stringify(rec, null, 2), 'utf8');
      const ledgerW3 = new TribunalLedger({ workspaceRoot: ws, writerId: 'writer-three' });
      const dedupArch = ledgerW3.appendEvent(makeExecInput(ws, 'cross-w-key', { step: 1 }));
      expect(dedupArch.deduplicated).toBe(true);
      expect(dedupArch.eventId).toBe(res1.eventId);

      // SCEN-05: ABORTED reservation refusal vs allowRetryAfterAbort
      const abortInput = makeExecInput(ws, 'abort-key-1', { action: 'write' });
      const envProbe = ledgerW3.appendEvent(makeExecInput(ws, 'probe-only', { action: 'write' }));
      expect(envProbe.accepted).toBe(true);

      const { buildCanonicalEnvelope } = require('../../src/evidence/schema');
      const builtAbort = buildCanonicalEnvelope(abortInput, { workspaceRoot: ws, workspaceId: ws });
      ledgerW3.reserveIdempotency({
        idempotencyKey: 'abort-key-1',
        logicalDigest: builtAbort.integrity.logicalDigest,
      });
      ledgerW3.completeIdempotency('abort-key-1', builtAbort.integrity.logicalDigest, {
        status: 'ABORTED',
        error: 'explicitly aborted',
      });

      expect(() => ledgerW3.appendEvent(abortInput)).toThrow(/ERR_IDEMPOTENCY_ABORTED/);
      expect(() =>
        ledgerW3.appendEvent(makeExecInput(ws, 'abort-key-1', { action: 'different' })),
      ).toThrow(/ERR_EQUIVOCATION/);

      const retried = ledgerW3.appendEvent(abortInput, { allowRetryAfterAbort: true });
      expect(retried.accepted).toBe(true);
      expect(retried.deduplicated).toBe(false);
    });

    test('SCEN-03: appendEventsBatch enforces rotation, canonical stringify, size cap, equivocation & mixed Class G/T quota', () => {
      const ws = makeTempDir('tk-s6f-03-');
      cleanupDirs.push(ws);
      const ledger = new TribunalLedger({ workspaceRoot: ws, writerId: 'batch-w', maxSegmentBytes: 1800 });

      const batchInputs = Array.from({ length: 6 }, (_, i) =>
        makeExecInput(ws, `b-rot-${i}`, { i, pad: 'P'.repeat(450) }),
      );
      const res = ledger.appendEventsBatch(batchInputs);
      expect(res).toHaveLength(6);
      expect(res.every(r => r.accepted && !r.deduplicated)).toBe(true);
      expect(fs.readdirSync(ledger.sealedDir).some(f => f.endsWith('.jsonl'))).toBe(true);
      expect(ledger.replayLedger().events).toHaveLength(6);

      // In-batch equivocation fails closed
      expect(() =>
        ledger.appendEventsBatch([
          makeExecInput(ws, 'dup-eq', { v: 1 }),
          makeExecInput(ws, 'dup-eq', { v: 2 }),
        ]),
      ).toThrow(/ERR_EQUIVOCATION/);

      // Batch vs disk equivocation fails closed
      expect(() =>
        ledger.appendEventsBatch([makeExecInput(ws, 'b-rot-0', { i: 999 })]),
      ).toThrow(/ERR_EQUIVOCATION/);

      // Oversized envelope in batch fails closed
      expect(() =>
        ledger.appendEventsBatch([makeExecInput(ws, 'too-big', { blob: 'X'.repeat(270 * 1024) })]),
      ).toThrow(/262144|exceeds|ERR_ENVELOPE_TOO_LARGE/);

      // Mixed Class G + Class T quota isolation
      const wsMix = makeTempDir('tk-s6f-03-mix-');
      cleanupDirs.push(wsMix);
      const mixLedger = new TribunalLedger({ workspaceRoot: wsMix, writerId: 'mix-w', maxLedgerBytes: 3200 });
      const mixOut = mixLedger.appendEventsBatch([
        makeExecInput(wsMix, 'mix-g-1', { msg: 'governed-ok' }, { evidenceClass: 'GOVERNED' }),
        makeExecInput(
          wsMix,
          'mix-t-drop',
          { big: 'T'.repeat(2200) },
          { evidenceClass: 'TELEMETRY' },
        ),
      ]);
      expect(mixOut[0].accepted).toBe(true);
      expect(mixOut[0].envelope.integrity.durability.state).toBe('FSYNCED');
      expect(mixOut[1].accepted).toBe(false);
      expect(mixOut[1].degraded).toBe(true);
      expect(mixOut[1].code).toBe('TELEMETRY_DROPPED_QUOTA');
    });

    test('SCEN-06: compactLedger quota accounts for compaction seal/checkpoint/active & sweeps post-swap orphans', () => {
      const ws = makeTempDir('tk-s6f-06-');
      cleanupDirs.push(ws);
      const ledger = new TribunalLedger({ workspaceRoot: ws, writerId: 'w-comp', maxSegmentBytes: 1500 });
      for (let i = 0; i < 4; i++) {
        ledger.appendEvent(makeExecInput(ws, `c-${i}`, { i, pad: 'C'.repeat(450) }));
      }

      // Post-swap crash leaves old sealed files unlinked on disk
      expect(() =>
        ledger.compactLedger({ _simulateCrashAfterManifestSwapBeforeUnlink: true }),
      ).toThrow(/Simulated crash after manifest\.json atomic swap/i);

      const sealedBeforeSweep = fs.readdirSync(ledger.sealedDir).filter(f => f.endsWith('.jsonl'));
      expect(sealedBeforeSweep.length).toBeGreaterThan(1);

      // Follow-up compactLedger sweeps orphans even though manifest already shows compaction seal only
      const second = ledger.compactLedger();
      expect(second.compacted).toBe(false);
      const sealedAfterSweep = fs.readdirSync(ledger.sealedDir).filter(f => f.endsWith('.jsonl'));
      expect(sealedAfterSweep).toHaveLength(1);

      // Pre-flight quota conflict checks seal + checkpoint + active + archive
      const wsQ = makeTempDir('tk-s6f-06q-');
      cleanupDirs.push(wsQ);
      const qLedger = new TribunalLedger({ workspaceRoot: wsQ, writerId: 'w-q', maxSegmentBytes: 1000 });
      qLedger.appendEvent(makeExecInput(wsQ, 'q-1', { pad: 'Q'.repeat(400) }));
      qLedger.appendEvent(makeExecInput(wsQ, 'q-2', { pad: 'R'.repeat(400) }));
      const tight = new TribunalLedger({
        workspaceRoot: wsQ,
        ledgerDir: qLedger.ledgerDir,
        maxLedgerBytes: 2200,
      });
      expect(() => tight.compactLedger()).toThrow(/ERR_COMPACTION_QUOTA_CONFLICT/);
    });

    test('SCEN-04: CaseMemory rolls back newly created .json files on fatal ledger failure & rejects symlinked case reads', () => {
      const ws = makeTempDir('tk-s6f-04-');
      cleanupDirs.push(ws);
      const ledger = new TribunalLedger({ workspaceRoot: ws, maxLedgerBytes: 900 });
      const cm = new CaseMemory({ workspace: ws, ledger, strictLedger: true });

      expect(() =>
        cm.storeCase({ caseId: 'CASE-RETRY', finalVerdict: 'APPROVED', evidence: { pad: 'E'.repeat(700) } }),
      ).toThrow(/Ledger storage quota exceeded|ERR_LEDGER_QUOTA_EXCEEDED/i);
      expect(fs.existsSync(path.join(cm.casesDir, 'CASE-RETRY.json'))).toBe(false);

      // Retry after increasing ledger quota succeeds cleanly instead of wedging on Immutability violation
      const bigLedger = new TribunalLedger({ workspaceRoot: ws, ledgerDir: ledger.ledgerDir });
      const cmOk = new CaseMemory({ workspace: ws, ledger: bigLedger, strictLedger: true });
      const stored = cmOk.storeCase({ caseId: 'CASE-RETRY', finalVerdict: 'APPROVED' });
      expect(stored.caseId).toBe('CASE-RETRY');

      // Batch rollback on ledger failure
      const tightLedger2 = new TribunalLedger({ workspaceRoot: ws, ledgerDir: ledger.ledgerDir, maxLedgerBytes: 1200 });
      const cmBatch = new CaseMemory({ workspace: ws, ledger: tightLedger2, strictLedger: true });
      expect(() =>
        cmBatch.storeCasesBatch([
          { caseId: 'BATCH-RB-1', finalVerdict: 'APPROVED' },
          { caseId: 'BATCH-RB-2', finalVerdict: 'APPROVED' },
        ]),
      ).toThrow(/Ledger storage quota exceeded|ERR_LEDGER_QUOTA_EXCEEDED/i);
      expect(fs.existsSync(path.join(cmBatch.casesDir, 'BATCH-RB-1.json'))).toBe(false);
      expect(fs.existsSync(path.join(cmBatch.casesDir, 'BATCH-RB-2.json'))).toBe(false);

      // Symlink read rejection in getCase
      const symTarget = path.join(ws, 'outside_case.json');
      fs.writeFileSync(symTarget, '{}', 'utf8');
      const symCasePath = path.join(cmOk.casesDir, 'SYM-CASE.json');
      let symCreated = false;
      try {
        fs.symlinkSync(symTarget, symCasePath);
        symCreated = true;
      } catch (_) {}
      if (symCreated) {
        expect(() => cmOk.getCase('SYM-CASE')).toThrow(/ERR_SYMLINK|Symlink/i);
      } else {
        const symCaseJson = path.join(cmOk.casesDir, 'SYM-MOCK.json');
        fs.writeFileSync(symCaseJson, '{}', 'utf8');
        const origLstatCm = fs.lstatSync;
        const spyCm = jest.spyOn(fs, 'lstatSync').mockImplementation((p, opts) => {
          if (path.resolve(String(p)) === path.resolve(symCaseJson)) {
            return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false };
          }
          return origLstatCm.call(fs, p, opts);
        });
        expect(() => cmOk.getCase('SYM-MOCK')).toThrow(/ERR_SYMLINK|Symlink/i);
        spyCm.mockRestore();
      }
    });

    test('SCEN-07..12: TransactionManager deterministic WRITE_ABORTED retry, imperative resume, terminal conflict & undo symlink guard', () => {
      const ws = makeTempDir('tk-s6f-tx-');
      cleanupDirs.push(ws);
      const ledger = new TribunalLedger({ workspaceRoot: ws });
      const fA = path.join(ws, 'a.txt');
      const fB = path.join(ws, 'b.txt');
      fs.writeFileSync(fA, 'A0', 'utf8');
      fs.writeFileSync(fB, 'B0', 'utf8');

      // SCEN-07: Declarative crash after WRITE_ABORTED before wal.json unlink recovers without ERR_EQUIVOCATION
      const tx1 = new TransactionManager({ workspace: ws, ledger });
      tx1.begin();
      tx1.prepareWrite('a.txt', 'A1');
      tx1.validate();
      fs.writeFileSync(fA, 'A_DIRTY', 'utf8');
      const walBefore = JSON.parse(fs.readFileSync(tx1.walPath, 'utf8'));
      const undoBefore = fs.readdirSync(tx1.undoDir);
      expect(undoBefore.length).toBeGreaterThan(0);

      // Pre-emit WRITE_ABORTED as if crash hit right after ledger emit before wal.json cleanup
      tx1._emitTxLedgerEvent('WRITE_ABORTED', walBefore.id, {
        txId: walBefore.id,
        targets: walBefore.operations || [],
      });
      // Release lock simulating crash leaving wal.json & undoDir
      releaseOwnershipLock(tx1.lockHandle);
      tx1.lockHandle = null;

      const txRecover = new TransactionManager({ workspace: ws, ledger });
      expect(() => txRecover.recover()).not.toThrow();
      expect(fs.readFileSync(fA, 'utf8')).toBe('A0');
      expect(fs.existsSync(txRecover.walPath)).toBe(false);

      // SCEN-08: Imperative multi-file interrupted rollback resumes cleanly without false ERR_UNKNOWN_FS_STATE
      const impMgr = new TransactionManager({ workspace: ws, ledger });
      const { txId: impTxId } = impMgr.beginTransaction('cand-resume');
      impMgr.checkpointFile(impTxId, fA);
      impMgr.checkpointFile(impTxId, fB);
      fs.writeFileSync(fA, 'A_MOD', 'utf8');
      fs.writeFileSync(fB, 'B_MOD', 'utf8');
      impMgr.recordPostState(impTxId, fA);
      impMgr.recordPostState(impTxId, fB);
      impMgr.prepareTransaction(impTxId, { ok: true });

      // Simulate partial rollback where fB was already restored and marked RESTORED before crash
      const jPath = impMgr._getWalJournalPath(impTxId);
      const jData = JSON.parse(fs.readFileSync(jPath, 'utf8'));
      fs.writeFileSync(fB, 'B0', 'utf8');
      jData.checkpoints[1].rollbackStatus = 'RESTORED';
      fs.writeFileSync(jPath, JSON.stringify(jData, null, 2), 'utf8');

      const recImp = impMgr.recoverPendingTransactions();
      expect(recImp.find(r => r.txId === impTxId)?.state).toBe(TX_STATES.ABORT);
      expect(fs.readFileSync(fA, 'utf8')).toBe('A0');
      expect(fs.readFileSync(fB, 'utf8')).toBe('B0');

      // SCEN-09: External edit conflict sets terminal CONFLICT_EXTERNAL_EDIT_PRESERVED state
      const { txId: confTxId } = impMgr.beginTransaction('cand-conflict');
      impMgr.checkpointFile(confTxId, fA);
      fs.writeFileSync(fA, 'A_POST', 'utf8');
      impMgr.recordPostState(confTxId, fA);
      fs.writeFileSync(fA, 'A_USER_EXTERNAL_EDIT', 'utf8');

      const recConf1 = impMgr.recoverPendingTransactions();
      expect(recConf1.find(r => r.txId === confTxId)?.state).toBe('RECOVERY_ERROR');
      expect(impMgr.getTransaction(confTxId).state).toBe(TX_STATES.CONFLICT_EXTERNAL_EDIT_PRESERVED);
      expect(fs.readFileSync(fA, 'utf8')).toBe('A_USER_EXTERNAL_EDIT');

      // Second recovery pass does NOT re-error on terminal conflict state
      const recConf2 = impMgr.recoverPendingTransactions();
      expect(recConf2.find(r => r.txId === confTxId)).toBeUndefined();

      // SCEN-12: Symlink leaf during _applyUndoLog throws Security Violation and preserves WAL
      fs.writeFileSync(fA, 'A0', 'utf8');
      const txSym = new TransactionManager({ workspace: ws, disableLedger: true });
      txSym.begin();
      txSym.prepareWrite('a.txt', 'A_NEXT');
      txSym.validate();
      const outside = path.join(ws, 'outside_sym.txt');
      fs.writeFileSync(outside, 'KEEP_SAFE', 'utf8');
      const origLstat = fs.lstatSync;
      const lstatSpy = jest.spyOn(fs, 'lstatSync').mockImplementation((p, opts) => {
        if (path.resolve(String(p)) === path.resolve(fA)) {
          return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false };
        }
        return origLstat.call(fs, p, opts);
      });
      expect(() => txSym._applyUndoLog({ mode: 'RECOVER', wal: txSym._readWalSafe() })).toThrow(
        /Security Violation/,
      );
      lstatSpy.mockRestore();
      expect(fs.existsSync(txSym.walPath)).toBe(true);
      releaseOwnershipLock(txSym.lockHandle);
      txSym.lockHandle = null;

      // SCEN-07 DELETE symlink check in commit()
      const txDel = new TransactionManager({ workspace: ws, disableLedger: true });
      txDel.begin();
      txDel.prepareDelete('a.txt');
      txDel.validate();
      const origLstatDel = fs.lstatSync;
      const delSpy = jest.spyOn(fs, 'lstatSync').mockImplementation((p, opts) => {
        if (path.resolve(String(p)) === path.resolve(fA)) {
          return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false };
        }
        return origLstatDel.call(fs, p, opts);
      });
      expect(() => txDel.commit()).toThrow(/Security Violation/);
      delSpy.mockRestore();
      expect(fs.readFileSync(fA, 'utf8')).toBe('A0');
    });
  });

  describe('RC-D4 SCEN-01..12 Deep Crash Recovery & Integrity Closures', () => {
    const cleanupDirs = [];
    afterEach(() => {
      jest.restoreAllMocks();
      while (cleanupDirs.length > 0) {
        const d = cleanupDirs.pop();
        try {
          fs.rmSync(d, { recursive: true, force: true });
        } catch (_) {}
      }
    });

    test('SCEN-01 & SCEN-05: cross-writer missing idemRecPath deduplication, ABORTED retry, and reserveIdempotency durable fsync default', () => {
      const ws = makeTempDir('tk-s6-s01-');
      cleanupDirs.push(ws);
      const ledger = new TribunalLedger({ workspaceRoot: ws, writerId: 'writer-a' });

      // Two-step reserveIdempotency keeps fsync: true default and completes cleanly
      const payloadTwoStep = makeExecInput(ws, 'idem-twostep-1', { step: 1 });
      const { buildCanonicalEnvelope } = require('../../src/evidence/schema');
      const envTwoStep = buildCanonicalEnvelope(payloadTwoStep, {
        workspaceRoot: ws,
        workspaceId: ws,
        writerId: 'writer-a',
      });
      const resv = ledger.reserveIdempotency({
        idempotencyKey: envTwoStep.idempotencyKey,
        logicalDigest: envTwoStep.integrity.logicalDigest,
        domain: envTwoStep.domain,
        evidenceType: envTwoStep.evidenceType,
        producerId: envTwoStep.producer.producerId,
      });
      expect(resv.status).toBe('RESERVED');
      ledger.completeIdempotency(
        envTwoStep.idempotencyKey,
        envTwoStep.integrity.logicalDigest,
        {
          status: 'ABORTED',
          error: 'simulated crash before write',
        },
      );

      // SCEN-05: appendEventsBatch rejects ABORTED by default, recovers cleanly with allowRetryAfterAbort
      expect(() => ledger.appendEventsBatch([payloadTwoStep])).toThrow(/ERR_IDEMPOTENCY_ABORTED/);
      const retryBatch = ledger.appendEventsBatch([payloadTwoStep], { allowRetryAfterAbort: true });
      expect(retryBatch).toHaveLength(1);
      expect(retryBatch[0].accepted).toBe(true);

      // SCEN-01: cross-writer power-loss where segment fsynced but idemRecPath is absent in locks/
      const crossPayload = makeExecInput(ws, 'idem-cross-writer-1', { step: 'committed-seg' });
      const r1 = ledger.appendEvent(crossPayload, { writerId: 'writer-a' });
      expect(r1.accepted).toBe(true);
      for (const f of fs.readdirSync(ledger.locksDir)) {
        if (f.endsWith('.json')) {
          fs.unlinkSync(path.join(ledger.locksDir, f));
        }
      }

      // Single-step appendEvent, batch appendEventsBatch, AND reserveIdempotency must all scan segments
      const rSingleDup = ledger.appendEvent(crossPayload, { writerId: 'writer-b' });
      expect(rSingleDup.deduplicated).toBe(true);
      expect(rSingleDup.eventId).toBe(r1.eventId);

      // Delete healed idemRecPath again and test batch dedup + equivocation across missing idemRecPath
      for (const f of fs.readdirSync(ledger.locksDir)) {
        if (f.endsWith('.json')) fs.unlinkSync(path.join(ledger.locksDir, f));
      }
      const rBatchDup = ledger.appendEventsBatch([crossPayload], { writerId: 'writer-c' });
      expect(rBatchDup[0].deduplicated).toBe(true);
      expect(rBatchDup[0].eventId).toBe(r1.eventId);

      for (const f of fs.readdirSync(ledger.locksDir)) {
        if (f.endsWith('.json')) fs.unlinkSync(path.join(ledger.locksDir, f));
      }
      const equivPayload = makeExecInput(ws, 'idem-cross-writer-1', { step: 'tampered-payload' });
      expect(() => ledger.appendEvent(equivPayload, { writerId: 'writer-d' })).toThrow(/ERR_EQUIVOCATION/);
    });

    test('SCEN-02 & Metric 3: appendEventsBatch torn-tail quarantine, active tail tamper invalidation, and mid-segment corruption rejection', () => {
      const ws = makeTempDir('tk-s6-s02-');
      cleanupDirs.push(ws);
      const ledger = new TribunalLedger({ workspaceRoot: ws, writerId: 'w-s02' });

      const batch1 = ledger.appendEventsBatch([
        makeExecInput(ws, 's02-k1', { n: 1 }),
        makeExecInput(ws, 's02-k2', { n: 2 }),
      ]);
      expect(batch1).toHaveLength(2);

      // Append trailing incomplete JSON line (no newline) to simulate crash mid-append
      const mf = JSON.parse(fs.readFileSync(ledger.manifestPath, 'utf8'));
      const activePath = path.join(ledger.activeDir, mf.activeSegments['w-s02'].filename);
      const goodSize = fs.statSync(activePath).size;
      const goodSt = fs.lstatSync(activePath);
      fs.appendFileSync(activePath, '{"partial":"torn-write-no-newline"', 'utf8');

      // Preserve size/mtime test against Metric 3 incremental cache on another step, first ensure batch recovers torn tail
      const batch2 = ledger.appendEventsBatch([makeExecInput(ws, 's02-k3', { n: 3 })]);
      expect(batch2[0].accepted).toBe(true);
      const replayValid = ledger.replayLedger({ strict: true, bypassSegmentCache: true });
      expect(replayValid.events.length).toBe(3);

      // Metric 3 anchor invalidation: mutate interior bytes while restoring exact mtime/atime
      const origBuf = fs.readFileSync(activePath);
      const origSt = fs.lstatSync(activePath);
      const mutatedBuf = Buffer.from(origBuf);
      // Corrupt final line inside tail window anchor while preserving size and mtime
      mutatedBuf[mutatedBuf.length - 10] = mutatedBuf[mutatedBuf.length - 10] === 0x58 ? 0x59 : 0x58;
      fs.writeFileSync(activePath, mutatedBuf);
      fs.utimesSync(activePath, origSt.atime, origSt.mtime);
      expect(() => ledger._inspectActiveSegmentTail(activePath, null)).toThrow(/ERR_SEGMENT_CORRUPT/);

      // Restore clean prefix and test SCEN-02 mid-segment corruption detection
      fs.writeFileSync(activePath, origBuf);
      const lines = fs.readFileSync(activePath, 'utf8').split('\n').filter(Boolean);
      expect(lines.length).toBe(3);
      expect(goodSize).toBeGreaterThan(0);
      expect(goodSt.size).toBe(goodSize);
      lines[1] = '{"corrupted_mid_segment":true}';
      fs.writeFileSync(activePath, `${lines.join('\n')}\n`, 'utf8');
      expect(() => ledger.replayLedger({ strict: true, bypassSegmentCache: true })).toThrow(
        /ERR_SEGMENT_CORRUPT/,
      );
    });

    test('SCEN-03: multi-chunk appendEventsBatch rejects oversized envelope and quota before chunk #1 flush/rotation and cleans locks', () => {
      const ws = makeTempDir('tk-s6-s03-');
      cleanupDirs.push(ws);
      const ledger = new TribunalLedger({
        workspaceRoot: ws,
        writerId: 'w-s03',
        maxSegmentBytes: 1800,
        maxLedgerBytes: 64 * 1024,
      });

      const seed = ledger.appendEvent(makeExecInput(ws, 's03-seed', { i: 0 }));
      expect(seed.accepted).toBe(true);

      // 1) Multi-chunk batch with valid first event + 270 KiB oversized second event
      const oversizedPayload = 'X'.repeat(270 * 1024);
      let bigErr = null;
      try {
        ledger.appendEventsBatch([
          makeExecInput(ws, 's03-ok-1', { msg: 'would-be-chunk-1' }),
          makeExecInput(ws, 's03-too-big', { blob: oversizedPayload }),
        ]);
      } catch (err) {
        bigErr = err;
      }
      expect(bigErr && bigErr.code).toBe('ERR_ENVELOPE_TOO_LARGE');

      const mfAfterBig = JSON.parse(fs.readFileSync(ledger.manifestPath, 'utf8'));
      expect(mfAfterBig.sealedSegments).toHaveLength(0);
      expect(ledger.replayLedger({ strict: true }).events.map(e => e.idempotencyKey)).toEqual(['s03-seed']);

      // 2) Tight maxLedgerBytes: chunk #1 alone fits, chunk #1 + chunk #2 crosses quota -> atomic fail before rotation
      const curUsage = ledger.getLedgerByteUsage();
      const tightLedger = new TribunalLedger({
        workspaceRoot: ws,
        writerId: 'w-s03',
        maxSegmentBytes: 1800,
        maxLedgerBytes: curUsage + 2600,
      });
      const pad = 'P'.repeat(700);
      let quotaErr = null;
      try {
        tightLedger.appendEventsBatch([
          makeExecInput(ws, 's03-q-1', { pad }),
          makeExecInput(ws, 's03-q-2', { pad }),
          makeExecInput(ws, 's03-q-3', { pad }),
        ]);
      } catch (err) {
        quotaErr = err;
      }
      expect(quotaErr && quotaErr.code).toBe('ERR_LEDGER_QUOTA_EXCEEDED');

      const mfAfterQuota = JSON.parse(fs.readFileSync(tightLedger.manifestPath, 'utf8'));
      expect(mfAfterQuota.sealedSegments).toHaveLength(0);
      const reservedLeft = fs
        .readdirSync(tightLedger.locksDir)
        .filter(f => f.endsWith('.json'))
        .map(f => JSON.parse(fs.readFileSync(path.join(tightLedger.locksDir, f), 'utf8')))
        .filter(r => r.status === 'RESERVED');
      expect(reservedLeft).toHaveLength(0);
    });

    test('SCEN-04: CaseMemory duplicate batch ID, mid-batch cleanup, crash-after-casefile recovery, and listCaseIds symlink rejection', () => {
      const ws = makeTempDir('tk-s6-s04-');
      cleanupDirs.push(ws);
      const ledger = new TribunalLedger({ workspaceRoot: ws });
      const cm = new CaseMemory({ workspace: ws, ledger, strictLedger: true });

      // Duplicate caseId in storeCasesBatch
      expect(() =>
        cm.storeCasesBatch([
          { caseId: 'CASE-DUP-1', repositoryFingerprint: 'r1', finalVerdict: 'PASSED' },
          { caseId: 'CASE-DUP-1', repositoryFingerprint: 'r1', finalVerdict: 'PASSED' },
        ]),
      ).toThrow(/Duplicate caseId/);
      expect(fs.existsSync(path.join(cm.casesDir, 'CASE-DUP-1.json'))).toBe(false);

      // Baseline committed case that must NEVER be deleted if a later batch fails mid-flight
      cm.storeCase({ caseId: 'CASE-EXIST-1', repositoryFingerprint: 'r-stable', finalVerdict: 'PASSED' });
      const appendSpy = jest
        .spyOn(ledger, 'appendEventsBatch')
        .mockImplementationOnce(() => {
          const err = new Error('Simulated fatal ledger error mid-batch');
          err.code = 'ERR_EQUIVOCATION';
          throw err;
        });
      expect(() =>
        cm.storeCasesBatch([
          { caseId: 'CASE-ROLLBACK-A', repositoryFingerprint: 'r-a', finalVerdict: 'PASSED' },
          { caseId: 'CASE-ROLLBACK-B', repositoryFingerprint: 'r-b', finalVerdict: 'PASSED' },
        ]),
      ).toThrow(/Simulated fatal ledger error/);
      appendSpy.mockRestore();
      expect(fs.existsSync(path.join(cm.casesDir, 'CASE-EXIST-1.json'))).toBe(true);
      expect(fs.existsSync(path.join(cm.casesDir, 'CASE-ROLLBACK-A.json'))).toBe(false);
      expect(fs.existsSync(path.join(cm.casesDir, 'CASE-ROLLBACK-B.json'))).toBe(false);

      // Crash-after-casefile-before-ledger: create case file without ledger via ledgerless CaseMemory, then recover via ledgered storeCase & storeCasesBatch
      const noLedgerCm = new CaseMemory({ workspace: ws, disableLedger: true });
      noLedgerCm.storeCase({
        caseId: 'CASE-CRASH-1',
        repositoryFingerprint: 'r-c1',
        finalVerdict: 'FIXED',
      });
      noLedgerCm.storeCase({
        caseId: 'CASE-CRASH-2',
        repositoryFingerprint: 'r-c2',
        finalVerdict: 'FIXED',
      });

      const recSingle = cm.storeCase({
        caseId: 'CASE-CRASH-1',
        repositoryFingerprint: 'r-c1',
        finalVerdict: 'FIXED',
      });
      expect(recSingle.caseId).toBe('CASE-CRASH-1');
      // Mismatched overwrite on CASE-CRASH-2 must still fail immutability
      expect(() =>
        cm.storeCase({
          caseId: 'CASE-CRASH-2',
          repositoryFingerprint: 'TAMPERED-FP',
          finalVerdict: 'REJECTED',
        }),
      ).toThrow(/Immutability violation/);
      // Matching batch recovery heals missing CASE_RECORDED without deleting CASE-CRASH-2
      const recBatch = cm.storeCasesBatch([
        { caseId: 'CASE-CRASH-2', repositoryFingerprint: 'r-c2', finalVerdict: 'FIXED' },
        { caseId: 'CASE-FRESH-3', repositoryFingerprint: 'r-c3', finalVerdict: 'PASSED' },
      ]);
      expect(recBatch.map(c => c.caseId)).toEqual(['CASE-CRASH-2', 'CASE-FRESH-3']);
      const recordedIds = ledger
        .queryEvents({ domain: 'MEMORY', evidenceType: 'CASE_RECORDED' }, { strict: true })
        .map(e => e.payload.caseId);
      expect(recordedIds).toEqual(
        expect.arrayContaining(['CASE-EXIST-1', 'CASE-CRASH-1', 'CASE-CRASH-2', 'CASE-FRESH-3']),
      );

      // Re-storing an already-ledgered case still enforces Immutability violation
      expect(() =>
        cm.storeCase({
          caseId: 'CASE-CRASH-1',
          repositoryFingerprint: 'r-c1',
          finalVerdict: 'FIXED',
        }),
      ).toThrow(/Immutability violation/);

      // listCaseIds symlink check fails closed
      const symPath = path.join(cm.casesDir, 'CASE-SYM-999.json');
      fs.writeFileSync(symPath, '{}', 'utf8');
      const origLstat = fs.lstatSync;
      const symSpy = jest.spyOn(fs, 'lstatSync').mockImplementation((p, opts) => {
        if (path.resolve(String(p)) === path.resolve(symPath)) {
          return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false };
        }
        return origLstat.call(fs, p, opts);
      });
      expect(() => Array.from(cm.listCaseIds())).toThrow(/Symlink prohibited|ERR_SYMLINK/i);
      symSpy.mockRestore();
    });

    test('SCEN-06: compactLedger sweeps orphan future checkpoints and surfaces Phase 5 non-ENOENT unlink errors', () => {
      const ws = makeTempDir('tk-s6-s06-');
      cleanupDirs.push(ws);
      const ledger = new TribunalLedger({
        workspaceRoot: ws,
        writerId: 'w-s06',
        maxSegmentBytes: 900,
      });

      ledger.appendEvent(makeExecInput(ws, 's06-k1', { blob: 'A'.repeat(350) }));
      ledger.appendEvent(makeExecInput(ws, 's06-k2', { blob: 'B'.repeat(350) }));
      ledger.appendEvent(makeExecInput(ws, 's06-k3', { blob: 'C'.repeat(350) }));

      // Simulate pre-swap crash orphan checkpoint from aborted epoch 99
      const orphanCp = path.join(ledger.checkpointsDir, 'epoch-99.json');
      fs.writeFileSync(orphanCp, '{"orphan":true}', 'utf8');

      // Force Phase 5 unlink failure (EPERM across Windows retry loop) on sealed source segment
      const mfBefore = JSON.parse(fs.readFileSync(ledger.manifestPath, 'utf8'));
      const activeMeta = mfBefore.activeSegments['w-s06'];
      const origUnlink = fs.unlinkSync;
      const unlinkSpy = jest.spyOn(fs, 'unlinkSync').mockImplementation(p => {
        const strP = path.resolve(String(p));
        if (
          strP.startsWith(path.resolve(ledger.sealedDir)) &&
          strP.endsWith('.jsonl') &&
          !strP.includes('compaction-seal-')
        ) {
          const err = new Error('Simulated locked source file during Phase 5 unlink');
          err.code = 'EPERM';
          throw err;
        }
        return origUnlink.call(fs, p);
      });

      let compErr = null;
      try {
        ledger.compactLedger({ retainTelemetry: false });
      } catch (err) {
        compErr = err;
      }
      unlinkSpy.mockRestore();
      expect(compErr && compErr.code).toBe('ERR_COMPACTION_CLEANUP');
      expect(fs.existsSync(orphanCp)).toBe(false);
      expect(activeMeta.segmentId).toBeTruthy();

      // Manifest swapped cleanly despite Phase 5 unlink failure; subsequent compaction cleans remaining orphans cleanly
      const mfAfter = JSON.parse(fs.readFileSync(ledger.manifestPath, 'utf8'));
      expect(mfAfter.epoch).toBe(mfBefore.epoch + 1);
      const cleanPass = ledger.compactLedger({ forceCompaction: true });
      expect(cleanPass.compacted).toBe(true);
    });

    test('SCEN-07: _hasCommittedInLedger fails closed on corrupt ledger instead of rolling back committed writes', () => {
      const ws = makeTempDir('tk-s6-s07-');
      cleanupDirs.push(ws);
      const target = path.join(ws, 'target.txt');
      fs.writeFileSync(target, 'V0', 'utf8');

      const ledger = new TribunalLedger({ workspaceRoot: ws });
      const tx = new TransactionManager({ workspace: ws, ledger });
      tx.begin();
      tx.prepareWrite('target.txt', 'V1');
      tx.validate();
      const txId = tx.activeTxId;

      // Corrupt the ledger active segment right after WRITE_INTENT / simulate corruption before commit query
      const mf = JSON.parse(fs.readFileSync(ledger.manifestPath, 'utf8'));
      const segKey = Object.keys(mf.activeSegments)[0];
      const segPath = path.join(ledger.activeDir, mf.activeSegments[segKey].filename);
      fs.writeFileSync(segPath, '{"corrupt":true}\n', 'utf8');
      ledger._tailCache.clear();
      ledger._segmentReadCache.clear();
      ledger._replayCache = null;

      expect(() => tx._hasCommittedInLedger(txId)).toThrow(/ERR_SEGMENT_CORRUPT/);
      releaseOwnershipLock(tx.lockHandle);
      tx.lockHandle = null;
    });

    test('SCEN-08: real RESTORING mid-restore resume & omitted recordPostState PREPARE/intended conflict protection', () => {
      const ws = makeTempDir('tk-s6-s08-');
      cleanupDirs.push(ws);
      const f1 = path.join(ws, 'f1.txt');
      const f2 = path.join(ws, 'f2.txt');
      fs.writeFileSync(f1, 'F1_0', 'utf8');
      fs.writeFileSync(f2, 'F2_0', 'utf8');

      const imp = new TransactionManager({ workspace: ws, disableLedger: true });
      const { txId } = imp.beginTransaction('cand-s08');
      imp.checkpointFile(txId, f1);
      imp.checkpointFile(txId, f2);
      fs.writeFileSync(f1, 'F1_MOD', 'utf8');
      fs.writeFileSync(f2, 'F2_MOD', 'utf8');

      // Simulate crash while cp[1] (f2) was mid-RESTORING and file ALREADY restored on disk
      const jPath = imp._getWalJournalPath(txId);
      const jData = JSON.parse(fs.readFileSync(jPath, 'utf8'));
      fs.writeFileSync(f2, 'F2_0', 'utf8');
      jData.checkpoints[1].rollbackStatus = 'RESTORING';
      fs.writeFileSync(jPath, JSON.stringify(jData, null, 2), 'utf8');

      const rec = imp.recoverPendingTransactions();
      expect(rec.find(r => r.txId === txId)?.state).toBe(TX_STATES.ABORT);
      expect(fs.readFileSync(f1, 'utf8')).toBe('F1_0');
      expect(fs.readFileSync(f2, 'utf8')).toBe('F2_0');

      // Imperative PREPARE conflict even when recordPostState() was omitted
      const { txId: prepTx } = imp.beginTransaction('cand-s08-prep');
      imp.checkpointFile(prepTx, f1);
      imp.prepareTransaction(prepTx, { ok: true });
      fs.writeFileSync(f1, 'F1_EXTERNAL_USER_EDIT', 'utf8');
      expect(() => imp.rollbackTransaction(prepTx)).toThrow(/ERR_UNKNOWN_FS_STATE/);
      expect(fs.readFileSync(f1, 'utf8')).toBe('F1_EXTERNAL_USER_EDIT');
      expect(imp.getTransaction(prepTx).state).toBe(TX_STATES.CONFLICT_EXTERNAL_EDIT_PRESERVED);
    });

    test('SCEN-09: declarative conflict sets terminal CONFLICT_EXTERNAL_EDIT_PRESERVED, preserves fsynced backups, and never wedges recover()/begin()', () => {
      const ws = makeTempDir('tk-s6-s09-');
      cleanupDirs.push(ws);
      const target = path.join(ws, 'doc.txt');
      fs.writeFileSync(target, 'ORIGINAL', 'utf8');

      const tx1 = new TransactionManager({
        workspace: ws,
        disableLedger: true,
        onPhaseForTest: phase => {
          if (phase === 'AFTER_FS_APPLIED_BEFORE_LEDGER_COMMIT') {
            fs.writeFileSync(target, 'EXTERNAL_USER_EDIT', 'utf8');
            throw new Error('simulated power loss');
          }
        },
      });
      tx1.begin();
      const txId = tx1.activeTxId;
      tx1.prepareWrite('doc.txt', 'INTENDED_EDIT');
      tx1.validate();
      expect(() => tx1.commit()).toThrow(/ERR_UNKNOWN_FS_STATE/);
      expect(tx1.state).toBe(TX_STATES.CONFLICT_EXTERNAL_EDIT_PRESERVED);
      expect(fs.readFileSync(target, 'utf8')).toBe('EXTERNAL_USER_EDIT');

      // Preserved undo dir contains wal.json, mapping.json, and undo backup snapshot
      const preservedTxDir = path.join(tx1.preservedDir, txId);
      expect(fs.existsSync(path.join(preservedTxDir, 'wal.json'))).toBe(true);
      expect(fs.existsSync(path.join(preservedTxDir, 'mapping.json'))).toBe(true);
      const preservedWal = JSON.parse(fs.readFileSync(path.join(preservedTxDir, 'wal.json'), 'utf8'));
      expect(preservedWal.state).toBe(TX_STATES.CONFLICT_EXTERNAL_EDIT_PRESERVED);

      // Repeated recover() and new begin() do NOT wedge infinitely
      const tx2 = new TransactionManager({ workspace: ws, disableLedger: true });
      tx2.recover();
      expect(fs.existsSync(tx2.walPath)).toBe(false);
      expect(fs.existsSync(path.join(preservedTxDir, 'wal.json'))).toBe(true);

      tx2.begin();
      tx2.prepareWrite('doc2.txt', 'CLEAN_NEXT_TX');
      tx2.validate();
      tx2.commit();
      expect(fs.readFileSync(path.join(ws, 'doc2.txt'), 'utf8')).toBe('CLEAN_NEXT_TX');
    });

    test('SCEN-10 & SCEN-11: memory export strict corrupt fail-closed, quota-dropped tombstone non-syncing, and Windows transient retry backoff', () => {
      const ws = makeTempDir('tk-s6-s10-');
      cleanupDirs.push(ws);
      const agentDir = path.join(ws, '.agent');
      const ledger = new TribunalLedger({ workspaceRoot: ws });

      _memoryStore(agentDir, 'semantic', 'rule one keep');
      const e2 = _memoryStore(agentDir, 'semantic', 'rule two delete me');
      _memoryDelete(agentDir, e2.id);

      // Quota-dropped TELEMETRY export must NOT falsely mark tombstone synced: true
      const tightLedger = new TribunalLedger({
        workspaceRoot: ws,
        ledgerDir: path.join(ws, '.tribunal', 'tight-ledger'),
        maxLedgerBytes: 513,
      });
      const droppedExport = _exportMemoryProjectionToLedger(agentDir, tightLedger, {
        evidenceClass: 'TELEMETRY',
      });
      expect(droppedExport.tombstoneResults[0].accepted).toBe(false);
      expect(droppedExport.tombstoneResults[0].code).toBe('TELEMETRY_DROPPED_QUOTA');
      const tombAfterDrop = JSON.parse(
        fs.readFileSync(path.join(agentDir, 'history/memory/.memory.tombstones.json'), 'utf8'),
      );
      expect(tombAfterDrop.tombstones[0].synced).toBe(false);

      // Default GOVERNED tombstone marks synced: true once accepted
      const cleanExport = _exportMemoryProjectionToLedger(agentDir, ledger);
      expect(cleanExport.tombstoneResults[0].accepted).toBe(true);
      const tombAfterClean = JSON.parse(
        fs.readFileSync(path.join(agentDir, 'history/memory/.memory.tombstones.json'), 'utf8'),
      );
      expect(tombAfterClean.tombstones[0].synced).toBe(true);

      // Corrupt ledger segment fails strict replay inside exportMemoryProjectionToLedger
      const mf = JSON.parse(fs.readFileSync(ledger.manifestPath, 'utf8'));
      const segKey = Object.keys(mf.activeSegments)[0];
      fs.writeFileSync(
        path.join(ledger.activeDir, mf.activeSegments[segKey].filename),
        '{"broken":true}\n',
        'utf8',
      );
      expect(() => _exportMemoryProjectionToLedger(agentDir, ledger)).toThrow(/ERR_SEGMENT_CORRUPT/);

      // SCEN-11: transient Windows EPERM/EBUSY retry on loadIndex & loadTombstones
      const origPlatformDesc = Object.getOwnPropertyDescriptor(process, 'platform');
      if (process.platform !== 'win32') {
        Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
      }
      try {
        // The code reads the real paths, which differ if the temp folder has a second spelling.
        const memoryDir = fs.realpathSync.native(path.join(agentDir, 'history/memory'));
        const idxPath = path.join(memoryDir, '.memory.idx');
        const tombPath = path.join(memoryDir, '.memory.tombstones.json');
        const origRead = fs.readFileSync;
        let idxFails = 2;
        let tombFails = 2;
        const readSpy = jest.spyOn(fs, 'readFileSync').mockImplementation((p, opts) => {
          const rp = path.resolve(String(p));
          if (rp === idxPath && idxFails > 0) {
            idxFails -= 1;
            const e = new Error('transient EPERM on memory idx');
            e.code = 'EPERM';
            throw e;
          }
          if (rp === tombPath && tombFails > 0) {
            tombFails -= 1;
            const e = new Error('transient EBUSY on memory tombstones');
            e.code = 'EBUSY';
            throw e;
          }
          return origRead.call(fs, p, opts);
        });
        const recalled = _memoryRecall(agentDir, 'rule', 500);
        expect(recalled.results.length).toBe(1);
        expect(idxFails).toBe(0);
        const tombLedger = new TribunalLedger({
          workspaceRoot: ws,
          ledgerDir: path.join(ws, '.tribunal', 'clean-ledger-retry'),
        });
        _exportMemoryProjectionToLedger(agentDir, tombLedger);
        expect(tombFails).toBe(0);
        readSpy.mockRestore();
      } finally {
        if (origPlatformDesc) {
          Object.defineProperty(process, 'platform', origPlatformDesc);
        }
      }
    });
  });

  describe('RC-D3 OwnershipLock Subprocess Liveness, Inspector Failures & Multi-Runtime Coordination', () => {
    const cleanupDirs = [];
    afterEach(() => {
      jest.restoreAllMocks();
      while (cleanupDirs.length > 0) {
        const d = cleanupDirs.pop();
        try {
          fs.rmSync(d, { recursive: true, force: true });
        } catch (_) {}
      }
    });

    test('real child subprocess holding and heartbeating lock blocks parent takeover across TTL', async () => {
      const ws = makeTempDir('tk-s6-lock-sub-');
      cleanupDirs.push(ws);
      const lockPath = path.join(ws, 'coord.lock');
      const readyFlag = path.join(ws, 'ready.flag');
      const releaseFlag = path.join(ws, 'release.flag');
      const ownershipModPath = require.resolve('../../src/utils/ownership_lock');

      const childScript = `
        const fs = require('fs');
        const { acquireOwnershipLock, refreshOwnershipLock, releaseOwnershipLock } = require(${JSON.stringify(ownershipModPath)});
        const h = acquireOwnershipLock(${JSON.stringify(lockPath)}, { ttlMs: 180, waitTimeoutMs: 2000, runtime: 'node', operation: 'child-holder' });
        fs.writeFileSync(${JSON.stringify(readyFlag)}, '1', 'utf8');
        const iv = setInterval(() => { try { refreshOwnershipLock(h); } catch (_) {} }, 50);
        const check = setInterval(() => {
          if (fs.existsSync(${JSON.stringify(releaseFlag)})) {
            clearInterval(iv);
            clearInterval(check);
            releaseOwnershipLock(h);
            process.exit(0);
          }
        }, 30);
      `;
      const child = spawn(process.execPath, ['-e', childScript], { stdio: 'ignore' });
      try {
        const deadline = Date.now() + 5000;
        while (!fs.existsSync(readyFlag) && Date.now() < deadline) {
          await new Promise(r => setTimeout(r, 25));
        }
        expect(fs.existsSync(readyFlag)).toBe(true);

        // Wait past TTL while child continues heartbeating: parent must fail closed on contention
        await new Promise(r => setTimeout(r, 220));
        let contentionErr = null;
        try {
          acquireOwnershipLock(lockPath, {
            ttlMs: 180,
            waitTimeoutMs: 320,
            runtime: 'node',
            operation: 'parent-contender',
          });
        } catch (err) {
          contentionErr = err;
        }
        expect(contentionErr).not.toBeNull();
        expect(contentionErr.code).toBe('ERR_LOCK_TIMEOUT');
        expect(contentionErr.message).toMatch(/Active transaction lock found/);

        // Signal child to release and verify parent cleanly acquires next generation
        fs.writeFileSync(releaseFlag, '1', 'utf8');
        const parentHandle = acquireOwnershipLock(lockPath, {
          ttlMs: 2000,
          waitTimeoutMs: 5000,
          runtime: 'node',
          operation: 'parent-after-release',
        });
        expect(parentHandle.owner.pid).toBe(process.pid);
        releaseOwnershipLock(parentHandle);
      } finally {
        try { fs.writeFileSync(releaseFlag, '1', 'utf8'); } catch (_) {}
        if (child.exitCode === null) {
          await new Promise(resolve => {
            const t = setTimeout(() => {
              try { child.kill('SIGKILL'); } catch (_) {}
              resolve();
            }, 2000);
            child.once('exit', () => {
              clearTimeout(t);
              resolve();
            });
          });
        }
      }
    });

    test('fail-closed liveness verdicts: missing Python+PowerShell ALIVE_UNINSPECTABLE, EPERM, missing startTime, remote host & Windows ISO normalization', async () => {
      const ws = makeTempDir('tk-s6-liveness-');
      cleanupDirs.push(ws);
      const emptyBinDir = path.join(ws, 'empty-bin');
      fs.mkdirSync(emptyBinDir, { recursive: true });
      const lockPath = path.join(ws, 'live.lock');

      // Real subprocess missing Python + PowerShell on Windows PATH triggers ALIVE_UNINSPECTABLE
      const sleeper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], { stdio: 'ignore' });
      const ownershipModPath = require.resolve('../../src/utils/ownership_lock');
      try {
        const staleRecord = {
          version: 1,
          runtime: 'node',
          pid: sleeper.pid,
          host: os.hostname(),
          procStartTime: String(Date.now()),
          nonce: 'n-uninspectable-1',
          generation: 1,
          acquiredAtMs: Date.now() - 10000,
          heartbeatMs: Date.now() - 10000,
          ttlMs: 50,
          operation: 'test',
        };
        fs.writeFileSync(lockPath, JSON.stringify(staleRecord), 'utf8');

        const probeCode = `
          const { readLockRecord, evaluateLockLiveness } = require(${JSON.stringify(ownershipModPath)});
          const st = readLockRecord(${JSON.stringify(lockPath)});
          const verdict = evaluateLockLiveness(st, { ttlMs: 50 });
          process.stdout.write(JSON.stringify(verdict));
        `;
        const subProbe = spawnSync(process.execPath, ['-e', probeCode], {
          env: { ...process.env, PATH: emptyBinDir, Path: emptyBinDir },
          encoding: 'utf8',
          timeout: 8000,
        });
        if (process.platform === 'win32') {
          expect(subProbe.status).toBe(0);
          const verdict = JSON.parse(subProbe.stdout.trim());
          expect(verdict.state).toBe('ALIVE_UNINSPECTABLE');
          expect(verdict.stale).toBe(false);
        }

        // Explicit unit coverage across all platforms for inspector failure modes
        const stateValid = readLockRecord(lockPath);
        const inspectorNull = evaluateLockLiveness(stateValid, {
          ttlMs: 50,
          pidChecker: () => 'ALIVE',
          processInspector: () => null,
        });
        expect(inspectorNull.state).toBe('ALIVE_UNINSPECTABLE');
        expect(inspectorNull.stale).toBe(false);

        const epermVerdict = evaluateLockLiveness(stateValid, {
          ttlMs: 50,
          pidChecker: () => 'ACCESS_DENIED',
        });
        expect(epermVerdict.state).toBe('ALIVE_EPERM_FAIL_CLOSED');
        expect(epermVerdict.stale).toBe(false);

        const missingStartRec = {
          ...stateValid,
          record: { ...stateValid.record, procStartTime: '' },
        };
        const noStartVerdict = evaluateLockLiveness(missingStartRec, {
          ttlMs: 50,
          pidChecker: () => 'ALIVE',
        });
        expect(noStartVerdict.state).toBe('ALIVE_NO_START_IDENTITY');
        expect(noStartVerdict.stale).toBe(false);

        const remoteRec = {
          ...stateValid,
          record: { ...stateValid.record, host: 'other-host-xyz-999' },
        };
        const remoteVerdict = evaluateLockLiveness(remoteRec, { ttlMs: 50 });
        expect(remoteVerdict.state).toBe('REMOTE_HOST_UNPROVABLE');
        expect(remoteVerdict.stale).toBe(false);

        const recycledVerdict = evaluateLockLiveness(stateValid, {
          ttlMs: 50,
          pidChecker: () => 'ALIVE',
          processInspector: () => '1000000000000',
        });
        expect(recycledVerdict.state).toBe('PID_RECYCLED');
        expect(recycledVerdict.stale).toBe(true);

        // Windows ISO-8601 vs epoch ms identity normalization (within 3000ms tolerance vs outside)
        const baseMs = 1765175400500;
        const isoTs = '2025-12-08T06:30:00.5001234Z';
        expect(normalizeWindowsStartMs(isoTs)).toBe(baseMs);
        expect(normalizeWindowsStartMs('1765175400500')).toBe(baseMs);
        expect(isSameProcessIdentity(isoTs, String(baseMs + 1200), { platform: 'win32' })).toBe(true);
        expect(isSameProcessIdentity(isoTs, String(baseMs + 9000), { platform: 'win32' })).toBe(false);
        expect(inspectProcessStartTime(-1)).toBeNull();
      } finally {
        try { sleeper.kill('SIGKILL'); } catch (_) {}
      }
    });

    test('Node + Rust multi-process lock coordination (gated on TRIBUNAL_STAGE6_NATIVE_BIN / CARGO_TARGET_DIR)', async () => {
      const exeName = process.platform === 'win32' ? 'tribunal-core.exe' : 'tribunal-core';
      let nativeBin = null;
      if (process.env.TRIBUNAL_STAGE6_NATIVE_BIN && fs.existsSync(process.env.TRIBUNAL_STAGE6_NATIVE_BIN)) {
        nativeBin = process.env.TRIBUNAL_STAGE6_NATIVE_BIN;
      } else if (process.env.CARGO_TARGET_DIR) {
        const relCand = path.join(process.env.CARGO_TARGET_DIR, 'release', exeName);
        const dbgCand = path.join(process.env.CARGO_TARGET_DIR, 'debug', exeName);
        if (fs.existsSync(relCand)) nativeBin = relCand;
        else if (fs.existsSync(dbgCand)) nativeBin = dbgCand;
      }

      if (!nativeBin) {
        // Cleanly gated when candidate native binary is not configured
        expect(nativeBin).toBeNull();
        return;
      }

      const ws = makeTempDir('tk-s6-noderust-');
      cleanupDirs.push(ws);
      const telemetryDir = path.join(ws, '.tribunal', 'telemetry');
      fs.mkdirSync(telemetryDir, { recursive: true });
      const lockPath = path.join(telemetryDir, 'dispatch.jsonl.lock');
      const dispatchLog = path.join(telemetryDir, 'dispatch.jsonl');

      const handle = acquireOwnershipLock(lockPath, {
        ttlMs: 1200,
        waitTimeoutMs: 5000,
        runtime: 'node',
        operation: 'node-telemetry-hold',
        containmentRoot: ws,
      });

      const eventPayload = JSON.stringify({
        timestamp: new Date().toISOString(),
        agent_name: 'stage6-rust-coord',
        skills_loaded: ['ownership-lock'],
        task_classification: 'TEST',
        impact_tier: 1,
        outcome: 'PASSED',
      });

      const rustChild = spawn(
        nativeBin,
        ['telemetry-record', '--repo-path', ws, '--event', eventPayload],
        { cwd: ws, stdio: 'pipe' },
      );

      const exitPromise = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          try { rustChild.kill('SIGKILL'); } catch (_) {}
          reject(new Error('Timed out waiting for Rust telemetry-record after Node lock release'));
        }, 12000);
        rustChild.once('exit', code => {
          clearTimeout(timer);
          resolve(code);
        });
      });

      // Hold Node lock for ~450ms: Rust must wait politely without writing or breaking live lock
      await new Promise(r => setTimeout(r, 450));
      expect(fs.existsSync(dispatchLog)).toBe(false);
      releaseOwnershipLock(handle);

      const exitCode = await exitPromise;

      expect(exitCode).toBe(0);
      expect(fs.existsSync(dispatchLog)).toBe(true);
      const lines = fs.readFileSync(dispatchLog, 'utf8').split('\n').filter(Boolean);
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0]).agent_name).toBe('stage6-rust-coord');
    });
  });

  describe('RC-F04 Concurrent Quota Enforcement (Zero-Overshoot Multi-Writer)', () => {
    const ledgerModulePath = path.resolve(__dirname, '../../src/evidence/ledger');

    async function runBarrierChildren(childSpecs, barrierDir, timeoutMs = 45000) {
      fs.mkdirSync(barrierDir, { recursive: true });
      const goFlag = path.join(barrierDir, 'go.flag');
      const procs = childSpecs.map((spec, idx) => {
        const readyFlag = path.join(barrierDir, `ready-${idx}.flag`);
        const child = spawn(process.execPath, ['-e', spec.script], {
          cwd: spec.cwd,
          env: {
            ...process.env,
            TK_LEDGER_MOD: ledgerModulePath,
            TK_BARRIER_READY: readyFlag,
            TK_BARRIER_GO: goFlag,
            TK_CHILD_IDX: String(idx),
            ...(spec.env || {}),
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', d => { stdout += d.toString('utf8'); });
        child.stderr.on('data', d => { stderr += d.toString('utf8'); });
        const exitPromise = new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            try { child.kill('SIGKILL'); } catch (_) {}
            reject(new Error(`Child ${idx} timed out; stderr=${stderr}`));
          }, timeoutMs);
          child.once('exit', (code, signal) => {
            clearTimeout(timer);
            resolve({ code, signal, stdout, stderr, child });
          });
        });
        return { idx, readyFlag, child, exitPromise };
      });

      const waitReadyDeadline = Date.now() + 15000;
      while (Date.now() < waitReadyDeadline) {
        if (procs.every(p => fs.existsSync(p.readyFlag))) break;
        await new Promise(r => setTimeout(r, 15));
      }
      if (!procs.every(p => fs.existsSync(p.readyFlag))) {
        for (const p of procs) {
          try { p.child.kill('SIGKILL'); } catch (_) {}
        }
        throw new Error('Timed out waiting for barrier ready flags');
      }

      fs.writeFileSync(goFlag, 'GO', 'utf8');
      return Promise.all(procs.map(p => p.exitPromise));
    }

    function makeBarrierWorkerScript(bodyFnSource) {
      return `
        const fs = require('fs');
        const { TribunalLedger } = require(process.env.TK_LEDGER_MOD);
        function makeEv(wsRoot, key, padLen) {
          return {
            schemaVersion: '1.0.0',
            idempotencyKey: key,
            evidenceClass: process.env.TK_EVIDENCE_CLASS || 'GOVERNED',
            domain: process.env.TK_EVIDENCE_CLASS === 'TELEMETRY' ? 'TELEMETRY' : 'EXECUTION',
            evidenceType: process.env.TK_EVIDENCE_CLASS === 'TELEMETRY' ? 'METRIC' : 'CHECK_RUN',
            workspace: { workspaceId: wsRoot },
            context: { runId: 'rc-f04' },
            execution: {
              executionMode: 'DETERMINISTIC_LOCAL',
              executionEnvironment: 'TEST_HARNESS',
              executionMethod: 'DETERMINISTIC_TOOL',
              authoritative: process.env.TK_EVIDENCE_CLASS !== 'TELEMETRY',
            },
            producer: { producerId: 'rc-f04-worker', producerKind: 'RUNTIME' },
            verification: {
              verificationStatus: process.env.TK_EVIDENCE_CLASS === 'TELEMETRY' ? 'OBSERVED' : 'VERIFIED',
              verificationMethod: 'DETERMINISTIC_CHECK',
              checkOutcome: 'PASSED',
              oracleDigest: 'a'.repeat(64),
            },
            payload: { data: 'x'.repeat(padLen) },
          };
        }
        async function main() {
          const wsRoot = process.env.TK_WS_ROOT;
          const ledger = new TribunalLedger({
            workspaceRoot: wsRoot,
            ledgerDir: process.env.TK_LEDGER_DIR,
            writerId: process.env.TK_WRITER_ID,
            maxLedgerBytes: Number(process.env.TK_MAX_LEDGER_BYTES),
            maxSegmentBytes: Number(process.env.TK_MAX_SEGMENT_BYTES || 4 * 1024 * 1024),
          });
          fs.writeFileSync(process.env.TK_BARRIER_READY, '1', 'utf8');
          while (!fs.existsSync(process.env.TK_BARRIER_GO)) {
            await new Promise(r => setTimeout(r, 10));
          }
          ${bodyFnSource}
        }
        main().catch(err => {
          console.error(err);
          process.exit(1);
        });
      `;
    }

    function prefillLedgerToRatio(ledger, wsRoot, maxLedgerBytes, targetRatio, padBytes = 8192, writerPrefix = 'prefill') {
      let i = 0;
      const targetBytes = Math.floor(maxLedgerBytes * targetRatio);
      while (ledger.getLedgerByteUsage() + padBytes + 2048 < targetBytes) {
        const writerId = `${writerPrefix}-${i % 2}`;
        ledger.appendEvent(
          makeExecInput(wsRoot, `prefill-${writerPrefix}-${i}`, { pad: 'p'.repeat(padBytes) }),
          { writerId },
        );
        i += 1;
      }
      return i;
    }

    test('RC-F04-1: concurrent Class G child processes at barrier below 75% quota (1 MiB) never overshoot', async () => {
      const ws = makeTempDir('tk-rcf04-1-');
      cleanupDirs.push(ws);
      const maxLedgerBytes = 1024 * 1024; // 1 MiB (> 512 KiB)
      const ledgerDir = path.join(ws, '.tribunal', 'ledger');
      const ledger = new TribunalLedger({ workspaceRoot: ws, ledgerDir, maxLedgerBytes });

      // Pre-fill to ~72% quota with 2 writers so activeWriterCount > 1 and usage < 75%
      prefillLedgerToRatio(ledger, ws, maxLedgerBytes, 0.72, 12288);
      const usageBefore = ledger.getLedgerByteUsage();
      expect(usageBefore).toBeLessThan(Math.floor(maxLedgerBytes * 0.75));

      const script = makeBarrierWorkerScript(`
        let ok = 0;
        let quotaRejected = 0;
        for (let i = 0; i < 15; i++) {
          try {
            const res = ledger.appendEvent(makeEv(wsRoot, 'c-' + process.env.TK_CHILD_IDX + '-' + i, 10240));
            if (res.accepted) ok++;
          } catch (e) {
            if (e && e.code === 'ERR_LEDGER_QUOTA_EXCEEDED') quotaRejected++;
            else throw e;
          }
        }
        console.log(JSON.stringify({ ok, quotaRejected }));
      `);

      const results = await runBarrierChildren(
        [0, 1, 2, 3].map(idx => ({
          cwd: ws,
          script,
          env: {
            TK_WS_ROOT: ws,
            TK_LEDGER_DIR: ledgerDir,
            TK_WRITER_ID: `child-${idx}`,
            TK_MAX_LEDGER_BYTES: String(maxLedgerBytes),
          },
        })),
        path.join(ws, 'barrier'),
      );

      let totalOk = 0;
      let totalRejected = 0;
      for (const r of results) {
        expect(r.code).toBe(0);
        const parsed = JSON.parse(r.stdout.trim().split('\n').pop());
        totalOk += parsed.ok;
        totalRejected += parsed.quotaRejected;
      }

      expect(totalOk).toBeGreaterThan(0);
      expect(totalRejected).toBeGreaterThan(0);
      expect(ledger.getLedgerByteUsage()).toBeLessThanOrEqual(maxLedgerBytes);

      // Class T at full quota degrades cleanly without exceeding maxLedgerBytes
      const telRes = ledger.appendEvent(
        makeExecInput(ws, 'tel-after-full', { pad: 't'.repeat(32768) }, { evidenceClass: 'TELEMETRY' }),
      );
      expect(telRes.code).toBe('TELEMETRY_DROPPED_QUOTA');
      expect(ledger.getLedgerByteUsage()).toBeLessThanOrEqual(maxLedgerBytes);
    });

    test('RC-F04-2: concurrent maximum-sized (~220 KiB) Class G envelopes at barrier enforce zero-overshoot', async () => {
      const ws = makeTempDir('tk-rcf04-2-');
      cleanupDirs.push(ws);
      const maxLedgerBytes = 1024 * 1024;
      const ledgerDir = path.join(ws, '.tribunal', 'ledger');
      const ledger = new TribunalLedger({ workspaceRoot: ws, ledgerDir, maxLedgerBytes });

      prefillLedgerToRatio(ledger, ws, maxLedgerBytes, 0.72, 16384);
      expect(ledger.getLedgerByteUsage()).toBeLessThan(Math.floor(maxLedgerBytes * 0.75));

      const script = makeBarrierWorkerScript(`
        let ok = 0;
        let quotaRejected = 0;
        try {
          const res = ledger.appendEvent(makeEv(wsRoot, 'max-env-' + process.env.TK_CHILD_IDX, 220 * 1024));
          if (res.accepted) ok++;
        } catch (e) {
          if (e && e.code === 'ERR_LEDGER_QUOTA_EXCEEDED') quotaRejected++;
          else throw e;
        }
        console.log(JSON.stringify({ ok, quotaRejected }));
      `);

      const results = await runBarrierChildren(
        [0, 1, 2].map(idx => ({
          cwd: ws,
          script,
          env: {
            TK_WS_ROOT: ws,
            TK_LEDGER_DIR: ledgerDir,
            TK_WRITER_ID: `max-writer-${idx}`,
            TK_MAX_LEDGER_BYTES: String(maxLedgerBytes),
          },
        })),
        path.join(ws, 'barrier'),
      );

      let totalOk = 0;
      let totalRejected = 0;
      for (const r of results) {
        expect(r.code).toBe(0);
        const parsed = JSON.parse(r.stdout.trim().split('\n').pop());
        totalOk += parsed.ok;
        totalRejected += parsed.quotaRejected;
      }

      expect(totalOk).toBe(1);
      expect(totalRejected).toBe(2);
      expect(ledger.getLedgerByteUsage()).toBeLessThanOrEqual(maxLedgerBytes);
    });

    test('RC-F04-3: multiple active segments (writerTotal > 1) strictly enforce quota across 4 writers', async () => {
      const ws = makeTempDir('tk-rcf04-3-');
      cleanupDirs.push(ws);
      const maxLedgerBytes = 1024 * 1024;
      const ledgerDir = path.join(ws, '.tribunal', 'ledger');
      const ledger = new TribunalLedger({ workspaceRoot: ws, ledgerDir, maxLedgerBytes });

      for (let w = 0; w < 4; w++) {
        ledger.appendEvent(
          makeExecInput(ws, `seed-w-${w}`, { pad: 's'.repeat(16384) }),
          { writerId: `seg-writer-${w}` },
        );
      }
      prefillLedgerToRatio(ledger, ws, maxLedgerBytes, 0.70, 16384, 'seg-writer');
      const mfBefore = JSON.parse(fs.readFileSync(ledger.manifestPath, 'utf8'));
      expect(Object.keys(mfBefore.activeSegments).length).toBeGreaterThanOrEqual(4);

      const script = makeBarrierWorkerScript(`
        let ok = 0;
        let quotaRejected = 0;
        for (let i = 0; i < 12; i++) {
          try {
            const res = ledger.appendEvent(makeEv(wsRoot, 'mw-' + process.env.TK_CHILD_IDX + '-' + i, 12288));
            if (res.accepted) ok++;
          } catch (e) {
            if (e && e.code === 'ERR_LEDGER_QUOTA_EXCEEDED') quotaRejected++;
            else throw e;
          }
        }
        console.log(JSON.stringify({ ok, quotaRejected }));
      `);

      const results = await runBarrierChildren(
        [0, 1, 2, 3].map(idx => ({
          cwd: ws,
          script,
          env: {
            TK_WS_ROOT: ws,
            TK_LEDGER_DIR: ledgerDir,
            TK_WRITER_ID: `seg-writer-${idx}`,
            TK_MAX_LEDGER_BYTES: String(maxLedgerBytes),
          },
        })),
        path.join(ws, 'barrier'),
      );

      let totalOk = 0;
      let totalRejected = 0;
      for (const r of results) {
        expect(r.code).toBe(0);
        const parsed = JSON.parse(r.stdout.trim().split('\n').pop());
        totalOk += parsed.ok;
        totalRejected += parsed.quotaRejected;
      }

      expect(totalOk).toBeGreaterThan(0);
      expect(totalRejected).toBeGreaterThan(0);
      expect(ledger.getLedgerByteUsage()).toBeLessThanOrEqual(maxLedgerBytes);
    });

    test('RC-F04-4: concurrent segment rotation near quota never overshoots via .sealed.marker', async () => {
      const ws = makeTempDir('tk-rcf04-4-');
      cleanupDirs.push(ws);
      const maxLedgerBytes = 1024 * 1024;
      const maxSegmentBytes = 32 * 1024;
      const ledgerDir = path.join(ws, '.tribunal', 'ledger');
      const ledger = new TribunalLedger({ workspaceRoot: ws, ledgerDir, maxLedgerBytes, maxSegmentBytes });

      prefillLedgerToRatio(ledger, ws, maxLedgerBytes, 0.72, 10240, 'rot-w');

      const script = makeBarrierWorkerScript(`
        let ok = 0;
        let quotaRejected = 0;
        for (let i = 0; i < 16; i++) {
          try {
            const res = ledger.appendEvent(makeEv(wsRoot, 'rot-' + process.env.TK_CHILD_IDX + '-' + i, 10240));
            if (res.accepted) ok++;
          } catch (e) {
            if (e && e.code === 'ERR_LEDGER_QUOTA_EXCEEDED') quotaRejected++;
            else throw e;
          }
        }
        console.log(JSON.stringify({ ok, quotaRejected }));
      `);

      const results = await runBarrierChildren(
        [0, 1, 2].map(idx => ({
          cwd: ws,
          script,
          env: {
            TK_WS_ROOT: ws,
            TK_LEDGER_DIR: ledgerDir,
            TK_WRITER_ID: `rot-w-${idx}`,
            TK_MAX_LEDGER_BYTES: String(maxLedgerBytes),
            TK_MAX_SEGMENT_BYTES: String(maxSegmentBytes),
          },
        })),
        path.join(ws, 'barrier'),
      );

      let totalOk = 0;
      let totalRejected = 0;
      for (const r of results) {
        expect(r.code).toBe(0);
        const parsed = JSON.parse(r.stdout.trim().split('\n').pop());
        totalOk += parsed.ok;
        totalRejected += parsed.quotaRejected;
      }

      const mfAfter = JSON.parse(fs.readFileSync(ledger.manifestPath, 'utf8'));
      expect(mfAfter.sealedSegments.length).toBeGreaterThan(0);
      expect(totalOk).toBeGreaterThan(0);
      expect(totalRejected).toBeGreaterThan(0);
      expect(ledger.getLedgerByteUsage()).toBeLessThanOrEqual(maxLedgerBytes);
    });

    test('RC-F04-5: concurrent appendEventsBatch at barrier accounts for segment, rotation & idem delta', async () => {
      const ws = makeTempDir('tk-rcf04-5-');
      cleanupDirs.push(ws);
      const maxLedgerBytes = 1024 * 1024;
      const maxSegmentBytes = 64 * 1024;
      const ledgerDir = path.join(ws, '.tribunal', 'ledger');
      const ledger = new TribunalLedger({ workspaceRoot: ws, ledgerDir, maxLedgerBytes, maxSegmentBytes });

      prefillLedgerToRatio(ledger, ws, maxLedgerBytes, 0.72, 10240, 'batch-w');

      const script = makeBarrierWorkerScript(`
        let ok = 0;
        let quotaRejected = 0;
        const batch = [];
        for (let i = 0; i < 16; i++) {
          batch.push(makeEv(wsRoot, 'batch-' + process.env.TK_CHILD_IDX + '-' + i, 10240));
        }
        try {
          const out = ledger.appendEventsBatch(batch);
          ok += out.filter(r => r && r.accepted).length;
        } catch (e) {
          if (e && e.code === 'ERR_LEDGER_QUOTA_EXCEEDED') quotaRejected++;
          else throw e;
        }
        console.log(JSON.stringify({ ok, quotaRejected }));
      `);

      const results = await runBarrierChildren(
        [0, 1, 2].map(idx => ({
          cwd: ws,
          script,
          env: {
            TK_WS_ROOT: ws,
            TK_LEDGER_DIR: ledgerDir,
            TK_WRITER_ID: `batch-w-${idx}`,
            TK_MAX_LEDGER_BYTES: String(maxLedgerBytes),
            TK_MAX_SEGMENT_BYTES: String(maxSegmentBytes),
          },
        })),
        path.join(ws, 'barrier'),
      );

      let totalOk = 0;
      let totalRejected = 0;
      for (const r of results) {
        expect(r.code).toBe(0);
        const parsed = JSON.parse(r.stdout.trim().split('\n').pop());
        totalOk += parsed.ok;
        totalRejected += parsed.quotaRejected;
      }

      expect(totalOk).toBeGreaterThan(0);
      expect(totalRejected).toBeGreaterThanOrEqual(1);
      expect(ledger.getLedgerByteUsage()).toBeLessThanOrEqual(maxLedgerBytes);
    });

    test('RC-F04-6: concurrent compaction + Class G appends at barrier strictly respect quota', async () => {
      const ws = makeTempDir('tk-rcf04-6-');
      cleanupDirs.push(ws);
      const maxLedgerBytes = 1024 * 1024;
      const maxSegmentBytes = 32 * 1024;
      const ledgerDir = path.join(ws, '.tribunal', 'ledger');
      const ledger = new TribunalLedger({ workspaceRoot: ws, ledgerDir, maxLedgerBytes, maxSegmentBytes });

      // Mix of Class G and Class T sealed segments up to ~73%
      for (let i = 0; i < 20; i++) {
        const isTel = i % 2 === 0;
        ledger.appendEvent(
          makeExecInput(
            ws,
            `comp-seed-${i}`,
            { pad: 'c'.repeat(12288) },
            isTel ? { evidenceClass: 'TELEMETRY' } : {},
          ),
          { writerId: isTel ? 'tel-seed' : 'gov-seed' },
        );
      }
      prefillLedgerToRatio(ledger, ws, maxLedgerBytes, 0.73, 10240, 'comp-w');

      const compactorScript = makeBarrierWorkerScript(`
        let compacted = false;
        let quotaConflict = false;
        try {
          const out = ledger.compactLedger({ preserveGoverned: true });
          compacted = Boolean(out && out.compacted);
        } catch (e) {
          if (e && e.code === 'ERR_COMPACTION_QUOTA_CONFLICT') quotaConflict = true;
          else throw e;
        }
        console.log(JSON.stringify({ compacted, quotaConflict }));
      `);

      const writerScript = makeBarrierWorkerScript(`
        let ok = 0;
        let quotaRejected = 0;
        for (let i = 0; i < 15; i++) {
          try {
            const res = ledger.appendEvent(makeEv(wsRoot, 'cw-' + process.env.TK_CHILD_IDX + '-' + i, 12288));
            if (res.accepted) ok++;
          } catch (e) {
            if (e && e.code === 'ERR_LEDGER_QUOTA_EXCEEDED') quotaRejected++;
            else throw e;
          }
        }
        console.log(JSON.stringify({ ok, quotaRejected }));
      `);

      const results = await runBarrierChildren(
        [
          {
            cwd: ws,
            script: compactorScript,
            env: {
              TK_WS_ROOT: ws,
              TK_LEDGER_DIR: ledgerDir,
              TK_WRITER_ID: 'compactor',
              TK_MAX_LEDGER_BYTES: String(maxLedgerBytes),
              TK_MAX_SEGMENT_BYTES: String(maxSegmentBytes),
            },
          },
          {
            cwd: ws,
            script: writerScript,
            env: {
              TK_WS_ROOT: ws,
              TK_LEDGER_DIR: ledgerDir,
              TK_WRITER_ID: 'cw-1',
              TK_MAX_LEDGER_BYTES: String(maxLedgerBytes),
              TK_MAX_SEGMENT_BYTES: String(maxSegmentBytes),
            },
          },
          {
            cwd: ws,
            script: writerScript,
            env: {
              TK_WS_ROOT: ws,
              TK_LEDGER_DIR: ledgerDir,
              TK_WRITER_ID: 'cw-2',
              TK_MAX_LEDGER_BYTES: String(maxLedgerBytes),
              TK_MAX_SEGMENT_BYTES: String(maxSegmentBytes),
            },
          },
        ],
        path.join(ws, 'barrier'),
      );

      for (const r of results) {
        expect(r.code).toBe(0);
      }
      expect(ledger.getLedgerByteUsage()).toBeLessThanOrEqual(maxLedgerBytes);
    });

    test('RC-F04-7: artificially stale/low _cachedUsageBytes cannot bypass strict quota enforcement', () => {
      const ws = makeTempDir('tk-rcf04-7-');
      cleanupDirs.push(ws);
      const maxLedgerBytes = 1024 * 1024;
      const ledgerDir = path.join(ws, '.tribunal', 'ledger');
      const writerA = new TribunalLedger({ workspaceRoot: ws, ledgerDir, writerId: 'stale-a', maxLedgerBytes });
      const writerB = new TribunalLedger({ workspaceRoot: ws, ledgerDir, writerId: 'stale-b', maxLedgerBytes });

      // Prime writerA cache at low usage, then fill via writerB to ~96%
      writerA.appendEvent(makeExecInput(ws, 'stale-init', { pad: 'a'.repeat(4096) }));
      prefillLedgerToRatio(writerB, ws, maxLedgerBytes, 0.96, 20480, 'stale-b');

      // Artificially force _cachedUsageBytes to a stale low value
      writerA._cachedUsageBytes = 0;

      expect(() =>
        writerA.appendEvent(makeExecInput(ws, 'stale-overshoot-g', { pad: 'g'.repeat(65536) })),
      ).toThrow(/ERR_LEDGER_QUOTA_EXCEEDED|Ledger storage quota exceeded/);

      writerA._cachedUsageBytes = 1024;
      const telRes = writerA.appendEvent(
        makeExecInput(ws, 'stale-overshoot-t', { pad: 't'.repeat(65536) }, { evidenceClass: 'TELEMETRY' }),
      );
      expect(telRes.code).toBe('TELEMETRY_DROPPED_QUOTA');
      expect(writerA.getLedgerByteUsage()).toBeLessThanOrEqual(maxLedgerBytes);
    });

    test('RC-F04-8: process termination mid-burst followed by retry recovers cleanly without quota overshoot', async () => {
      const ws = makeTempDir('tk-rcf04-8-');
      cleanupDirs.push(ws);
      const maxLedgerBytes = 1024 * 1024;
      const ledgerDir = path.join(ws, '.tribunal', 'ledger');
      const ledger = new TribunalLedger({
        workspaceRoot: ws,
        ledgerDir,
        maxLedgerBytes,
        lockTtlMs: 800,
      });

      prefillLedgerToRatio(ledger, ws, maxLedgerBytes, 0.72, 12288, 'term-seed');

      // Child 0 appends a few events then abruptly exits/self-terminates mid-loop
      const crashScript = makeBarrierWorkerScript(`
        for (let i = 0; i < 10; i++) {
          ledger.appendEvent(makeEv(wsRoot, 'crash-key-' + i, 12288));
          if (i === 2) {
            process.kill(process.pid, 'SIGKILL');
          }
        }
      `);

      const barrierDir = path.join(ws, 'barrier');
      fs.mkdirSync(barrierDir, { recursive: true });
      const readyFlag = path.join(barrierDir, 'ready-crash.flag');
      const goFlag = path.join(barrierDir, 'go.flag');
      const crashChild = spawn(process.execPath, ['-e', crashScript], {
        cwd: ws,
        env: {
          ...process.env,
          TK_LEDGER_MOD: ledgerModulePath,
          TK_BARRIER_READY: readyFlag,
          TK_BARRIER_GO: goFlag,
          TK_CHILD_IDX: '0',
          TK_WS_ROOT: ws,
          TK_LEDGER_DIR: ledgerDir,
          TK_WRITER_ID: 'crash-writer',
          TK_MAX_LEDGER_BYTES: String(maxLedgerBytes),
        },
        stdio: 'ignore',
      });

      const crashExit = new Promise(resolve => crashChild.once('exit', (code, signal) => resolve({ code, signal })));
      while (!fs.existsSync(readyFlag)) {
        await new Promise(r => setTimeout(r, 15));
      }
      fs.writeFileSync(goFlag, 'GO', 'utf8');
      await crashExit;

      // Retry with same writerId & overlapping idempotency keys + new keys up to quota
      let retriedOk = 0;
      let dedupCount = 0;
      let quotaRejected = 0;
      const retryLedger = new TribunalLedger({
        workspaceRoot: ws,
        ledgerDir,
        writerId: 'crash-writer',
        maxLedgerBytes,
        lockTtlMs: 800,
      });
      for (let i = 0; i < 20; i++) {
        try {
          const res = retryLedger.appendEvent(
            makeExecInput(
              ws,
              `crash-key-${i}`,
              { data: 'x'.repeat(12288) },
              {
                context: { runId: 'rc-f04' },
                producer: { producerId: 'rc-f04-worker', producerKind: 'RUNTIME' },
              },
            ),
          );
          if (res.accepted) retriedOk++;
          if (res.deduplicated) dedupCount++;
        } catch (e) {
          if (e && e.code === 'ERR_LEDGER_QUOTA_EXCEEDED') quotaRejected++;
          else throw e;
        }
      }

      expect(dedupCount).toBeGreaterThanOrEqual(3);
      expect(retriedOk).toBeGreaterThan(dedupCount);
      expect(quotaRejected).toBeGreaterThan(0);
      expect(retryLedger.getLedgerByteUsage()).toBeLessThanOrEqual(maxLedgerBytes);
    });

    test('RC-F04-9: default 256 MiB quota, 50%/75%/85% boundary transitions, and interrupted reservations enforce zero overshoot', () => {
      const wsDefault = makeTempDir('tk-rcf04-256m-');
      const wsBoundary = makeTempDir('tk-rcf04-bounds-');
      cleanupDirs.push(wsDefault, wsBoundary);

      // Default 256 MiB ledger: single-writer appends stay consistent without O(N) locksDir walk
      const defaultLedger = new TribunalLedger({ workspaceRoot: wsDefault });
      expect(defaultLedger.maxLedgerBytes).toBe(256 * 1024 * 1024);
      for (let i = 0; i < 5; i++) {
        const res = defaultLedger.appendEvent(
          makeExecInput(
            wsDefault,
            `def-256-${i}`,
            { idx: i },
            {
              context: { runId: 'rc-f04' },
              producer: { producerId: 'rc-f04-worker', producerKind: 'RUNTIME' },
            },
          ),
        );
        expect(res.accepted).toBe(true);
      }
      expect(defaultLedger.getLedgerByteUsage()).toBeLessThanOrEqual(defaultLedger.maxLedgerBytes);

      // Interrupted reservation + boundary crossing (50%, 75%, 85%, 100%) under 256 KiB quota
      const boundLimit = 256 * 1024;
      const boundLedger = new TribunalLedger({
        workspaceRoot: wsBoundary,
        maxLedgerBytes: boundLimit,
      });
      const rsv = boundLedger.reserveIdempotency({
        idempotencyKey: 'interrupted-rsv-1',
        logicalDigest: 'a'.repeat(64),
        domain: 'WRITE_TX',
        evidenceType: 'RESERVATION',
        producerId: 'rc-f04-worker',
      });
      expect(rsv.status).toBe('RESERVED');

      let accepted = 0;
      let rejected = 0;
      for (let i = 0; i < 20; i++) {
        try {
          const out = boundLedger.appendEvent(
            makeExecInput(
              wsBoundary,
              `bound-key-${i}`,
              { pad: 'b'.repeat(24576) },
              {
                context: { runId: 'rc-f04' },
                producer: { producerId: 'rc-f04-worker', producerKind: 'RUNTIME' },
              },
            ),
          );
          if (out.accepted) accepted++;
        } catch (err) {
          if (err && err.code === 'ERR_LEDGER_QUOTA_EXCEEDED') rejected++;
          else throw err;
        }
      }
      expect(accepted).toBeGreaterThan(0);
      expect(rejected).toBeGreaterThan(0);
      expect(boundLedger.getLedgerByteUsage()).toBeLessThanOrEqual(boundLimit);
    });

    test('RC-F04-10: external locksDir filesystem modification is detected immediately without exceeding quota', () => {
      const ws = makeTempDir('tk-rcf04-extfs-');
      cleanupDirs.push(ws);
      const maxLedgerBytes = 128 * 1024;
      const ledger = new TribunalLedger({
        workspaceRoot: ws,
        maxLedgerBytes,
      });

      const first = ledger.appendEvent(
        makeExecInput(
          ws,
          'extfs-seed-1',
          { pad: 'z'.repeat(8192) },
          {
            context: { runId: 'rc-f04' },
            producer: { producerId: 'rc-f04-worker', producerKind: 'RUNTIME' },
          },
        ),
      );
      expect(first.accepted).toBe(true);

      // External actor drops an unexpected large file into locksDir
      const extPath = path.join(ledger.locksDir, 'idem-external-actor.json');
      fs.writeFileSync(extPath, JSON.stringify({ external: 'e'.repeat(115000) }), 'utf8');

      // Next Class G append must detect the external locksDir entry count change and fail closed
      expect(() =>
        ledger.appendEvent(
          makeExecInput(
            ws,
            'extfs-over-quota',
            { pad: 'q'.repeat(8192) },
            {
              context: { runId: 'rc-f04' },
              producer: { producerId: 'rc-f04-worker', producerKind: 'RUNTIME' },
            },
          ),
        ),
      ).toThrow(/quota exceeded/i);
      expect(ledger.getLedgerByteUsage()).toBeLessThanOrEqual(maxLedgerBytes);
    });

    test('RC-F04-11: same-count different-size RESERVED/COMMITTED/ABORTED updates and simultaneous delete+create are detected', () => {
      const ws = makeTempDir('tk-rcf04-samecnt-');
      cleanupDirs.push(ws);
      const maxLedgerBytes = 256 * 1024;
      const writerA = new TribunalLedger({
        workspaceRoot: ws,
        writerId: 'writer-a',
        maxLedgerBytes,
      });
      const writerB = new TribunalLedger({
        workspaceRoot: ws,
        writerId: 'writer-b',
        maxLedgerBytes,
      });

      // Seed via writerA so _cachedLocksJsonCount & _cachedLocksNameHash are populated
      const seedRes = writerA.appendEvent(
        makeExecInput(
          ws,
          'samecnt-seed-1',
          { pad: 'a'.repeat(4096) },
          {
            context: { runId: 'rc-f04' },
            producer: { producerId: 'rc-f04-worker', producerKind: 'RUNTIME' },
          },
        ),
      );
      expect(seedRes.accepted).toBe(true);

      // Simultaneous delete + create by writerB/external actor preserving exact nonLockCount
      const seedFiles = fs.readdirSync(writerA.locksDir).filter(f => !f.endsWith('.lock'));
      expect(seedFiles.length).toBeGreaterThanOrEqual(1);
      fs.unlinkSync(path.join(writerA.locksDir, seedFiles[0]));
      fs.writeFileSync(
        path.join(writerA.locksDir, 'idem-replaced-same-count.json'),
        JSON.stringify({ huge: 'h'.repeat(180000) }),
        'utf8',
      );

      // writerA must detect nameHash mismatch despite identical nonLockCount and reject over-quota append
      expect(() =>
        writerA.appendEvent(
          makeExecInput(
            ws,
            'samecnt-after-swap',
            { pad: 'b'.repeat(90000) },
            {
              context: { runId: 'rc-f04' },
              producer: { producerId: 'rc-f04-worker', producerKind: 'RUNTIME' },
            },
          ),
        ),
      ).toThrow(/quota exceeded/i);
      expect(writerA.getLedgerByteUsage()).toBeLessThanOrEqual(maxLedgerBytes);

      // Clean replacement and test cross-process RESERVED -> COMMITTED / ABORTED transitions
      fs.unlinkSync(path.join(writerA.locksDir, 'idem-replaced-same-count.json'));
      writerA._cachedLocksDirBytes = null;
      const logicalHex = 'c'.repeat(64);
      const rsv = writerB.reserveIdempotency({
        idempotencyKey: 'cross-rsv-1',
        logicalDigest: logicalHex,
        domain: 'WRITE_TX',
        evidenceType: 'RESERVATION',
        producerId: 'writer-b',
      });
      expect(rsv.status).toBe('RESERVED');

      // Same-count update: writerB grows idem record via completeIdempotency ABORTED with large error payload
      const aborted = writerB.completeIdempotency('cross-rsv-1', logicalHex, {
        status: 'ABORTED',
        error: 'e'.repeat(210000),
      });
      expect(aborted.status).toBe('ABORTED');

      // writerA sees exact usage via headroom/stat refresh and refuses overshoot
      expect(() =>
        writerA.appendEvent(
          makeExecInput(
            ws,
            'samecnt-after-abort-growth',
            { pad: 'd'.repeat(65536) },
            {
              context: { runId: 'rc-f04' },
              producer: { producerId: 'rc-f04-worker', producerKind: 'RUNTIME' },
            },
          ),
        ),
      ).toThrow(/quota exceeded/i);
      expect(writerA.getLedgerByteUsage()).toBeLessThanOrEqual(maxLedgerBytes);
    });

    test('RC-F04-12: stale cached usage near quota boundaries and interrupted accounting recovery never overshoot', () => {
      const ws = makeTempDir('tk-rcf04-stale-');
      cleanupDirs.push(ws);
      const maxLedgerBytes = 256 * 1024;
      const ledger = new TribunalLedger({
        workspaceRoot: ws,
        writerId: 'stale-recovery-writer',
        maxLedgerBytes,
      });

      // Fill past 50% and near 75% boundary
      for (let i = 0; i < 6; i++) {
        ledger.appendEvent(
          makeExecInput(
            ws,
            `stale-fill-${i}`,
            { pad: 's'.repeat(28672) },
            {
              context: { runId: 'rc-f04' },
              producer: { producerId: 'rc-f04-worker', producerKind: 'RUNTIME' },
            },
          ),
        );
      }

      // Corrupt in-memory cached accounting (stale/low estimates + interrupted null count)
      ledger._cachedUsageBytes = 128;
      ledger._cachedLocksDirBytes = 64;

      let rejected = 0;
      for (let i = 0; i < 4; i++) {
        try {
          ledger.appendEvent(
            makeExecInput(
              ws,
              `stale-push-${i}`,
              { pad: 'p'.repeat(32768) },
              {
                context: { runId: 'rc-f04' },
                producer: { producerId: 'rc-f04-worker', producerKind: 'RUNTIME' },
              },
            ),
          );
        } catch (err) {
          if (err && err.code === 'ERR_LEDGER_QUOTA_EXCEEDED') rejected++;
          else throw err;
        }
      }
      expect(rejected).toBeGreaterThan(0);
      expect(ledger.getLedgerByteUsage()).toBeLessThanOrEqual(maxLedgerBytes);
    });
  });
});
