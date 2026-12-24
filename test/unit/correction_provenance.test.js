'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { CorrectionVerifier } = require('../../src/execution/correction_verifier');
const { CorrectionRunEngine } = require('../../src/execution/correction_run_engine');
const { execFileSync } = require('child_process');

it('reviews actual corrected content and binds evidence to the stable workspace', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-review-'));
  try {
    fs.writeFileSync(path.join(root, 'file.js'), 'const fixed = true;');
    const fingerprint = 'a'.repeat(64);
    const reviewer = {
      executeReview: jest.fn().mockResolvedValue({
        reviewRunId: 'run',
        results: [
          {
            verdict: 'APPROVED',
            provider: 'test-provider',
            findings: [],
            provenance: { inputHash: 'b'.repeat(64), outputHash: 'c'.repeat(64) },
          },
        ],
      }),
    };
    const validator = { run: jest.fn().mockResolvedValue({ status: 'PASSED' }) };
    const verifier = new CorrectionVerifier({
      workspace: root,
      validationRunner: validator,
      reviewExecutor: reviewer,
      fingerprintWorkspace: () => fingerprint,
    });
    const evidence = await verifier.verify(
      { id: 'f', category: 'Correctness' },
      { affectedFiles: ['file.js'] },
      fingerprint,
    );
    expect(reviewer.executeReview.mock.calls[0][0].code).toContain('const fixed = true;');
    expect(evidence.hasPassingEvidence('REVIEW')).toBe(true);
    expect(evidence.getEvidenceByType('REVIEW')[0].repositoryFingerprint).toBe(fingerprint);
    expect(evidence.getEvidenceByType('EXECUTION')[0].repositoryFingerprint).toBe(fingerprint);
    reviewer.executeReview.mockResolvedValue({
      results: [
        {
          verdict: 'APPROVED',
          provider: 'mock',
          findings: [],
          provenance: { inputHash: 'b'.repeat(64), outputHash: 'c'.repeat(64) },
        },
      ],
    });
    const mockEvidence = await verifier.verify(
      { id: 'f', category: 'Correctness' },
      { affectedFiles: ['file.js'] },
      fingerprint,
    );
    expect(mockEvidence.hasPassingEvidence('REVIEW')).toBe(false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('rejects evidence if the workspace changes during verification', async () => {
  let calls = 0;
  const verifier = new CorrectionVerifier({
    validationRunner: { run: async () => ({ status: 'PASSED' }) },
    fingerprintWorkspace: () => (++calls === 1 ? 'a' : 'b').repeat(64),
  });
  const evidence = await verifier.verify(
    { id: 'f', category: 'Correctness' },
    { affectedFiles: [] },
    'a'.repeat(64),
  );
  expect(evidence.hasFailingEvidence('EXECUTION')).toBe(true);
});

it.each([false, true])(
  'binds a correction verdict to the verified snapshot (changed during review: %s)',
  async changed => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-run-'));
    try {
      execFileSync('git', ['init', '-q', root]);
      const target = path.join(root, 'file.js');
      fs.writeFileSync(target, 'before');
      execFileSync('git', ['add', 'file.js'], { cwd: root });
      const reviewer = {
        executeReview: async () => {
          if (changed) fs.writeFileSync(target, 'changed during review');
          return {
            results: [
              {
                verdict: 'APPROVED',
                provider: 'test',
                findings: [],
                provenance: { inputHash: 'b'.repeat(64), outputHash: 'c'.repeat(64) },
              },
            ],
          };
        },
      };
      const writeService = {
        workspaceRoot: root,
        reviewExecutor: reviewer,
        requestWrite: async () => ({
          status: 'PENDING_COMMIT',
          token: 'token',
          transactionId: 'transaction',
        }),
        commitWrite: async () => fs.writeFileSync(target, 'fixed'),
      };
      const verifier = new CorrectionVerifier({
        workspace: root,
        reviewExecutor: reviewer,
        validationRunner: { run: async () => ({ status: 'PASSED' }) },
      });
      const engine = new CorrectionRunEngine({
        controlledWriteService: writeService,
        correctionVerifier: verifier,
      });
      const runId = engine.createRun(
        { id: 'f', category: 'Correctness', severity: 'HIGH', issue: 'problem' },
        {},
      );
      await engine.planCorrection(runId, {});
      expect(
        (
          await engine.executeCorrection(runId, [
            { path: 'file.js', content: 'fixed', operation: 'MODIFY' },
          ])
        ).status,
      ).toBe('CORRECTION_APPLIED');
      const result = await engine.verifyCorrection(runId);
      expect(result.status).toBe(changed ? 'ESCALATED' : 'RESOLVED');
      if (!changed) {
        expect(result.certificate.originalRepositoryFingerprint).not.toBe(
          result.certificate.correctedRepositoryFingerprint,
        );
        expect(result.certificate.reviewHash).toMatch(/^[a-f0-9]{64}$/);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);
