'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { SwarmOrchestrator } = require('../../.agent/scripts/swarm_dispatcher');

describe('Wave 0 WS-D: SwarmOrchestrator.executeDAG Failure Cascading & Promise Scheduling (DEF-033.1, DEF-033.2)', () => {
  let tmpDir;
  let origCwd;

  beforeEach(() => {
    origCwd = process.cwd();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w0-swarm-'));
    fs.mkdirSync(path.join(tmpDir, '.agent', 'memory'), { recursive: true });
    process.chdir(tmpDir);
  });

  afterEach(() => {
    process.chdir(origCwd);
    jest.restoreAllMocks();
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('DEF-033.1: upstream failure blocks direct and transitive dependents (SKIPPED_UPSTREAM_FAILED) while independent branch runs', async () => {
    const executed = [];
    const orch = new SwarmOrchestrator(null);
    orch.executeWorker = async task => {
      executed.push(task.id);
      if (task.id === 't1') {
        return { agent: 'security-auditor', status: 'failure', result: 'Audit failed' };
      }
      return { agent: task.agent || 'logic-reviewer', status: 'success', result: 'OK' };
    };

    const results = await orch.executeDAG({
      tasks: [
        { id: 't1', agent: 'security-auditor', deps: [] },
        { id: 't2', agent: 'logic-reviewer', deps: ['t1'] },
        { id: 't3', agent: 'logic-reviewer', deps: ['t2'] },
        { id: 't4_indep', agent: 'logic-reviewer', deps: [] },
      ],
    });

    expect(executed).toEqual(expect.arrayContaining(['t1', 't4_indep']));
    expect(executed).not.toContain('t2');
    expect(executed).not.toContain('t3');

    const byId = Object.fromEntries(results.map(r => [r.id || r.taskId || r.agent, r]));
    expect(byId.t2 || results.find(r => r.taskId === 't2' && r.status === 'SKIPPED_UPSTREAM_FAILED')).toBeDefined();
    expect(results.filter(r => r.status === 'SKIPPED_UPSTREAM_FAILED')).toHaveLength(2);
  });

  test('DEF-033.1 adversarial: EXECUTION_ERROR, rejected worker promise, or unknown status cascades SKIPPED_UPSTREAM_FAILED', async () => {
    const executed = [];
    const orch = new SwarmOrchestrator(null);
    orch.executeWorker = async task => {
      executed.push(task.id);
      if (task.id === 'e1') return { status: 'EXECUTION_ERROR', authoritative: false };
      if (task.id === 'e2') throw new Error('Worker crashed');
      if (task.id === 'e3') return { status: 'UNKNOWN_BOGUS_STATUS' };
      return { status: 'success' };
    };

    const results = await orch.executeDAG({
      tasks: [
        { id: 'e1', agent: 'logic-reviewer', deps: [] },
        { id: 'e2', agent: 'logic-reviewer', deps: [] },
        { id: 'e3', agent: 'logic-reviewer', deps: [] },
        { id: 'd1', agent: 'logic-reviewer', deps: ['e1'] },
        { id: 'd2', agent: 'logic-reviewer', deps: ['e2'] },
        { id: 'd3', agent: 'logic-reviewer', deps: ['e3'] },
      ],
    });

    expect(executed).not.toContain('d1');
    expect(executed).not.toContain('d2');
    expect(executed).not.toContain('d3');
    expect(results.filter(r => r.status === 'SKIPPED_UPSTREAM_FAILED')).toHaveLength(3);
  });

  test('DEF-033.1 deadlock check: cycle in DAG still throws DAG deadlock detected', async () => {
    const orch = new SwarmOrchestrator(null);
    orch.executeWorker = async () => ({ status: 'success' });

    await expect(
      orch.executeDAG({
        tasks: [
          { id: 'a', agent: 'logic-reviewer', deps: ['b'] },
          { id: 'b', agent: 'logic-reviewer', deps: ['a'] },
        ],
      }),
    ).rejects.toThrow(/deadlock/i);
  });

  test('DEF-033.2: executeDAG uses Promise settlement without setTimeout polling loop', async () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, '../../.agent/scripts/swarm_dispatcher.js'),
      'utf8',
    );
    const dagSection = src.slice(src.indexOf('async executeDAG('), src.indexOf('async executeWorker('));
    expect(dagSection).not.toMatch(/setTimeout\s*\(/);

    const orch = new SwarmOrchestrator(null);
    orch.executeWorker = async t => ({ taskId: t.id, status: 'success' });

    const tasks = [];
    for (let i = 0; i < 15; i++) {
      tasks.push({ id: `n${i}`, agent: 'logic-reviewer', deps: i === 0 ? [] : [`n${i - 1}`] });
    }
    const t0 = Date.now();
    const res = await orch.executeDAG({ tasks });
    const elapsed = Date.now() - t0;
    expect(res).toHaveLength(15);
    expect(elapsed).toBeLessThan(200);
  });
});
