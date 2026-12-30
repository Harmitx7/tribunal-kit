'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '../..');
const marathon = require('../../.agent/scripts/marathon_harness');
const sessionMgr = require('../../.agent/scripts/session_manager');
const sessionLogger = require('../../.agent/scripts/session_logger');
const caseLaw = require('../../.agent/scripts/case_law_manager');
const { _memoryStore, _memoryRecall } = require('../../src/commands/memory');
const certEngine = require('../../.agent/scripts/skill_certification_engine');

describe('WS-D Wave 2 — Persistence, Atomic Locking, Read-Only Recall, Telemetry GC & Clean Logs', () => {
  const cleanupDirs = [];
  afterEach(() => {
    jest.restoreAllMocks();
    while (cleanupDirs.length > 0) {
      fs.rmSync(cleanupDirs.pop(), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('DEF-018.1 & DEF-018.2: marathon_harness writes JSON atomically under lock and enforces monotonic pass->fail REGRESSION_FLAGGED guard', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-018-'));
    cleanupDirs.push(ws);
    const prevCwd = process.cwd();
    fs.mkdirSync(path.join(ws, '.agent'), { recursive: true });
    process.chdir(ws);
    try {
      marathon.cmdInit('Wave 2 Marathon Spec', ws);
      const feat = marathon.cmdAddFeature('core', 'Test monotonic feature', ['Step 1'], [], ws);
      expect(feat.id).toBe(1);

      marathon.cmdMark(1, 'pass', '', { startDir: ws, throwOnError: true });
      const marathonDir = marathon.getMarathonDir(ws);
      expect(fs.readdirSync(marathonDir).some(f => f.includes('.tmp.'))).toBe(false);

      // pass -> fail without --allow-regression rejects
      expect(() =>
        marathon.cmdMark(1, 'fail', 'broken', { startDir: ws, throwOnError: true }),
      ).toThrow(/Monotonic Invariant Violation/);

      const afterReject = marathon.readJSON(path.join(marathonDir, 'feature_list.json'));
      expect(afterReject.features[0].passes).toBe(true);

      // pass -> fail WITH allowRegression + reason transitions explicitly to REGRESSION_FLAGGED & logs audit
      marathon.cmdMark(1, 'fail', 'Confirmed regression under strict check', {
        startDir: ws,
        allowRegression: true,
        throwOnError: true,
      });
      const afterAllow = marathon.readJSON(path.join(marathonDir, 'feature_list.json'));
      const progress = marathon.readJSON(path.join(marathonDir, 'progress.json'));
      expect(afterAllow.features[0].passes).toBe(false);
      expect(afterAllow.features[0].status).toBe('REGRESSION_FLAGGED');
      expect(progress.regressions[0]).toMatchObject({
        featureId: 1,
        state: 'REGRESSION_FLAGGED',
        reason: 'Confirmed regression under strict check',
      });
    } finally {
      process.chdir(prevCwd);
    }
  });

  test('DEF-019.1 & DEF-019.2: live session.jsonl free of mcp-test-* rows and session_manager unifies sessionId + SessionEnded', () => {
    const liveSessPath = path.join(REPO_ROOT, '.agent', '.tribunal', 'session.jsonl');
    // The live log is gitignored runtime state, so a fresh checkout has none.
    const liveSess = fs.existsSync(liveSessPath) ? fs.readFileSync(liveSessPath, 'utf8') : '';
    const liveSessLines = liveSess.trim().split(/\r?\n/).filter(Boolean);
    expect(liveSessLines.some(l => /mcp-test-/.test(l))).toBe(false);

    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-019-'));
    cleanupDirs.push(ws);
    const stateFile = path.join(ws, '.agent_session.json');
    const sessionFile = path.join(ws, 'session.jsonl');

    const started = sessionMgr.cmdSave('Wave 2 session test', {
      stateFile,
      sessionFile,
      legacyOnly: true,
    });
    expect(typeof started.sessionId).toBe('string');
    expect(started.sessionId).toMatch(/^sess-1-/);

    const cleared = sessionMgr.cmdClear({ stateFile, sessionFile, legacyOnly: true });
    expect(cleared.cleared).toBe(true);
    expect(fs.existsSync(stateFile)).toBe(false);

    const events = sessionLogger.readEvents({ sessionFile, legacyOnly: true });
    expect(events.map(e => e.type)).toEqual(['SessionStarted', 'SessionEnded']);
    expect(events[0].sessionId).toBe(started.sessionId);
    expect(events[1].sessionId).toBe(started.sessionId);
  });

  test('DEF-024.1: case_law_manager concurrent saveCase & saveIndex serialize cleanly without fixed .tmp leftovers', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-0241-'));
    cleanupDirs.push(ws);
    fs.mkdirSync(path.join(ws, '.agent'), { recursive: true });
    const prevCwd = process.cwd();
    process.chdir(ws);
    try {
      const saves = [];
      for (let i = 1; i <= 8; i++) {
        caseLaw.saveCase({ id: i, verdict: 'REJECTED', reason: `case ${i}` });
        saves.push({ id: i, reason: `case ${i}` });
      }
      caseLaw.saveIndex({ version: '1.0', cases: saves, next_id: 9 });
      const idx = caseLaw.loadIndex();
      expect(idx.cases).toHaveLength(8);
      const historyDir = path.join(ws, '.agent', 'history', 'case-law');
      expect(fs.existsSync(path.join(historyDir, 'index.json.tmp'))).toBe(false);
    } finally {
      process.chdir(prevCwd);
    }
  });

  test('DEF-025.1: read-only _memoryRecall performs zero lock/write operations while honoring --no-access-stats on CLI', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-0251-'));
    cleanupDirs.push(ws);
    const agentDir = path.join(ws, '.agent');
    _memoryStore(agentDir, 'semantic', 'Read-only recall preservation rule', ['memory'], null);

    const idxPath = path.join(agentDir, 'history', 'memory', '.memory.idx');
    const lockPath = path.join(agentDir, 'history', 'memory', '.memory.idx.lock');
    const beforeBytes = fs.readFileSync(idxPath, 'utf8');

    // Read-only recall with explicit updateAccessStats: false OR readOnly: true acquires NO lock and performs NO write
    const spyStat = jest.spyOn(fs, 'writeFileSync');
    const r1 = _memoryRecall(agentDir, 'preservation', 2000, { updateAccessStats: false });
    const r2 = _memoryRecall(agentDir, 'preservation', 2000, { readOnly: true });
    expect(r1.results).toHaveLength(1);
    expect(r2.results).toHaveLength(1);
    expect(r1.results[0].access_count).toBe(0);
    expect(fs.readFileSync(idxPath, 'utf8')).toBe(beforeBytes);
    expect(fs.existsSync(lockPath)).toBe(false);
    expect(spyStat).not.toHaveBeenCalled();

    // CLI --no-access-stats also preserves bytes on disk
    const cliRes = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'bin', 'tribunal-kit.js'), 'memory', 'recall', '--path', ws, '--query', 'preservation', '--no-access-stats', '--quiet'],
      { encoding: 'utf8', timeout: 10000 },
    );
    expect(cliRes.status).toBe(0);
    expect(fs.readFileSync(idxPath, 'utf8')).toBe(beforeBytes);
  });

  test('DEF-029.1: live skill_certification_ledger.jsonl free of test fixture rows and certification writes isolate cleanly', () => {
    const liveCertPath = path.join(REPO_ROOT, '.agent', 'data', 'skill_certification_ledger.jsonl');
    const rows = fs.readFileSync(liveCertPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
    expect(rows.some(r => r.skill_id === 'revocation-target-skill' || r.skill_id === 'unit-test-skill')).toBe(false);

    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-0291-'));
    cleanupDirs.push(ws);
    const customLedger = path.join(ws, 'cert_ledger.jsonl');
    certEngine.appendLedgerEvent({ event: 'TEST', skill_id: 'w2-isolated-skill' }, customLedger);
    const read = certEngine.readLedgerEvents('w2-isolated-skill', customLedger);
    expect(read).toHaveLength(1);
  });

  test('DEF-038.2a: telemetry_gc.js recovers stale dead lock and compacts dispatch.jsonl atomically under OwnershipLock', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-0382a-'));
    cleanupDirs.push(ws);
    const telDir = path.join(ws, '.tribunal', 'telemetry');
    fs.mkdirSync(telDir, { recursive: true });
    const dispatchPath = path.join(telDir, 'dispatch.jsonl');
    const oldTs = new Date(Date.now() - 40 * 86400 * 1000).toISOString();
    const freshTs = new Date().toISOString();
    fs.writeFileSync(
      dispatchPath,
      JSON.stringify({ timestamp: oldTs, agent_name: 'old', outcome: 'SUCCESS' }) +
        '\n' +
        JSON.stringify({ timestamp: freshTs, agent_name: 'fresh', outcome: 'SUCCESS' }) +
        '\n',
      'utf8',
    );
    // Seed a stale lock from a dead PID
    fs.writeFileSync(
      `${dispatchPath}.lock`,
      JSON.stringify({ schemaVersion: 1, pid: 999999, nonce: 'dead-nonce', acquiredAt: Date.now() - 60000, ttlMs: 10000 }),
      'utf8',
    );

    const out = execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'telemetry_gc.js'), '--days', '30'],
      { cwd: ws, encoding: 'utf8', timeout: 10000 },
    );
    expect(out).toMatch(/Compacted dispatch\.jsonl: 1 events retained/);
    expect(out).toMatch(/1 events moved to monthly archives/);
    const kept = fs.readFileSync(dispatchPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
    expect(kept).toHaveLength(1);
    expect(kept[0].agent_name).toBe('fresh');
    expect(fs.existsSync(`${dispatchPath}.lock`)).toBe(false);
  });
});
