'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { SecurityReproduction } = require('../../src/execution/security_reproduction');
const { ValidationRunner, VALIDATION_REGISTRY } = require('../../src/execution/validation_runner');
const { fingerprintWorkspace } = require('../../src/execution/workspace_provenance');
const { CorrectionVerifier } = require('../../src/execution/correction_verifier');
const { CorrectionRunEngine } = require('../../src/execution/correction_run_engine');

describe('finding-specific security reproduction', () => {
  let root, fixture, phase, check;
  const original = 'a'.repeat(64),
    corrected = 'b'.repeat(64),
    command = 'c'.repeat(64);
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-repro-'));
    fixture = path.join(root, 'finding-check.js');
    fs.writeFileSync(fixture, '// trusted fixture');
    phase = original;
    check = new SecurityReproduction({
      workspace: root,
      fingerprintWorkspace: () => phase,
      trustedCode: true,
      checks: { 'F-1': { validationId: 'finding_check', fixture } },
      registry: {
        finding_check: {
          purpose: 'security_reproduction',
          command: process.execPath,
          args: [fixture],
        },
      },
      validationRunner: {
        run: async () => ({
          status: 'PASSED',
          exitCode: 0,
          commandFingerprint: command,
          stdout: JSON.stringify({ findingId: 'F-1', reproduced: phase === original }),
        }),
      },
    });
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  it('requires reproduction before correction and non-reproduction after on the same fixture', async () => {
    const baseline = await check.captureBaseline({ id: 'F-1' }, original);
    phase = corrected;
    expect((await check.verifyCorrection({ id: 'F-1' }, baseline, corrected)).status).toBe(
      'PASSED',
    );
  });
  it('rejects a modified fixture, absent baseline and wrong finding', async () => {
    const baseline = await check.captureBaseline({ id: 'F-1' }, original);
    phase = corrected;
    fs.writeFileSync(fixture, '// changed fixture');
    expect((await check.verifyCorrection({ id: 'F-1' }, baseline, corrected)).status).not.toBe(
      'PASSED',
    );
    expect((await check.verifyCorrection({ id: 'F-1' }, null, corrected)).status).not.toBe(
      'PASSED',
    );
    expect((await check.verifyCorrection({ id: 'F-2' }, baseline, corrected)).status).not.toBe(
      'PASSED',
    );
    expect(
      (await check.verifyCorrection({ id: 'F-1', issue: 'different' }, baseline, corrected)).status,
    ).not.toBe('PASSED');
  });
  it('rejects a check which did not reproduce the issue before the correction', async () => {
    phase = corrected;
    expect((await check.captureBaseline({ id: 'F-1' }, corrected)).status).not.toBe('PASSED');
  });
  it('refuses to execute a reproduction without trusted-code opt-in', async () => {
    check.trustedCode = false;
    const result = await check.captureBaseline({ id: 'F-1' }, original);
    expect(result.status).toBe('FAILED');
    expect(result.reason).toMatch(/trustedCode/);
  });
  it('rejects mismatched finding output and changed command provenance', async () => {
    const baseline = await check.captureBaseline({ id: 'F-1' }, original);
    phase = corrected;
    check.validationRunner.run = async () => ({
      status: 'PASSED',
      exitCode: 0,
      commandFingerprint: command,
      stdout: JSON.stringify({ findingId: 'OTHER', reproduced: false }),
    });
    expect((await check.verifyCorrection({ id: 'F-1' }, baseline, corrected)).status).toBe(
      'FAILED',
    );
    check.validationRunner.run = async () => ({
      status: 'PASSED',
      exitCode: 0,
      commandFingerprint: 'd'.repeat(64),
      stdout: JSON.stringify({ findingId: 'F-1', reproduced: false }),
    });
    expect((await check.verifyCorrection({ id: 'F-1' }, baseline, corrected)).status).toBe(
      'FAILED',
    );
  });
});

it('runs a real finding-specific fixture against vulnerable and corrected source', async () => {
  const prevCwd = process.cwd();
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-repro-real-')));
  const fixture = path.join(root, 'fixture.js');
  try {
    execFileSync('git', ['init', '-q', root]);
    process.chdir(root);
    fs.writeFileSync(path.join(root, 'source.txt'), 'vulnerable');
    fs.writeFileSync(
      fixture,
      "const fs = require('fs'); console.log(JSON.stringify({findingId:'F-real', reproduced:fs.readFileSync('source.txt','utf8') === 'vulnerable'}));",
    );
    VALIDATION_REGISTRY.repro_fixture = {
      purpose: 'security_reproduction',
      command: process.execPath,
      args: [fixture],
      timeout: 10000,
    };
    const check = new SecurityReproduction({
      workspace: root,
      trustedCode: true,
      fingerprintWorkspace,
      validationRunner: new ValidationRunner({ workspaceRoot: root }),
      checks: { 'F-real': { validationId: 'repro_fixture', fixture } },
    });
    const finding = { id: 'F-real', category: 'Security' };
    const baseline = await check.captureBaseline(finding, fingerprintWorkspace(root));
    expect(baseline.status).toBe('PASSED');
    fs.writeFileSync(path.join(root, 'source.txt'), 'fixed');
    const result = await check.verifyCorrection(finding, baseline, fingerprintWorkspace(root));
    expect(result.status).toBe('PASSED');
  } finally {
    process.chdir(prevCwd);
    delete VALIDATION_REGISTRY.repro_fixture;
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 });
  }
});

it.each([true, false])(
  'uses before-and-after reproduction in the correction verdict (fixed: %s)',
  async fixed => {
    const prevCwd = process.cwd();
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-correction-repro-')));
    const fixture = path.join(root, 'fixture.js');
    const target = path.join(root, 'source.js');
    try {
      execFileSync('git', ['init', '-q', root]);
      process.chdir(root);
      fs.writeFileSync(target, 'vulnerable');
      fs.writeFileSync(
        fixture,
        "const fs=require('fs');console.log(JSON.stringify({findingId:'F-flow',reproduced:fs.readFileSync('source.js','utf8').startsWith('vulnerable')}));",
      );
      VALIDATION_REGISTRY.repro_flow = {
        purpose: 'security_reproduction',
        command: process.execPath,
        args: [fixture],
        timeout: 10000,
      };
      const securityReproduction = new SecurityReproduction({
        workspace: root,
        trustedCode: true,
        fingerprintWorkspace,
        validationRunner: new ValidationRunner({ workspaceRoot: root }),
        checks: { 'F-flow': { validationId: 'repro_flow', fixture } },
      });
      const reviewExecutor = {
        executeReview: async () => ({
          results: [
            {
              verdict: 'APPROVED',
              provider: 'test',
              findings: [],
              provenance: { inputHash: 'c'.repeat(64), outputHash: 'd'.repeat(64) },
            },
          ],
        }),
      };
      const validationRunner = { run: async () => ({ status: 'PASSED' }) };
      const verifier = new CorrectionVerifier({
        workspace: root,
        fingerprintWorkspace,
        validationRunner,
        reviewExecutor,
        securityReproduction,
      });
      const writes = {
        workspaceRoot: root,
        reviewExecutor,
        requestWrite: async () => ({
          status: 'PENDING_COMMIT',
          token: 'token',
          transactionId: 'tx',
        }),
        commitWrite: async () => fs.writeFileSync(target, fixed ? 'fixed' : 'vulnerable changed'),
      };
      const engine = new CorrectionRunEngine({
        workspace: root,
        controlledWriteService: writes,
        correctionVerifier: verifier,
      });
      const id = engine.createRun(
        { id: 'F-flow', category: 'Security', severity: 'HIGH', issue: 'unsafe' },
        {},
      );
      await engine.planCorrection(id, {});
      expect(
        (
          await engine.executeCorrection(id, [
            { path: 'source.js', operation: 'MODIFY', content: 'new code' },
          ])
        ).status,
      ).toBe('CORRECTION_APPLIED');
      const result = await engine.verifyCorrection(id);
      expect(result.status).toBe(fixed ? 'RESOLVED' : 'ESCALATED');
      expect(result.evidence.find(item => item.type === 'REPRODUCTION').status).toBe(
        fixed ? 'PASSED' : 'FAILED',
      );
    } finally {
      process.chdir(prevCwd);
      delete VALIDATION_REGISTRY.repro_flow;
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 });
    }
  },
);
