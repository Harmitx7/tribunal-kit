'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const {
  resolveMonotonicImpactTier,
  evaluateDecision,
} = require('../../src/system1/decision_engine');
const { classifyImpact } = require('../../.agent/scripts/impact_classifier');
const { cmdImpactTier, cmdDagSchedule } = require('../../src/commands/native');
const {
  _memoryStore,
  _memoryRecall,
  _memoryGc,
  _memoryStats,
  _generateProjection,
} = require('../../src/commands/memory');
const { MemoryEngine } = require('../../src/commands/memory');
const { parseFile } = require('../../.agent/scripts/graph_builder');
const { buildSemanticGraph } = require('../../src/mcp/semantic_graph');

const REPO_ROOT = path.resolve(__dirname, '../..');
const WRAPPER_PATH = path.join(REPO_ROOT, 'bin', 'wrapper.js');

function runNode(args, cwd = REPO_ROOT, extraEnv = {}) {
  try {
    const stdout = execFileSync(process.execPath, args, {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: err.stdout ? String(err.stdout) : '',
      stderr: err.stderr ? String(err.stderr) : '',
    };
  }
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

describe('Phase 1.2 Canonical Contract Hardening (Workstream B)', () => {
  const tempDirs = [];

  function makeTempDir(prefix) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterAll(() => {
    for (const dir of tempDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup
      }
    }
  });

  describe('B1 & B2: Decision Engine Non-Object & Null Contracts', () => {
    test('resolveMonotonicImpactTier preserves documented null/undefined compatibility while failing closed on malformed non-object inputs', () => {
      // Explicit compatibility contract verified in full_spectrum_adversarial_chaos.test.js#L254
      expect(resolveMonotonicImpactTier(null)).toBe(0);
      expect(resolveMonotonicImpactTier(undefined)).toBe(0);
      expect(resolveMonotonicImpactTier()).toBe(0);

      // Non-null malformed non-plain-object inputs must fail closed to Tier 3 like classifyImpact
      for (const malformed of ['bad-input', 42, true, ['src/auth.js'], new Date()]) {
        expect(resolveMonotonicImpactTier(malformed)).toBe(3);
        expect(classifyImpact(malformed).tier).toBe(3);
      }
    });

    test('evaluateDecision fails closed to structured Tier 3 without TypeError on null and malformed inputs', () => {
      for (const badInput of [null, 'bad-input', 42, true, ['src/auth.js'], new Date(), undefined]) {
        const decision = evaluateDecision(badInput);
        expect(decision).toBeDefined();
        expect(decision.decision_id).toMatch(/^DEC-\d+-[a-f0-9]+$/);
        expect(decision.timestamp).toBeDefined();
        expect(decision.tier).toBe(3);
        expect(decision.tier_name).toBe('Full Gauntlet');
        expect(decision.routing).toBe('FULL_TRIBUNAL');
        expect(decision.socratic_gate).toBe('required');
        expect(decision.reviewers.total_selected).toBeGreaterThanOrEqual(1);
        expect(
          decision.explanation.monotonic_safeguards_applied.some(s =>
            s.toLowerCase().includes('tier 3'),
          ),
        ).toBe(true);
      }
    });
  });

  describe('B3: Impact-Tier Empty Context Fail-Closed Quarantine', () => {
    test('wrapper and cmdImpactTier fail closed on empty CLI context while impact-tier remains quarantined', async () => {
      const wrapRes = runNode([WRAPPER_PATH, 'impact-tier']);
      expect(wrapRes.status).toBe(0);
      const parsed = JSON.parse(wrapRes.stdout.trim());
      expect(parsed.tier).toBe(3);
      expect(parsed.fail_closed).toBe(true);

      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        await expect(cmdImpactTier(['node', 'tk', 'impact-tier'], true)).resolves.toBe(true);
        const directPayload = JSON.parse(logSpy.mock.calls.at(-1)[0]);
        expect(directPayload.tier).toBe(3);
        expect(directPayload.fail_closed).toBe(true);
      } finally {
        logSpy.mockRestore();
        errSpy.mockRestore();
      }
    });
  });

  describe('B4: .memory.idx Per-Entry Schema & Corrupt Preservation', () => {
    const invalidPayloads = [
      JSON.stringify({ version: 1, entries: ['bad'], next_id: 2 }),
      JSON.stringify({ version: 1, entries: [null], next_id: 2 }),
      JSON.stringify({
        version: 1,
        entries: [{ id: 'not-a-number', memory_type: 'semantic', content: 'ok', tags: [], created_at: '1Z' }],
        next_id: 2,
      }),
      JSON.stringify({
        version: 1,
        entries: [{ id: 1, memory_type: 'hallucinated', content: 'ok', tags: [], created_at: '1Z' }],
        next_id: 2,
      }),
      JSON.stringify({
        version: 1,
        entries: [{ id: 1, memory_type: 'semantic', content: 123, tags: [], created_at: '1Z' }],
        next_id: 2,
      }),
      JSON.stringify({
        version: 1,
        entries: [{ id: 1, memory_type: 'semantic', content: 'ok', tags: 'bad-tags', created_at: '1Z' }],
        next_id: 2,
      }),
      JSON.stringify({
        version: 1,
        entries: [{ id: 1, memory_type: 'semantic', content: 'ok', tags: ['a', 42], created_at: '1Z' }],
        next_id: 2,
      }),
      JSON.stringify({
        version: 1,
        entries: [{ id: 1, memory_type: 'semantic', content: 'ok', tags: [], created_at: '' }],
        next_id: 2,
      }),
      JSON.stringify({ version: 0, entries: [], next_id: 1 }),
      JSON.stringify({ version: 1, entries: [], next_id: -5 }),
    ];

    test('src/commands/memory.js rejects malformed .memory.idx elements across all ops and preserves bytes', () => {
      const ws = makeTempDir('tk-mem-elem-');
      const agentDir = path.join(ws, '.agent');
      const memDir = path.join(agentDir, 'history', 'memory');
      fs.mkdirSync(memDir, { recursive: true });
      const idxPath = path.join(memDir, '.memory.idx');
      const projPath = path.join(memDir, 'MEMORY.md');
      fs.writeFileSync(projPath, '# Preserved\n', 'utf8');
      const projHash = sha256File(projPath);

      for (const payload of invalidPayloads) {
        fs.writeFileSync(idxPath, payload, 'utf8');
        const beforeHash = sha256File(idxPath);

        expect(() => _memoryStats(agentDir)).toThrow(/Invalid memory index schema/i);
        expect(() => _memoryRecall(agentDir, 'ok', 500)).toThrow(/Invalid memory index schema/i);
        expect(() => _memoryGc(agentDir)).toThrow(/Invalid memory index schema/i);
        expect(() => _generateProjection(agentDir)).toThrow(/Invalid memory index schema/i);
        expect(() => _memoryStore(agentDir, 'semantic', 'should fail', ['x'], null)).toThrow(
          /Invalid memory index schema/i,
        );

        expect(sha256File(idxPath)).toBe(beforeHash);
        expect(sha256File(projPath)).toBe(projHash);
        expect(
          fs.readdirSync(memDir).filter(f => f.endsWith('.tmp') || f.endsWith('.lock')),
        ).toEqual([]);
      }
    });

    test('MemoryEngine in src/commands/memory.js fails closed on corrupt JSON and invalid entry schemas without wiping index', () => {
      const ws = makeTempDir('tk-memeng-elem-');
      const agentDir = path.join(ws, '.agent');
      const memDir = path.join(agentDir, 'history', 'memory');
      fs.mkdirSync(memDir, { recursive: true });
      const idxPath = path.join(memDir, '.memory.idx');
      const engine = new MemoryEngine(agentDir);

      try {
        const corrupt = '{ "version": 1, "entries": [ BROKEN';
        fs.writeFileSync(idxPath, corrupt, 'utf8');
        const corruptHash = sha256File(idxPath);
        expect(() => engine.loadIndex()).toThrow(/Corrupted memory index/i);
        expect(() => engine.store('semantic', 'do not overwrite')).toThrow(/Corrupted memory index/i);
        expect(sha256File(idxPath)).toBe(corruptHash);

        for (const payload of invalidPayloads.slice(0, 4)) {
          fs.writeFileSync(idxPath, payload, 'utf8');
          const badHash = sha256File(idxPath);
          expect(() => engine.loadIndex()).toThrow(/Invalid memory index schema/i);
          expect(() => engine.stats()).toThrow(/Invalid memory index schema/i);
          expect(sha256File(idxPath)).toBe(badHash);
        }
      } finally {
        engine.close();
      }
    });
  });

  describe('B5: Graph Extraction of export async function Declarations', () => {
    test('parseFile and buildSemanticGraph achieve 1.00 export recall including export async function', async () => {
      const parsed = parseFile([
        'export async function mjsHelper() { return 1; }',
        'export default async function mjsMain() { return 2; }',
        'export default async function () { return 3; }',
      ].join('\n'));
      expect(parsed.exports).toContain('mjsHelper');
      expect(parsed.exports).toContain('mjsMain');
      expect(parsed.exports).not.toContain('async');
      expect(parsed.exports).not.toContain('function');

      const ws = makeTempDir('tk-graph-async-');
      fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
      fs.writeFileSync(
        path.join(ws, 'src', 'helper.mjs'),
        'export async function mjsHelper() { return 42; }\nexport const helperConst = 1;\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(ws, 'src', 'esm_mod.js'),
        "import { mjsHelper } from './helper.mjs';\nexport function runApp() { return mjsHelper(); }\n",
        'utf8',
      );

      const res = await buildSemanticGraph(ws);
      expect(res.success).toBe(true);
      expect(res.engine).toBe('js-fallback');
      const graph = JSON.parse(fs.readFileSync(res.graph_path, 'utf8'));
      const helperNode = graph.nodes.find(n => n.file_path.endsWith('/helper.mjs'));
      expect(helperNode).toBeDefined();
      expect(helperNode.exports).toEqual(expect.arrayContaining(['mjsHelper', 'helperConst']));
    });
  });

  describe('B6: DAG Scheduler --quiet Flag & CLI Parity', () => {
    test('wrapper dag-schedule accepts --quiet on valid and cyclic graphs and preserves exit parity', () => {
      const validTasks = JSON.stringify([
        { id: 'a', dependencies: [] },
        { id: 'b', dependencies: ['a'] },
      ]);
      const validQuiet = runNode([WRAPPER_PATH, 'dag-schedule', '--tasks', validTasks, '--quiet']);
      expect(validQuiet.status).toBe(0);
      const validJson = JSON.parse(validQuiet.stdout.trim());
      expect(validJson.success).toBe(true);
      expect(validJson.total_waves).toBe(2);
      expect(validJson.is_cyclic).toBe(false);

      const cyclicTasks = JSON.stringify([
        { id: 'a', dependencies: ['b'] },
        { id: 'b', dependencies: ['a'] },
      ]);
      const cyclicQuiet = runNode([
        WRAPPER_PATH,
        'dag-schedule',
        '--tasks',
        cyclicTasks,
        '--quiet',
      ]);
      expect(cyclicQuiet.status).toBe(0);
      expect(cyclicQuiet.stderr).toBe('');
      const cyclicJson = JSON.parse(cyclicQuiet.stdout.trim());
      expect(cyclicJson.success).toBe(false);
      expect(cyclicJson.is_cyclic).toBe(true);

      const missingDep = runNode([
        WRAPPER_PATH,
        'dag-schedule',
        '--tasks',
        JSON.stringify([{ id: 'x', dependencies: ['missing'] }]),
        '--quiet',
      ]);
      expect(missingDep.status).toBe(1);

      expect(
        cmdDagSchedule(['node', 'tk', 'dag-schedule', '--tasks', validTasks, '--quiet'], true),
      ).toBe(true);
    });
  });
});
