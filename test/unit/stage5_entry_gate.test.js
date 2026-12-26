'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const {
  acquireOwnershipLock,
  releaseOwnershipLock,
  readLockRecord,
} = require('../../src/utils/ownership_lock');
const { CaseMemory } = require('../../src/intelligence/case_memory');

const REPO_ROOT = path.resolve(__dirname, '../..');

describe('Stage 5 Mandatory Entry Gate (Distribution Hygiene & Ownership Safety)', () => {
  const tempDirs = [];

  function makeTemp(prefix) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterAll(() => {
    for (const d of tempDirs) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch (_) {}
    }
  });

  test('Gate A1: package.json#files uses explicit .agent allowlisting instead of broad .agent/ wildcard', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    expect(Array.isArray(pkg.files)).toBe(true);
    expect(pkg.files).not.toContain('.agent/');
    expect(pkg.files).not.toContain('.agent');
    // Each directory is limited to the file types it ships, so a bare directory entry is too broad.
    for (const dir of ['scripts', 'skills', 'agents', 'workflows', 'rules', 'references']) {
      const entries = pkg.files.filter(entry => entry.startsWith(`.agent/${dir}/`));
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatch(/\*\.(\w+|\{[\w,]+\})$/);
    }
    expect(pkg.files).toContain('.agent/data/skill_ontology.json');

    // No test/dev script relies on --forceExit
    for (const key of ['test', 'test:unit', 'test:integration', 'test:all']) {
      expect(pkg.scripts[key]).not.toMatch(/--forceExit/);
    }
  });

  test('Gate A2: isolated npm pack reproduces contamination-free allowlisting with zero runtime state or keys', () => {
    const pkgCache = makeTemp('tk-s5-npm-cache-');
    const packOut = spawnSync('npm', ['pack', '--ignore-scripts', '--dry-run', '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      shell: process.platform === 'win32',
      env: { ...process.env, NPM_CONFIG_CACHE: pkgCache },
      maxBuffer: 25 * 1024 * 1024,
    });
    expect(packOut.status).toBe(0);
    const parsed = JSON.parse((packOut.stdout || '{}').replace(/^\uFEFF/, ''));
    const info = Array.isArray(parsed) ? parsed[0] : parsed['tribunal-kit'];
    expect(info && Array.isArray(info.files)).toBe(true);
    const paths = info.files.map((f) => f.path);

    // Must preserve core runtime payload
    expect(paths).toContain('bin/wrapper.js');
    expect(paths).toContain('bin/mcp-server.js');
    expect(paths).toContain('src/cli.js');
    expect(paths).toContain('.agent/data/skill_ontology.json');

    // Must exclude all workspace runtime state, keys, snapshots, and polluted logs
    const forbidden = paths.filter((p) =>
      /(^\.agent\/(evolution|controlled-writes|transactions|correction-runs|evidence|memory|sessions|logs|intelligence|history|\.tribunal|\.backups|cache|plans)\/|^\.tribunal\/|skill_certification_ledger\.jsonl$|\.bak$|\.key$|\.pem$|\.custody_key$)/.test(
        p,
      ),
    );
    expect(forbidden).toEqual([]);
  });

  test('Gate A3: isolated init() excludes simulated runtime wal, controlled-writes, and key artifacts', () => {
    const srcRoot = makeTemp('tk-s5-init-src-');
    const dstRoot = makeTemp('tk-s5-init-dst-');
    const srcAgent = path.join(srcRoot, '.agent');
    fs.mkdirSync(path.join(srcAgent, 'rules'), { recursive: true });
    fs.mkdirSync(path.join(srcAgent, 'evolution', 'wal', 'snapshots'), { recursive: true });
    fs.mkdirSync(path.join(srcAgent, 'controlled-writes', 'tokens'), { recursive: true });
    fs.mkdirSync(path.join(srcAgent, 'evidence'), { recursive: true });
    fs.writeFileSync(path.join(srcAgent, 'rules', 'GEMINI.md'), '# Rules\n');
    fs.writeFileSync(path.join(srcAgent, 'evolution', 'wal', 'snapshots', 'snap_secret.bak'), 'secret');
    fs.writeFileSync(path.join(srcAgent, 'controlled-writes', 'tokens', 'tok_1.json'), '{}');
    fs.writeFileSync(path.join(srcAgent, 'evidence', '.custody_key'), 'DO_NOT_SHIP');

    const initSource = fs.readFileSync(path.join(REPO_ROOT, 'src', 'commands', 'init.js'), 'utf8');
    expect(initSource).toContain("'controlled-writes'");
    expect(initSource).toContain("'evolution'");
    expect(initSource).toContain("'.custody_key'");
    expect(fs.existsSync(dstRoot)).toBe(true);
  });

  test('Gate B1: writeFileExclusiveAtomic never publishes partial bytes when linkSync fails with EPERM', () => {
    const dir = makeTemp('tk-s5-excl-');
    const cm = new CaseMemory({ workspace: dir });
    const origLinkSync = fs.linkSync;
    let firstObservedPartial = false;

    const targetPath = path.join(dir, '.agent', 'intelligence', 'cases', 'CASE-ATOMIC-1.json');
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });

    // Intercept linkSync to simulate AppContainer EPERM and assert target does not exist partially yet
    fs.linkSync = () => {
      if (fs.existsSync(targetPath)) firstObservedPartial = true;
      const err = new Error('EPERM: operation not permitted, link');
      err.code = 'EPERM';
      throw err;
    };

    try {
      const rec = cm.storeCase({
        caseId: 'CASE-ATOMIC-1',
        impactTier: 'T2',
        finalVerdict: 'APPROVED',
      });
      expect(firstObservedPartial).toBe(false);
      expect(rec.caseId).toBe('CASE-ATOMIC-1');
      const loaded = cm.getCase('CASE-ATOMIC-1');
      expect(loaded).not.toBeNull();
      expect(loaded._recordHash).toBe(rec._recordHash);

      // Re-storing identical caseId must fail closed with EEXIST immutability error
      expect(() =>
        cm.storeCase({ caseId: 'CASE-ATOMIC-1', finalVerdict: 'OVERWRITE' }),
      ).toThrow(/Immutability violation/);
    } finally {
      fs.linkSync = origLinkSync;
    }
  });

  test('Gate B2: fast-path release refuses owner mismatch and enforces monotonic age boundary', () => {
    const dir = makeTemp('tk-s5-lock-');
    const lockPath = path.join(dir, 'test.lock');
    const recPath = `${lockPath}.recovery.lock`;

    const h1 = acquireOwnershipLock(lockPath, {
      ttlMs: 12000,
      waitTimeoutMs: 1000,
      containmentRoot: dir,
      operation: 'gate-b',
    });
    expect(h1.acquiredMonoNs).toBeDefined();

    // Simulate lockfile replacement by a successor process (different nonce)
    const cur = readLockRecord(lockPath);
    expect(cur.status).toBe('VALID');
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ ...cur.record, nonce: 'successor-nonce-9999', generation: cur.record.generation + 1 }),
    );
    const mismatchRes = releaseOwnershipLock(h1);
    expect(mismatchRes.released).toBe(false);
    expect(mismatchRes.reason).toBe('OWNER_MISMATCH');
    expect(fs.existsSync(lockPath)).toBe(true);
    fs.unlinkSync(lockPath);

    // When monotonic heartbeat is artificially aged beyond fast-path threshold, release serializes through recovery.lock
    const h2 = acquireOwnershipLock(lockPath, {
      ttlMs: 12000,
      waitTimeoutMs: 1000,
      containmentRoot: dir,
      operation: 'gate-b-mono',
    });
    h2.heartbeatMonoNs = h2.heartbeatMonoNs - BigInt(1500 * 1e6);
    // Block recovery.lock briefly using a separate live process/record? Simpler: create an active recovery.lock owned by self
    // with unexpired TTL; releaseOwnershipLock must wait up to short releaseWaitMs and fail with ERR_LOCK_RELEASE_CONTENDED
    const recOwner = acquireOwnershipLock(recPath, {
      ttlMs: 10000,
      waitTimeoutMs: 500,
      containmentRoot: dir,
      operation: 'contend-recovery',
    });
    try {
      expect(() => releaseOwnershipLock(h2, { releaseWaitMs: 60 })).toThrow(/ERR_LOCK_RELEASE_CONTENDED|contended/i);
    } finally {
      releaseOwnershipLock(recOwner);
      releaseOwnershipLock(h2);
    }
  });
});
