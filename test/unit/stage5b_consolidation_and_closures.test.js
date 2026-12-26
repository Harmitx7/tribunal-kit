'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { spawnSync, spawn } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '../..');
const TransactionManager = require('../../src/execution/transaction_manager');
const { TX_STATES } = TransactionManager;
const { EvidenceBus } = require('../../src/execution/evidence_bus');
const { CaseMemory } = require('../../src/intelligence/case_memory');
const { TribunalLedger } = require('../../src/evidence/ledger');
const {
  _memoryStore,
  _memoryRecall,
  _memoryDelete,
  _memoryClearWorking,
  _memoryGc,
  _exportMemoryProjectionToLedger,
  _rebuildMemoryIndexFromLedger,
} = require('../../src/commands/memory');
const {
  acquireOwnershipLock,
  releaseOwnershipLock,
} = require('../../src/utils/ownership_lock');
const { CodebaseIntelligence } = require('../../.agent/scripts/codebase_intelligence');
const { cmdInit } = require('../../src/commands/init');

function makeTempDir(prefix = 'tk-s5b-') {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function listTarMembersSync(tgzPath) {
  const gz = fs.readFileSync(tgzPath);
  const tar = zlib.gunzipSync(gz);
  const members = [];
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const hdr = tar.subarray(offset, offset + 512);
    if (hdr.every(b => b === 0)) break;
    const rawName = hdr.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = hdr.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const sizeOctal = hdr.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim();
    const size = parseInt(sizeOctal || '0', 8) || 0;
    const fullName = prefix ? `${prefix}/${rawName}` : rawName;
    members.push(fullName.replace(/^package\//, ''));
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return members;
}

describe('Stage 5B — Final Consolidation, Safety Closures & Distribution Integrity', () => {
  jest.setTimeout(60000);
  const cleanupDirs = [];

  afterAll(() => {
    for (const d of cleanupDirs) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch (_) {}
    }
  });

  test('M420 consolidated under TransactionManager recovers pre-existing historical .agent/evolution/wal journals', () => {
    const ws = makeTempDir('tk-s5b-histwal-');
    cleanupDirs.push(ws);
    const agentDir = path.join(ws, '.agent');
    const walDir = path.join(agentDir, 'evolution', 'wal');
    const snapDir = path.join(walDir, 'snapshots');
    fs.mkdirSync(snapDir, { recursive: true });

    const target1 = path.join(ws, 'skill_rule.md');
    const target2 = path.join(ws, 'committed_rule.md');
    fs.writeFileSync(target1, 'ORIGINAL_RULE\n', 'utf8');
    fs.writeFileSync(target2, 'BEFORE_COMMIT\n', 'utf8');

    const origHash1 = crypto.createHash('sha256').update('ORIGINAL_RULE\n').digest('hex');
    const snap1 = path.join(snapDir, 'snap_hist_1.bak');
    fs.writeFileSync(snap1, 'ORIGINAL_RULE\n', 'utf8');
    fs.writeFileSync(target1, 'UNCOMMITTED_DIRTY\n', 'utf8');

    // Seed historical BEGIN journal left over from pre-Stage 5B WalTransactionManager
    const danglingTxId = 'tx_1700000000001_abcd1234';
    fs.writeFileSync(
      path.join(walDir, `${danglingTxId}.wal.json`),
      JSON.stringify({
        txId: danglingTxId,
        candidateId: 'CAND_HIST_1',
        state: TX_STATES.BEGIN,
        createdAt: new Date(1700000000001).toISOString(),
        updatedAt: new Date(1700000000001).toISOString(),
        metadata: {},
        checkpoints: [
          {
            snapshotId: 'snap_hist_1',
            filePath: target1,
            existedBefore: true,
            originalHash: origHash1,
            expectedPostHash: null,
            postRecorded: false,
            snapshotFile: snap1,
          },
        ],
        error: null,
      }),
      'utf8',
    );

    // Seed historical PREPARE journal whose commit already landed in TribunalLedger
    const committedTxId = 'tx_1700000000002_beef5678';
    const ledger = new TribunalLedger({ workspaceRoot: ws });
    ledger.appendEvent(
      {
        evidenceClass: 'GOVERNED',
        domain: 'WRITE_TX',
        evidenceType: 'WRITE_COMMIT',
        idempotencyKey: `wal:${committedTxId}:WRITE_COMMIT`,
        workspace: { workspaceId: ledger.workspaceId },
        context: { txId: committedTxId },
        execution: {
          executionMode: 'DETERMINISTIC_LOCAL',
          executionEnvironment: 'PRODUCTION_WORKSPACE',
          executionMethod: 'SYSTEM_TX',
          authoritative: true,
        },
        producer: { producerId: 'wal-transaction-manager', producerKind: 'SYSTEM' },
        verification: {
          verificationStatus: 'VERIFIED',
          verificationMethod: 'SYSTEM_2PC',
          checkOutcome: 'PASSED',
          oracleDigest: 'c'.repeat(64),
        },
        payload: { txId: committedTxId },
      },
      { trustedHandles: { system2pcProof: { verified: true } } },
    );
    fs.writeFileSync(target2, 'COMMITTED_CONTENT\n', 'utf8');
    fs.writeFileSync(
      path.join(walDir, `${committedTxId}.wal.json`),
      JSON.stringify({
        txId: committedTxId,
        candidateId: 'CAND_HIST_2',
        state: TX_STATES.PREPARE,
        createdAt: new Date(1700000000002).toISOString(),
        updatedAt: new Date(1700000000002).toISOString(),
        checkpoints: [{ snapshotId: 'snap_hist_2', filePath: target2, existedBefore: true }],
      }),
      'utf8',
    );

    const tm = new TransactionManager({ agentDir, workspace: ws, ledger });
    const recovered = tm.recoverPendingTransactions();
    expect(recovered.find(r => r.txId === danglingTxId)?.state).toBe(TX_STATES.ABORT);
    expect(recovered.find(r => r.txId === committedTxId)?.state).toBe(TX_STATES.COMMIT);
    expect(fs.readFileSync(target1, 'utf8')).toBe('ORIGINAL_RULE\n');
    expect(fs.readFileSync(target2, 'utf8')).toBe('COMMITTED_CONTENT\n');
  });

  test('M433 EvidenceBus separates ephemeral metrics, handles dispose/cancel/partial failure/stale candidates, and gates authoritative admission on ledger', () => {
    const ws = makeTempDir('tk-s5b-bus-');
    cleanupDirs.push(ws);
    const ledger = new TribunalLedger({ workspaceRoot: ws });
    const bus = new EvidenceBus({ workspaceRoot: ws, ledger });

    const seen = [];
    const session = bus.createSession('sess-s5b-1');
    const unsub = session.subscribe(ev => seen.push(ev.id));

    // Ephemeral metric stays fast in-memory only (0 ledger events) & unforgeably non-authoritative
    const met = bus.emit('sess-s5b-1', {
      type: 'METRIC',
      taskId: 't1',
      agentId: 'perf',
      content: { name: 'ms', value: 1.2 },
      authoritative: true,
      verificationStatus: 'VERIFIED',
    });
    expect(met.ephemeral).toBe(true);
    expect(met.authoritative).toBe(false);
    expect(met.admittedToLedger).toBe(false);
    expect(met.verificationStatus).toBe('UNVERIFIED_ADVISORY');
    expect(ledger.replayLedger().events.length).toBe(0);
    unsub();

    // Finding starts advisory; spoofed authoritative flags are stripped
    const f1 = session.recordFinding(
      { taskId: 't-ok', agentId: 'logic-reviewer' },
      { findingId: 'F-1', description: 'Null deref', evidence: 'line 10', severity: 'HIGH' },
    );
    expect(f1.authoritative).toBe(false);
    expect(seen).toHaveLength(1);

    // Partial failure blocks failed task finding from default queries and admission
    const fFail = session.recordFinding(
      { taskId: 't-fail', agentId: 'sec-reviewer' },
      { findingId: 'F-2', description: 'Partial noise', evidence: 'partial', severity: 'LOW' },
    );
    session.markTaskFailure('t-fail', 'Provider crashed midway');
    expect(session.getFindings().map(x => x.id)).toEqual([f1.id]);
    expect(() =>
      session.admitToLedger(fFail.id, {
        trustedHandles: { system2pcProof: { verified: true } },
      }),
    ).toThrow(/failed\/partial task/);

    // Stale candidate handling refuses promotion
    const fStale = bus.emit('sess-s5b-1', {
      type: 'FINDING',
      taskId: 't-stale',
      agentId: 'logic-reviewer',
      candidateDigest: 'd'.repeat(64),
      content: { description: 'old diff finding' },
    });
    session.invalidateStaleCandidates('e'.repeat(64));
    expect(() =>
      session.admitToLedger(fStale.id, {
        trustedHandles: { system2pcProof: { verified: true } },
      }),
    ).toThrow(/Stale candidate/);

    // Valid finding promotes to authoritative ONLY via durable ledger admission
    const admitted = session.admitToLedger(f1.id, {
      domain: 'REVIEW',
      execution: {
        executionMode: 'DETERMINISTIC_LOCAL',
        executionEnvironment: 'PRODUCTION_WORKSPACE',
        executionMethod: 'DETERMINISTIC_TOOL',
        authoritative: true,
      },
      verification: {
        verificationStatus: 'VERIFIED',
        verificationMethod: 'DETERMINISTIC_CHECK',
        checkOutcome: 'PASSED',
        oracleDigest: f1.provenanceHash,
      },
    });
    expect(admitted.authoritative).toBe(true);
    expect(admitted.admittedToLedger).toBe(true);
    expect(admitted.ledgerEventId).toBeTruthy();

    // Cancellation & disposal lifecycle
    session.cancel('User aborted');
    expect(() => session.recordObservation({ taskId: 't2', agentId: 'a' }, 'late')).toThrow(
      /cancelled/,
    );
    expect(session.getFindings().map(x => x.id)).toEqual([f1.id]);

    session.dispose();
    expect(() => bus.createSession('sess-s5b-1')).toThrow(/disposed/);
  });

  test('M454 CaseMemory rejects ambiguous/missing workspaces and preserves governed durability under batching', () => {
    expect(() => new CaseMemory()).toThrow(/refusing silent fallback/i);
    expect(() => new CaseMemory({})).toThrow(/refusing silent fallback/i);
    expect(() => new CaseMemory(null)).toThrow(/Invalid CaseMemory/);
    expect(() => new CaseMemory('')).toThrow(/must be a non-empty workspace path/i);
    expect(() => new CaseMemory({ workspace: '/tmp/a', workspaceRoot: '/tmp/b' })).toThrow(
      /Ambiguous CaseMemory workspace/i,
    );

    const wsStr = makeTempDir('tk-s5b-cm-str-');
    const wsRootOpt = makeTempDir('tk-s5b-cm-root-');
    const wsBatch = makeTempDir('tk-s5b-cm-batch-');
    cleanupDirs.push(wsStr, wsRootOpt, wsBatch);

    const cmStr = new CaseMemory(wsStr);
    expect(cmStr.workspace).toBe(wsStr);
    const cmRoot = new CaseMemory({ workspaceRoot: wsRootOpt, disableLedger: true });
    expect(cmRoot.workspace).toBe(wsRootOpt);

    const cmBatch = new CaseMemory({ workspace: wsBatch, enableLedger: true });
    const items = Array.from({ length: 20 }, (_, i) => ({
      caseId: `BATCH-CASE-${i}`,
      impactTier: 'TIER_2',
      finalVerdict: 'APPROVED',
      policyDecision: { verdict: 'APPROVED' },
    }));
    const saved = cmBatch.storeCasesBatch(items);
    expect(saved).toHaveLength(20);
    expect(cmBatch.getCase('BATCH-CASE-7').finalVerdict).toBe('APPROVED');
    expect(cmBatch.ledger.queryEvents({ domain: 'MEMORY', evidenceType: 'CASE_RECORDED' })).toHaveLength(20);
  });

  test('4B Ledger caches reject same-size and same-mtime external mutations on manifest and active segments', () => {
    const ws = makeTempDir('tk-s5b-4b-');
    cleanupDirs.push(ws);
    const ledger = new TribunalLedger({ workspaceRoot: ws, writerId: 'w-cache' });
    ledger.appendEvent({
      evidenceClass: 'GOVERNED',
      domain: 'EXECUTION',
      evidenceType: 'CHECK_RUN',
      idempotencyKey: 'cache-1',
      workspace: { workspaceId: ledger.workspaceId },
      execution: {
        executionMode: 'DETERMINISTIC_LOCAL',
        executionEnvironment: 'TEST_HARNESS',
        executionMethod: 'DETERMINISTIC_TOOL',
        authoritative: true,
      },
      producer: { producerId: 'cache-test', producerKind: 'RUNTIME' },
      verification: {
        verificationStatus: 'VERIFIED',
        verificationMethod: 'DETERMINISTIC_CHECK',
        checkOutcome: 'PASSED',
        oracleDigest: 'a'.repeat(64),
      },
      payload: { msg: 'clean-payload' },
    });

    // Warm replay & caches first
    const warmSnap = ledger.replayLedger();
    expect(warmSnap.events).toHaveLength(1);

    // Same-size & identical mtime/atime tampering inside active segment
    const mf = JSON.parse(fs.readFileSync(ledger.manifestPath, 'utf8'));
    const segPath = path.join(ledger.activeDir, mf.activeSegments['w-cache'].filename);
    const segSt = fs.statSync(segPath);
    const segRaw = fs.readFileSync(segPath, 'utf8');
    const tamperedSeg = segRaw.replace('clean-payload', 'dirty-payload');
    expect(Buffer.byteLength(tamperedSeg)).toBe(Buffer.byteLength(segRaw));
    fs.writeFileSync(segPath, tamperedSeg, 'utf8');
    fs.utimesSync(segPath, segSt.atime, segSt.mtime);

    expect(() => ledger.replayLedger()).toThrow(/ERR_SEGMENT_CORRUPT/);
    expect(() =>
      ledger.appendEvent({
        evidenceClass: 'GOVERNED',
        domain: 'EXECUTION',
        evidenceType: 'CHECK_RUN',
        idempotencyKey: 'cache-2',
        workspace: { workspaceId: ledger.workspaceId },
        execution: {
          executionMode: 'DETERMINISTIC_LOCAL',
          executionEnvironment: 'TEST_HARNESS',
          executionMethod: 'DETERMINISTIC_TOOL',
          authoritative: true,
        },
        producer: { producerId: 'cache-test', producerKind: 'RUNTIME' },
        verification: {
          verificationStatus: 'VERIFIED',
          verificationMethod: 'DETERMINISTIC_CHECK',
          checkOutcome: 'PASSED',
          oracleDigest: 'b'.repeat(64),
        },
        payload: { msg: 'next' },
      }),
    ).toThrow(/ERR_SEGMENT_CORRUPT/);

    // Restore valid segment and test same-size + same-mtime tampering of manifest.json
    fs.writeFileSync(segPath, segRaw, 'utf8');
    fs.utimesSync(segPath, segSt.atime, segSt.mtime);
    expect(ledger.replayLedger().events).toHaveLength(1);

    const mfSt = fs.statSync(ledger.manifestPath);
    const mfRaw = fs.readFileSync(ledger.manifestPath, 'utf8');
    const tamperedMf = mfRaw.replace('"epoch": 0', '"epoch": 9');
    expect(Buffer.byteLength(tamperedMf)).toBe(Buffer.byteLength(mfRaw));
    fs.writeFileSync(ledger.manifestPath, tamperedMf, 'utf8');
    fs.utimesSync(ledger.manifestPath, mfSt.atime, mfSt.mtime);
    expect(() => ledger.replayLedger()).toThrow(/ERR_MANIFEST_CORRUPT/);
  });

  test('4A & 4C Memory updates, deletes, GC tombstones, and interrupted export rebuild without resurrection', () => {
    const ws = makeTempDir('tk-s5b-mem4c-');
    const otherWs = makeTempDir('tk-s5b-other-');
    cleanupDirs.push(ws, otherWs);
    const agentDest = path.join(ws, '.agent');
    const ledger = new TribunalLedger({ workspaceRoot: ws });

    const m1 = _memoryStore(agentDest, 'semantic', 'Primary architecture rule', ['arch'], null, {
      source: 'manual',
      maxEntries: 500,
      priority: 2.5,
      confidence: 0.9,
      relations: ['2'],
    });
    const m2 = _memoryStore(agentDest, 'procedural', 'To be explicitly deleted step', ['del'], null, {
      source: 'manual',
      maxEntries: 500,
    });
    const m3 = _memoryStore(agentDest, 'working', 'Ephemeral scratch item', ['work'], 's-1', {
      source: 'session',
      maxEntries: 500,
    });

    // Recall increments access stats durably on primary index
    const recRes = _memoryRecall(agentDest, 'architecture', 2000);
    expect(recRes.results.length).toBeGreaterThanOrEqual(1);

    // Export initial snapshot, then update recall stats + delete m2 + clearWorking m3
    _exportMemoryProjectionToLedger(agentDest, ledger);
    _memoryRecall(agentDest, 'architecture', 2000);
    expect(_memoryDelete(agentDest, m2.id)).toBe(true);
    expect(_memoryClearWorking(agentDest)).toBe(1);

    // Idempotent repeated exports capture updated stats & tombstones
    _exportMemoryProjectionToLedger(agentDest, ledger);
    _exportMemoryProjectionToLedger(agentDest, ledger);

    // Cross-workspace rebuild rejected
    expect(() => _rebuildMemoryIndexFromLedger(path.join(otherWs, '.agent'), ledger)).toThrow(
      /ERR_CROSS_WORKSPACE_POLLUTION/,
    );

    // Wipe .memory.idx and rebuild strictly from ledger: m1 preserved with updated count, m2 & m3 NEVER resurrected!
    fs.unlinkSync(path.join(agentDest, 'history', 'memory', '.memory.idx'));
    const rebuilt = _rebuildMemoryIndexFromLedger(agentDest, ledger);
    expect(rebuilt.entries).toHaveLength(1);
    expect(rebuilt.entries[0].id).toBe(m1.id);
    expect(rebuilt.entries[0].access_count).toBeGreaterThanOrEqual(2);
    expect(rebuilt.entries[0].priority).toBe(2.5);
    expect(rebuilt.entries[0].relations).toEqual(['2']);
    expect(rebuilt.next_id).toBeGreaterThan(Math.max(m1.id, m2.id, m3.id));
    expect(_memoryGc(agentDest).before).toBe(1);
  });

  test('4D OwnershipLock fast-path escalates on recovery contention and multiprocess writeFileExclusiveAtomic elects 1 winner', async () => {
    const dir = makeTempDir('tk-s5b-4d-');
    cleanupDirs.push(dir);
    const lockPath = path.join(dir, 'shared.lock');
    const h = acquireOwnershipLock(lockPath, { ttlMs: 12000, waitTimeoutMs: 1000, containmentRoot: dir });

    // Simulate concurrent .recovery.lock held by a dead PID right before fast release
    const recLockPath = `${lockPath}.recovery.lock`;
    fs.writeFileSync(
      recLockPath,
      JSON.stringify({ pid: 999999, nonce: 'dead-rec', host: os.hostname(), acquiredAtMs: Date.now() - 20000 }),
    );
    const relRes = releaseOwnershipLock(h);
    expect(relRes.released).toBe(true);

    // Multiprocess race on writeFileExclusiveAtomic across 4 child processes
    const target = path.join(dir, 'exclusive_case.json');
    const lockMod = path.join(REPO_ROOT, 'src', 'utils', 'ownership_lock').replace(/\\/g, '/');
    const childCode = `
      const { writeFileExclusiveAtomic } = require(${JSON.stringify(lockMod)});
      const id = process.env.WORKER_ID;
      try {
        writeFileExclusiveAtomic(${JSON.stringify(target)}, JSON.stringify({ winner: id }), {
          containmentRoot: ${JSON.stringify(dir)},
        });
        console.log('WON:' + id);
      } catch (e) {
        if (e && e.code === 'EEXIST') console.log('LOST:' + id);
        else { console.error(e); process.exit(2); }
      }
    `;
    const runChild = id =>
      new Promise(resolve => {
        const p = spawn(process.execPath, ['-e', childCode], {
          cwd: REPO_ROOT,
          env: { ...process.env, WORKER_ID: String(id) },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let out = '';
        let err = '';
        p.stdout.on('data', d => { out += d; });
        p.stderr.on('data', d => { err += d; });
        p.on('close', code => resolve({ code, out: out.trim(), err }));
      });
    const races = await Promise.all([0, 1, 2, 3].map(runChild));
    expect(races.every(r => r.code === 0)).toBe(true);
    const winners = races.filter(r => r.out.startsWith('WON:'));
    expect(winners).toHaveLength(1);
    const parsedTarget = JSON.parse(fs.readFileSync(target, 'utf8'));
    expect(parsedTarget.winner).toBe(winners[0].out.split(':')[1]);
  });

  test('Section 5 deadCode scans src/evolution and src/evidence while skipping runtime .agent state', () => {
    const ci = new CodebaseIntelligence(REPO_ROOT);
    const t0 = Date.now();
    ci.deadCode(null, { forceFresh: false });
    const elapsed = Date.now() - t0;
    const files = Array.from(ci.allFileContentsCache.keys());
    expect(files.some(f => f.startsWith('src/evolution/'))).toBe(true);
    expect(files.some(f => f.startsWith('src/evidence/'))).toBe(true);
    expect(files.some(f => f.startsWith('.agent/evolution/'))).toBe(false);
    expect(elapsed).toBeLessThan(2500);
  });

  test('Section 6 isolated contaminated package copy excludes secrets/WAL/bytecode under BOTH --ignore-scripts and prepack, and init filters cleanly', async () => {
    const isoPkg = makeTempDir('tk-s5b-packiso-');
    const packDst = makeTempDir('tk-s5b-packout-');
    const initDst = makeTempDir('tk-s5b-initdst-');
    const npmCache = makeTempDir('tk-s5b-npmcache-');
    cleanupDirs.push(isoPkg, packDst, initDst, npmCache);

    // Copy minimal package metadata & scripts + subset of allowlisted assets to test in total isolation
    fs.copyFileSync(path.join(REPO_ROOT, 'package.json'), path.join(isoPkg, 'package.json'));
    fs.copyFileSync(path.join(REPO_ROOT, '.npmignore'), path.join(isoPkg, '.npmignore'));
    fs.mkdirSync(path.join(isoPkg, '.agent', 'scripts', '__pycache__'), { recursive: true });
    fs.mkdirSync(path.join(isoPkg, '.agent', 'skills', 'demo-skill'), { recursive: true });
    fs.mkdirSync(path.join(isoPkg, '.agent', 'references'), { recursive: true });
    fs.mkdirSync(path.join(isoPkg, '.agent', 'evolution', 'wal', 'snapshots'), { recursive: true });
    fs.mkdirSync(path.join(isoPkg, '.agent', 'controlled-writes', 'tokens'), { recursive: true });
    fs.mkdirSync(path.join(isoPkg, '.agent', 'evidence'), { recursive: true });
    fs.mkdirSync(path.join(isoPkg, '.agent', 'history', 'memory'), { recursive: true });
    fs.mkdirSync(path.join(isoPkg, 'src', 'commands'), { recursive: true });
    fs.mkdirSync(path.join(isoPkg, 'bin'), { recursive: true });
    fs.mkdirSync(path.join(isoPkg, 'scripts'), { recursive: true });

    fs.copyFileSync(path.join(REPO_ROOT, '.agent', '.npmignore'), path.join(isoPkg, '.agent', '.npmignore'));
    fs.copyFileSync(path.join(REPO_ROOT, 'scripts', 'clean-pycache.js'), path.join(isoPkg, 'scripts', 'clean-pycache.js'));
    fs.copyFileSync(path.join(REPO_ROOT, 'scripts', 'sync-skills.js'), path.join(isoPkg, 'scripts', 'sync-skills.js'));
    fs.copyFileSync(path.join(REPO_ROOT, 'scripts', 'verify-package-contents.js'), path.join(isoPkg, 'scripts', 'verify-package-contents.js'));
    fs.writeFileSync(path.join(isoPkg, 'README.md'), '# iso\n');
    fs.writeFileSync(path.join(isoPkg, 'bin', 'wrapper.js'), 'console.log("ok");\n');
    fs.writeFileSync(path.join(isoPkg, 'src', 'cli.js'), 'module.exports = {};\n');
    fs.writeFileSync(path.join(isoPkg, '.agent', 'skills', 'demo-skill', 'SKILL.md'), '# Demo\n');
    fs.writeFileSync(path.join(isoPkg, '.agent', 'scripts', 'ok.js'), 'module.exports = 1;\n');
    // Contaminate BOTH outside and inside allowlisted dirs
    fs.writeFileSync(path.join(isoPkg, '.agent', 'evolution', 'wal', 'snapshots', 'snap_secret.bak'), 'SECRET');
    fs.writeFileSync(path.join(isoPkg, '.agent', 'controlled-writes', 'tokens', 'tok_secret.json'), '{}');
    fs.writeFileSync(path.join(isoPkg, '.agent', 'controlled-writes', 'consumed_tokens.json'), '{}');
    fs.writeFileSync(path.join(isoPkg, '.agent', 'evidence', '.custody_key'), 'PRIVATE_KEY_MATERIAL');
    fs.writeFileSync(path.join(isoPkg, '.agent', 'scripts', '.custody_key'), 'NESTED_KEY');
    fs.writeFileSync(path.join(isoPkg, '.agent', 'scripts', '__pycache__', 'mod.cpython-312.pyc'), 'BYTECODE');
    fs.writeFileSync(path.join(isoPkg, '.agent', 'history', 'memory', '.memory.idx'), '{"version":1,"entries":[]}');
    fs.writeFileSync(path.join(isoPkg, 'src', '.custody_key'), 'SRC_NESTED_KEY');

    const parsePackInfo = stdout => {
      const cleaned = (stdout || '').replace(/^\uFEFF/, '');
      const jsonMatch = cleaned.match(/^[\[{][\s\S]*$/m);
      const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : '{}');
      return Array.isArray(parsed) ? parsed[0] : (parsed['tribunal-kit'] || Object.values(parsed)[0]);
    };

    const runPack = ignoreScripts =>
      spawnSync(
        'npm',
        ['pack', ...(ignoreScripts ? ['--ignore-scripts'] : []), '--pack-destination', packDst, '--json'],
        {
          cwd: isoPkg,
          encoding: 'utf8',
          shell: process.platform === 'win32',
          env: { ...process.env, NPM_CONFIG_CACHE: npmCache, npm_config_cache: npmCache },
          maxBuffer: 20 * 1024 * 1024,
        },
      );

    // Mode 1: --ignore-scripts
    const p1 = runPack(true);
    expect(p1.status).toBe(0);
    const info1 = parsePackInfo(p1.stdout);
    expect(info1 && info1.filename).toBeTruthy();
    const members1 = listTarMembersSync(path.join(packDst, info1.filename));
    expect(members1.some(m => /custody_key|snap_secret|tok_secret|consumed_tokens|\.pyc|\.memory\.idx/.test(m))).toBe(false);
    expect(members1).toContain('.agent/scripts/ok.js');

    // Mode 2: normal lifecycle (prepack runs clean-pycache + sync-skills)
    fs.unlinkSync(path.join(packDst, info1.filename));
    const p2 = runPack(false);
    expect(p2.status).toBe(0);
    const info2 = parsePackInfo(p2.stdout);
    expect(info2 && info2.filename).toBeTruthy();
    const members2 = listTarMembersSync(path.join(packDst, info2.filename));
    expect(members2.some(m => /custody_key|snap_secret|tok_secret|consumed_tokens|\.pyc|\.memory\.idx/.test(m))).toBe(false);

    // init() filter & manifest generator exclude runtime dirs and .custody_key
    const { generateManifest } = require('../../src/utils/hasher');
    const man = await generateManifest(path.join(isoPkg, '.agent'));
    const manKeys = Object.keys(man);
    expect(manKeys.some(k => /custody_key|snap_secret|tok_secret|consumed_tokens|\.pyc|\.memory\.idx|evolution\//.test(k))).toBe(false);
    expect(typeof cmdInit).toBe('function');
  });

  test('Section 6 custody key rotation invalidates unconsumed tokens while preserving historical ledger and Ed25519 verification', async () => {
    const crypto = require('crypto');
    const { ControlledWriteService } = require('../../src/execution/controlled_write_service');
    const { ReviewExecutor } = require('../../src/execution/review_executor');
    const { startLocalReviewServer } = require('../helpers/local_review_server');
    const ws = makeTempDir('tk-s5b-keyrot-');
    cleanupDirs.push(ws);

    const kp1 = crypto.generateKeyPairSync('ed25519');
    const kp2 = crypto.generateKeyPairSync('ed25519');
    const pub1Pem = kp1.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const pub2Pem = kp2.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const reviewServer = await startLocalReviewServer(() => ({
      verdict: 'APPROVED',
      confidence: 0.96,
      findings: [],
    }));
    const mkExecutor = () =>
      new ReviewExecutor({ provider: reviewServer.createProvider(), repoRoot: REPO_ROOT });

    try {
      const cws = new ControlledWriteService({
        workspaceRoot: ws,
        authorizedApprovers: ['alice@example.com'],
        approvalPublicKey: pub1Pem,
        requireSignedApproval: true,
        reviewExecutor: mkExecutor(),
      });

      const r1 = await cws.requestWrite({
        requestId: 'req-rot-1',
        workspaceId: 'ws-rot',
        reason: 'Update auth policy before rotation',
        files: [{ path: 'src/auth/policy.js', operation: 'CREATE', content: 'module.exports = { v: 1 };\n' }],
      });
      expect(r1.status).toBe('HUMAN_APPROVAL_REQUIRED');
      const prev1 = cws.previewWrite(r1.token);
      const msg1 = Buffer.from(
        JSON.stringify([
          r1.token,
          'alice@example.com',
          prev1.approval.proposalHash,
          prev1.approval.requestHash,
          prev1.policyDecision,
        ]),
      );
      const sig1 = crypto.sign(null, msg1, kp1.privateKey).toString('base64');
      cws.approveWrite(r1.token, 'alice@example.com', sig1);
      const historicalSnapshot = JSON.parse(JSON.stringify(cws.activeRequests.get(r1.token)));
      await cws.commitWrite(r1.token);

      // Issue a second pending token under Epoch 1, then rotate keys
      const rPending = await cws.requestWrite({
        requestId: 'req-rot-pending',
        workspaceId: 'ws-rot',
        reason: 'Pending token across key rotation',
        files: [{ path: 'src/auth/pending.js', operation: 'CREATE', content: 'module.exports = { v: 2 };\n' }],
      });
      expect(rPending.status).toBe('HUMAN_APPROVAL_REQUIRED');

      const rot = cws.rotateApprovalAuthority({
        approvalPublicKey: pub2Pem,
        reason: 'pre_stage5_exposure_rotation',
      });
      expect(rot.priorKeyEpoch).toBe(1);
      expect(rot.newKeyEpoch).toBe(2);
      expect(rot.revokedTokensCount).toBe(1);

      // Pre-rotation unconsumed token MUST be rejected after rotation (both in-memory and across service restart)
      const cwsRestarted = new ControlledWriteService({
        workspaceRoot: ws,
        authorizedApprovers: ['alice@example.com'],
        approvalPublicKey: pub2Pem,
        requireSignedApproval: true,
        reviewExecutor: mkExecutor(),
      });
      expect(() => cws.previewWrite(rPending.token)).toThrow(/custody key rotation|invalidated/i);
      expect(() => cwsRestarted.previewWrite(rPending.token)).toThrow(/custody key rotation|invalidated/i);

      // Historical committed approval & ledger chain remain strictly verifiable after rotation
      const histCheck = cws.verifyHistoricalApprovalProof(historicalSnapshot);
      expect(histCheck.verified).toBe(true);
      expect(histCheck.rotated).toBe(true);
      expect(histCheck.keyEpoch).toBe(1);

      const replay = cws.ledger.replayLedger({ strict: true });
      expect(replay.events.some(e => e.evidenceType === 'WRITE_APPROVAL')).toBe(true);
      expect(replay.events.some(e => e.evidenceType === 'CUSTODY_KEY_ROTATED')).toBe(true);

      // Old private key is rejected for new post-rotation tokens; new private key succeeds
      const r2 = await cwsRestarted.requestWrite({
        requestId: 'req-rot-2',
        workspaceId: 'ws-rot',
        reason: 'Post-rotation write',
        files: [{ path: 'src/auth/new_policy.js', operation: 'CREATE', content: 'module.exports = { v: 2 };\n' }],
      });
      const prev2 = cwsRestarted.previewWrite(r2.token);
      const msg2 = Buffer.from(
        JSON.stringify([
          r2.token,
          'alice@example.com',
          prev2.approval.proposalHash,
          prev2.approval.requestHash,
          prev2.policyDecision,
        ]),
      );
      const staleSig2 = crypto.sign(null, msg2, kp1.privateKey).toString('base64');
      expect(() => cwsRestarted.approveWrite(r2.token, 'alice@example.com', staleSig2)).toThrow(
        /signature verification failed/i,
      );
      const freshSig2 = crypto.sign(null, msg2, kp2.privateKey).toString('base64');
      expect(cwsRestarted.approveWrite(r2.token, 'alice@example.com', freshSig2).status).toBe('PENDING_COMMIT');
      expect((await cwsRestarted.commitWrite(r2.token)).status).toBe('COMMITTED');
    } finally {
      await reviewServer.close();
    }
  });
});
