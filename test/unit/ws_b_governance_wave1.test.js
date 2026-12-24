'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { ControlledWriteService } = require('../../src/execution/controlled_write_service');
const { AgentRuntime } = require('../../src/execution/agent_runtime');
const { CorrectionRunEngine } = require('../../src/execution/correction_run_engine');
const { FindingDiffEngine } = require('../../src/execution/finding_diff_engine');
const { ReviewExecutor } = require('../../src/execution/review_executor');
const { startLocalReviewServer } = require('../helpers/local_review_server');

const REPO_ROOT = path.resolve(__dirname, '../..');

describe('WS-B — ControlledWriteService, AgentRuntime, CorrectionRunEngine & FindingDiffEngine', () => {
  let tmpDir;
  let reviewServer;

  beforeAll(async () => {
    reviewServer = await startLocalReviewServer(() => ({
      verdict: 'APPROVED',
      confidence: 0.99,
      findings: [],
    }));
  });

  afterAll(async () => {
    if (reviewServer) await reviewServer.close();
  });

  beforeEach(() => {
    tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-wsb-')));
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {}
  });

  describe('DEF-005.1, DEF-005.2 & DEF-005.3 — ControlledWriteService context, committing state & durable single-use tokens', () => {
    test('previewWrite forwards context to _getTokenState so tenant/workspace isolation holds', async () => {
      const service = new ControlledWriteService({
        workspaceRoot: tmpDir,
        reviewExecutor: new ReviewExecutor({
          provider: reviewServer.createProvider(),
          repoRoot: REPO_ROOT,
        }),
      });
      const spy = jest.spyOn(service, '_getTokenState');

      const res = await service.requestWrite({
        requestId: 'req-preview-ctx',
        workspaceId: tmpDir,
        sessionId: 'sess_preview_a',
        agentId: 'backend-specialist',
        files: [{ path: 'demo.js', operation: 'CREATE', content: 'const a = 1;\n' }],
        reason: 'preview context check',
      });

      const ctx = { sessionId: 'sess_preview_a', workspaceRoot: tmpDir, caller: 'unit-test' };
      const preview = service.previewWrite(res.token, ctx);
      expect(preview.files).toEqual([{ path: 'demo.js', operation: 'CREATE' }]);
      expect(spy).toHaveBeenCalledWith(res.token, ctx);

      // Mismatched sessionId in context must fail closed via forwarded context
      expect(() =>
        service.previewWrite(res.token, { sessionId: 'sess_preview_b' }),
      ).toThrow(/Session mismatch/i);
    });

    test('commitWrite tracks explicit COMMITTING state and clears _committing flag in finally on error', async () => {
      const secret = 'wsb-hmac-secret-1';
      const service = new ControlledWriteService({
        workspaceRoot: tmpDir,
        approvalSecret: secret,
        authorizedApprovers: ['alice_admin'],
        reviewExecutor: new ReviewExecutor({
          provider: reviewServer.createProvider(),
          repoRoot: REPO_ROOT,
        }),
      });

      const res = await service.requestWrite({
        requestId: 'req-commit-finally',
        workspaceId: tmpDir,
        requiresHumanApproval: true,
        files: [{ path: 'target.js', operation: 'CREATE', content: 'const ok = true;\n' }],
        reason: 'test committing state cleanup',
      });
      const sig = service.generateApprovalSignature(res.token, 'alice_admin');
      service.approveWrite(res.token, 'alice_admin', sig);

      // Observe state during commit via _persistTokenState spy
      const observedStatuses = [];
      const origPersist = service._persistTokenState.bind(service);
      jest.spyOn(service, '_persistTokenState').mockImplementation(st => {
        observedStatuses.push(st.status);
        return origPersist(st);
      });

      // Inject deterministic failure at txManager.commit after COMMITTING is entered
      jest
        .spyOn(service.txManager, 'commit')
        .mockImplementationOnce(() => {
          throw new Error('INJECTED_2PC_FAILURE');
        });

      await expect(service.commitWrite(res.token)).rejects.toThrow('INJECTED_2PC_FAILURE');
      expect(observedStatuses).toContain('COMMITTING');

      const state = service.activeRequests.get(res.token);
      expect(state._committing).toBe(false);
      expect(state.status).not.toBe('COMMITTING');

      // Now reject duplicate commit if status is explicitly COMMITTING
      state.status = 'COMMITTING';
      await expect(service.commitWrite(res.token)).rejects.toThrow(/Concurrent commit/i);
      state.status = 'PENDING_COMMIT';
    });

    test('DEF-005.3 verification: consumed approval tokens cannot be replayed across ControlledWriteService restarts', async () => {
      const secret = 'wsb-replay-secret';
      const ws1 = new ControlledWriteService({
        workspaceRoot: tmpDir,
        approvalSecret: secret,
        authorizedApprovers: ['alice_admin'],
        reviewExecutor: new ReviewExecutor({
          provider: reviewServer.createProvider(),
          repoRoot: REPO_ROOT,
        }),
      });
      const req = await ws1.requestWrite({
        requestId: 'req-replay-1',
        workspaceId: tmpDir,
        requiresHumanApproval: true,
        files: [{ path: 'once.txt', operation: 'CREATE', content: 'hello\n' }],
        reason: 'single-use token check',
      });
      const sig = ws1.generateApprovalSignature(req.token, 'alice_admin');
      ws1.approveWrite(req.token, 'alice_admin', sig);

      const ws2 = new ControlledWriteService({
        workspaceRoot: tmpDir,
        approvalSecret: secret,
        authorizedApprovers: ['alice_admin'],
      });
      expect(() => ws2.approveWrite(req.token, 'alice_admin', sig)).toThrow(/Replay Violation/i);
    });
  });

  describe('DEF-005.4 — AgentRuntime writeService credential forwarding without silent defaults', () => {
    test('forwards explicit crypto/ledger options only when provided and keeps keyless AgentRuntime fail-closed', async () => {
      const keyless = new AgentRuntime({ repoRoot: REPO_ROOT, workspaceRoot: tmpDir });
      expect(keyless.writeService.approvalSecret).toBeNull();
      expect(keyless.writeService.approvalPublicKey).toBeNull();
      expect(() =>
        keyless.writeService.generateApprovalSignature('tok_x', 'alice'),
      ).toThrow();

      const explicit = new AgentRuntime({
        repoRoot: tmpDir,
        approvalSecret: 'explicit-runtime-secret',
        authorizedApprovers: ['ops_reviewer'],
        requireSignedApproval: true,
      });
      expect(explicit.writeService.approvalSecret).toBe('explicit-runtime-secret');
      expect(explicit.writeService.authorizedApprovers).toContain('ops_reviewer');
      expect(explicit.writeService.requireSignedApproval).toBe(true);
      const { ControlledWriteService: CWS } = require('../../src/execution/controlled_write_service');
      expect(explicit.writeService).toBeInstanceOf(CWS);
      const explicitNonStrict = new AgentRuntime({
        repoRoot: tmpDir,
        approvalSecret: 'explicit-runtime-secret',
        authorizedApprovers: ['ops_reviewer'],
        provider: reviewServer.createProvider(),
      });
      const reqRes = await explicitNonStrict.writeService.requestWrite({
        requestId: 'req-runtime-sig',
        workspaceId: tmpDir,
        requiresHumanApproval: true,
        files: [{ path: 'forwarded.js', operation: 'CREATE', content: 'const ok = 1;\n' }],
        reason: 'verify forwarded HMAC secret',
      });
      const sig = explicitNonStrict.writeService.generateApprovalSignature(
        reqRes.token,
        'ops_reviewer',
      );
      expect(typeof sig).toBe('string');
      expect(sig.length).toBeGreaterThan(10);
      const approveRes = explicitNonStrict.writeService.approveWrite(
        reqRes.token,
        'ops_reviewer',
        sig,
      );
      expect(approveRes.status).toBe('PENDING_COMMIT');
    });
  });

  describe('DEF-006.2 — CorrectionRunEngine governance halt, signed resume & proposalHash binding', () => {
    test('halts in GOVERNANCE_PENDING and resumes cleanly via resumeAfterApproval only with valid signature', async () => {
      const secret = 'cr-governance-secret';
      const targetFile = path.join(tmpDir, 'src', 'app.js');
      fs.mkdirSync(path.dirname(targetFile), { recursive: true });
      fs.writeFileSync(targetFile, 'const safe = false;\n', 'utf8');

      const cws = new ControlledWriteService({
        workspaceRoot: tmpDir,
        approvalSecret: secret,
        authorizedApprovers: ['security_lead'],
        reviewExecutor: new ReviewExecutor({
          provider: reviewServer.createProvider(),
          repoRoot: REPO_ROOT,
        }),
      });
      const engine = new CorrectionRunEngine({
        workspace: tmpDir,
        controlledWriteService: cws,
        fingerprintWorkspace: () => crypto.createHash('sha256').update('fp').digest('hex'),
      });

      const runId = engine.createRun(
        { id: 'F-sec', category: 'Security', severity: 'CRITICAL', issue: 'Unsafe flag' },
        { workspaceId: tmpDir },
      );
      await engine.planCorrection(runId, {});

      const execRes = await engine.executeCorrection(runId, [
        { path: 'src/app.js', operation: 'MODIFY', content: 'const safe = true;\n' },
      ]);
      expect(execRes.status).toBe('GOVERNANCE_PENDING');
      expect(execRes.token).toBeTruthy();

      // Forged signature cannot resume correction
      await expect(
        engine.resumeAfterApproval(runId, 'security_lead', 'forged_sig'),
      ).rejects.toThrow();
      expect(fs.readFileSync(targetFile, 'utf8')).toBe('const safe = false;\n');

      // Valid signed approval resumes and applies the change across restart
      const validSig = cws.generateApprovalSignature(execRes.token, 'security_lead');
      const engineReloaded = new CorrectionRunEngine({
        workspace: tmpDir,
        controlledWriteService: new ControlledWriteService({
          workspaceRoot: tmpDir,
          approvalSecret: secret,
          authorizedApprovers: ['security_lead'],
          reviewExecutor: cws.reviewExecutor,
        }),
        fingerprintWorkspace: () => crypto.createHash('sha256').update('fp').digest('hex'),
      });

      const resumeRes = await engineReloaded.resumeAfterApproval(
        runId,
        'security_lead',
        validSig,
      );
      expect(resumeRes.status).toBe('CORRECTION_APPLIED');
      expect(fs.readFileSync(targetFile, 'utf8')).toBe('const safe = true;\n');
    });
  });

  describe('DEF-006.3 — FindingDiffEngine disambiguates distinct findings at same file/line', () => {
    test('separates findings in the same file/line by category, severity, and issue/title/description', () => {
      const diffEngine = new FindingDiffEngine();
      const baseFindings = [
        {
          category: 'Security',
          severity: 'CRITICAL',
          file: 'src/auth.js',
          line: 42,
          issue: 'SQL injection via unparameterized query',
        },
        {
          category: 'Maintainability',
          severity: 'LOW',
          file: 'src/auth.js',
          line: 42,
          issue: 'Unused local variable',
        },
      ];
      const newFindings = [
        {
          category: 'Security',
          severity: 'CRITICAL',
          file: 'src/auth.js',
          line: 42,
          issue: 'Missing auth check before route handler',
        },
      ];

      const diff = diffEngine.compare(baseFindings, newFindings);
      expect(diff.resolved).toHaveLength(2);
      expect(diff.unresolved).toHaveLength(0);
      expect(diff.new).toHaveLength(1);
      expect(diff.regressed).toHaveLength(1);

      // Identical metadata at different line numbers must NOT collide
      const lineDiff = diffEngine.compare(
        [{ type: 'Security', severity: 'HIGH', file: 'src/auth.js', line: 10, title: 'Weak check' }],
        [{ type: 'Security', severity: 'HIGH', file: 'src/auth.js', line: 42, title: 'Weak check' }],
      );
      expect(lineDiff.resolved).toHaveLength(1);
      expect(lineDiff.new).toHaveLength(1);
      expect(lineDiff.unchanged).toHaveLength(0);
    });
  });
});
