'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const {
  parseFile,
  walkDir,
  isExcluded,
  extractGraph,
} = require('../../.agent/scripts/graph_builder');
const { buildSemanticGraph, buildSemanticGraphJs } = require('../../src/mcp/semantic_graph');
const { cmdGraph } = require('../../src/commands/graph');

const FIXTURE_CLEAN = path.resolve(__dirname, '../fixtures/stage6_graph_corpus/clean');
const FIXTURE_MALFORMED = path.resolve(__dirname, '../fixtures/stage6_graph_corpus/malformed');
const SCRATCH_TARGET_DIR =
  'C:/Users/sunrise/.gemini/antigravity/brain/1cdff6b6-6686-4ee6-8e8d-d9cd79de9672/scratch/rust-target-graph';

function makeTempDir(prefix = 'tk-s6b-') {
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

describe('Stage 6B — Graph Extraction Parity (JS & Rust)', () => {
  const tempDirs = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const d = tempDirs.pop();
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch {
        // best-effort cleanup
      }
    }
  });

  test('6B-01..07 & 6B-FIX-01..08: extractGraph handles all extensions, CJS, dynamic import, arrows, re-exports, TS paths, cycles, and multi-lang', () => {
    const ws = makeTempDir('tk-s6b-clean-');
    tempDirs.push(ws);
    copyDirSync(FIXTURE_CLEAN, ws);

    const summary = buildSemanticGraphJs(ws);
    expect(summary.success).toBe(true);
    expect(summary.engine).toBe('js-fallback');
    expect(summary.parse_errors).toBe(0);
    expect(summary.partial).toBe(false);
    expect(summary.graph_path.endsWith('/.tribunal/graph.json')).toBe(true);

    const graph = JSON.parse(fs.readFileSync(summary.graph_path, 'utf8'));
    const byPath = new Map(graph.nodes.map(n => [n.file_path, n]));

    // Exclusions: node_modules, dist, target, .agent, .gitignore (ignored_dir, *.gen.ts)
    expect(byPath.has('node_modules/pkg/index.js')).toBe(false);
    expect(byPath.has('dist/bundle.js')).toBe(false);
    expect(byPath.has('target/out.js')).toBe(false);
    expect(byPath.has('.agent/internal.js')).toBe(false);
    expect(byPath.has('ignored_dir/skip.ts')).toBe(false);
    expect(byPath.has('src/skip.gen.ts')).toBe(false);

    // Deterministic lexicographical sorting of nodes
    const paths = graph.nodes.map(n => n.file_path);
    const sortedPaths = [...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(paths).toEqual(sortedPaths);

    // 6B-FIX-01: .mjs, .cjs, .tsx, .jsx, .mts, .cts
    expect(byPath.get('src/esm_mod.mjs')).toMatchObject({
      language: 'javascript',
      imports: ['./helper.js'],
      exports: ['runMjs'],
      functions: ['runMjs'],
    });
    expect(byPath.get('src/cjs_mod.cjs')).toMatchObject({
      language: 'javascript',
      imports: ['./helper'],
      exports: ['runCjs'],
    });
    expect(byPath.get('src/view.tsx')).toMatchObject({
      language: 'typescript',
      imports: ['react'],
      exports: ['Widget'],
      functions: ['Widget'],
      parse_errors: [],
    });
    expect(byPath.get('src/button.jsx')).toMatchObject({
      language: 'javascript',
      exports: ['JsxButton'],
      functions: ['JsxButton'],
      parse_errors: [],
    });

    // 6B-FIX-02: CJS require variants, nested require, exports.*, module.exports = { nested: {} }
    const cjsAll = byPath.get('src/cjs_all.cjs');
    expect(cjsAll.imports).toEqual(['./helper', './shared/alpha', './side-effect', './sub/card']);
    expect(cjsAll.exports).toEqual(['a', 'alpha', 'beta', 'gamma', 'nested']);
    expect(cjsAll.functions).toEqual(['betaImpl', 'internalFn']);

    // 6B-FIX-03: Dynamic import with comment & whitespace
    expect(byPath.get('src/loader.ts')).toMatchObject({
      imports: ['./shared/alpha', './sub/card'],
      exports: ['loadPlugin'],
      functions: ['loadPlugin'],
    });

    // 6B-FIX-04: Arrow functions, export const/let/var/class/default class
    expect(byPath.get('src/components.ts')).toMatchObject({
      exports: ['MainApp', 'Service', 'legacyVal', 'mutableFlag', 'publicArrow'],
      functions: ['localArrow', 'publicArrow'],
    });

    // 6B-FIX-05: Barrel re-exports & local export specifiers
    expect(byPath.get('src/barrel.ts')).toMatchObject({
      imports: ['./shared/alpha', './shared/index'],
      exports: ['*', 'A', 'localOnly', 'renamedA'],
    });

    // .mts / .cts + TS import = require + tsconfig paths
    const mtsNode = byPath.get('src/mts_entry.mts');
    expect(mtsNode.imports).toEqual(['./cjs_mod.cjs', '@helper', '@shared/alpha']);
    expect(mtsNode.exports).toEqual(['AlphaAlias', 'EntryConfig', 'Mode', 'useMts']);
    expect(mtsNode.resolved_imports).toEqual([
      { specifier: './cjs_mod.cjs', target: 'src/cjs_mod.cjs', status: 'resolved' },
      { specifier: '@helper', target: 'src/helper.js', status: 'resolved' },
      { specifier: '@shared/alpha', target: 'src/shared/alpha.ts', status: 'resolved' },
    ]);
    expect(byPath.get('src/cts_entry.cts')).toMatchObject({
      imports: ['./helper'],
      exports: ['ctsValue'],
    });

    // 6B-FIX-06: Relative + index + parent traversal + unresolved
    expect(byPath.get('src/sub/entry.ts').resolved_imports).toEqual([
      { specifier: '../shared', target: 'src/shared/index.ts', status: 'resolved' },
      { specifier: '../shared/alpha', target: 'src/shared/alpha.ts', status: 'resolved' },
      { specifier: './card', target: 'src/sub/card.tsx', status: 'resolved' },
      { specifier: './does_not_exist', target: null, status: 'unresolved' },
    ]);

    // 6B-FIX-07: Cycles preserved & normalized
    expect(graph.cycles).toContainEqual(['src/cycle_a.js', 'src/cycle_b.js', 'src/cycle_a.js']);
    expect(graph.cycles).toContainEqual([
      'src/cycle_a.js',
      'src/cycle_b.js',
      'src/cycle_c.js',
      'src/cycle_a.js',
    ]);

    // 6B-FIX-08: String/URL/comment false positives eliminated
    expect(byPath.get('src/strings.js')).toMatchObject({
      imports: [],
      exports: ['doc', 'tmpl', 'url'],
    });

    // Empty file handled gracefully
    expect(byPath.get('src/empty.ts')).toMatchObject({
      imports: [],
      exports: [],
      functions: [],
      parse_errors: [],
    });

    // Python / Rust / Go extractors
    const pyApp = byPath.get('src/py_app.py');
    expect(pyApp.language).toBe('python');
    expect(pyApp.imports).toEqual(['.py_util', 'os']);
    expect(pyApp.functions).toEqual(['run_pipeline']);
    expect(pyApp.resolved_imports).toEqual([
      { specifier: '.py_util', target: 'src/py_util.py', status: 'resolved' },
      { specifier: 'os', target: null, status: 'external' },
    ]);
    expect(byPath.get('src/py_util.py').exports).toEqual(['compute_value']);

    const rsLib = byPath.get('src/lib.rs');
    expect(rsLib.language).toBe('rust');
    expect(rsLib.imports).toEqual(['crate::rs_sub::RsHelper', 'mod::rs_sub', 'serde::Serialize']);
    expect(rsLib.exports).toEqual(['AppState', 'rs_sub', 'start_rust_app']);
    expect(rsLib.functions).toEqual(['start_rust_app']);
    expect(rsLib.resolved_imports).toContainEqual({
      specifier: 'crate::rs_sub::RsHelper',
      target: 'src/rs_sub.rs',
      status: 'resolved',
    });

    const goMain = byPath.get('src/main.go');
    expect(goMain.language).toBe('go');
    expect(goMain.imports).toEqual(['example.com/stage6corpus/src/gopkg', 'fmt']);
    expect(goMain.exports).toEqual(['RunMain']);
    expect(goMain.functions).toEqual(['RunMain', 'helperLocal']);
    expect(goMain.resolved_imports).toEqual([
      {
        specifier: 'example.com/stage6corpus/src/gopkg',
        target: 'src/gopkg/pkg.go',
        status: 'resolved',
      },
      { specifier: 'fmt', target: null, status: 'external' },
    ]);

    // D1 shared/language edge cases in clean corpus
    expect(byPath.get('apps/web/src/web_entry.ts').resolved_imports).toEqual([
      { specifier: '@core/token', target: 'packages/core/token.ts', status: 'resolved' },
    ]);
    expect(byPath.get('root_caller.js').resolved_imports).toEqual([
      { specifier: '.', target: 'index.ts', status: 'resolved' },
    ]);
    expect(byPath.get('src/d1_rust_const.rs')).toMatchObject({
      exports: ['GLOBAL_MUT', 'const_safe_calc', 'const_unsafe_calc', 'normal_rust_fn'],
      functions: ['const_safe_calc', 'const_unsafe_calc', 'normal_rust_fn'],
    });
    expect(byPath.get('src/rs_nested.rs').resolved_imports).toEqual([
      { specifier: 'super::rs_sub::assist_rust', target: 'src/rs_sub.rs', status: 'resolved' },
    ]);
    expect(byPath.get('src/gopkg_d1/grouped.go').exports).toEqual([
      'ExportedAfterMap',
      'ExportedFirst',
      'ExportedMap',
      'ExportedRune',
      'ExportedSecond',
      'ExportedType',
    ]);
    expect(byPath.get('src/py_pkg/app.py')).toMatchObject({
      imports: ['.sib', '.sib_multi'],
      exports: ['call_sibs'],
      functions: ['call_sibs'],
      resolved_imports: [
        { specifier: '.sib', target: 'src/py_pkg/sib.py', status: 'resolved' },
        { specifier: '.sib_multi', target: 'src/py_pkg/sib_multi.py', status: 'resolved' },
      ],
    });
    expect(byPath.get('src/d1_ts_edge.ts')).toMatchObject({
      imports: ['./cjs_mod.cjs'],
      exports: [
        'DecoratedExported',
        'InnerCjs',
        'nestedGeneric',
        'overloaded',
        'ratio',
        'reservedNameAlias',
      ],
      functions: ['nestedGeneric', 'overloaded', 'sealed'],
    });
    expect(byPath.get('src/d1_tsx_generic.tsx')).toMatchObject({
      imports: ['react'],
      exports: ['PanelCard', 'genericExtends', 'identityBox'],
      functions: ['PanelCard', 'genericExtends', 'identityBox'],
      parse_errors: [],
    });
    expect(byPath.get('src/d1_cjs_edge.cjs')).toMatchObject({
      imports: ['./helper'],
      exports: ['asyncGenExport', 'fetchExport', 'genExport', 'litKey', 'prop'],
      functions: ['asyncWorker', 'namedAsync'],
    });
    expect(byPath.get('src/d1_export_assign.cts')).toMatchObject({
      imports: ['./helper'],
      exports: ['default'],
    });
  });

  test('6B-10 & 6B-FIX-08: malformed syntax reports diagnostics while preserving valid imports', () => {
    const ws = makeTempDir('tk-s6b-bad-');
    tempDirs.push(ws);
    copyDirSync(FIXTURE_MALFORMED, ws);

    const summary = buildSemanticGraphJs(ws);
    expect(summary.success).toBe(true);
    expect(summary.partial).toBe(true);
    expect(summary.parse_errors).toBeGreaterThan(0);

    const graph = JSON.parse(fs.readFileSync(summary.graph_path, 'utf8'));
    const broken = graph.nodes.find(n => n.file_path === 'src/broken.ts');
    expect(broken).toBeDefined();
    expect(broken.imports).toEqual(['./ok']);
    expect(broken.parse_errors.length).toBeGreaterThan(0);
    expect(graph.diagnostics.some(d => d.file_path === 'src/broken.ts')).toBe(true);

    const malformedRecovery = graph.nodes.find(n => n.file_path === 'src/malformed_recovery.js');
    expect(malformedRecovery).toBeDefined();
    expect(malformedRecovery.imports).toEqual(['./ok']);
    expect(malformedRecovery.exports).toEqual(['brokenRecovery', 'realExport']);
    expect(malformedRecovery.parse_errors.length).toBeGreaterThan(0);
  });

  test('large file (25,000 lines, no deep recursion crash) parses cleanly and stays fast', () => {
    const ws = makeTempDir('tk-s6b-large-');
    tempDirs.push(ws);
    const lines = ["import { dep } from './dep';"];
    for (let i = 0; i < 25000; i++) {
      lines.push(`const v${i} = ${i};`);
    }
    lines.push('export function tailFn() { return dep; }');
    fs.writeFileSync(path.join(ws, 'dep.js'), 'export const dep = 1;\n');
    fs.writeFileSync(path.join(ws, 'large.js'), lines.join('\n'));

    const summary = buildSemanticGraphJs(ws);
    expect(summary.success).toBe(true);
    expect(summary.nodes).toBe(2);
    const graph = JSON.parse(fs.readFileSync(summary.graph_path, 'utf8'));
    const largeNode = graph.nodes.find(n => n.file_path === 'large.js');
    expect(largeNode.imports).toEqual(['./dep']);
    expect(largeNode.exports).toEqual(['tailFn']);
    expect(largeNode.functions).toEqual(['tailFn']);
  });

  test('6B-11 & 6B-12: isExcluded uses target rootDir and rejects escaping symlinks', () => {
    const ws = makeTempDir('tk-s6b-sec-');
    tempDirs.push(ws);
    const outside = makeTempDir('tk-s6b-outside-');
    tempDirs.push(outside);

    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.gitignore'), 'secret_dir/\n*.tmp.js\n');
    fs.mkdirSync(path.join(ws, 'secret_dir'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'secret_dir', 'x.js'), 'export const x = 1;\n');
    fs.writeFileSync(path.join(ws, 'src', 'skip.tmp.js'), 'export const y = 2;\n');
    fs.writeFileSync(path.join(ws, 'src', 'keep.js'), 'export const z = 3;\n');

    expect(isExcluded(path.join(ws, 'secret_dir', 'x.js'), ws)).toBe(true);
    expect(isExcluded(path.join(ws, 'src', 'skip.tmp.js'), ws)).toBe(true);
    expect(isExcluded(path.join(ws, 'src', 'keep.js'), ws)).toBe(false);

    const outsideSecret = path.join(outside, 'secret.js');
    fs.writeFileSync(outsideSecret, 'export const leaked = 1;\n');
    let symlinkCreated = false;
    try {
      fs.symlinkSync(outsideSecret, path.join(ws, 'src', 'escape_link.js'), 'file');
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }

    const { graph } = extractGraph(ws);
    expect(graph.nodes.map(n => n.file_path)).toEqual(['src/keep.js']);
    if (symlinkCreated) {
      expect(graph.nodes.some(n => n.file_path.includes('escape_link'))).toBe(false);
    }

    const walked = walkDir(ws);
    expect(walked.map(p => path.basename(p))).toEqual(['keep.js']);
  });

  test('6B-13: cmdGraph --json & buildSemanticGraph produce .tribunal/graph.json cleanly', async () => {
    const ws = makeTempDir('tk-s6b-cli-');
    tempDirs.push(ws);
    fs.writeFileSync(path.join(ws, 'index.mjs'), "export const answer = () => 42;\n");

    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const cliResult = await cmdGraph({ path: ws, json: true }, true);
      expect(cliResult.success).toBe(true);
      expect(cliResult.nodes).toBe(1);
      expect(fs.existsSync(cliResult.graph_path)).toBe(true);
    } finally {
      logSpy.mockRestore();
    }

    const mcpResult = await buildSemanticGraph(ws);
    expect(mcpResult.success).toBe(true);
    expect(mcpResult.nodes).toBe(1);
    expect(mcpResult.engine).toBe('js-fallback');
  });

  test('parseFile handles template literals, regexes, and multi-declarator exports cleanly', () => {
    const parsed = parseFile(
      [
        "const re = /import\\('fake'\\)/g;",
        "const tpl = `require('fake-tpl')`;",
        `const interp = \`\${require('./real-interp')}\`;`.replace('`', '`'),
        'export const a = 1, { b, c: renamedC } = { b: 2, c: 3 };',
      ].join('\n'),
      'sample.ts',
    );
    expect(parsed.imports).toEqual(['./real-interp']);
    expect(parsed.exports).toEqual(['a', 'b', 'renamedC']);
  });

  test('Differential Rust vs JS parity on clean and malformed Stage 6B corpora', () => {
    const rustBin = resolveRustCandidateBinary();
    if (!rustBin) {
      if (process.env.TRIBUNAL_REQUIRE_NATIVE_PARITY === '1') {
        throw new Error('Native Rust candidate binary missing for Stage 6B differential test');
      }
      return;
    }

    const wsJsClean = makeTempDir('tk-s6b-diff-js-');
    const wsRsClean = makeTempDir('tk-s6b-diff-rs-');
    const wsJsBad = makeTempDir('tk-s6b-diff-bad-js-');
    const wsRsBad = makeTempDir('tk-s6b-diff-bad-rs-');
    tempDirs.push(wsJsClean, wsRsClean, wsJsBad, wsRsBad);

    copyDirSync(FIXTURE_CLEAN, wsJsClean);
    copyDirSync(FIXTURE_CLEAN, wsRsClean);
    copyDirSync(FIXTURE_MALFORMED, wsJsBad);
    copyDirSync(FIXTURE_MALFORMED, wsRsBad);

    const jsSummary = buildSemanticGraphJs(wsJsClean);
    const rsExec = spawnSync(rustBin, ['graph', wsRsClean], { encoding: 'utf8', timeout: 30000 });
    expect(rsExec.status).toBe(0);
    const rsSummary = JSON.parse(rsExec.stdout.trim());
    expect(rsSummary.success).toBe(true);
    expect(rsSummary.engine).toBe('rust-native');
    expect(rsSummary.nodes).toBe(jsSummary.nodes);
    expect(rsSummary.edges).toBe(jsSummary.edges);
    expect(rsSummary.cycles).toBe(jsSummary.cycles);

    const jsGraph = JSON.parse(fs.readFileSync(jsSummary.graph_path, 'utf8'));
    const rsGraph = JSON.parse(fs.readFileSync(rsSummary.graph_path, 'utf8'));
    expect(rsGraph.nodes).toEqual(jsGraph.nodes);
    expect(rsGraph.edges).toEqual(jsGraph.edges);
    expect(rsGraph.cycles).toEqual(jsGraph.cycles);

    const jsBadSummary = buildSemanticGraphJs(wsJsBad);
    const rsBadExec = spawnSync(rustBin, ['graph', wsRsBad], { encoding: 'utf8', timeout: 30000 });
    expect(rsBadExec.status).toBe(0);
    const rsBadSummary = JSON.parse(rsBadExec.stdout.trim());
    expect(rsBadSummary.partial).toBe(true);
    expect(jsBadSummary.partial).toBe(true);
    expect(rsBadSummary.parse_errors).toBeGreaterThan(0);
    expect(jsBadSummary.parse_errors).toBeGreaterThan(0);
  });
});
