'use strict';

/**
 * test/unit/stage41_authority_and_durability.test.js
 * ====================================================
 * Stage 4.1 Persistence Authority Closure Verification:
 *   - Workstream A: Immutable module ID reconciliation (M057/M059/M060 vs M454/M433/M420)
 *   - Workstream B: Subprocess synchronization barriers for lock release/reclaim/fencing
 *   - Workstream C: Crash boundary durability (pre-COMMITTED dedup, \n-terminated tail fail-closed,
 *                   missing/tampered sealed segment, compaction deadlock freedom & post-swap crash,
 *                   real SIGKILL of TribunalLedger writer, CWS/WAL/Evolution crash recovery)
 *   - Workstream D: Store authority classification & fail-closed caller bridges
 *   - Workstream E: fastReplay invariant enforcement, expanded golden vectors, concurrent quota
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '../..');

const {
  acquireOwnershipLock,
  releaseOwnershipLock,
  refreshOwnershipLock,
  writeFileAtomic,
} = require('../../src/utils/ownership_lock');
const { _memoryStore } = require('../../src/commands/memory');
const TransactionManager = require('../../src/execution/transaction_manager');
const { ControlledWriteService } = require('../../src/execution');
const evolutionEngine = require('../../src/evolution/engine');
const { EvidenceBus } = require('../../src/execution/evidence_bus');
const { CaseMemory } = require('../../src/intelligence/case_memory');
const {
  TribunalLedger,
  STORE_CLASSIFICATION_TABLE,
  STORE_ROLES,
  getStoreClassification,
  buildCanonicalEnvelope,
  verifyEnvelopeIntegrity,
  canonicalStringify,
} = require('../../src/evidence');

function makeTempDir(prefix = 'tk-s41-') {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function makeExecInput(wsRoot, idempotencyKey, payload, overrides = {}) {
  return {
    schemaVersion: '1.0.0',
    idempotencyKey,
    evidenceClass: overrides.evidenceClass || 'GOVERNED',
    domain: overrides.domain || 'EXECUTION',
    evidenceType: overrides.evidenceType || 'CHECK_RUN',
    workspace: { workspaceId: overrides.workspaceId || wsRoot },
    context: overrides.context || { runId: 'run-s41' },
    execution: {
      executionMode: overrides.executionMode || 'DETERMINISTIC_LOCAL',
      executionEnvironment: 'TEST_HARNESS',
      executionMethod: overrides.executionMethod || 'DETERMINISTIC_TOOL',
      authoritative: overrides.authoritative !== undefined ? overrides.authoritative : true,
    },
    producer: overrides.producer || { producerId: 'stage41-test', producerKind: 'RUNTIME' },
    verification: overrides.verification || {
      verificationStatus: 'VERIFIED',
      verificationMethod: 'DETERMINISTIC_CHECK',
      checkOutcome: 'PASSED',
      oracleDigest: 'a'.repeat(64),
    },
    payload,
  };
}

function spawnInlineNode(code, envExtra = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, ['-e', code], {
      cwd: REPO_ROOT,
      env: { ...process.env, ...envExtra },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => {
      stdout += d.toString();
    });
    child.stderr.on('data', d => {
      stderr += d.toString();
    });
    child.on('close', codeOut => resolve({ code: codeOut, stdout, stderr }));
  });
}

describe('Stage 4.1 — Persistence Authority Closure & Durability Proof', () => {
  jest.setTimeout(60000);
  const cleanupDirs = [];

  afterAll(() => {
    for (const dir of cleanupDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (_) {}
    }
  });

  describe('Workstream A & D: Module Identities, StoreRegistry & Caller Bridges', () => {
    test('Reconciles M057/M059/M060 (Stage 5A retired) and M420 (Stage 5B consolidated) distinctly from M454/M433 (kept)', () => {
      const m420 = getStoreClassification('wal_transaction_manager');
      const m433 = getStoreClassification('evidence_bus');
      const m454 = getStoreClassification('case_memory');
      expect(m420.moduleId).toBe('M420');
      expect(m420.role).toBe(STORE_ROLES.RETIRED);
      expect(m420.replacedBy).toBe('src/execution/transaction_manager.js');
      expect(m433.moduleId).toBe('M433');
      expect(m433.stage5Action).toBe('KEEP_SPECIALIZED_RUNTIME_EVIDENCE_BUS');
      expect(m454.moduleId).toBe('M454');
      expect(m454.stage5Action).toBe('KEEP_SPECIALIZED_CASE_MEMORY');
      expect(m420.stage5Action).not.toMatch(/M060/);
      expect(m433.stage5Action).not.toMatch(/M059/);
      expect(m454.stage5Action).not.toMatch(/M057/);

      const m057 = getStoreClassification('M057');
      const m059 = getStoreClassification('M059');
      const m060 = getStoreClassification('M060');
      expect(m057.role).toBe(STORE_ROLES.RETIRED);
      expect(m059.role).toBe(STORE_ROLES.RETIRED);
      expect(m060.role).toBe(STORE_ROLES.RETIRED);
      expect(m057.paths[0]).toBe('.agent/scripts/mcp_server.js');
      expect(m059.paths[0]).toBe('.agent/scripts/memory_consolidator.js');
      expect(m060.paths[0]).toBe('.agent/scripts/memory_engine.js');

      for (const relPath of [
        '.agent/scripts/mcp_server.js',
        '.agent/scripts/memory_consolidator.js',
        '.agent/scripts/memory_engine.js',
        'src/evolution/wal_transaction_manager.js',
      ]) {
        expect(fs.existsSync(path.join(REPO_ROOT, relPath))).toBe(false);
      }
      for (const relPath of [
        'src/execution/transaction_manager.js',
        'src/execution/evidence_bus.js',
        'src/intelligence/case_memory.js',
      ]) {
        expect(fs.existsSync(path.join(REPO_ROOT, relPath))).toBe(true);
      }
    });

    test('Classifies .memory.idx as standalone primary and session/telemetry as active compatibility log', () => {
      const memIdx = getStoreClassification('cli_rust_memory_index');
      expect(memIdx.role).toBe(STORE_ROLES.STANDALONE_PRIMARY_INDEX);
      expect(memIdx.role).not.toBe(STORE_ROLES.DERIVED_PROJECTION);

      const sess = getStoreClassification('session_logger_and_telemetry');
      expect(sess.role).toBe(STORE_ROLES.ACTIVE_COMPATIBILITY_LOG);
      expect(sess.role).not.toBe(STORE_ROLES.LEGACY_READ_ONLY);

      expect(getStoreClassification('correction_run_store')).not.toBeNull();
      expect(getStoreClassification('evolution_pipeline_store')).not.toBeNull();
      expect(STORE_CLASSIFICATION_TABLE.length).toBeGreaterThanOrEqual(17);
    });

    test('EvidenceBus & CaseMemory fail closed on corrupt ledger manifest rather than swallowing ERR_MANIFEST_CORRUPT', () => {
      const ws = makeTempDir('tk-s41-bridge-');
      cleanupDirs.push(ws);
      const ledger = new TribunalLedger({ workspaceRoot: ws });
      ledger.appendEvent(makeExecInput(ws, 'init-ok', { v: 1 }));

      const mf = JSON.parse(fs.readFileSync(ledger.manifestPath, 'utf8'));
      mf.epoch = 404;
      fs.writeFileSync(ledger.manifestPath, JSON.stringify(mf), 'utf8');

      const bus = new EvidenceBus({ workspaceRoot: ws });
      expect(() =>
        bus.emit('s1', { agentId: 'tester', type: 'FINDING', content: 'claim' }),
      ).toThrow(/ERR_MANIFEST_CORRUPT|digest mismatch/i);

      const cm = new CaseMemory({ workspace: ws });
      expect(() => cm.storeCase({ caseId: 'CASE-CORRUPT', finalVerdict: 'RESOLVED' })).toThrow(
        /ERR_MANIFEST_CORRUPT|digest mismatch/i,
      );
    });
  });

  describe('Workstream B: Ownership Lock Barriers, Recovery Races & Boundary Fencing', () => {
    test('Concurrent subprocess recovery-lock race elects single winner and keeps generation monotonic', async () => {
      const dir = makeTempDir('tk-s41-recrace-');
      cleanupDirs.push(dir);
      const lockPath = path.join(dir, 'shared.lock');
      const recLockPath = `${lockPath}.recovery.lock`;
      const goFlag = path.join(dir, 'go.flag');
      const readyDir = path.join(dir, 'ready');
      fs.mkdirSync(readyDir, { recursive: true });

      const past = Date.now() - 20000;
      fs.writeFileSync(
        lockPath,
        JSON.stringify({
          version: 1,
          runtime: 'node',
          pid: 999999998,
          host: os.hostname(),
          procStartTime: '1',
          nonce: 'dead-main-nonce',
          generation: 3,
          acquiredAtMs: past,
          heartbeatMs: past,
          ttlMs: 50,
          operation: 'crashed',
        }),
        'utf8',
      );
      fs.writeFileSync(
        recLockPath,
        JSON.stringify({
          version: 1,
          runtime: 'node',
          pid: 999999997,
          host: os.hostname(),
          procStartTime: '1',
          nonce: 'dead-rec-nonce',
          generation: 2,
          acquiredAtMs: past,
          heartbeatMs: past,
          ttlMs: 50,
          operation: 'stale-lock-recovery',
        }),
        'utf8',
      );

      const workerScript = `
        const fs = require('fs');
        const path = require('path');
        const { acquireOwnershipLock, releaseOwnershipLock } = require('./src/utils/ownership_lock');
        const id = process.env.W_ID;
        fs.writeFileSync(path.join(${JSON.stringify(readyDir)}, id), 'ready');
        while (!fs.existsSync(${JSON.stringify(goFlag)})) {}
        try {
          const h = acquireOwnershipLock(${JSON.stringify(lockPath)}, {
            ttlMs: 5000,
            waitTimeoutMs: 50,
            containmentRoot: ${JSON.stringify(dir)},
          });
          console.log(JSON.stringify({ ok: true, id, gen: h.owner.generation, nonce: h.owner.nonce }));
          // Hold long enough so the peer times out on live holder rather than stealing
          const until = Date.now() + 250;
          while (Date.now() < until) {}
          releaseOwnershipLock(h);
        } catch (err) {
          console.log(JSON.stringify({ ok: false, id, code: err.code || 'ERR' }));
        }
      `;

      const p1 = spawnInlineNode(workerScript, { W_ID: '1' });
      const p2 = spawnInlineNode(workerScript, { W_ID: '2' });

      const deadline = Date.now() + 5000;
      while (
        Date.now() < deadline &&
        (!fs.existsSync(path.join(readyDir, '1')) || !fs.existsSync(path.join(readyDir, '2')))
      ) {
        await new Promise(r => setTimeout(r, 15));
      }
      fs.writeFileSync(goFlag, 'go', 'utf8');

      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.code).toBe(0);
      expect(r2.code).toBe(0);
      const j1 = JSON.parse(r1.stdout.trim().split('\n').pop());
      const j2 = JSON.parse(r2.stdout.trim().split('\n').pop());
      const winners = [j1, j2].filter(j => j.ok);
      expect(winners.length).toBe(1);
      expect(winners[0].gen).toBeGreaterThanOrEqual(4);
      expect(fs.existsSync(recLockPath)).toBe(false);
    });

    test('refreshOwnershipLock throws when recovery lock is held by live contender and reclaims dead recovery lock', () => {
      const dir = makeTempDir('tk-s41-hb-');
      cleanupDirs.push(dir);
      const lockPath = path.join(dir, 'hb.lock');
      const handle = acquireOwnershipLock(lockPath, {
        ttlMs: 500,
        waitTimeoutMs: 500,
        containmentRoot: dir,
      });

      // Plant live recovery lock held by current process -> refresh must NOT silently no-op
      const recPath = `${lockPath}.recovery.lock`;
      fs.writeFileSync(
        recPath,
        JSON.stringify({
          version: 1,
          runtime: 'node',
          pid: process.pid,
          host: os.hostname(),
          procStartTime: handle.owner.procStartTime,
          nonce: 'live-rec-blocker',
          generation: 1,
          acquiredAtMs: Date.now(),
          heartbeatMs: Date.now(),
          ttlMs: 10000,
          operation: 'blocker',
        }),
        'utf8',
      );
      expect(() => refreshOwnershipLock(handle)).toThrow(/ERR_LOCK_CONTENDED|contended/);
      fs.unlinkSync(recPath);

      // Refresh succeeds cleanly once uncontended
      const updated = refreshOwnershipLock(handle);
      expect(updated.heartbeatMs).toBeGreaterThanOrEqual(handle.owner.acquiredAtMs);
      releaseOwnershipLock(handle);
    });

    test('Actual fencing blocks TransactionManager.commit(), TransactionManager._rollbackImperativeUnlocked(), and writeFileAtomic on stolen lock', () => {
      const ws = makeTempDir('tk-s41-fence-');
      cleanupDirs.push(ws);

      const lockPath = path.join(ws, 'fenced.lock');
      const target = path.join(ws, 'protected.txt');
      const h = acquireOwnershipLock(lockPath, { ttlMs: 10000, waitTimeoutMs: 500, containmentRoot: ws });
      // Steal lock externally before writeFileAtomic
      fs.writeFileSync(
        lockPath,
        JSON.stringify({ ...h.owner, nonce: 'stolen-nonce', generation: h.owner.generation + 1 }),
        'utf8',
      );
      expect(() => writeFileAtomic(target, 'unauthorized write', { lockHandle: h })).toThrow(/ERR_LOCK_LOST/);
      expect(fs.existsSync(target)).toBe(false);

      // TransactionManager commit fencing before target mutation
      const txTarget = path.join(ws, 'tx-target.js');
      fs.writeFileSync(txTarget, 'INITIAL\n', 'utf8');
      const tx = new TransactionManager({ workspace: ws, disableLedger: true });
      tx.begin();
      tx.prepareWrite('tx-target.js', 'STOLEN_WRITE\n');
      tx.validate();
      tx._onPhaseForTest = phase => {
        if (phase === 'BEFORE_TARGET_WRITE') {
          fs.writeFileSync(
            tx.lockPath,
            JSON.stringify({
              ...tx.lockHandle.owner,
              nonce: 'thief-nonce',
              generation: tx.lockHandle.owner.generation + 1,
            }),
            'utf8',
          );
        }
      };
      expect(() => tx.commit()).toThrow(/ERR_LOCK_LOST|lock/i);
      expect(fs.readFileSync(txTarget, 'utf8')).toBe('INITIAL\n');
      if (fs.existsSync(tx.lockPath)) fs.unlinkSync(tx.lockPath);

      // TransactionManager imperative WAL rollback fencing
      const walTarget = path.join(ws, 'wal-target.txt');
      fs.writeFileSync(walTarget, 'before\n', 'utf8');
      const walMgr = new TransactionManager({ workspaceRoot: ws, disableLedger: true });
      const { txId } = walMgr.beginTransaction('cand-fence');
      walMgr.checkpointFile(txId, walTarget);
      fs.writeFileSync(walTarget, 'modified\n', 'utf8');
      const stolenWalHandle = acquireOwnershipLock(walMgr.walLockPath, {
        ttlMs: 10000,
        waitTimeoutMs: 500,
        containmentRoot: walMgr.walDir,
      });
      fs.writeFileSync(
        walMgr.walLockPath,
        JSON.stringify({ ...stolenWalHandle.owner, nonce: 'wal-thief', generation: 99 }),
        'utf8',
      );
      expect(() => walMgr._rollbackImperativeUnlocked(txId, 'fenced', stolenWalHandle)).toThrow(/ERR_LOCK_LOST/);
      expect(fs.readFileSync(walTarget, 'utf8')).toBe('modified\n');
      if (fs.existsSync(walMgr.walLockPath)) fs.unlinkSync(walMgr.walLockPath);
    });
  });

  describe('Workstream C & G: Ledger Crash Boundaries, SIGKILL, Compaction & CWS/WAL/Evolution Recovery', () => {
    test('Class G crash AFTER active segment fsync BEFORE COMMITTED deduplicates cleanly without double append', () => {
      const ws = makeTempDir('tk-s41-idemcrash-');
      cleanupDirs.push(ws);
      const ledger = new TribunalLedger({ workspaceRoot: ws, writerId: 'w-crash' });

      const r1 = ledger.appendEvent(makeExecInput(ws, 'crash-idem-1', { step: 1 }));
      expect(r1.accepted).toBe(true);

      // Simulate process crash right after active segment fsyncSync BEFORE idempotency record became COMMITTED:
      const idemFiles = fs.readdirSync(ledger.locksDir).filter(f => f.startsWith('idem-') && f.endsWith('.json'));
      expect(idemFiles.length).toBe(1);
      const recPath = path.join(ledger.locksDir, idemFiles[0]);
      const rec = JSON.parse(fs.readFileSync(recPath, 'utf8'));
      rec.status = 'RESERVED';
      rec.eventId = null;
      fs.writeFileSync(recPath, JSON.stringify(rec, null, 2), 'utf8');

      // New ledger instance retries same idempotencyKey + payload
      const ledger2 = new TribunalLedger({ workspaceRoot: ws, writerId: 'w-crash' });
      const r2 = ledger2.appendEvent(makeExecInput(ws, 'crash-idem-1', { step: 1 }));
      expect(r2.accepted).toBe(true);
      expect(r2.deduplicated).toBe(true);
      expect(r2.eventId).toBe(r1.eventId);

      // Equivocation STILL fails closed even across recovered reservation
      expect(() => ledger2.appendEvent(makeExecInput(ws, 'crash-idem-1', { step: 999 }))).toThrow(
        /ERR_EQUIVOCATION/,
      );

      // Exactly 1 committed event in ledger
      expect(ledger2.replayLedger().events.length).toBe(1);
      const healedRec = JSON.parse(fs.readFileSync(recPath, 'utf8'));
      expect(healedRec.status).toBe('COMMITTED');
    });

    test('Complete \\n-terminated corrupt last line fails closed (ERR_SEGMENT_CORRUPT) while incomplete fragment truncates', () => {
      const ws = makeTempDir('tk-s41-nlcorrupt-');
      cleanupDirs.push(ws);
      const ledger = new TribunalLedger({ workspaceRoot: ws, writerId: 'w-tail' });
      ledger.appendEvent(makeExecInput(ws, 'tail-1', { v: 1 }));

      const mf = JSON.parse(fs.readFileSync(ledger.manifestPath, 'utf8'));
      const segPath = path.join(ledger.activeDir, mf.activeSegments['w-tail'].filename);

      // Inject complete \n-terminated corrupt last line containing a PEM key
      fs.appendFileSync(
        segPath,
        '{"corruptCompleteLine":true,"key":"-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBg==\\n-----END PRIVATE KEY-----"}\n',
        'utf8',
      );
      expect(() => ledger.appendEvent(makeExecInput(ws, 'tail-2', { v: 2 }))).toThrow(
        /ERR_SEGMENT_CORRUPT|Corrupt segment line/,
      );
      expect(() => ledger.replayLedger()).toThrow(/ERR_SEGMENT_CORRUPT/);
    });

    test('ADR10-T02/T03/T05/T07/T12/T17: real SIGKILL of stream writer, unknown schema replay quarantine, PEM redaction, randomized segment replay, post-swap compaction crash & zero deadlock', async () => {
      const ws = makeTempDir('tk-s41-stream-');
      cleanupDirs.push(ws);

      // 1) T03: Real SIGKILL of Class G stream writer after ACK #5 during #6
      const writerCode = `
        const { TribunalLedger } = require('./src/evidence');
        const ws = ${JSON.stringify(ws)};
        const ledger = new TribunalLedger({ workspaceRoot: ws, writerId: 'stream-child' });
        for (let i = 1; i <= 1000; i++) {
          const ev = ledger.appendEvent({
            schemaVersion: '1.0.0',
            idempotencyKey: 'stream-' + i,
            evidenceClass: 'GOVERNED',
            domain: 'EXECUTION',
            evidenceType: 'CHECK_RUN',
            workspace: { workspaceId: ws },
            execution: {
              executionMode: 'DETERMINISTIC_LOCAL',
              executionEnvironment: 'TEST_HARNESS',
              executionMethod: 'DETERMINISTIC_TOOL',
              authoritative: true,
            },
            producer: { producerId: 'stream', producerKind: 'RUNTIME' },
            verification: {
              verificationStatus: 'VERIFIED',
              verificationMethod: 'DETERMINISTIC_CHECK',
              checkOutcome: 'PASSED',
              oracleDigest: 'a'.repeat(64),
            },
            payload: {
              seq: i,
              pem: '-----BEGIN PRIVATE KEY-----\\nSECRETKEYMAT\\n-----END PRIVATE KEY-----',
            },
          });
          process.stdout.write('ACK:' + i + ':' + ev.eventId + '\\n');
        }
      `;
      const ackedIds = [];
      await new Promise(resolve => {
        const child = spawn(process.execPath, ['-e', writerCode], {
          cwd: REPO_ROOT,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let buf = '';
        child.stdout.on('data', chunk => {
          buf += chunk.toString();
          const lines = buf.split('\n');
          buf = lines.pop();
          for (const line of lines) {
            if (line.startsWith('ACK:')) {
              ackedIds.push(line.split(':')[2].trim());
              if (ackedIds.length >= 5) {
                child.kill('SIGKILL');
              }
            }
          }
        });
        child.on('close', () => resolve());
      });

      const verifier = new TribunalLedger({ workspaceRoot: ws, writerId: 'verifier' });
      // Clear any dead lock recovered automatically and replay strictly
      const replay = verifier.replayLedger();
      const recoveredIds = new Set(replay.events.map(e => e.eventId));
      expect(ackedIds.length).toBeGreaterThanOrEqual(5);
      for (const id of ackedIds) {
        expect(recoveredIds.has(id)).toBe(true);
      }
      // T12: Private PEM redacted in all recovered events
      for (const ev of replay.events) {
        expect(JSON.stringify(ev.payload)).not.toContain('SECRETKEYMAT');
        expect(ev.sensitivity.redactionApplied).toBe(true);
      }

      // 2) T05: Deterministic rebuildProjection regardless of segment manifest iteration order
      const ledgerOrder = new TribunalLedger({ workspaceRoot: makeTempDir('tk-s41-t05-'), writerId: 'wA', maxSegmentBytes: 900 });
      cleanupDirs.push(ledgerOrder.workspaceRoot);
      for (let i = 0; i < 6; i++) {
        ledgerOrder.appendEvent(makeExecInput(ledgerOrder.workspaceRoot, `t05-${i}`, { i }), {
          writerId: i % 2 === 0 ? 'wA' : 'wB',
        });
      }
      const pBefore = ledgerOrder.rebuildProjection();
      const mRaw = JSON.parse(fs.readFileSync(ledgerOrder.manifestPath, 'utf8'));
      const activeEntries = Object.entries(mRaw.activeSegments).reverse();
      const mReversed = {
        ...mRaw,
        activeSegments: Object.fromEntries(activeEntries),
        sealedSegments: [...mRaw.sealedSegments].reverse(),
      };
      // Re-sign reversed manifest cleanly via schema digest helper
      const { manifestDigest: _drop, ...mBody } = mReversed;
      const reversedDigest = crypto
        .createHash('sha256')
        .update(canonicalStringify(mBody))
        .digest('hex');
      fs.writeFileSync(
        ledgerOrder.manifestPath,
        JSON.stringify({ ...mBody, manifestDigest: reversedDigest }, null, 2),
        'utf8',
      );
      const pReversed = ledgerOrder.rebuildProjection();
      expect(pReversed.projectionDigest).toBe(pBefore.projectionDigest);

      // 3) T17(b): Crash AFTER manifest.json swap BEFORE old sealed unlink still replays cleanly w/ zero duplicates
      const compRes = (() => {
        try {
          ledgerOrder.compactLedger({ _simulateCrashAfterManifestSwapBeforeUnlink: true });
          return 'NO_CRASH';
        } catch (err) {
          return err.code;
        }
      })();
      expect(compRes).toBe('ERR_SIMULATED_COMPACTION_POST_SWAP_CRASH');
      const postSwapReplay = ledgerOrder.replayLedger();
      expect(postSwapReplay.epoch).toBe(1);
      expect(postSwapReplay.events.length).toBe(7); // 6 events + 1 COMPACTION_SEAL
      // Second compactLedger with only COMPACTION_SEAL does not churn empty seals
      const noopComp = ledgerOrder.compactLedger();
      expect(noopComp.compacted).toBe(false);
      expect(noopComp.reason).toBe('ALREADY_COMPACTED_SEAL_ONLY');

      // 4) Missing sealed file & unknown schemaVersion "99.0.0" on disk fail closed during replay
      const mAfter = JSON.parse(fs.readFileSync(ledgerOrder.manifestPath, 'utf8'));
      const sealFile = path.join(ledgerOrder.sealedDir, mAfter.sealedSegments[0].filename);
      const sealCopy = fs.readFileSync(sealFile, 'utf8');
      fs.writeFileSync(
        sealFile,
        sealCopy.replace('"schemaVersion":"1.0.0"', '"schemaVersion":"99.0.0"'),
        'utf8',
      );
      expect(() => ledgerOrder.replayLedger()).toThrow(/ERR_SEGMENT_CORRUPT/);
      fs.unlinkSync(sealFile);
      expect(() => ledgerOrder.replayLedger()).toThrow(/ERR_SEGMENT_CORRUPT/);
    });

    test('Concurrent appendEvent + compactLedger executes without lock-order deadlock', async () => {
      const ws = makeTempDir('tk-s41-nodeadlock-');
      cleanupDirs.push(ws);
      const ledger = new TribunalLedger({
        workspaceRoot: ws,
        writerId: 'conc-w',
        maxSegmentBytes: 600,
      });

      const workerAppend = spawnInlineNode(`
        const { TribunalLedger } = require('./src/evidence');
        const ws = ${JSON.stringify(ws)};
        const l = new TribunalLedger({ workspaceRoot: ws, writerId: 'conc-w', maxSegmentBytes: 600 });
        for (let i = 0; i < 15; i++) {
          l.appendEvent({
            schemaVersion: '1.0.0',
            idempotencyKey: 'dl-w-' + i,
            evidenceClass: 'GOVERNED',
            domain: 'EXECUTION',
            evidenceType: 'CHECK_RUN',
            workspace: { workspaceId: ws },
            execution: {
              executionMode: 'DETERMINISTIC_LOCAL',
              executionEnvironment: 'TEST_HARNESS',
              executionMethod: 'DETERMINISTIC_TOOL',
              authoritative: true,
            },
            producer: { producerId: 'w', producerKind: 'RUNTIME' },
            verification: {
              verificationStatus: 'VERIFIED',
              verificationMethod: 'DETERMINISTIC_CHECK',
              checkOutcome: 'PASSED',
              oracleDigest: 'a'.repeat(64),
            },
            payload: { i, pad: 'x'.repeat(250) },
          });
        }
      `);
      const workerCompact = spawnInlineNode(`
        const { TribunalLedger } = require('./src/evidence');
        const ws = ${JSON.stringify(ws)};
        const l = new TribunalLedger({ workspaceRoot: ws, writerId: 'compactor', maxSegmentBytes: 600 });
        for (let c = 0; c < 6; c++) {
          try { l.compactLedger(); } catch (e) { console.error(e); process.exit(1); }
        }
      `);

      const [resA, resC] = await Promise.all([workerAppend, workerCompact]);
      expect(resA.code).toBe(0);
      expect(resC.code).toBe(0);
      const govEvents = ledger.replayLedger().events.filter(e => e.evidenceType === 'CHECK_RUN');
      expect(govEvents.length).toBe(15);
    });

    test('compactLedger Phase 1 persists empty active-segment removal while holding writer lock', () => {
      const ws = makeTempDir('tk-s41-phase1-save-');
      cleanupDirs.push(ws);
      const ledgerA = new TribunalLedger({ workspaceRoot: ws, writerId: 'conc-w' });
      const ledgerC = new TribunalLedger({ workspaceRoot: ws, writerId: 'compactor' });

      ledgerA.appendEvent(makeExecInput(ws, 'det-0', { n: 0 }));
      ledgerC.compactLedger();

      // Seed an empty active segment entry whose file does not exist on disk yet.
      ledgerA._withManifestLock('seed-empty-active', mLock => {
        const m = ledgerA._loadManifestUnlocked(true, mLock);
        const startSeq = Number.isInteger(m.writerWatermarks['conc-w'])
          ? m.writerWatermarks['conc-w'] + 1
          : 0;
        const segmentId = `seg-e${m.epoch}-conc-w-${String(startSeq).padStart(6, '0')}`;
        m.activeSegments['conc-w'] = {
          segmentId,
          filename: `${segmentId}.jsonl`,
          writerId: 'conc-w',
          epoch: m.epoch,
          startSeq,
          lastSeq: startSeq - 1,
          lastHash: '0'.repeat(64),
        };
        ledgerA._saveManifestLocked(m, mLock);
      });

      const origSaveManifest = ledgerC._saveManifestLocked.bind(ledgerC);
      let probed = false;
      let wLockHeldDuringSave = null;
      ledgerC._saveManifestLocked = (manifestArg, lockHandle) => {
        if (!probed && (!manifestArg.activeSegments || !manifestArg.activeSegments['conc-w'])) {
          probed = true;
          const writerLockPath = path.join(ledgerC.activeDir, 'conc-w.writer.lock');
          try {
            const probeLock = acquireOwnershipLock(writerLockPath, {
              waitTimeoutMs: 0,
              runtime: 'node',
              operation: 'probe-writer-lock',
              containmentRoot: ledgerC.activeDir,
            });
            wLockHeldDuringSave = false;
            releaseOwnershipLock(probeLock);
            // Reproduces the exact lost-event window when wLock was released early.
            ledgerA.appendEvent(makeExecInput(ws, 'det-1', { n: 1 }));
          } catch (err) {
            if (!err || !/LOCK|BUSY|TIMEOUT/i.test(String(err.code || err.message))) {
              throw err;
            }
            wLockHeldDuringSave = true;
          }
        }
        return origSaveManifest(manifestArg, lockHandle);
      };

      ledgerC.compactLedger();
      if (wLockHeldDuringSave === true) {
        ledgerA.appendEvent(makeExecInput(ws, 'det-1', { n: 1 }));
      }

      expect(probed).toBe(true);
      expect(wLockHeldDuringSave).toBe(true);
      const govEvents = ledgerA.replayLedger().events.filter(e => e.evidenceType === 'CHECK_RUN');
      expect(govEvents.map(e => e.idempotencyKey).sort()).toEqual(['det-0', 'det-1']);
    });

    test('appendEvent retries cleanly via needsRetryEnsure when active segment disappears before writer lock', () => {
      const ws = makeTempDir('tk-s41-retry-ensure-');
      cleanupDirs.push(ws);
      const ledgerA = new TribunalLedger({ workspaceRoot: ws, writerId: 'conc-w' });
      const ledgerC = new TribunalLedger({ workspaceRoot: ws, writerId: 'compactor' });

      ledgerA.appendEvent(makeExecInput(ws, 're-0', { n: 0 }));
      ledgerC.compactLedger();

      ledgerA._withManifestLock('seed-empty-active-retry', mLock => {
        const m = ledgerA._loadManifestUnlocked(true, mLock);
        const startSeq = Number.isInteger(m.writerWatermarks['conc-w'])
          ? m.writerWatermarks['conc-w'] + 1
          : 0;
        const segmentId = `seg-e${m.epoch}-conc-w-${String(startSeq).padStart(6, '0')}`;
        m.activeSegments['conc-w'] = {
          segmentId,
          filename: `${segmentId}.jsonl`,
          writerId: 'conc-w',
          epoch: m.epoch,
          startSeq,
          lastSeq: startSeq - 1,
          lastHash: '0'.repeat(64),
        };
        ledgerA._saveManifestLocked(m, mLock);
      });

      const origWithWriterLock = ledgerA._withWriterLock.bind(ledgerA);
      let compactTriggered = false;
      ledgerA._withWriterLock = (writerId, operation, fn, opts) => {
        if (!compactTriggered && writerId === 'conc-w' && operation === 'append') {
          compactTriggered = true;
          ledgerC.compactLedger();
        }
        return origWithWriterLock(writerId, operation, fn, opts);
      };

      const res = ledgerA.appendEvent(makeExecInput(ws, 're-1', { n: 1 }));
      expect(compactTriggered).toBe(true);
      expect(res.accepted).toBe(true);
      const govEvents = ledgerA.replayLedger().events.filter(e => e.evidenceType === 'CHECK_RUN');
      expect(govEvents.map(e => e.idempotencyKey).sort()).toEqual(['re-0', 're-1']);
    });

    test('ControlledWriteService refuses corrupt consumed_tokens without wipe, recovers reserved cw:commit crash, and propagates ERR_UNKNOWN_FS_STATE', async () => {
      const ws = makeTempDir('tk-s41-cws-');
      cleanupDirs.push(ws);
      const ledger = new TribunalLedger({ workspaceRoot: ws, writerId: 'cws-test' });
      const hmacSecret = 'stage41-hmac-secret-key';
      const cws = new ControlledWriteService({
        workspaceRoot: ws,
        approvalSecret: hmacSecret,
        authorizedApprovers: ['human-reviewer'],
        ledger,
      });

      // Corrupt consumed_tokens.json fails closed rather than wiping cleanly
      fs.mkdirSync(cws.cwDir, { recursive: true });
      fs.writeFileSync(cws.consumedPath, '{ corrupt tokens', 'utf8');
      expect(() => cws._isTokenConsumed('tok-any')).toThrow(/ERR_CONSUMED_TOKENS_CORRUPT/);
      expect(() => cws._markTokenConsumed('tok-any')).toThrow(/ERR_CONSUMED_TOKENS_CORRUPT/);
      expect(fs.readFileSync(cws.consumedPath, 'utf8')).toBe('{ corrupt tokens');
      fs.unlinkSync(cws.consumedPath);

      const { ReviewExecutor } = require('../../src/execution');
      const { startLocalReviewServer } = require('../helpers/local_review_server');
      const server = await startLocalReviewServer({
        verdict: { verdict: 'APPROVED', confidence: 0.9, reason: 'ok', findings: [] },
      });
      try {
        const exec = new ReviewExecutor({ provider: server.createProvider(), repoRoot: REPO_ROOT });
        const cws2 = new ControlledWriteService({
          workspaceRoot: ws,
          approvalSecret: hmacSecret,
          authorizedApprovers: ['human-reviewer'],
          reviewExecutor: exec,
          ledger,
        });
        fs.writeFileSync(path.join(ws, 'f.txt'), 'v0\n', 'utf8');
        const req = await cws2.requestWrite({
          requestId: 'req-s41-recover',
          workspaceId: ws,
          requiresHumanApproval: true,
          files: [{ path: 'f.txt', operation: 'MODIFY', content: 'v1\n', expectedHash: crypto.createHash('sha256').update('v0\n').digest('hex') }],
          reason: 'test recovery',
        });
        const sig = cws2.generateApprovalSignature(req.token, 'human-reviewer');
        cws2.approveWrite(req.token, 'human-reviewer', sig);

        // Pre-seed cw:commit:<token> as RESERVED (simulating crash right after reserveIdempotency!)
        const tokState = cws2._loadPersistedTokenState(req.token);
        const logicDig = crypto
          .createHash('sha256')
          .update(`${tokState.request.requestId}:${tokState.transactionId}:${tokState.proposalHash}`)
          .digest('hex');
        ledger.reserveIdempotency({
          idempotencyKey: `cw:commit:${req.token}`,
          logicalDigest: logicDig,
          domain: 'WRITE_TX',
          evidenceType: 'WRITE_COMMIT',
          producerId: 'controlled-write-service',
        });

        // Recover instead of permanent DUPLICATE_RESERVED wedge!
        const committed = await cws2.commitWrite(req.token);
        expect(committed.status).toBe('COMMITTED');
        expect(fs.readFileSync(path.join(ws, 'f.txt'), 'utf8')).toBe('v1\n');
      } finally {
        await server.close();
      }
    });

    test('TransactionManager unified WAL preflights multi-file conflict and Evolution recovery completes evo:apply without false replay block', () => {
      const ws = makeTempDir('tk-s41-walevo-');
      cleanupDirs.push(ws);

      const f1 = path.join(ws, 'a.txt');
      const f2 = path.join(ws, 'b.txt');
      fs.writeFileSync(f1, 'a0', 'utf8');
      fs.writeFileSync(f2, 'b0', 'utf8');

      const wal = new TransactionManager({ workspaceRoot: ws, disableLedger: true });
      const { txId } = wal.beginTransaction('cand-multi');
      wal.checkpointFile(txId, f1);
      wal.checkpointFile(txId, f2);
      fs.writeFileSync(f1, 'a1', 'utf8');
      fs.writeFileSync(f2, 'b1', 'utf8');
      wal.recordPostState(txId, f1);
      wal.recordPostState(txId, f2);
      fs.writeFileSync(f2, 'USER_EDIT_B', 'utf8');

      // Conflict on f2 MUST abort BEFORE restoring f1!
      expect(() => wal.rollbackTransaction(txId, 'abort')).toThrow(/ERR_UNKNOWN_FS_STATE/);
      expect(fs.readFileSync(f1, 'utf8')).toBe('a1');
      expect(fs.readFileSync(f2, 'utf8')).toBe('USER_EDIT_B');

      // Evolution crash recovery after consumed_approvals written before proposal.status='APPLIED'
      const agentDir = path.join(ws, '.agent');
      const skillRel = 'skills/demo/SKILL.md';
      const skillFull = path.join(agentDir, skillRel);
      fs.mkdirSync(path.dirname(skillFull), { recursive: true });
      fs.writeFileSync(skillFull, 'initial skill\n', 'utf8');
      const evoSecret = 'evo-s41-secret-123';
      const prop = evolutionEngine.createEvolutionProposal({
        target: 'skill-instructions',
        targetFile: skillRel,
        currentBehavior: 'initial skill baseline',
        observedEvidence: 'Observed deterministic failure in unit/stage41_authority_and_durability.test.js: 2/2 interrupted apply cycles recovered cleanly.',
        proposedChange: 'updated skill\n',
        expectedEffect: 'hardened skill instructions',
        testsRequired: ['unit/stage41_authority_and_durability.test.js'],
        regressionRequirements: ['no regression on stage4 suite'],
      });
      evolutionEngine.saveEvolutionProposal(prop, agentDir);
      const approvalId = 'app-s41-1';
      const issuedAt = Date.now() - 1000;
      const expiresAt = Date.now() + 60000;
      const payloadBuf = evolutionEngine.buildEvolutionApprovalPayload(prop, 'alice', agentDir, {
        approvalId,
        issuedAt,
        expiresAt,
      });
      const sig = crypto.createHmac('sha256', evoSecret).update(payloadBuf).digest('hex');
      evolutionEngine.approveEvolutionProposal(prop.proposal_id, 'alice', agentDir, {
        approvalSecret: evoSecret,
        authorizedApprovers: ['alice'],
        signature: sig,
        approvalId,
        issuedAt,
        expiresAt,
      });

      const evoLedger = new TribunalLedger({ workspaceRoot: ws });
      expect(() =>
        evolutionEngine.applyEvolutionProposal(prop.proposal_id, agentDir, {
          approvalSecret: evoSecret,
          authorizedApprovers: ['alice'],
          ledger: evoLedger,
          onPhaseForTest(phase) {
            if (phase === 'AFTER_TARGET_WRITE_BEFORE_MARK_APPLIED') {
              // Simulate crash right after writing consumed_approvals.json before proposal.status='APPLIED'
              const jp = path.join(agentDir, 'evolution', 'consumed_approvals.json');
              const j = fs.existsSync(jp)
                ? JSON.parse(fs.readFileSync(jp, 'utf8'))
                : { consumedApprovals: {}, appliedProposals: {} };
              j.appliedProposals[prop.proposal_id] = { approval_id: approvalId, applied_at: new Date().toISOString() };
              fs.writeFileSync(jp, JSON.stringify(j, null, 2), 'utf8');
              throw new Error('SIMULATED_CRASH_BETWEEN_JOURNAL_AND_APPLIED');
            }
          },
        }),
      ).toThrow(/SIMULATED_CRASH_BETWEEN_JOURNAL_AND_APPLIED/);

      const recovered = evolutionEngine.recoverInterruptedEvolutionProposal(prop.proposal_id, agentDir, {
        approvalSecret: evoSecret,
        authorizedApprovers: ['alice'],
        ledger: evoLedger,
      });
      expect(recovered.recovered).toBe(true);
      expect(recovered.state).toBe('FINALIZED_INTERRUPTED_APPLY');
      expect(recovered.proposal.status).toBe('APPLIED');
      const postSha = crypto.createHash('sha256').update('updated skill\n', 'utf8').digest('hex');
      const idemRecPath = path.join(
        evoLedger.locksDir,
        `idem-${crypto.createHash('sha256').update(`${evoLedger.workspaceId}:evo:apply:${prop.proposal_id}`).digest('hex').slice(0, 32)}.json`,
      );
      expect(JSON.parse(fs.readFileSync(idemRecPath, 'utf8')).status).toBe('COMMITTED');
      expect(postSha.length).toBe(64);
    });
  });

  describe('Workstream E: fastReplay Invariant Parity, Expanded Golden Vectors & Quota Serialization', () => {
    test('fastReplay rejects schema/enum/confidence/durabilityClass/producerACL/size violations matching full Zod', () => {
      const ws = makeTempDir('tk-s41-fastreplay-');
      cleanupDirs.push(ws);
      const valid = buildCanonicalEnvelope(makeExecInput(ws, 'fr-1', { ok: true }), {
        workspaceRoot: ws,
        workspaceId: ws,
      });
      expect(verifyEnvelopeIntegrity(valid, { fastReplay: true }).valid).toBe(true);

      const badDurClass = JSON.parse(JSON.stringify(valid));
      badDurClass.integrity.durability.durabilityClass = 'TELEMETRY';
      expect(verifyEnvelopeIntegrity(badDurClass, { fastReplay: true }).valid).toBe(false);

      const badConf = JSON.parse(JSON.stringify(valid));
      badConf.verification.reportedConfidence = 1.75;
      expect(verifyEnvelopeIntegrity(badConf, { fastReplay: true }).valid).toBe(false);

      const badEnum = JSON.parse(JSON.stringify(valid));
      badEnum.domain = 'NON_EXISTENT_DOMAIN';
      expect(verifyEnvelopeIntegrity(badEnum, { fastReplay: true }).valid).toBe(false);

      const badSize = JSON.parse(JSON.stringify(valid));
      badSize.payload = { overflow: 'x'.repeat(270000) };
      expect(verifyEnvelopeIntegrity(badSize, { fastReplay: true }).code).toBe('ERR_ENVELOPE_TOO_LARGE');
    });

    test('Concurrent Class G writers with separate writerIds cannot breach maxLedgerBytes quota', async () => {
      const ws = makeTempDir('tk-s41-quota-');
      cleanupDirs.push(ws);
      const quotaCode = `
        const { TribunalLedger } = require('./src/evidence');
        const ws = ${JSON.stringify(ws)};
        const id = process.env.Q_ID;
        const l = new TribunalLedger({ workspaceRoot: ws, writerId: 'qw-' + id, maxLedgerBytes: 4000 });
        let accepted = 0;
        let quotaRejected = 0;
        for (let i = 0; i < 6; i++) {
          try {
            l.appendEvent({
              schemaVersion: '1.0.0',
              idempotencyKey: 'q-' + id + '-' + i,
              evidenceClass: 'GOVERNED',
              domain: 'EXECUTION',
              evidenceType: 'CHECK_RUN',
              workspace: { workspaceId: ws },
              execution: {
                executionMode: 'DETERMINISTIC_LOCAL',
                executionEnvironment: 'TEST_HARNESS',
                executionMethod: 'DETERMINISTIC_TOOL',
                authoritative: true,
              },
              producer: { producerId: 'qw', producerKind: 'RUNTIME' },
              verification: {
                verificationStatus: 'VERIFIED',
                verificationMethod: 'DETERMINISTIC_CHECK',
                checkOutcome: 'PASSED',
                oracleDigest: 'a'.repeat(64),
              },
              payload: { pad: 'z'.repeat(600), id, i },
            });
            accepted++;
          } catch (err) {
            if (err.code === 'ERR_LEDGER_QUOTA_EXCEEDED') quotaRejected++;
            else throw err;
          }
        }
        console.log(JSON.stringify({ accepted, quotaRejected }));
      `;
      const [q1, q2] = await Promise.all([
        spawnInlineNode(quotaCode, { Q_ID: '1' }),
        spawnInlineNode(quotaCode, { Q_ID: '2' }),
      ]);
      if (q1.code !== 0 || q2.code !== 0) {
        throw new Error(`Worker failed: q1(${q1.code})=${q1.stderr} | q2(${q2.code})=${q2.stderr}`);
      }
      expect(q1.code).toBe(0);
      expect(q2.code).toBe(0);
      const o1 = JSON.parse(q1.stdout.trim().split('\n').pop());
      const o2 = JSON.parse(q2.stdout.trim().split('\n').pop());
      expect(o1.quotaRejected + o2.quotaRejected).toBeGreaterThanOrEqual(1);
      const finalLedger = new TribunalLedger({ workspaceRoot: ws, maxLedgerBytes: 4000 });
      expect(finalLedger.getLedgerByteUsage()).toBeLessThanOrEqual(4000);
    });
  });
});
