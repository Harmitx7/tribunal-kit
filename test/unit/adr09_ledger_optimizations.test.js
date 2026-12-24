'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { TribunalLedger } = require('../../src/evidence/ledger');

function makeClassGEvent(ws, idempotencyKey, extraPayload = {}) {
  return {
    schemaVersion: '1.0.0',
    idempotencyKey,
    evidenceClass: 'GOVERNED',
    domain: 'EXECUTION',
    evidenceType: 'CHECK_RUN',
    workspace: { workspaceId: ws },
    context: { runId: 'run-adr09-reg' },
    execution: {
      executionMode: 'DETERMINISTIC_LOCAL',
      executionEnvironment: 'TEST_HARNESS',
      executionMethod: 'DETERMINISTIC_TOOL',
      authoritative: true,
    },
    producer: { producerId: 'adr09-reg-test', producerKind: 'RUNTIME' },
    verification: {
      verificationStatus: 'VERIFIED',
      verificationMethod: 'DETERMINISTIC_CHECK',
      checkOutcome: 'PASSED',
      oracleDigest: 'a'.repeat(64),
    },
    payload: { file: 'src/app.js', digest: 'a'.repeat(64), ...extraPayload },
  };
}

describe('ADR-09 Class G Ledger Optimizations & Durability Invariants', () => {
  const dirs = [];

  afterEach(() => {
    while (dirs.length > 0) {
      const dir = dirs.pop();
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (_) {}
    }
  });

  test('preserves >= 2 fsyncSync calls per Class G appendEvent and bounds lstatSync/existsSync', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-adr09-fsync-'));
    dirs.push(ws);
    const ledger = new TribunalLedger({ workspaceRoot: ws, writerId: 'w-dur' });

    // Warm layout creation
    const first = ledger.appendEvent(makeClassGEvent(ws, 'warm-0'));
    expect(first.accepted).toBe(true);

    const origLstat = fs.lstatSync;
    const origExists = fs.existsSync;
    const origFsync = fs.fsyncSync;
    let lstatCalls = 0;
    let existsCalls = 0;
    let fsyncCalls = 0;

    fs.lstatSync = function (...args) {
      lstatCalls++;
      return origLstat.apply(fs, args);
    };
    fs.existsSync = function (...args) {
      existsCalls++;
      return origExists.apply(fs, args);
    };
    fs.fsyncSync = function (...args) {
      fsyncCalls++;
      return origFsync.apply(fs, args);
    };

    try {
      const res = ledger.appendEvent(makeClassGEvent(ws, 'warm-1'));
      expect(res.accepted).toBe(true);
      expect(res.envelope.integrity.durability.state).toBe('FSYNCED');
    } finally {
      fs.lstatSync = origLstat;
      fs.existsSync = origExists;
      fs.fsyncSync = origFsync;
    }

    // Class G MUST still fsync both segment + idempotency record (>= 2)
    expect(fsyncCalls).toBeGreaterThanOrEqual(2);
    // Regression guard against pre-opt 56+ lstatSync / 27+ existsSync storms
    expect(lstatCalls).toBeLessThanOrEqual(35);
    expect(existsCalls).toBeLessThanOrEqual(10);
  });

  test('eliminates O(N) statSync storms under alternating multi-writer Class G appends', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-adr09-mw-'));
    dirs.push(ws);
    const wAlpha = new TribunalLedger({ workspaceRoot: ws, writerId: 'w-alpha' });
    const wBeta = new TribunalLedger({ workspaceRoot: ws, writerId: 'w-beta' });

    const bAlpha = [];
    const bBeta = [];
    for (let i = 0; i < 150; i++) {
      bAlpha.push(makeClassGEvent(ws, `seed-a-${i}`, { i }));
      bBeta.push(makeClassGEvent(ws, `seed-b-${i}`, { i }));
    }
    wAlpha.appendEventsBatch(bAlpha);
    wBeta.appendEventsBatch(bBeta);

    // One warmup turn per writer populates each instance's incremental _locksFileSizeCache
    wAlpha.appendEvent(makeClassGEvent(ws, 'mw-init-a'));
    wBeta.appendEvent(makeClassGEvent(ws, 'mw-init-b'));

    const origStat = fs.statSync;
    let statCalls = 0;
    fs.statSync = function (...args) {
      statCalls++;
      return origStat.apply(fs, args);
    };

    try {
      for (let i = 0; i < 8; i++) {
        const target = i % 2 === 0 ? wAlpha : wBeta;
        const r = target.appendEvent(makeClassGEvent(ws, `mw-steady-${i}`, { i }));
        expect(r.accepted).toBe(true);
      }
    } finally {
      fs.statSync = origStat;
    }

    // Pre-optimization alternating writers ran ~150+ statSyncs per append; now <= 2 per append
    expect(statCalls).toBeLessThanOrEqual(24);
  });

  test('incremental _locksFileSizeCache reflects external add/unlink and matches fresh disk byte usage', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-adr09-cache-'));
    dirs.push(ws);
    const wA = new TribunalLedger({ workspaceRoot: ws, writerId: 'w-a' });
    const wB = new TribunalLedger({ workspaceRoot: ws, writerId: 'w-b' });

    wA.appendEvent(makeClassGEvent(ws, 'ext-1', { pad: 'x'.repeat(200) }));
    wB.appendEvent(makeClassGEvent(ws, 'ext-2', { pad: 'y'.repeat(400) }));

    // Fresh instance recomputing from disk directly must agree with incremental usage
    wA.appendEvent(makeClassGEvent(ws, 'ext-3', { pad: 'z'.repeat(100) }));
    const freshReader = new TribunalLedger({ workspaceRoot: ws, writerId: 'w-reader' });
    expect(wA.getLedgerByteUsage()).toBe(freshReader.getLedgerByteUsage());

    // Delete wB's idempotency file externally and verify cache updates accurately
    const locksEntries = fs.readdirSync(wA.locksDir).filter(n => n.endsWith('.json'));
    expect(locksEntries.length).toBeGreaterThanOrEqual(3);
    fs.unlinkSync(path.join(wA.locksDir, locksEntries[0]));

    wA.appendEvent(makeClassGEvent(ws, 'ext-4'));
    const freshAfterDelete = new TribunalLedger({ workspaceRoot: ws, writerId: 'w-reader-2' });
    expect(wA.getLedgerByteUsage()).toBe(freshAfterDelete.getLedgerByteUsage());
  });
});
