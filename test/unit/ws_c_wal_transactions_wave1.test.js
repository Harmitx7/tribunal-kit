'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const TransactionManager = require('../../src/execution/transaction_manager');
const { TX_STATES } = TransactionManager;
const { MetaAssuranceEngine, CIRCUIT_STATES } = require('../../src/evolution/meta_assurance');

describe('WS-C — WAL State Discipline, TransactionManager Lock Retention & MetaAssurance Reset', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-wsc-')));
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {}
  });

  describe('DEF-007.1, DEF-007.2 & DEF-007.3 — WalTransactionManager PREPARE gate, ABORT idempotency & recovery isolation', () => {
    test('DEF-007.1: commitTransaction rejects direct BEGIN -> COMMIT without PREPARE', () => {
      const target = path.join(tmpDir, 'file.txt');
      fs.writeFileSync(target, 'v0', 'utf8');

      const wal = new TransactionManager({ workspaceRoot: tmpDir, disableLedger: true });
      const { txId } = wal.beginTransaction('cand-unprepared');
      wal.checkpointFile(txId, target);
      fs.writeFileSync(target, 'v1', 'utf8');

      expect(() => wal.commitTransaction(txId)).toThrow(/must be PREPARED/i);
      expect(wal.getTransaction(txId).state).toBe(TX_STATES.BEGIN);

      wal.prepareTransaction(txId, { testsPassed: true });
      const committed = wal.commitTransaction(txId);
      expect(committed.state).toBe(TX_STATES.COMMIT);
    });

    test('DEF-007.2: rollbackTransaction on already-ABORTED journal is idempotent and does not re-execute undo loop', () => {
      const target = path.join(tmpDir, 'aborted.txt');
      fs.writeFileSync(target, 'initial', 'utf8');

      const wal = new TransactionManager({ workspaceRoot: tmpDir, disableLedger: true });
      const { txId } = wal.beginTransaction('cand-abort-idemp');
      wal.checkpointFile(txId, target);
      fs.writeFileSync(target, 'mutated', 'utf8');

      const firstRb = wal.rollbackTransaction(txId, 'initial abort');
      expect(firstRb.state).toBe(TX_STATES.ABORT);
      expect(fs.readFileSync(target, 'utf8')).toBe('initial');

      // Post-abort legitimate edit outside TX must NOT be clobbered by a second rollbackTransaction(txId)
      fs.writeFileSync(target, 'post-abort-manual-edit', 'utf8');
      const secondRb = wal.rollbackTransaction(txId, 'duplicate abort');
      expect(secondRb.state).toBe(TX_STATES.ABORT);
      expect(secondRb.alreadyAborted).toBe(true);
      expect(secondRb.restoredFiles).toEqual([]);
      expect(fs.readFileSync(target, 'utf8')).toBe('post-abort-manual-edit');
    });

    test('DEF-007.3: recoverPendingTransactions returns structured RECOVERY_ERROR instead of throwing and recovers valid TXs', () => {
      const target = path.join(tmpDir, 'rec.txt');
      fs.writeFileSync(target, 'clean', 'utf8');

      const wal = new TransactionManager({ workspaceRoot: tmpDir, disableLedger: true });
      const { txId: validTx } = wal.beginTransaction('cand-valid');
      wal.checkpointFile(validTx, target);
      fs.writeFileSync(target, 'dirty', 'utf8');

      // Create a corrupt journal file in wal directory
      const corruptTxId = 'tx_9999999999999_deadbeef';
      fs.writeFileSync(path.join(wal.walDir, `${corruptTxId}.wal.json`), '{ broken json', 'utf8');

      const report = wal.recoverPendingTransactions();
      const validRec = report.find(r => r.txId === validTx);
      const corruptRec = report.find(r => r.txId === corruptTxId);

      expect(validRec).toBeDefined();
      expect(validRec.state).toBe(TX_STATES.ABORT);
      expect(fs.readFileSync(target, 'utf8')).toBe('clean');

      expect(corruptRec).toBeDefined();
      expect(corruptRec.state).toBe('RECOVERY_ERROR');
      expect(corruptRec.recovered).toBe(false);
      expect(corruptRec.error).toBeTruthy();
    });
  });

  describe('DEF-009.2 — MetaAssuranceEngine resetCircuitBreaker post-reset WAL epoch filtering', () => {
    test('evaluateHealth ignores pre-reset WAL aborts after resetCircuitBreaker and trips only on new post-reset aborts', () => {
      const wal = new TransactionManager({ agentDir: tmpDir, disableLedger: true });
      const engine = new MetaAssuranceEngine({
        agentDir: tmpDir,
        maxRollbackRatio: 0.4,
        minTransactions: 2,
      });

      // Trip breaker using 2 historical aborted transactions
      const t1 = wal.beginTransaction('cand-old-1');
      wal.rollbackTransaction(t1.txId, 'old failure 1');
      const t2 = wal.beginTransaction('cand-old-2');
      wal.rollbackTransaction(t2.txId, 'old failure 2');

      const tripped = engine.evaluateHealth();
      expect(tripped.healthy).toBe(false);
      expect(tripped.circuitState).toBe(CIRCUIT_STATES.TRIPPED);

      // Reset breaker — subsequent evaluateHealth() in the SAME millisecond must stay CLOSED
      const reset = engine.resetCircuitBreaker('Operator fixed root cause');
      expect(reset.circuitState).toBe(CIRCUIT_STATES.CLOSED);
      expect(reset.lastResetAt).toBeGreaterThan(0);

      const postResetHealth = engine.evaluateHealth();
      expect(postResetHealth.circuitState).toBe(CIRCUIT_STATES.CLOSED);
      expect(postResetHealth.healthy).toBe(true);
      expect(postResetHealth.abortCount).toBe(0);
      expect(() => engine.assertMutationPermitted()).not.toThrow();

      // Now simulate NEW post-reset failures — breaker MUST trip again
      const n1 = wal.beginTransaction('cand-new-1');
      wal.rollbackTransaction(n1.txId, 'new failure 1');
      const n2 = wal.beginTransaction('cand-new-2');
      wal.rollbackTransaction(n2.txId, 'new failure 2');

      const reTripped = engine.evaluateHealth();
      expect(reTripped.circuitState).toBe(CIRCUIT_STATES.TRIPPED);
      expect(reTripped.healthy).toBe(false);
      expect(reTripped.abortCount).toBe(2);
    });
  });

  describe('DEF-016.1 & DEF-016.2 — TransactionManager canonical locking & lock retention on ROLLBACK_FAILED', () => {
    test('DEF-016.2: rollback retains tx.lock, WAL, and undo logs when _applyUndoLog fails (ROLLBACK_FAILED)', () => {
      const target = path.join(tmpDir, 'src', 'app.js');
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, 'v0', 'utf8');

      const tm = new TransactionManager({ workspace: tmpDir });
      tm.begin();
      tm.prepareWrite('src/app.js', 'v1');
      tm.validate();
      expect(fs.existsSync(tm.lockPath)).toBe(true);

      // Inject rollback failure during undo application
      jest.spyOn(tm, '_applyUndoLog').mockImplementationOnce(() => {
        throw new Error('DISK_IO_UNDO_FAILURE');
      });

      expect(() => tm.rollback()).toThrow('DISK_IO_UNDO_FAILURE');
      expect(tm.state).toBe('ROLLBACK_FAILED');
      expect(fs.existsSync(tm.lockPath)).toBe(true);
      expect(fs.existsSync(tm.walPath)).toBe(true);
    });
  });
});
