'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { CodebaseIntelligence } = require('../../.agent/scripts/codebase_intelligence');

const REPO_ROOT = path.resolve(__dirname, '../..');

describe('Wave 0 WS-E: CodebaseIntelligence deadCode Scope Exclusion & O(1) Lookup (DEF-NEW-005.2)', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w0-ci-perf-'));
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'sample-app', main: 'index.js' }));
    fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, '.tribunal', 'worktrees', 'rsie-fake'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'scratch'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'target', 'debug'), { recursive: true });

    fs.writeFileSync(
      path.join(tmpDir, 'index.js'),
      "const { usedFn } = require('./src/real'); module.exports = { run: usedFn };",
    );
    fs.writeFileSync(
      path.join(tmpDir, 'src', 'real.js'),
      'exports.usedFn = () => 1; exports.unusedRealFn = () => 2;',
    );
    // Ephemeral files that MUST NOT be scanned as repository source exports
    fs.writeFileSync(
      path.join(tmpDir, '.tribunal', 'worktrees', 'rsie-fake', 'leaked_worktree.js'),
      'exports.worktreeNoiseExport = () => 42;',
    );
    fs.writeFileSync(
      path.join(tmpDir, 'scratch', 'temp_probe.js'),
      'exports.scratchNoiseExport = () => 99;',
    );
    fs.writeFileSync(
      path.join(tmpDir, 'target', 'debug', 'artifact.js'),
      'exports.targetNoiseExport = () => 77;',
    );
  });

  afterEach(() => {
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('DEF-NEW-005.2: scanExports excludes .tribunal, scratch, and target directories while preserving real src/ exports', () => {
    const ci = new CodebaseIntelligence(tmpDir);
    const res = ci.deadCode();

    const deadNames = res.unreferencedExports.map(e => `${e.file}:${e.name}`);
    expect(deadNames).toContain('src/real.js:unusedRealFn');
    expect(deadNames).not.toContain('src/real.js:usedFn');
    expect(deadNames.some(x => x.includes('.tribunal') || x.includes('worktreeNoiseExport'))).toBe(false);
    expect(deadNames.some(x => x.includes('scratch') || x.includes('scratchNoiseExport'))).toBe(false);
    expect(deadNames.some(x => x.includes('target/') || x.includes('targetNoiseExport'))).toBe(false);

    const cachedPaths = Array.from(ci.allFileContentsCache.keys());
    expect(cachedPaths.some(p => p.startsWith('.tribunal/'))).toBe(false);
    expect(cachedPaths.some(p => p.startsWith('scratch/'))).toBe(false);
    expect(cachedPaths.some(p => p.startsWith('target/'))).toBe(false);
  });

  test('DEF-NEW-005.2: deadCode replaces O(N^2) unreferencedExports.some() with O(1) Set deduplication and maintains G-15.3 budget', () => {
    const src = fs.readFileSync(
      path.join(REPO_ROOT, '.agent', 'scripts', 'codebase_intelligence.js'),
      'utf8',
    );
    expect(src).not.toContain('unreferencedExports.some(');

    const ci = new CodebaseIntelligence(REPO_ROOT);
    const t0 = performance.now();
    const res = ci.deadCode();
    const elapsed = performance.now() - t0;

    expect(elapsed).toBeLessThan(2500);
    expect(Array.from(ci.allFileContentsCache.keys()).some(p => p.startsWith('.tribunal/'))).toBe(false);
    expect(res.unreferencedExports.length).toBeGreaterThan(0);
  });
});
