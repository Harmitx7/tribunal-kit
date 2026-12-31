'use strict';

/**
 * What the listeners of Autopilot hear about a run, and that it matches how the run really ends.
 * The answers of the service are the same as before there were these events.
 */

const path = require('path');
const autopilot = require('../../src/autopilot/service');
const { ActivityTracker } = require('../../src/activity');
const { KernStateMachine } = require('../../src/tui/kern');

const ROOT = path.resolve(__dirname, '../..');
const SNAPSHOT = {
  root: ROOT,
  fresh: true,
  baseDigest: 'a'.repeat(40),
  workingTreeDigest: 'b'.repeat(64),
  observedPaths: ['src/auth.js'],
};
const FAILURE = { status: 'blocked', reason: 'policy-or-verification-failure' };
const EVIDENCE = [{ file: 'src/auth.js', tier: 'HIGH', affected: 3 }];

/**
 * The service with a planner that asks for the inspection only. Every plan of today also needs
 * something that no program can execute, so none of them ends as verified.
 */
function withInspectionOnly() {
  let service;
  jest.isolateModules(() => {
    const engine = require('../../src/system1/decision_engine');
    const planAutopilot = request => {
      const plan = engine.planAutopilot(request);
      const nodes = plan.nodes.filter(node => node.id === 'cli:understand:impact');
      return { ...plan, nodes, requirements: ['architecture'] };
    };
    jest.doMock('../../src/system1/decision_engine', () => ({ ...engine, planAutopilot }));
    service = require('../../src/autopilot/service');
    jest.dontMock('../../src/system1/decision_engine');
  });
  return service;
}

/** Runs a plan, and returns its result with everything that a listener heard. */
async function run(options = {}, { during, createAutopilotService } = {}) {
  const heard = [];
  const create = createAutopilotService || autopilot.createAutopilotService;
  const service = create({
    root: ROOT,
    collectEvidence: () => SNAPSHOT,
    inspectScope: async () => EVIDENCE,
    onEvent: (event, status) => heard.push({ ...event, operationStatus: status }),
    ...options,
  });
  const { planId, nodes } = service.plan({
    task: 'Build JWT authentication',
    targets: ['src/auth.js'],
  });
  const execution = service.execute({ planId });
  if (during) await during(service, planId);
  const result = await execution;
  const own = heard.filter(event => event.operationId === planId);
  const steps = heard.filter(event => event.operationId !== planId);
  return { service, planId, nodes, result, heard, own, steps };
}

/** What KERN says at the end. */
function follow({ planId, heard }) {
  const machine = new KernStateMachine({ operationId: planId });
  heard.forEach(event => machine.handle(event, event.operationStatus));
  return { state: machine.state, isFinal: machine.isFinal };
}

describe('a run that fails', () => {
  const failing = { inspectScope: async () => Promise.reject(new Error('disk is full')) };

  test('ends its operation', async () => {
    const outcome = await run(failing);
    const last = outcome.own[outcome.own.length - 1];
    expect(last).toMatchObject({
      eventType: 'validation_failed',
      title: 'Autopilot execution blocked',
      error: { message: 'Execution could not verify evidence' },
      operationStatus: 'failed',
    });
    expect(follow(outcome)).toEqual({ state: 'error', isFinal: true });
  });

  test('gives the same answer as before, also when it is asked again', async () => {
    const { service, planId, result } = await run(failing);
    expect(result).toEqual(FAILURE);
    expect(await service.execute({ planId })).toEqual(FAILURE);
    expect(service.cancel({ planId })).toEqual({ status: 'inactive' });
  });

  test('is heard once, and after it nothing', async () => {
    const { own, heard } = await run(failing);
    expect(own.filter(event => event.eventType === 'validation_failed')).toHaveLength(1);
    expect(heard[heard.length - 1]).toBe(own[own.length - 1]);
  });

  test('because the workspace changed', async () => {
    let calls = 0;
    const outcome = await run({
      collectEvidence: () => ({
        ...SNAPSHOT,
        workingTreeDigest: (++calls > 1 ? 'c' : 'b').repeat(64),
      }),
    });
    expect(outcome.result).toEqual(FAILURE);
    expect(follow(outcome)).toEqual({ state: 'error', isFinal: true });
  });
});

describe('a failed step', () => {
  test('is terminal for itself, and leaves the run going', async () => {
    const { steps } = await run({
      inspectScope: async () => Promise.reject(new Error('disk is full')),
    });
    const failure = steps.find(event => event.eventType === 'validation_failed');
    expect(failure).toMatchObject({ operationStatus: 'running' });
    // The reason stays inside the service, as before.
    expect(JSON.stringify(steps)).not.toContain('disk is full');
  });

  test('does not end what KERN shows', async () => {
    const outcome = await run({
      inspectScope: async () => Promise.reject(new Error('disk is full')),
    });
    const heard = outcome.heard.slice(0, outcome.heard.indexOf(outcome.own.at(-1)));
    expect(heard.some(event => event.eventType === 'validation_failed')).toBe(true);
    expect(follow({ ...outcome, heard }).isFinal).toBe(false);
  });

  test('a failed check of any tracker is not final without terminal', () => {
    const statuses = [];
    const tracker = new ActivityTracker({ title: 'Build' });
    const machine = new KernStateMachine({ operationId: tracker.operationId });
    tracker.onEvent = event => {
      machine.handle(event, tracker.getStatus());
      statuses.push(tracker.getStatus());
    };
    tracker.start('Build');
    tracker.failed('Lint', new Error('2 problems'));
    expect(machine).toMatchObject({ state: 'error', isFinal: false });
    tracker.analyzing('Fixing');
    tracker.complete('Done');
    expect(statuses).toEqual(['running', 'running', 'running', 'completed']);
    expect(machine).toMatchObject({ state: 'success', isFinal: true });
  });
});

describe('a run that does not fail', () => {
  test('tells what it does, in the order in which it happens', async () => {
    const { steps, own, result } = await run();
    expect(result.status).toBe('awaiting-evidence');
    expect(own[0].eventType).toBe('operation_started');
    expect(steps.map(event => event.eventType)).toEqual([
      'operation_started',
      'evidence_collecting',
      'tool_executing',
      'analysis_in_progress',
      'operation_completed',
    ]);
    expect(new Set(steps.map(event => event.operationId)).size).toBe(1);
  });

  test('names what was not executed, and asks for the approval', async () => {
    const outcome = await run();
    const { own, result } = outcome;
    const skipped = result.results.filter(({ status }) => status === 'BLOCKED');
    expect(skipped.length).toBeGreaterThan(0);
    const warnings = own.filter(event => event.eventType === 'warning_detected');
    expect(warnings.map(event => event.warning.message)).toEqual(
      skipped.map(({ agentId, disposition }) => `${agentId} was not executed (${disposition})`),
    );
    expect(own.at(-1)).toMatchObject({
      eventType: 'human_approval_required',
      operationStatus: 'blocked',
    });
    expect(follow(outcome)).toEqual({ state: 'warning', isFinal: false });
  });

  test('a verified run says that it approves nothing', async () => {
    const outcome = await run({}, withInspectionOnly());
    expect(outcome.result.status).toBe('verified');
    expect(outcome.own.at(-1)).toMatchObject({
      eventType: 'operation_completed',
      summary: 'Required evidence verified',
      nextAction: expect.stringMatching(/approves no write/),
      operationStatus: 'completed',
    });
  });

  test('a cancelled run ends as cancelled, and so does its step', async () => {
    let entered;
    const started = new Promise(resolve => (entered = resolve));
    const outcome = await run(
      {
        inspectScope: (_root, _targets, signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
            entered();
          }),
      },
      {
        during: async (service, planId) => {
          await started;
          service.cancel({ planId });
        },
      },
    );
    expect(outcome.result).toEqual({ status: 'cancelled' });
    expect(outcome.own.at(-1).eventType).toBe('operation_cancelled');
    expect(outcome.steps.at(-1).eventType).toBe('operation_cancelled');
    expect(follow(outcome)).toEqual({ state: 'idle', isFinal: true });
  });
});

test('a listener that throws while a step runs does not change the answer', async () => {
  const expected = (await run()).result;
  const { result } = await run({
    onEvent: event => {
      if (event.eventType === 'tool_executing') throw new Error('the display broke');
    },
  });
  const stable = ({ envelope: _envelope, ...rest }) => rest;
  expect(stable(result)).toEqual(stable(expected));
});
