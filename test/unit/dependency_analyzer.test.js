'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const ANALYZER_SCRIPT = path.join(REPO_ROOT, '.agent', 'scripts', 'dependency_analyzer.js');

describe('dependency_analyzer.js (AUTH-DEP-01)', () => {
  const tmpDirs = [];

  afterEach(() => {
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop();
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (_) {}
    }
  });

  test('recognizes optionalDependencies as declared imports and does not flag them as phantom', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-dep-opt-'));
    tmpDirs.push(dir);
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: 'opt-dep-fixture',
        version: '1.0.0',
        optionalDependencies: {
          '@receptron/laya': '^0.1.2',
        },
      }),
    );
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'src', 'index.js'),
      "const laya = require('@receptron/laya');\nmodule.exports = laya;\n",
    );

    const res = spawnSync(process.execPath, [ANALYZER_SCRIPT, dir], { encoding: 'utf8' });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('All dependency checks passed');
  });

  test('still flags genuinely undeclared external imports as phantom (exit 1)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-dep-phantom-'));
    tmpDirs.push(dir);
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: 'phantom-dep-fixture',
        version: '1.0.0',
        dependencies: {},
        optionalDependencies: {
          '@receptron/laya': '^0.1.2',
        },
      }),
    );
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'src', 'index.js'),
      "const laya = require('@receptron/laya');\nconst ghost = require('undeclared-phantom-pkg');\nmodule.exports = { laya, ghost };\n",
    );

    const res = spawnSync(process.execPath, [ANALYZER_SCRIPT, dir], { encoding: 'utf8' });
    expect(res.status).toBe(1);
    expect(res.stdout).toContain('undeclared-phantom-pkg');
    expect(res.stdout).not.toContain("'@receptron/laya'");
  });

  test('passes on tribunal-kit package root with exit 0', () => {
    const res = spawnSync(process.execPath, [ANALYZER_SCRIPT, REPO_ROOT], { encoding: 'utf8' });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('All dependency checks passed');
  });
});
