'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  ControlledWriteService,
  computeSha256: _computeSha256,
} = require('../../src/execution/controlled_write_service');
const { ReviewExecutor } = require('../../src/execution/review_executor');
const { startLocalReviewServer } = require('../helpers/local_review_server');

describe('ControlledWriteService', () => {
  let service;
  let testWorkspace;
  let reviewServer;

  beforeAll(async () => {
    testWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-cws-ws-'));
    reviewServer = await startLocalReviewServer(body => {
      if (JSON.stringify(body).includes('SECRET')) {
        return {
          verdict: 'REJECTED',
          confidence: 0.99,
          findings: [{ severity: 'CRITICAL', title: 'Secret detected' }],
        };
      }
      return { verdict: 'APPROVED', confidence: 0.96, findings: [] };
    });
  });

  afterAll(async () => {
    if (reviewServer) await reviewServer.close();
    if (testWorkspace) {
      try {
        fs.rmSync(testWorkspace, { recursive: true, force: true });
      } catch (_) {}
    }
  });

  beforeEach(() => {
    service = new ControlledWriteService({
      workspaceRoot: testWorkspace,
      approvalSecret: 'cw_test_secret',
      authorizedApprovers: ['human_reviewer'],
      reviewExecutor: new ReviewExecutor({
        provider: reviewServer.createProvider(),
        repoRoot: path.resolve(__dirname, '..', '..'),
      }),
    });
  });

  it('rejects missing workspaceId', async () => {
    await expect(service.requestWrite({ files: [], reason: 'test' })).rejects.toThrow(
      'Missing workspaceId',
    );
  });

  it('handles Tier 0 Fast-Path for ALLOW policy (dry run)', async () => {
    const res = await service.requestWrite(
      {
        requestId: 'req-1',
        workspaceId: 'test-ws',
        agentId: 'agent-1',
        files: [{ path: 'test.css', operation: 'CREATE', content: 'body { color: red; }' }],
        reason: 'Update the styles correctly',
      },
      { dryRun: true },
    );

    expect(res.policy).toBe('ALLOW');
    expect(res.verdict).toBe('APPROVED');
  });

  it('requires human approval for critical files', async () => {
    const res = await service.requestWrite({
      requestId: 'req-2',
      workspaceId: 'test-ws',
      agentId: 'agent-1',
      files: [
        { path: 'tribunal-kit/src/execution/index.js', operation: 'MODIFY', content: 'malicious' },
      ],
      reason: 'Hack',
    });

    expect(res.status).toBe('HUMAN_APPROVAL_REQUIRED');
  });

  it('requires explicit human gate for local HTTP review and commits only after cryptographic approval', async () => {
    // Unconfigured service without human crypto authority must fail closed for localhost HTTP review
    const unconfigured = new ControlledWriteService({
      workspaceRoot: testWorkspace,
      reviewExecutor: new ReviewExecutor({
        provider: reviewServer.createProvider(),
        repoRoot: path.resolve(__dirname, '..', '..'),
      }),
    });
    const rejectedLocal = await unconfigured.requestWrite({
      requestId: 'req-3-unauth',
      workspaceId: 'test-ws',
      agentId: 'agent-1',
      files: [{ path: 'safe.js', operation: 'CREATE', content: 'console.log("hello");' }],
      reason: 'Add logic',
    });
    expect(rejectedLocal.status).toBe('REJECTED');

    const req = {
      requestId: 'req-3',
      workspaceId: 'test-ws',
      agentId: 'agent-1',
      files: [{ path: 'safe.js', operation: 'CREATE', content: 'console.log("hello");' }],
      reason: 'Add logic',
    };

    // Localhost HTTP transport cannot self-authorize autonomous PENDING_COMMIT; requires Human Gate
    const res = await service.requestWrite(req);
    expect(res.verdict).toBe('APPROVED');
    expect(res.status).toBe('HUMAN_APPROVAL_REQUIRED');

    const sig = service.generateApprovalSignature(res.token, 'human_reviewer');
    const approved = service.approveWrite(res.token, 'human_reviewer', sig);
    expect(approved.status).toBe('PENDING_COMMIT');

    const commitRes = await service.commitWrite(res.token);
    expect(commitRes.status).toBe('COMMITTED');

    const fp = path.join(testWorkspace, 'safe.js');
    expect(fs.existsSync(fp)).toBe(true);
    fs.unlinkSync(fp); // cleanup
  });

  it('enforces TOCTOU hash binding', async () => {
    const req = {
      requestId: 'req-4',
      workspaceId: 'test-ws',
      agentId: 'agent-1',
      files: [{ path: 'safe.js', operation: 'CREATE', content: 'safe' }],
      reason: 'Add safe',
    };

    const res = await service.requestWrite(req);
    const sig = service.generateApprovalSignature(res.token, 'human_reviewer');
    service.approveWrite(res.token, 'human_reviewer', sig);

    // Manually mutate the proposal hash to simulate a change
    const state = service.activeRequests.get(res.token);
    state.proposalHash = 'tampered';

    await expect(service.commitWrite(res.token)).rejects.toThrow('STALE_REVIEW');
  });

  it('rejects bypass due to unknown agent', async () => {
    const res = await service.requestWrite(
      {
        requestId: 'req-5',
        workspaceId: 'test-ws',
        agentId: 'UNKNOWN_AGENT',
        files: [{ path: 'test.css', operation: 'CREATE', content: 'body { color: red; }' }],
        reason: 'Update styles',
      },
      { dryRun: true },
    );

    expect(res.policy).toBe('REVIEW_REQUIRED'); // Unknown agent escalates
  });
});
