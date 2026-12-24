'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { AgentDispatcher } = require('../../src/execution/agent_dispatcher');
const { EvidenceBus } = require('../../src/execution/evidence_bus');

describe('Wave 0 WS-D: AgentDispatcher.dispatch Protocol Normalization (DEF-NEW-001.1)', () => {
  let tmpDir;
  let evidenceBus;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w0-disp-'));
    evidenceBus = new EvidenceBus({ evidenceDir: tmpDir });
  });

  afterEach(() => {
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('DEF-NEW-001.1: SUCCEEDED status from runtime is normalized to canonical SUCCESS without misclassifying as FAILURE', async () => {
    const dispatcher = new AgentDispatcher({
      evidenceBus,
      runtime: {
        evidenceBus,
        executeTask: async task => ({
          taskId: task.taskId,
          agentId: task.agentId,
          status: 'SUCCEEDED',
          findings: [],
        }),
      },
    });

    const report = await dispatcher.dispatch([
      { taskId: 'parent', agentId: 'logic-reviewer' },
      { taskId: 'child', agentId: 'security-auditor', dependencies: ['parent'] },
    ]);

    expect(report.status).toBe('SUCCESS');
    expect(report.completedTasks).toBe(2);
    expect(report.failedTasks).toBe(0);
    expect(report.blockedTasks).toBe(0);
    expect(report.results.parent.status).toBe('SUCCESS');
    expect(report.results.child.status).toBe('SUCCESS');
  });

  test('DEF-NEW-001.1 mixed & FAILED statuses: FAILED cascades BLOCKED while SUCCEEDED counts completed', async () => {
    const dispatcher = new AgentDispatcher({
      evidenceBus,
      runtime: {
        evidenceBus,
        executeTask: async task => {
          if (task.taskId === 'fail_root') {
            return { taskId: task.taskId, agentId: task.agentId, status: 'FAILED', findings: [] };
          }
          return { taskId: task.taskId, agentId: task.agentId, status: 'SUCCEEDED', findings: [] };
        },
      },
    });

    const report = await dispatcher.dispatch([
      { taskId: 'ok_root', agentId: 'logic-reviewer' },
      { taskId: 'fail_root', agentId: 'security-auditor' },
      { taskId: 'blocked_child', agentId: 'backend-specialist', dependencies: ['fail_root'] },
    ]);

    expect(report.status).toBe('PARTIAL_SUCCESS');
    expect(report.completedTasks).toBe(1);
    expect(report.failedTasks).toBe(1);
    expect(report.blockedTasks).toBe(1);
    expect(report.results.fail_root.status).toBe('FAILURE');
    expect(report.results.blocked_child.status).toBe('BLOCKED');
  });

  test('DEF-NEW-001.1 adversarial: unrecognized/malformed statuses fail closed as ERROR and block dependents', async () => {
    const dispatcher = new AgentDispatcher({
      evidenceBus,
      runtime: {
        evidenceBus,
        executeTask: async task => ({
          taskId: task.taskId,
          agentId: task.agentId,
          status: task.taskId === 'bad_enum' ? 'MYSTERY_STATE' : undefined,
          findings: [],
        }),
      },
    });

    const report = await dispatcher.dispatch([
      { taskId: 'bad_enum', agentId: 'logic-reviewer' },
      { taskId: 'missing_status', agentId: 'security-auditor' },
      { taskId: 'downstream', agentId: 'backend-specialist', dependencies: ['bad_enum'] },
    ]);

    expect(report.status).toBe('FAILURE');
    expect(report.completedTasks).toBe(0);
    expect(report.failedTasks).toBe(2);
    expect(report.blockedTasks).toBe(1);
    expect(report.results.bad_enum.status).toBe('ERROR');
    expect(report.results.missing_status.status).toBe('ERROR');
    expect(report.results.downstream.status).toBe('BLOCKED');
  });
});
