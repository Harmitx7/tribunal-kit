'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { parseFile, extractGraph } = require('../../.agent/scripts/graph_builder');
const { buildSemanticGraphJs } = require('../../src/mcp/semantic_graph');
const {
  GraphProjection,
  GRAPH_EXTENSIONS,
  canonicalNodeId,
  readGitHeadState,
} = require('../../src/graph/projection');
const { TribunalLedger } = require('../../src/evidence/ledger');
const { writeFileAtomic } = require('../../src/utils/ownership_lock');

const FIXTURE_ROOT = path.resolve(__dirname, '../fixtures/stage6_graph_corpus');
const FIXTURE_CLEAN = path.join(FIXTURE_ROOT, 'clean');
const FIXTURE_MALFORMED = path.join(FIXTURE_ROOT, 'malformed');
const ORACLE_PATH = path.join(FIXTURE_ROOT, 'oracle_expected.json');
const SCRATCH_TARGET_DIR =
  'C:/Users/sunrise/.gemini/antigravity/brain/1cdff6b6-6686-4ee6-8e8d-d9cd79de9672/scratch/rust-target-graph';

function makeTempDir(prefix = 'tk-rcd12-') {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function copyDirSync(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, ent.name);
    const destPath = path.join(dest, ent.name);
    if (ent.isDirectory()) {
      copyDirSync(srcPath, destPath);
    } else if (ent.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function resolveRustCandidateBinary() {
  const ext = process.platform === 'win32' ? '.exe' : '';
  const candidates = [
    process.env.TRIBUNAL_STAGE6_GRAPH_BIN,
    path.join(SCRATCH_TARGET_DIR, 'debug', `tribunal-core${ext}`),
    path.join(SCRATCH_TARGET_DIR, 'release', `tribunal-core${ext}`),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function expectedEdgesFromOracleNodes(oracleNodes) {
  const edges = [];
  for (const node of oracleNodes) {
    for (const ri of node.resolved_imports || []) {
      const kind =
        ri.status === 'resolved'
          ? 'internal'
          : ri.status === 'unresolved'
            ? 'unresolved'
            : 'external';
      edges.push({
        from: node.file_path,
        to: ri.target || null,
        specifier: ri.specifier,
        kind,
        resolved: ri.status === 'resolved',
      });
    }
  }
  edges.sort((a, b) => {
    const ka = `${a.from}\0${a.to || ''}\0${a.specifier}\0${a.kind}`;
    const kb = `${b.from}\0${b.to || ''}\0${b.specifier}\0${b.kind}`;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  return edges;
}

function assertGraphMatchesCleanOracle(graph, oracleClean) {
  const byPath = new Map(graph.nodes.map(n => [n.file_path, n]));
  for (const excludedPath of oracleClean.excluded_paths) {
    expect(byPath.has(excludedPath)).toBe(false);
  }
  expect(graph.nodes).toEqual(oracleClean.nodes);
  expect(graph.edges).toEqual(expectedEdgesFromOracleNodes(oracleClean.nodes));
  expect(graph.cycles).toEqual(oracleClean.cycles);
  expect(graph.diagnostics).toEqual([]);
}

function assertGraphMatchesMalformedOracle(graph, oracleMalformed) {
  const byPath = new Map(graph.nodes.map(n => [n.file_path, n]));
  expect(graph.nodes.map(n => n.file_path)).toEqual(oracleMalformed.nodes.map(n => n.file_path));

  for (const expected of oracleMalformed.nodes) {
    const actual = byPath.get(expected.file_path);
    expect(actual).toBeDefined();
    expect(actual.language).toBe(expected.language);
    expect(actual.imports).toEqual(expected.imports);
    expect(actual.exports).toEqual(expected.exports);
    expect(actual.functions).toEqual(expected.functions);
    expect(actual.resolved_imports).toEqual(expected.resolved_imports);
    if (expected.min_parse_errors > 0) {
      expect(actual.parse_errors.length).toBeGreaterThanOrEqual(expected.min_parse_errors);
    } else {
      expect(actual.parse_errors).toEqual([]);
    }
    for (const badImp of expected.forbidden_imports || []) {
      expect(actual.imports).not.toContain(badImp);
    }
    for (const badExp of expected.forbidden_exports || []) {
      expect(actual.exports).not.toContain(badExp);
    }
  }
}

function appendCheckEvent(ledger, workspaceRoot, { eventId, targetPath = 'src/a.js', supersedesEventIds = [] }) {
  return ledger.appendEvent({
    evidenceClass: 'GOVERNED',
    domain: 'EXECUTION',
    evidenceType: 'CHECK_RUN',
    idempotencyKey: `key-${eventId}`,
    workspace: { workspaceId: workspaceRoot },
    authorization: { targetPath },
    execution: {
      executionMode: 'DETERMINISTIC_LOCAL',
      executionEnvironment: 'TEST_HARNESS',
      executionMethod: 'DETERMINISTIC_TOOL',
      authoritative: true,
    },
    producer: { producerId: 'rc-test', producerKind: 'RUNTIME' },
    verification: {
      verificationStatus: 'VERIFIED',
      verificationMethod: 'DETERMINISTIC_CHECK',
      checkOutcome: 'PASSED',
      oracleDigest: 'a'.repeat(64),
    },
    supersession: supersedesEventIds.length > 0 ? { supersedesEventIds } : undefined,
    payload: { targetPath },
  });
}

function seedFreshnessWorkspace(ws, { initGit = true } = {}) {
  fs.mkdirSync(path.join(ws, 'src', 'execution'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'src', 'evaluation', 'nested'), { recursive: true });
  fs.mkdirSync(path.join(ws, '.agent', 'rules', 'nested'), { recursive: true });
  fs.mkdirSync(path.join(ws, '.agent', 'agents', 'nested'), { recursive: true });
  fs.mkdirSync(path.join(ws, '.agent', 'skills', 'demo', 'deep'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'benchmarks', 'corpus', 'nested'), { recursive: true });

  fs.writeFileSync(path.join(ws, 'package.json'), '{"name":"fresh-ws","version":"1.0.0"}\n');
  fs.writeFileSync(path.join(ws, 'AGENTS.md'), '# Policy\n');
  fs.writeFileSync(path.join(ws, 'src', 'execution', 'resolution_policy.js'), 'module.exports = { v: 1 };\n');
  fs.writeFileSync(path.join(ws, 'src', 'execution', 'write_policy_engine.js'), 'module.exports = { mode: "strict" };\n');
  fs.writeFileSync(
    path.join(ws, 'tsconfig.json'),
    '{\n  "compilerOptions": {\n    "baseUrl": ".",\n    "paths": { "@lib/*": ["src/*"] }\n  }\n}\n',
  );
  fs.writeFileSync(path.join(ws, '.agent', 'rules', 'nested', 'rule.md'), '# Rule\n');
  fs.writeFileSync(path.join(ws, '.agent', 'agents', 'nested', 'agent.md'), '# Agent\n');
  fs.writeFileSync(path.join(ws, '.agent', 'skills', 'demo', 'deep', 'SKILL.md'), '# Deep Skill\n');
  fs.writeFileSync(path.join(ws, '.agent', 'skills', 'demo', 'deep', 'tool.js'), 'module.exports = () => 1;\n');
  fs.writeFileSync(path.join(ws, 'benchmarks', 'corpus', 'nested', 'case.json'), '{"id":1}\n');
  fs.writeFileSync(path.join(ws, 'src', 'evaluation', 'nested', 'eval.js'), 'module.exports = { ok: true };\n');

  // Graph with transitive imports a -> b -> c plus multi-language files
  fs.writeFileSync(path.join(ws, 'src', 'a.js'), "const b = require('./b');\nmodule.exports = { a: b };\n");
  fs.writeFileSync(path.join(ws, 'src', 'b.js'), "const c = require('@lib/c');\nmodule.exports = { b: c };\n");
  fs.writeFileSync(path.join(ws, 'src', 'c.js'), 'module.exports = { c: 42 };\n');
  fs.writeFileSync(path.join(ws, 'src', 'mod.py'), 'def py_ok():\n    return 1\n');
  fs.writeFileSync(path.join(ws, 'src', 'lib.rs'), 'pub const fn rs_ok() -> u32 { 1 }\n');
  fs.writeFileSync(path.join(ws, 'src', 'main.go'), 'package main\nfunc GoOk() {}\n');

  if (initGit) {
    fs.mkdirSync(path.join(ws, '.git', 'refs', 'heads'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    fs.writeFileSync(path.join(ws, '.git', 'refs', 'heads', 'main'), '1111111111111111111111111111111111111111\n');
  }
}

describe('RC-D1 & RC-D2 — Independent Graph Oracle, Parity Fixes & Freshness Guarantees', () => {
  const tempDirs = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // best-effort cleanup
      }
    }
  });

  describe('RC-D1 — Independent Oracle & Multi-Engine Parity', () => {
    test('JS buildSemanticGraphJs and Rust candidate (if present) match independent oracle_expected.json on clean & malformed corpora', () => {
      const oracle = JSON.parse(fs.readFileSync(ORACLE_PATH, 'utf8'));

      const wsCleanJs = makeTempDir('tk-d1-clean-js-');
      const wsBadJs = makeTempDir('tk-d1-bad-js-');
      tempDirs.push(wsCleanJs, wsBadJs);
      copyDirSync(FIXTURE_CLEAN, wsCleanJs);
      copyDirSync(FIXTURE_MALFORMED, wsBadJs);

      const jsCleanSummary = buildSemanticGraphJs(wsCleanJs);
      expect(jsCleanSummary.success).toBe(true);
      expect(jsCleanSummary.partial).toBe(false);
      expect(jsCleanSummary.parse_errors).toBe(0);
      const jsCleanGraph = JSON.parse(fs.readFileSync(jsCleanSummary.graph_path, 'utf8'));
      assertGraphMatchesCleanOracle(jsCleanGraph, oracle.clean);

      const jsBadSummary = buildSemanticGraphJs(wsBadJs);
      expect(jsBadSummary.success).toBe(true);
      expect(jsBadSummary.partial).toBe(true);
      expect(jsBadSummary.parse_errors).toBeGreaterThanOrEqual(2);
      const jsBadGraph = JSON.parse(fs.readFileSync(jsBadSummary.graph_path, 'utf8'));
      assertGraphMatchesMalformedOracle(jsBadGraph, oracle.malformed);

      const rustBin = resolveRustCandidateBinary();
      if (!rustBin) {
        if (process.env.TRIBUNAL_REQUIRE_NATIVE_PARITY === '1') {
          throw new Error('TRIBUNAL_STAGE6_GRAPH_BIN missing for RC-D1 oracle test');
        }
        return;
      }

      const wsCleanRs = makeTempDir('tk-d1-clean-rs-');
      const wsBadRs = makeTempDir('tk-d1-bad-rs-');
      tempDirs.push(wsCleanRs, wsBadRs);
      copyDirSync(FIXTURE_CLEAN, wsCleanRs);
      copyDirSync(FIXTURE_MALFORMED, wsBadRs);

      const rsCleanExec = spawnSync(rustBin, ['graph', wsCleanRs], { encoding: 'utf8', timeout: 30000 });
      expect(rsCleanExec.status).toBe(0);
      const rsCleanSummary = JSON.parse(rsCleanExec.stdout.trim());
      expect(rsCleanSummary.engine).toBe('rust-native');
      const rsCleanGraph = JSON.parse(fs.readFileSync(rsCleanSummary.graph_path, 'utf8'));
      assertGraphMatchesCleanOracle(rsCleanGraph, oracle.clean);

      const rsBadExec = spawnSync(rustBin, ['graph', wsBadRs], { encoding: 'utf8', timeout: 30000 });
      expect(rsBadExec.status).toBe(0);
      const rsBadSummary = JSON.parse(rsBadExec.stdout.trim());
      expect(rsBadSummary.engine).toBe('rust-native');
      const rsBadGraph = JSON.parse(fs.readFileSync(rsBadSummary.graph_path, 'utf8'));
      assertGraphMatchesMalformedOracle(rsBadGraph, oracle.malformed);
    });

    test('GraphProjection routes _collectCodebaseGraph through shared extractors/resolvers and matches oracle_expected.json', () => {
      const oracle = JSON.parse(fs.readFileSync(ORACLE_PATH, 'utf8'));
      const ws = makeTempDir('tk-d1-proj-');
      tempDirs.push(ws);
      copyDirSync(FIXTURE_CLEAN, ws);

      const gp = new GraphProjection({ workspaceRoot: ws });
      const proj = gp.rebuildProjection();

      const codebaseFiles = proj.nodes
        .filter(n => n.domain === 'CODEBASE' && n.kind === 'File')
        .map(n => n.key)
        .sort();
      const expectedFilePaths = oracle.clean.nodes.map(n => n.file_path).sort();
      expect(codebaseFiles).toEqual(expectedFilePaths);

      for (const excludedPath of oracle.clean.excluded_paths) {
        expect(codebaseFiles).not.toContain(excludedPath);
      }

      // No wildcard Symbol nodes ('*@Symbol') should be materialized from barrel re-exports
      const symNodes = proj.nodes.filter(n => n.domain === 'CODEBASE' && n.kind === 'Symbol');
      expect(symNodes.some(n => n.label === '*')).toBe(false);

      // Verify every oracle exported symbol (excluding '*') and resolved IMPORTS edge exists in projection
      const nodeIdSet = new Set(proj.nodes.map(n => n.id));
      const importPairs = new Set(
        proj.edges.filter(e => e.type === 'IMPORTS').map(e => `${e.from}->${e.to}`),
      );
      const exportPairs = new Set(
        proj.edges.filter(e => e.type === 'EXPORTS').map(e => `${e.from}->${e.to}`),
      );

      for (const expectedNode of oracle.clean.nodes) {
        const fromId = canonicalNodeId('CODEBASE', 'File', gp.workspaceId, expectedNode.file_path);
        expect(nodeIdSet.has(fromId)).toBe(true);
        for (const expName of expectedNode.exports) {
          if (expName === '*') continue;
          const symId = canonicalNodeId(
            'CODEBASE',
            'Symbol',
            gp.workspaceId,
            `${expectedNode.file_path}#${expName}@Symbol`,
          );
          expect(nodeIdSet.has(symId)).toBe(true);
          expect(exportPairs.has(`${fromId}->${symId}`)).toBe(true);
        }
        for (const ri of expectedNode.resolved_imports) {
          if (ri.status === 'resolved' && ri.target) {
            const toId = canonicalNodeId('CODEBASE', 'File', gp.workspaceId, ri.target);
            expect(importPairs.has(`${fromId}->${toId}`)).toBe(true);
          }
        }
      }

      // Freshness immediately after clean rebuild must NOT emit false UNTRACKED_SOURCE_ADDED for .py/.rs/.go/.tsx
      const fresh = gp.evaluateFreshness(proj);
      expect(fresh.stale).toBe(false);
      expect(fresh.reasons).toEqual([]);
      expect(fresh.freshnessMode).toBe('FULL_VERIFIED');
      expect(fresh.advisory).toBe(false);
      expect(fresh.unverified).toBe(false);
    });

    test('JS parseFile & extractGraph fix BOM, export/decorator/CJS/TSX/ASI edge cases and shared resolution bugs', () => {
      // Security input validation in semantic_graph & atomic write
      expect(() => buildSemanticGraphJs('')).toThrow(/Invalid graph target path/i);
      expect(() => buildSemanticGraphJs('bad\0path')).toThrow(/Invalid graph target path/i);
      const tmpAtomic = makeTempDir('tk-d1-atomic-');
      tempDirs.push(tmpAtomic);
      expect(() =>
        writeFileAtomic(path.join(tmpAtomic, 'CON.json'), '{}', { containmentRoot: tmpAtomic }),
      ).toThrow(/reserved/i);

      // UTF-8 BOM across JS, Py, Rust, Go
      expect(parseFile('\uFEFFimport { a } from "./a";\nexport const b = a;', 'bom.ts')).toMatchObject({
        imports: ['./a'],
        exports: ['b'],
      });
      expect(parseFile('\uFEFFfrom . import sib\ndef run(): pass', 'bom.py')).toMatchObject({
        imports: ['.sib'],
        exports: ['run'],
        functions: ['run'],
      });
      expect(
        parseFile('\uFEFFpub const unsafe fn u() {}\npub static mut G: i32 = 0;', 'lib.rs'),
      ).toMatchObject({
        exports: ['G', 'u'],
        functions: ['u'],
      });
      expect(
        parseFile('\uFEFFpackage main\nconst (\n  First = 1 +\n    2\n  Second = \'x\'\n)', 'main.go'),
      ).toMatchObject({
        exports: ['First', 'Second'],
      });

      // TS legacy export @dec class & export default @dec class & export = ident & object keys
      expect(
        parseFile(
          [
            'export @sealed class AfterExportDec {}',
            'export default @sealed class DefaultAfterExportDec {}',
            'const obj = { import: 1, export: 2 };',
            'const x = { delete: 8 }.delete / 2;',
            'import { bad } "./missing-from";',
            'export 123;',
            'export * as "lit" from "./reexp";',
            'const v = 1\nfunction afterAsi() {}',
            'const = 1;',
          ].join('\n'),
          'edge.ts',
        ),
      ).toMatchObject({
        imports: ['./reexp'],
        exports: ['AfterExportDec', 'DefaultAfterExportDec', 'lit'],
        functions: ['afterAsi'],
      });

      // TS export = namedIdent vs i = j
      expect(parseFile('const api = { x: 1 };\nexport = api;', 'assign_ident.cts')).toMatchObject({
        exports: ['api'],
      });
      expect(parseFile('module.exports = async function asyncMain() { return require("./dep"); };', 'async_cjs.cjs')).toMatchObject({
        imports: ['./dep'],
        exports: ['asyncMain'],
        functions: ['asyncMain'],
      });

      // TSX <T extends Foo>(x: T) => x without swallowing JSX
      expect(
        parseFile(
          'export const fn = <T extends object>(x: T) => x;\nexport function Card() { return <div>ok</div>; }',
          'comp.tsx',
        ),
      ).toMatchObject({
        exports: ['Card', 'fn'],
        functions: ['Card', 'fn'],
        parseErrors: [],
      });

      // Shared tsconfig array extends + BOM tsconfig.json + nested .gitignore + symlinked root .gitignore ignored
      const ws = makeTempDir('tk-d1-shared-');
      const outside = makeTempDir('tk-d1-outside-');
      tempDirs.push(ws, outside);
      fs.mkdirSync(path.join(ws, 'packages', 'lib'), { recursive: true });
      fs.mkdirSync(path.join(ws, 'apps', 'sub', 'src'), { recursive: true });
      fs.writeFileSync(
        path.join(ws, 'tsconfig.base.json'),
        '\uFEFF{ "compilerOptions": { "paths": { "@p/*": ["packages/*"] } } }',
      );
      fs.writeFileSync(
        path.join(ws, 'apps', 'sub', 'tsconfig.json'),
        '{ "extends": ["../../tsconfig.base.json"] }',
      );
      fs.writeFileSync(path.join(ws, 'packages', 'lib', 'ok.ts'), 'export const p = 1;\n');
      fs.writeFileSync(
        path.join(ws, 'apps', 'sub', 'src', 'use.ts'),
        "import { p } from '@p/lib/ok';\nexport const r = p;\n",
      );
      fs.writeFileSync(path.join(outside, 'outside.gitignore'), '*.ts\n');
      let rootGitIgnoreLinked = false;
      try {
        fs.symlinkSync(
          path.join(outside, 'outside.gitignore'),
          path.join(ws, '.gitignore'),
          'file',
        );
        rootGitIgnoreLinked = true;
      } catch {
        rootGitIgnoreLinked = false;
      }

      const { graph } = extractGraph(ws);
      const useNode = graph.nodes.find(n => n.file_path === 'apps/sub/src/use.ts');
      if (rootGitIgnoreLinked) {
        // Symlinked escaping .gitignore MUST NOT suppress valid source files
        expect(useNode).toBeDefined();
      }
      expect(useNode.resolved_imports).toEqual([
        { specifier: '@p/lib/ok', target: 'packages/lib/ok.ts', status: 'resolved' },
      ]);
    });
  });

  describe('RC-D2 — Advisory Fast Stat vs Full Verified Freshness & Rebuild Perf', () => {
    test('evaluateFreshness vs evaluateFreshnessFast metadata contracts and immutability of cached projection', () => {
      const ws = makeTempDir('tk-d2-modes-');
      tempDirs.push(ws);
      seedFreshnessWorkspace(ws);

      const gp = new GraphProjection({ workspaceRoot: ws });
      const proj = gp.rebuildProjection();
      const cachedStatusesBefore = proj.nodes.map(n => n.freshnessStatus);

      const fullFresh = gp.evaluateFreshness(proj);
      expect(fullFresh.freshnessMode).toBe('FULL_VERIFIED');
      expect(fullFresh.advisory).toBe(false);
      expect(fullFresh.unverified).toBe(false);
      expect(fullFresh.stale).toBe(false);

      const fastFresh = gp.evaluateFreshnessFast(proj, { targetFile: 'src/a.js' });
      expect(fastFresh.freshnessMode).toBe('ADVISORY_FAST_STAT');
      expect(fastFresh.advisory).toBe(true);
      expect(fastFresh.unverified).toBe(true);
      expect(fastFresh.stale).toBe(false);

      // Modify src/c.js (transitive dependency of src/a.js) and query a.js
      fs.writeFileSync(path.join(ws, 'src', 'c.js'), 'module.exports = { c: 99 };\n');

      const fullStale = gp.evaluateFreshness(proj);
      expect(fullStale.freshnessMode).toBe('FULL_VERIFIED');
      expect(fullStale.advisory).toBe(false);
      expect(fullStale.unverified).toBe(false);
      expect(fullStale.stale).toBe(true);
      expect(fullStale.reasons).toContain('SOURCE_MODIFIED');

      // Shared _cachedProjection.nodes must NOT be mutated in-place by freshness checks
      expect(proj.nodes.map(n => n.freshnessStatus)).toEqual(cachedStatusesBefore);
      expect(gp._cachedProjection.nodes.map(n => n.freshnessStatus)).toEqual(cachedStatusesBefore);

      // querySubgraph returns stale status on returned clone without mutating cached projection
      const subRes = gp.querySubgraph({ targetFile: 'src/c.js' });
      expect(subRes.freshness.freshnessMode).toBe('ADVISORY_FAST_STAT');
      expect(subRes.freshness.advisory).toBe(true);
      expect(subRes.freshness.unverified).toBe(true);
      expect(subRes.freshness.stale).toBe(true);
      const returnedC = subRes.nodes.find(n => n.key === 'src/c.js');
      expect(returnedC.freshnessStatus).toBe('STALE');
      expect(proj.nodes.map(n => n.freshnessStatus)).toEqual(cachedStatusesBefore);

      // Revert src/c.js -> projection reports fresh again cleanly
      fs.writeFileSync(path.join(ws, 'src', 'c.js'), 'module.exports = { c: 42 };\n');
      const fullAfterRevert = gp.evaluateFreshness(proj);
      expect(fullAfterRevert.stale).toBe(false);
      const subAfterRevert = gp.querySubgraph({ targetFile: 'src/c.js', forceFreshness: true });
      expect(subAfterRevert.freshness.freshnessMode).toBe('FULL_VERIFIED');
      expect(subAfterRevert.freshness.stale).toBe(false);
      expect(subAfterRevert.nodes.find(n => n.key === 'src/c.js').freshnessStatus).toBe('FRESH');
    });

    test('detects transitive targetFile changes, nested .agent/{rules,agents,skills}/corpus/eval mutations, write_policy_engine, and tsconfig changes in BOTH fast & full modes', () => {
      const checkBoth = (label, mutator, expectedReason, queryTarget = 'src/a.js') => {
        const ws = makeTempDir(`tk-d2-${label}-`);
        tempDirs.push(ws);
        seedFreshnessWorkspace(ws);
        const gp = new GraphProjection({ workspaceRoot: ws });
        const proj = gp.rebuildProjection();

        mutator(ws);

        const fast = gp.evaluateFreshnessFast(proj, { targetFile: queryTarget });
        expect(fast.freshnessMode).toBe('ADVISORY_FAST_STAT');
        expect(fast.stale).toBe(true);
        expect(fast.reasons).toContain(expectedReason);

        const full = gp.evaluateFreshness(proj);
        expect(full.freshnessMode).toBe('FULL_VERIFIED');
        expect(full.stale).toBe(true);
        expect(full.reasons).toContain(expectedReason);
      };

      checkBoth(
        'trans-mod',
        ws => fs.writeFileSync(path.join(ws, 'src', 'c.js'), 'module.exports = { c: 999 };\n'),
        'SOURCE_MODIFIED',
      );
      checkBoth(
        'trans-del',
        ws => fs.unlinkSync(path.join(ws, 'src', 'c.js')),
        'SOURCE_DELETED',
      );
      checkBoth(
        'nested-rule',
        ws => fs.writeFileSync(path.join(ws, '.agent', 'rules', 'nested', 'rule.md'), '# Edited\n'),
        'POLICY_CHANGED',
      );
      checkBoth(
        'nested-agent',
        ws => fs.writeFileSync(path.join(ws, '.agent', 'agents', 'nested', 'agent.md'), '# Edited\n'),
        'AGENT_OR_SKILL_CHANGED',
      );
      checkBoth(
        'nested-skill-js',
        ws => fs.writeFileSync(path.join(ws, '.agent', 'skills', 'demo', 'deep', 'tool.js'), 'module.exports = () => 2;\n'),
        'AGENT_OR_SKILL_CHANGED',
      );
      checkBoth(
        'nested-skill-add',
        ws => fs.writeFileSync(path.join(ws, '.agent', 'skills', 'demo', 'deep', 'new.md'), '# New\n'),
        'AGENT_OR_SKILL_CHANGED',
      );
      checkBoth(
        'nested-corpus',
        ws => fs.writeFileSync(path.join(ws, 'benchmarks', 'corpus', 'nested', 'case.json'), '{"id":2}\n'),
        'ORACLE_CHANGED',
      );
      checkBoth(
        'nested-eval',
        ws => fs.writeFileSync(path.join(ws, 'src', 'evaluation', 'nested', 'eval.js'), 'module.exports = { ok: false };\n'),
        'ORACLE_CHANGED',
      );
      checkBoth(
        'write-policy',
        ws => fs.writeFileSync(path.join(ws, 'src', 'execution', 'write_policy_engine.js'), 'module.exports = { mode: "open" };\n'),
        'POLICY_CHANGED',
      );
      checkBoth(
        'tsconfig',
        ws => fs.writeFileSync(path.join(ws, 'tsconfig.json'), '{"compilerOptions":{"baseUrl":"."}}\n'),
        'POLICY_CHANGED',
      );
    });

    test('catches same-size preserved-mtime tamper via ctimeMs/SHA-256 and detects POSIX mode changes', () => {
      const ws = makeTempDir('tk-d2-tamper-');
      tempDirs.push(ws);
      seedFreshnessWorkspace(ws);

      const targetAbs = path.join(ws, 'src', 'c.js');
      const fixedSec = Math.floor(Date.now() / 1000) - 10;
      fs.utimesSync(targetAbs, fixedSec, fixedSec);

      const gp = new GraphProjection({ workspaceRoot: ws });
      const proj = gp.rebuildProjection();

      const beforeStat = fs.lstatSync(targetAbs);
      const original = fs.readFileSync(targetAbs, 'utf8');
      const tampered = original.replace('42', '99');
      expect(Buffer.byteLength(tampered)).toBe(Buffer.byteLength(original));

      fs.writeFileSync(targetAbs, tampered, 'utf8');
      fs.utimesSync(targetAbs, fixedSec, fixedSec);
      const afterStat = fs.lstatSync(targetAbs);
      expect(afterStat.size).toBe(beforeStat.size);
      expect(afterStat.mtimeMs).toBe(beforeStat.mtimeMs);

      const fast = gp.evaluateFreshnessFast(proj, { targetFile: 'src/c.js' });
      expect(fast.stale).toBe(true);
      expect(fast.reasons).toContain('SOURCE_MODIFIED');

      const full = gp.evaluateFreshness(proj);
      expect(full.stale).toBe(true);
      expect(full.reasons).toContain('SOURCE_MODIFIED');

      // Rebuild from disk MUST NOT reuse stale _astStatCache even if stat timestamps were coerced
      fs.writeFileSync(path.join(ws, 'src', 'tamper_ast.js'), 'export const alpha = 1;\n');
      const proj2 = gp.rebuildProjection();
      const astTarget = path.join(ws, 'src', 'tamper_ast.js');
      const astStat = fs.lstatSync(astTarget);
      fs.writeFileSync(astTarget, 'export const omega = 1;\n');
      fs.utimesSync(astTarget, astStat.atime, astStat.mtime);
      const proj3 = gp.rebuildProjection();
      expect(proj3.nodes.some(n => n.kind === 'Symbol' && n.label === 'omega')).toBe(true);
      expect(proj3.nodes.some(n => n.kind === 'Symbol' && n.label === 'alpha')).toBe(false);
      expect(proj3.canonicalGraphDigest).not.toBe(proj2.canonicalGraphDigest);

      if (process.platform !== 'win32') {
        const gpMode = new GraphProjection({ workspaceRoot: ws });
        const modeProj = gpMode.rebuildProjection();
        fs.chmodSync(astTarget, 0o755);
        expect(gpMode.evaluateFreshnessFast(modeProj, { targetFile: 'src/tamper_ast.js' }).reasons).toContain(
          'SOURCE_MODIFIED',
        );
        expect(gpMode.evaluateFreshness(modeProj).reasons).toContain('SOURCE_MODIFIED');
      }
    });

    test('git packed-refs, worktree .git files, unchanged HEAD with dirty tree, rename vs delete+add, non-JS tracking, and nested escaping symlinks', () => {
      // 1. Packed refs + dirty tree with unchanged HEAD
      const wsPacked = makeTempDir('tk-d2-packed-');
      tempDirs.push(wsPacked);
      seedFreshnessWorkspace(wsPacked, { initGit: false });
      fs.mkdirSync(path.join(wsPacked, '.git', 'refs', 'heads'), { recursive: true });
      fs.writeFileSync(path.join(wsPacked, '.git', 'HEAD'), 'ref: refs/heads/release\n');
      fs.writeFileSync(
        path.join(wsPacked, '.git', 'packed-refs'),
        '# pack-refs with: peeled fully-peeled sorted\n' +
          'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa refs/heads/release\n',
      );
      expect(readGitHeadState(wsPacked)).toBe('refs/heads/release:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');

      const gpPacked = new GraphProjection({ workspaceRoot: wsPacked });
      const projPacked = gpPacked.rebuildProjection();

      // Unchanged HEAD with dirty working tree: HEAD_TRANSITION absent, SOURCE_MODIFIED present
      fs.writeFileSync(path.join(wsPacked, 'src', 'mod.py'), 'def py_changed():\n    return 2\n');
      const dirtyCheck = gpPacked.evaluateFreshness(projPacked);
      expect(dirtyCheck.reasons).not.toContain('HEAD_TRANSITION');
      expect(dirtyCheck.reasons).toContain('SOURCE_MODIFIED');

      // Packed ref advance -> HEAD_TRANSITION
      fs.writeFileSync(
        path.join(wsPacked, '.git', 'packed-refs'),
        'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb refs/heads/release\n',
      );
      expect(gpPacked.evaluateFreshnessFast(projPacked).reasons).toContain('HEAD_TRANSITION');
      expect(gpPacked.evaluateFreshness(projPacked).reasons).toContain('HEAD_TRANSITION');

      // 2. Git worktree (.git file + commondir + shared packed-refs)
      const mainRepo = makeTempDir('tk-d2-wt-main-');
      const wtDir = makeTempDir('tk-d2-wt-leaf-');
      tempDirs.push(mainRepo, wtDir);
      seedFreshnessWorkspace(wtDir, { initGit: false });
      fs.mkdirSync(path.join(mainRepo, '.git', 'worktrees', 'wt1'), { recursive: true });
      fs.writeFileSync(path.join(mainRepo, '.git', 'worktrees', 'wt1', 'HEAD'), 'ref: refs/heads/wt-branch\n');
      fs.writeFileSync(path.join(mainRepo, '.git', 'worktrees', 'wt1', 'commondir'), '../..\n');
      fs.writeFileSync(
        path.join(mainRepo, '.git', 'packed-refs'),
        'cccccccccccccccccccccccccccccccccccccccc refs/heads/wt-branch\n',
      );
      fs.writeFileSync(
        path.join(wtDir, '.git'),
        `gitdir: ${path.join(mainRepo, '.git', 'worktrees', 'wt1')}\n`,
      );
      expect(readGitHeadState(wtDir)).toBe('refs/heads/wt-branch:cccccccccccccccccccccccccccccccccccccccc');

      const gpWt = new GraphProjection({ workspaceRoot: wtDir });
      const projWt = gpWt.rebuildProjection();
      fs.writeFileSync(
        path.join(mainRepo, '.git', 'packed-refs'),
        'dddddddddddddddddddddddddddddddddddddddd refs/heads/wt-branch\n',
      );
      expect(gpWt.evaluateFreshnessFast(projWt).reasons).toContain('HEAD_TRANSITION');
      expect(gpWt.evaluateFreshness(projWt).reasons).toContain('HEAD_TRANSITION');

      // 3. Unrelated delete + add != RENAMED_SOURCE; non-JS file additions ARE tracked via GRAPH_EXTENSIONS
      const wsRen = makeTempDir('tk-d2-rename-');
      tempDirs.push(wsRen);
      seedFreshnessWorkspace(wsRen);
      const gpRen = new GraphProjection({ workspaceRoot: wsRen });
      const projRen = gpRen.rebuildProjection();
      expect(GRAPH_EXTENSIONS.has('.py')).toBe(true);
      expect(GRAPH_EXTENSIONS.has('.rs')).toBe(true);
      expect(GRAPH_EXTENSIONS.has('.go')).toBe(true);

      fs.unlinkSync(path.join(wsRen, 'src', 'mod.py'));
      fs.writeFileSync(path.join(wsRen, 'src', 'brand_new.go'), 'package main\nfunc FreshGo() {}\n');
      const unrelatedRes = gpRen.evaluateFreshness(projRen);
      expect(unrelatedRes.reasons).toContain('SOURCE_DELETED');
      expect(unrelatedRes.reasons).toContain('UNTRACKED_SOURCE_ADDED');
      expect(unrelatedRes.reasons).not.toContain('RENAMED_SOURCE');

      // Non-graph .md addition under src/ does NOT trigger UNTRACKED_SOURCE_ADDED
      const wsDoc = makeTempDir('tk-d2-doc-');
      tempDirs.push(wsDoc);
      seedFreshnessWorkspace(wsDoc);
      const gpDoc = new GraphProjection({ workspaceRoot: wsDoc });
      const projDoc = gpDoc.rebuildProjection();
      fs.writeFileSync(path.join(wsDoc, 'src', 'README.md'), '# Docs only\n');
      expect(gpDoc.evaluateFreshness(projDoc).stale).toBe(false);

      // 4. Nested escaping symlink across deeper directory (>1 level deep)
      const outside = makeTempDir('tk-d2-outside-');
      tempDirs.push(outside);
      fs.writeFileSync(path.join(outside, 'secret.js'), 'export const leak = 1;\n');
      fs.mkdirSync(path.join(wsDoc, 'src', 'nested', 'deep'), { recursive: true });
      let symOk = false;
      try {
        fs.symlinkSync(
          path.join(outside, 'secret.js'),
          path.join(wsDoc, 'src', 'nested', 'deep', 'escape.js'),
          'file',
        );
        symOk = true;
      } catch {
        symOk = false;
      }
      if (symOk) {
        const symFresh = gpDoc.evaluateFreshness(projDoc);
        expect(symFresh.stale).toBe(true);
        expect(symFresh.reasons).toContain('SECURITY_VIOLATION');
      }
    });

    test('rebuildProjection hashes source files once per rebuild and resolves O(N) supersessions cleanly', () => {
      const ws = makeTempDir('tk-d2-perf-');
      tempDirs.push(ws);
      seedFreshnessWorkspace(ws);
      const ledger = new TribunalLedger({ workspaceRoot: ws });

      let prevId = null;
      const totalEvents = 600;
      for (let i = 0; i < totalEvents; i++) {
        const ev = appendCheckEvent(ledger, ws, {
          eventId: `ev-${i}`,
          targetPath: 'src/a.js',
          supersedesEventIds: prevId ? [prevId] : [],
        });
        prevId = ev.eventId;
      }

      const gp = new GraphProjection({ workspaceRoot: ws, ledger });
      const readCounts = new Map();
      const origRead = fs.readFileSync;
      const srcDirNorm = path.join(ws, 'src').toLowerCase();
      const spy = jest.spyOn(fs, 'readFileSync').mockImplementation((filePath, ...rest) => {
        if (typeof filePath === 'string') {
          const norm = path.resolve(filePath).toLowerCase();
          if (norm.startsWith(srcDirNorm) && /\.(js|py|rs|go)$/.test(norm)) {
            readCounts.set(norm, (readCounts.get(norm) || 0) + 1);
          }
        }
        return origRead.call(fs, filePath, ...rest);
      });

      let proj;
      try {
        const t0 = performance.now();
        proj = gp.rebuildProjection();
        const elapsedMs = performance.now() - t0;
        expect(elapsedMs).toBeLessThan(10000);
      } finally {
        spy.mockRestore();
      }

      // Single-pass rebuild must read & hash each source file at most once
      for (const rel of ['a.js', 'b.js', 'c.js', 'mod.py', 'lib.rs', 'main.go']) {
        const key = path.join(ws, 'src', rel).toLowerCase();
        expect(readCounts.get(key)).toBe(1);
      }

      const supersedesEdges = proj.edges.filter(e => e.type === 'SUPERSEDES');
      expect(supersedesEdges.length).toBe(totalEvents - 1);
      const evNodes = proj.nodes.filter(n => n.domain === 'EXECUTION');
      expect(evNodes.length).toBe(totalEvents);
      expect(evNodes.filter(n => n.freshnessStatus === 'SUPERSEDED').length).toBe(totalEvents - 1);
      expect(evNodes.filter(n => n.freshnessStatus === 'FRESH').length).toBe(1);
    });
  });
});
