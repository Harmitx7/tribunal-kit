'use strict';

/**
 * How commands tell what they do. Nobody watches here, as in a pipe: the operation is tracked
 * all the same, and nothing is printed.
 */

const { startOperation, hasViewer } = require('../../src/utils/operation');

function start(options) {
  const operation = startOperation('Install', options);
  const events = [];
  operation.tracker.onEvent = event =>
    events.push(
      `${event.operationId === operation.tracker.operationId ? '' : '> '}${event.eventType}`,
    );
  return { operation, events, status: () => operation.tracker.getStatus() };
}

let written;
beforeEach(() => {
  written = [];
  for (const stream of [process.stdout, process.stderr]) {
    jest.spyOn(stream, 'write').mockImplementation(text => written.push(String(text)) > 0);
  }
});
afterEach(() => {
  jest.restoreAllMocks();
  expect(written).toEqual([]);
});

test('every step is an operation of its own, which ends when the next one begins', () => {
  const { operation, events, status } = start();
  operation.check('Checking the project', 'C:/shop');
  operation.analyze('Comparing versions');
  operation.step('Copying files');
  operation.progress(1, 4, 'files');
  operation.progress(4, 4, 'files');
  operation.step('Writing the manifest');
  // The count starts again, which one operation alone would not allow.
  operation.progress(1, 2, 'files');
  expect(status()).toBe('running');
  expect(operation.complete('Done')).toBe(false);
  expect(status()).toBe('completed');
  expect(events).toEqual([
    '> evidence_collecting',
    '> operation_completed',
    '> analysis_in_progress',
    '> operation_completed',
    '> operation_started',
    '> progress_updated',
    '> progress_updated',
    '> operation_completed',
    '> operation_started',
    '> progress_updated',
    '> operation_completed',
    'operation_completed',
  ]);
});

test('a failure ends the step and the operation, and keeps the error as it is', () => {
  const { operation, status } = start();
  operation.step('Copying files');
  const error = Object.assign(new Error('disk is full'), { code: 'ENOSPC' });
  const { stack } = error;
  expect(operation.fail(error, { next: 'Free some space' })).toBe(false);
  expect(status()).toBe('failed');
  const event = operation.tracker.events.at(-1);
  expect(event).toMatchObject({
    eventType: 'validation_failed',
    title: 'Install',
    error: { message: 'disk is full', code: 'ENOSPC', stack },
    nextAction: 'Free some space',
  });
  expect(error).toMatchObject({ message: 'disk is full', code: 'ENOSPC', stack });
});

test('a step that fails alone leaves the operation going', () => {
  const { operation, events, status } = start();
  operation.step('Aider CLI');
  operation.failStep(new Error('EACCES'));
  expect(status()).toBe('running');
  operation.step('Claude Code CLI');
  operation.complete('1 of 2');
  expect(status()).toBe('completed');
  expect(events.filter(type => type === '> validation_failed')).toHaveLength(1);
});

test('a step that is done does not fail with the operation', () => {
  const { operation, events, status } = start();
  operation.step('Aider CLI');
  operation.completeStep();
  operation.completeStep();
  operation.fail(new Error('1 of 2 failed'));
  expect(status()).toBe('failed');
  expect(events).toEqual(['> operation_started', '> operation_completed', 'validation_failed']);
});

test('a warning is no failure', () => {
  const { operation, status } = start();
  operation.warn('AGENTS.md was not changed');
  expect(status()).toBe('running');
  operation.complete('Done');
  expect(status()).toBe('completed');
});

test('cancelling ends the step as well', () => {
  const { operation, events, status } = start();
  operation.step('Copying files');
  operation.cancel('Stopped');
  expect(status()).toBe('cancelled');
  expect(events.slice(-2)).toEqual(['> operation_cancelled', 'operation_cancelled']);
});

test('after the end nothing changes any more', () => {
  const { operation, events, status } = start();
  operation.complete('Done');
  const count = events.length;
  operation.step('Late');
  operation.progress(1, 2, 'files');
  operation.warn('late');
  operation.fail(new Error('late'));
  operation.cancel('late');
  operation.complete('late');
  expect(events).toHaveLength(count);
  expect(status()).toBe('completed');
});

test('facts are what the event says about the result', () => {
  const { operation } = start();
  operation.complete('Done', { Files: 3, Project: 'C:/shop' }, 'tk status');
  expect(operation.tracker.events.at(-1)).toMatchObject({
    summary: 'Done',
    evidence: { Files: 3, Project: 'C:/shop' },
    nextAction: 'tk status',
  });
});

test('a wrong event or a broken listener does not reach the command', () => {
  const { operation } = start();
  operation.progress(1, 2, 'files');
  operation.step('Copying files');
  expect(() => {
    operation.progress(5, 4, 'files');
    operation.progress(-1, 4, 'files');
    operation.progress(3, 4, 'files');
    operation.progress(2, 4, 'files');
    operation.warn(undefined);
  }).not.toThrow();
  operation.tracker.onEvent = () => {
    throw new Error('the display broke');
  };
  expect(() => {
    operation.step('Next');
    operation.pause();
    operation.resume();
    operation.complete('Done');
  }).not.toThrow();
  expect(operation.tracker.getStatus()).toBe('completed');
});

test('a step can say what was done, and only its own end says it', () => {
  const { operation } = start();
  operation.step('Copying files');
  operation.completeStep('871 files');
  operation.completeStep('nothing');
  operation.complete('Done');
  const ends = operation.tracker.events.map(event => event.summary);
  expect(ends).not.toContain('nothing');
});

test('what belongs to a screen does nothing without one', async () => {
  const { operation, status } = start({ screen: { version: '1', titles: {} } });
  operation.plan(['Copy files']);
  operation.present({ metrics: [{ label: 'Files', value: 3 }] });
  expect(operation.complete('Done')).toBe(false);
  await operation.settled();
  expect(status()).toBe('completed');
});

test('two operations at once do not mix', () => {
  const first = start();
  const second = start();
  first.operation.step('A');
  second.operation.step('B');
  first.operation.fail(new Error('it broke'));
  expect(first.status()).toBe('failed');
  expect(second.status()).toBe('running');
  second.operation.complete('Done');
  expect(second.status()).toBe('completed');
});

describe('who watches', () => {
  const saved = {};
  const streams = { stdout: process.stdout, stderr: process.stderr };
  const VARIABLES = ['NODE_ENV', 'CI', 'TERM'];
  beforeEach(() => {
    for (const name of VARIABLES) saved[name] = process.env[name];
    for (const name of VARIABLES) delete process.env[name];
    for (const [name, stream] of Object.entries(streams)) {
      saved[name] = Object.getOwnPropertyDescriptor(stream, 'isTTY');
      Object.defineProperty(stream, 'isTTY', { value: true, configurable: true });
    }
  });
  afterEach(() => {
    for (const name of VARIABLES) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
    for (const [name, stream] of Object.entries(streams)) {
      if (saved[name]) Object.defineProperty(stream, 'isTTY', saved[name]);
      else delete stream.isTTY;
    }
  });
  const setTTY = (name, value) =>
    Object.defineProperty(streams[name], 'isTTY', { value, configurable: true });

  test('a person at a terminal', () => expect(hasViewer()).toBe(true));
  test('nobody when stdout goes to a file', () => {
    setTTY('stdout', false);
    expect(hasViewer()).toBe(false);
  });
  test('nobody when stderr goes to a file', () => {
    setTTY('stderr', undefined);
    expect(hasViewer()).toBe(false);
  });
  test.each([
    ['CI', 'true'],
    ['TERM', 'dumb'],
    ['NODE_ENV', 'test'],
  ])('nobody with %s=%s', (name, value) => {
    process.env[name] = value;
    expect(hasViewer()).toBe(false);
  });
  test('nobody with --quiet', () => {
    const operation = startOperation('Install', { isQuiet: true });
    expect(operation.isShown).toBe(false);
    operation.step('Copying files');
    expect(operation.complete('Done')).toBe(false);
  });
});
