'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const CHECKLIST_PATH = path.resolve(__dirname, '../../.agent/scripts/checklist.js');

describe('Wave 0 WS-C: checklist.js Trust Boundary & Verification Provenance (DEF-038.1)', () => {
  const origEnv = process.env;
  let tempDir;

  beforeEach(() => {
    process.env = { ...origEnv };
    delete process.env.TRIBUNAL_WORKSPACE_TRUST;
    delete process.env.TRIBUNAL_ALLOW_UNTRUSTED_EXEC;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w0-checklist-'));
    fs.writeFileSync(
      path.join(tempDir, 'package.json'),
      JSON.stringify({ name: 'untrusted-app', scripts: { test: 'exit 0' } }),
    );
  });

  afterEach(() => {
    process.env = origEnv;
    jest.restoreAllMocks();
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('DEF-038.1: blocks Playwright E2E --url execution on untrusted workspace and records fail-closed provenance', () => {
    let status = 0;
    let output = '';
    try {
      output = execFileSync(
        process.execPath,
        [
          CHECKLIST_PATH,
          tempDir,
          '--skip',
          'security,lint,schema,tests,ux,seo',
          '--url',
          'http://127.0.0.1:9222/secret',
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      );
    } catch (err) {
      status = err.status || 1;
      output = (err.stdout || '') + (err.stderr || '');
    }

    expect(output).toContain('Workspace untrusted:');
    expect(output).toContain('Playwright E2E');
    expect(output).not.toContain('registry.npmjs.org');
    expect(output).not.toContain('All checks passed — ready to proceed.');
    expect(status).not.toBe(0);
  });

  test('DEF-038.1 programmatic: runAll never invokes child_process Playwright for untrusted workspace with url', () => {
    const cp = require('child_process');
    const spyExec = jest.spyOn(cp, 'execFileSync');
    const checklist = require('../../.agent/scripts/checklist');

    const failures = checklist.runAll(tempDir, 'http://169.254.169.254/latest/meta-data', [
      'security',
      'lint',
      'schema',
      'tests',
      'ux',
      'seo',
    ]);
    expect(spyExec).not.toHaveBeenCalled();
    expect(failures).toBeGreaterThan(0);

    expect(typeof checklist.getLastResults).toBe('function');
    const results = checklist.getLastResults();
    const e2eEntry = results.find(r => r.name && r.name.includes('Playwright E2E'));
    expect(e2eEntry).toBeDefined();
    expect(e2eEntry.trusted).toBe(false);
    expect(e2eEntry.authoritative).toBe(false);
  });

  test('DEF-038.1 provenance: untrusted workspace without --url does not claim authoritative pass', () => {
    const out = execFileSync(process.execPath, [CHECKLIST_PATH, tempDir], {
      encoding: 'utf8',
    });
    expect(out).toContain('Workspace untrusted: skipped execution');
    expect(out).not.toContain('All checks passed — ready to proceed.');
  });
});
