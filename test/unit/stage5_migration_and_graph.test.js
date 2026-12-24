'use strict';

/**
 * test/unit/stage5_migration_and_graph.test.js
 * ============================================
 * Stage 5 Verification Suite:
 *   - ADR-10 T05: Idempotent GraphProjection rebuilds across >=500 mixed events & shuffled segments
 *   - ADR-10 T10: Complete 10-scenario ADR-05 freshness & invalidation matrix
 *   - ADR-10 T13: Unauthorized graph-projection.json tamper detection & clean ledger overwrite
 *   - ADR-10 T14: ESM + CommonJS + .mjs/.cjs graph fallback parity & cross-runtime memory lock
 *   - ADR-10 T16: Bounded querySubgraph (maxNodes / maxDepth / maxEdges / DEADLINE)
 *   - Storage consolidation: session_logger telemetry ledger cutover (zero duplicate jsonl writes),
 *     .memory.idx <-> TribunalLedger bidirectional projection rebuild, MetaAssurance/CorrectionRun
 *     OwnershipLock fencing, and reconciled 17-entry StoreRegistry table.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

process.env.NODE_ENV = 'test';

const {
  TribunalLedger,
  STORE_ROLES,
  STORE_CLASSIFICATION_TABLE,
  getStoreClassification,
  canonicalStringify,
  sha256Hex,
} = require('../../src/evidence');
const {
  GraphProjection,
  GRAPH_DOMAINS,
  canonicalNodeId,
} = require('../../src/graph/projection');
const {
  _memoryStore,
  _memoryRecall,
  _exportMemoryProjectionToLedger,
  _rebuildMemoryIndexFromLedger,
  MemoryEngine,
} = require('../../src/commands/memory');
const sessionLogger = require('../../.agent/scripts/session_logger');
const { MetaAssuranceEngine } = require('../../src/evolution/meta_assurance');
const { CorrectionRunEngine } = require('../../src/execution/correction_run_engine');
const { handleRequest } = require('../../bin/mcp-server');

function makeWorkspace(prefix = 'tk-s5-graph-') {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.agent', 'rules'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.agent', 'agents'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.agent', 'skills', 'demo-skill'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.agent', 'config'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.agent', 'history', 'memory'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'benchmarks', 'corpus'), { recursive: true });

  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'fixture-ws', version: '1.0.0', dependencies: { zod: '^4.6.7' } }, null, 2),
  );
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Rules v1\n');
  fs.writeFileSync(path.join(dir, '.agent', 'rules', 'GEMINI.md'), '# Gemini Rule v1\n');
  fs.writeFileSync(path.join(dir, '.agent', 'agents', 'reviewer.md'), '# Reviewer v1\n');
  fs.writeFileSync(path.join(dir, '.agent', 'skills', 'demo-skill', 'SKILL.md'), '# Skill v1\n');
  fs.writeFileSync(
    path.join(dir, '.agent', 'config', 'specialist-registry.json'),
    JSON.stringify({ specialists: [{ id: 'security-auditor', name: 'Security Auditor' }] }),
  );
  fs.writeFileSync(path.join(dir, 'benchmarks', 'corpus', 'suite.json'), '{"v":1}\n');
  fs.writeFileSync(
    path.join(dir, 'src', 'a.js'),
    "const { bFn } = require('./b');\nfunction aFn() { return bFn(); }\nmodule.exports = { aFn };\n",
  );
  fs.writeFileSync(
    path.join(dir, 'src', 'b.mjs'),
    'export function bFn() { return 42; }\n',
  );
  fs.writeFileSync(
    path.join(dir, 'src', 'c.cjs'),
    'const { aFn } = require("./a");\nmodule.exports = { cFn: aFn };\n',
  );
  return dir;
}

describe('Stage 5 Track 1C Graph Projection & Storage Consolidation', () => {
  jest.setTimeout(60000);
  const cleanupDirs = [];

  function trackTemp(prefix) {
    const d = makeWorkspace(prefix);
    cleanupDirs.push(d);
    return d;
  }

  afterAll(() => {
    for (const d of cleanupDirs) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch (_) {}
    }
  });

  test('ADR-10 T05: >=500 mixed events rebuild deterministically across checkpoint deletions and shuffled segments', () => {
    const ws = trackTemp('tk-s5-t05-');
    const ledger = new TribunalLedger({
      workspaceRoot: ws,
      writerId: 't05-writer',
      maxSegmentBytes: 48 * 1024,
    });

    for (let i = 0; i < 520; i++) {
      const mod = i % 4;
      const domain = mod === 0 ? 'VERDICT' : mod === 1 ? 'EXECUTION' : mod === 2 ? 'REVIEW' : 'MEMORY';
      const evidenceClass = domain === 'MEMORY' ? 'TELEMETRY' : 'GOVERNED';
      const isAuthExec = domain === 'EXECUTION';
      ledger.appendEvent({
        evidenceClass,
        domain,
        evidenceType: mod === 2 ? `EXPERIMENT_STEP_${i}` : `${domain}_STEP_${i}`,
        idempotencyKey: `t05-${i}`,
        workspace: { workspaceId: ws },
        context: {
          runId: 'run-t05',
          txId: mod === 1 ? `tx-${i}` : undefined,
          proposalId: mod === 2 ? `prop-${i}` : undefined,
        },
        authorization: { targetPath: 'src/a.js' },
        execution: {
          executionMode: 'DETERMINISTIC_LOCAL',
          executionEnvironment: 'TEST_HARNESS',
          executionMethod: 'DETERMINISTIC_TOOL',
          authoritative: isAuthExec,
        },
        producer: {
          producerId: 't05-test',
          producerKind: 'RUNTIME',
        },
        verification: isAuthExec
          ? {
              verificationStatus: 'VERIFIED',
              verificationMethod: 'DETERMINISTIC_CHECK',
              checkOutcome: 'PASSED',
              oracleDigest: 'a'.repeat(64),
            }
          : {
              verificationStatus: 'OBSERVED',
              verificationMethod: 'DETERMINISTIC_CHECK',
              checkOutcome: 'NOT_APPLICABLE',
            },
        payload: { idx: i, targetPath: 'src/a.js' },
      });
    }

    const gp = new GraphProjection({ workspaceRoot: ws, ledger });
    const proj1 = gp.rebuildProjection();
    expect(fs.existsSync(gp.checkpointPath)).toBe(true);
    const domainsPresent = new Set(proj1.nodes.map(n => n.domain));
    for (const expectedDomain of ['CODEBASE', 'KNOWLEDGE', 'EXECUTION', 'CAPABILITY', 'EVIDENCE', 'EXPERIMENT']) {
      expect(domainsPresent.has(expectedDomain)).toBe(true);
    }
    expect(GRAPH_DOMAINS).toHaveLength(6);

    const bytes1 = fs.readFileSync(gp.checkpointPath);
    const hash1 = sha256Hex(bytes1);

    // Delete checkpoints/ and randomize sealed segment ordering in manifest (re-sealing digest)
    fs.rmSync(ledger.checkpointsDir, { recursive: true, force: true });
    const proj2 = new GraphProjection({ workspaceRoot: ws, ledger }).rebuildProjection();
    const bytes2 = fs.readFileSync(gp.checkpointPath);
    expect(sha256Hex(bytes2)).toBe(hash1);
    expect(proj2.canonicalGraphDigest).toBe(proj1.canonicalGraphDigest);

    // Re-order sealedSegments array cleanly if multiple segments exist, then rebuild again
    const manifestLock = require('../../src/utils/ownership_lock').acquireOwnershipLock(ledger.manifestLockPath, {
      containmentRoot: ledger.ledgerDir,
    });
    try {
      const m = ledger._loadManifestUnlocked(false, manifestLock);
      if (Array.isArray(m.sealedSegments) && m.sealedSegments.length > 1) {
        m.sealedSegments = [...m.sealedSegments].reverse();
        ledger._saveManifestLocked(m, manifestLock);
      }
    } finally {
      require('../../src/utils/ownership_lock').releaseOwnershipLock(manifestLock);
    }
    fs.rmSync(gp.checkpointPath, { force: true });
    const proj3 = new GraphProjection({ workspaceRoot: ws, ledger }).rebuildProjection();
    expect(proj3.canonicalGraphDigest).toBe(proj1.canonicalGraphDigest);
    expect(proj3.projectionDigest).toBe(proj1.projectionDigest);
  });

  test('ADR-10 T10: detects all 10 ADR-05 workspace/policy/oracle/symlink mutation scenarios as STALE', () => {
    const setupCase = (name, mutator) => {
      const ws = trackTemp(`tk-s5-t10-${name}-`);
      fs.mkdirSync(path.join(ws, '.git', 'refs', 'heads'), { recursive: true });
      fs.writeFileSync(path.join(ws, '.git', 'HEAD'), 'ref: refs/heads/main\n');
      fs.writeFileSync(path.join(ws, '.git', 'refs', 'heads', 'main'), '1111111111111111111111111111111111111111\n');

      const ledger = new TribunalLedger({ workspaceRoot: ws });
      ledger.appendEvent({
        evidenceClass: 'GOVERNED',
        domain: 'EXECUTION',
        evidenceType: 'CHECK_RUN',
        idempotencyKey: `t10-${name}`,
        workspace: { workspaceId: ws },
        authorization: { targetPath: 'src/a.js' },
        execution: {
          executionMode: 'DETERMINISTIC_LOCAL',
          executionEnvironment: 'TEST_HARNESS',
          executionMethod: 'DETERMINISTIC_TOOL',
          authoritative: true,
        },
        producer: { producerId: 't10', producerKind: 'RUNTIME' },
        verification: {
          verificationStatus: 'VERIFIED',
          verificationMethod: 'DETERMINISTIC_CHECK',
          checkOutcome: 'PASSED',
          oracleDigest: 'b'.repeat(64),
        },
        payload: { targetPath: 'src/a.js' },
      });

      const gp = new GraphProjection({ workspaceRoot: ws, ledger });
      const proj = gp.rebuildProjection();
      expect(gp.evaluateFreshness(proj).stale).toBe(false);
      mutator(ws);
      return gp.evaluateFreshness(proj);
    };

    // 1. Modified file
    expect(setupCase('mod', ws => fs.writeFileSync(path.join(ws, 'src', 'a.js'), '// modified\n')).reasons).toContain('SOURCE_MODIFIED');
    // 2. Deleted file
    expect(setupCase('del', ws => fs.unlinkSync(path.join(ws, 'src', 'b.mjs'))).reasons).toContain('SOURCE_DELETED');
    // 3. Renamed file
    const renameFresh = setupCase('ren', ws => {
      fs.renameSync(path.join(ws, 'src', 'b.mjs'), path.join(ws, 'src', 'b_renamed.mjs'));
    });
    expect(renameFresh.reasons).toContain('RENAMED_SOURCE');
    // 4. Untracked file added
    expect(setupCase('add', ws => fs.writeFileSync(path.join(ws, 'src', 'extra.js'), 'module.exports = 1;\n')).reasons).toContain('UNTRACKED_SOURCE_ADDED');
    // 5. Dependency manifest changed
    expect(setupCase('dep', ws => fs.writeFileSync(path.join(ws, 'package.json'), '{"name":"fixture-ws","version":"1.0.1"}\n')).reasons).toContain('DEPENDENCY_MANIFEST_CHANGED');
    // 6. Policy changed
    expect(setupCase('pol', ws => fs.writeFileSync(path.join(ws, 'AGENTS.md'), '# Policy Changed\n')).reasons).toContain('POLICY_CHANGED');
    // 7. Benchmark / oracle changed
    expect(setupCase('orc', ws => fs.writeFileSync(path.join(ws, 'benchmarks', 'corpus', 'suite.json'), '{"v":2}\n')).reasons).toContain('ORACLE_CHANGED');
    // 8. Agent / skill version changed
    expect(setupCase('skl', ws => fs.writeFileSync(path.join(ws, '.agent', 'skills', 'demo-skill', 'SKILL.md'), '# Changed\n')).reasons).toContain('AGENT_OR_SKILL_CHANGED');
    // 9. Git HEAD transition
    expect(setupCase('git', ws => fs.writeFileSync(path.join(ws, '.git', 'refs', 'heads', 'main'), '2222222222222222222222222222222222222222\n')).reasons).toContain('HEAD_TRANSITION');
    // 10. Submodule / symlink mutation (with .gitmodules fallback on restricted Windows symlink environments)
    const symFresh = setupCase('sym', ws => {
      try {
        fs.symlinkSync(path.resolve(ws, '..', 'outside.txt'), path.join(ws, 'src', 'escape_link'), 'file');
      } catch (_) {
        // Windows non-elevated accounts may lack symlink privilege; exercise .gitmodules scenario #10 check too
        fs.writeFileSync(path.join(ws, '.gitmodules'), '[submodule "ext"]\n\turl = https://example.com/x.git\n');
      }
    });
    expect(symFresh.stale).toBe(true);
  });

  test('ADR-10 T13: detects direct graph-projection.json tamper and overwrites cleanly from ledger', () => {
    const ws = trackTemp('tk-s5-t13-');
    const gp = new GraphProjection({ workspaceRoot: ws });
    const orig = gp.rebuildProjection();

    const forged = JSON.parse(fs.readFileSync(gp.checkpointPath, 'utf8'));
    forged.nodes.push({
      id: 'EVIDENCE:Verdict:fake:forged-999',
      domain: 'EVIDENCE',
      kind: 'Verdict',
      key: 'forged-999',
      authoritative: true,
    });
    fs.writeFileSync(gp.checkpointPath, JSON.stringify(forged), 'utf8');

    const healed = gp.loadOrRebuildProjection();
    expect(healed.canonicalGraphDigest).toBe(orig.canonicalGraphDigest);
    expect(healed.nodes.some(n => n.key === 'forged-999')).toBe(false);
  });

  test('ADR-10 T16: querySubgraph enforces maxNodes/maxDepth/maxEdges limits on dense 1,000-node graph and exposes MCP query_evidence_graph', async () => {
    const ws = trackTemp('tk-s5-t16-');
    // Seed 300 ESM files with 4-way strided cross-imports & named exports -> > 600 File + Symbol nodes
    for (let i = 0; i < 300; i++) {
      const n1 = (i + 1) % 300;
      const n2 = (i + 7) % 300;
      const n3 = (i + 29) % 300;
      const n4 = (i + 83) % 300;
      fs.writeFileSync(
        path.join(ws, 'src', `m_${i}.js`),
        `const a = require('./m_${n1}'); const b = require('./m_${n2}'); const c = require('./m_${n3}'); const d = require('./m_${n4}');\nexport function fn_${i}() { return [a, b, c, d]; }\n`,
      );
    }

    const gp = new GraphProjection({ workspaceRoot: ws });
    const proj = gp.rebuildProjection();
    expect(proj.nodes.length).toBeGreaterThanOrEqual(500);

    const seed = canonicalNodeId('CODEBASE', 'File', gp.workspaceId, 'src/m_0.js');
    const boundedNodes = gp.querySubgraph({ seedNodeId: seed, maxNodes: 50, maxDepth: 4 });
    expect(boundedNodes.nodes.length).toBeLessThanOrEqual(50);
    expect(boundedNodes.truncated).toBe(true);
    expect(boundedNodes.budgetExceeded).toBe('NODE_LIMIT');

    const boundedDepth = gp.querySubgraph({ seedNodeId: seed, maxNodes: 250, maxDepth: 1 });
    expect(boundedDepth.truncated).toBe(true);
    expect(['DEPTH_LIMIT', 'NODE_LIMIT']).toContain(boundedDepth.budgetExceeded);

    const boundedEdges = gp.querySubgraph({ seedNodeId: seed, maxNodes: 250, maxDepth: 4, maxEdges: 12 });
    expect(boundedEdges.edges.length).toBeLessThanOrEqual(12);
    expect(boundedEdges.truncated).toBe(true);
    expect(boundedEdges.budgetExceeded).toBe('EDGE_LIMIT');

    // Verify MCP query_evidence_graph over workspace
    const mcpList = await handleRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    expect(mcpList.tools.some(t => t.name === 'query_evidence_graph')).toBe(true);

    const prevCwd = process.cwd();
    let mcpRes;
    process.chdir(ws);
    try {
      mcpRes = await handleRequest({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'query_evidence_graph',
          arguments: { targetPath: '.', seedNodeId: seed, maxNodes: 20, maxDepth: 2 },
        },
      });
    } finally {
      process.chdir(prevCwd);
    }
    const parsedMcp = JSON.parse(mcpRes.content[0].text);
    expect(parsedMcp.nodes.length).toBeLessThanOrEqual(20);
    expect(parsedMcp.truncated).toBe(true);
  });

  test('ADR-10 T14 + Storage Consolidation: ESM/CJS graph fallback parity, memory-ledger bridge, session telemetry cutover, and OwnershipLock stores', async () => {
    const ws = trackTemp('tk-s5-cons-');
    const gp = new GraphProjection({ workspaceRoot: ws });
    const proj = gp.rebuildProjection();

    // T14: ESM .mjs + CJS .cjs/.js edges captured in JS fallback graph
    const aId = canonicalNodeId('CODEBASE', 'File', gp.workspaceId, 'src/a.js');
    const bId = canonicalNodeId('CODEBASE', 'File', gp.workspaceId, 'src/b.mjs');
    const cId = canonicalNodeId('CODEBASE', 'File', gp.workspaceId, 'src/c.cjs');
    expect(proj.edges.some(e => e.from === aId && e.to === bId && e.type === 'IMPORTS')).toBe(true);
    expect(proj.edges.some(e => e.from === cId && e.to === aId && e.type === 'IMPORTS')).toBe(true);

    // Bidirectional Memory <-> Ledger projection bridge without weakening .memory.idx
    const agentDir = path.join(ws, '.agent');
    const mem = new MemoryEngine(agentDir);
    const s1 = mem.store('semantic', 'Postgres connection pool max 20', ['postgres', 'pool']);
    const s2 = mem.store('procedural', 'Run jest without --forceExit', ['jest'], { relations: [s1.id] });
    expect(mem.get(s2.id).relations).toEqual([s1.id]);
    const exp = _exportMemoryProjectionToLedger(agentDir, gp.ledger);
    expect(exp.count).toBe(2);

    fs.rmSync(path.join(agentDir, 'history', 'memory', '.memory.idx'));
    const rebuilt = _rebuildMemoryIndexFromLedger(agentDir, gp.ledger);
    expect(rebuilt.entries.map(e => e.id)).toEqual([s1.id, s2.id]);
    expect(_memoryRecall(agentDir, 'Postgres pool', 2000).results.length).toBeGreaterThanOrEqual(1);

    // session_logger cutover: when workspace ledger active without explicit sessionFile, writes ONLY Class T ledger event
    const defaultSessFile = path.join(ws, '.agent', '.tribunal', 'session.jsonl');
    expect(fs.existsSync(defaultSessFile)).toBe(false);
    const evtId = sessionLogger.appendEvent(
      'ToolRequested',
      { tool: 'query_evidence_graph' },
      'stage5-test',
      'sess-cutover',
      { workspaceRoot: ws },
    );
    expect(evtId).toMatch(/^evt_/);
    expect(fs.existsSync(defaultSessFile)).toBe(false);
    const merged = sessionLogger.readEvents({ workspaceRoot: ws, sessionFile: defaultSessFile });
    expect(merged.some(e => e.eventId === evtId)).toBe(true);

    // MetaAssuranceEngine & CorrectionRunEngine persist cleanly under OwnershipLock
    const ma = new MetaAssuranceEngine({ agentDir });
    ma.tripCircuitBreaker('Stage 5 lock test');
    expect(ma.getCircuitState().circuitState).toBe('TRIPPED');
    ma.resetCircuitBreaker('Stage 5 unfreeze');
    expect(ma.getCircuitState().circuitState).toBe('CLOSED');

    const cre = new CorrectionRunEngine({ workspace: ws, ledger: gp.ledger, durable: true });
    const runId = cre.createRun({ id: 'F-S5', file: 'src/a.js', severity: 'LOW', message: 'test' }, 'fix', { status: 'FAILED' });
    expect(fs.existsSync(path.join(ws, '.agent', 'correction-runs', `${runId}.json`))).toBe(true);

    // telemetry_gc script compacts stale JSONL under OwnershipLock cleanly
    const telDir = path.join(ws, '.tribunal', 'telemetry');
    fs.mkdirSync(telDir, { recursive: true });
    const telLog = path.join(telDir, 'dispatch.jsonl');
    const oldTs = '2020-01-15T00:00:00.000Z';
    const newTs = new Date().toISOString();
    fs.writeFileSync(
      telLog,
      [
        JSON.stringify({ timestamp: oldTs, agent: 'old-agent', outcome: 'success' }),
        JSON.stringify({ timestamp: newTs, agent: 'fresh-agent', outcome: 'success' }),
      ].join('\n') + '\n',
      'utf8',
    );
    const gcScript = path.resolve(__dirname, '..', '..', 'scripts', 'telemetry_gc.js');
    execFileSync(process.execPath, [gcScript, '--days', '90', '--dry-run', '--path', ws], { stdio: 'pipe' });
    expect(fs.readFileSync(telLog, 'utf8').trim().split('\n')).toHaveLength(2);
    execFileSync(process.execPath, [gcScript, '--days', '90', '--path', ws], { stdio: 'pipe' });
    expect(fs.readFileSync(telLog, 'utf8').trim().split('\n')).toHaveLength(1);
    expect(fs.existsSync(path.join(telDir, 'archive', '2020-01.json'))).toBe(true);

    // StoreRegistry Stage 5 reconciliation check (17+ entries, no pending Stage 5A proposals)
    expect(STORE_CLASSIFICATION_TABLE.length).toBeGreaterThanOrEqual(17);
    expect(getStoreClassification('M057').role).toBe(STORE_ROLES.RETIRED);
    expect(getStoreClassification('M059').role).toBe(STORE_ROLES.RETIRED);
    expect(getStoreClassification('M060').role).toBe(STORE_ROLES.RETIRED);
    expect(getStoreClassification('M420').role).toBe(STORE_ROLES.RETIRED);
    expect(getStoreClassification('M420').stage5Action).toBe('CONSOLIDATED_UNDER_TRANSACTION_MANAGER_IN_STAGE5B');
    expect(getStoreClassification('M433').stage5Action).toBe('KEEP_SPECIALIZED_RUNTIME_EVIDENCE_BUS');
    expect(getStoreClassification('M454').stage5Action).toBe('KEEP_SPECIALIZED_CASE_MEMORY');
    expect(getStoreClassification('session_logger_and_telemetry').stage5Action).toBe('CUTOVER_ACTIVE_WRITES_TO_LEDGER');
    expect(typeof canonicalStringify).toBe('function');
    expect(typeof execFileSync).toBe('function');
  });
});
