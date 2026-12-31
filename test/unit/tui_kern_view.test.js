'use strict';

/** KERN on a screen, following real operations of the activity layer. */

const { ActivityTracker } = require('../../src/activity');
const { detectCapabilities } = require('../../src/tui/capabilities');
const { followOperation } = require('../../src/tui/kern-view');
const { RenderScheduler, getScheduler } = require('../../src/tui/scheduler');
const { visibleWidth } = require('../../src/tui/text');
const { FakeTerminal } = require('../helpers/screen');
const { TRUECOLOR } = require('../helpers/terminal');

const views = [];
beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  views.splice(0).forEach(view => view.dispose());
  expect(jest.getTimerCount()).toBe(0);
  jest.useRealTimers();
});

/** An operation that KERN follows on a fake terminal. */
function follow({ env = TRUECOLOR, platform = 'linux', size, tracker: trackerOptions } = {}) {
  const terminal = new FakeTerminal(size);
  const capabilities = detectCapabilities({ env, stream: terminal, platform });
  const tracker = new ActivityTracker({ title: 'Build', ...trackerOptions });
  // Its own scheduler, because every test has a new clock.
  const scheduler = new RenderScheduler();
  const view = followOperation(tracker, { stream: terminal, capabilities, scheduler });
  views.push(view);
  return { terminal, tracker, view, screen: () => terminal.lines.join('\n') };
}
const wait = (ms = 200) => jest.advanceTimersByTime(ms);

describe('an operation', () => {
  test('nothing is drawn before it starts', () => {
    const { terminal } = follow();
    wait(1000);
    expect(terminal.output).toBe('');
    expect(jest.getTimerCount()).toBe(0);
  });

  test('that succeeds', () => {
    const { terminal, tracker, screen } = follow();
    tracker.start('Build', 'Compile everything');
    wait();
    expect(screen()).toMatch(/Working[^]*Build[^]*Compile everything/);
    expect(terminal.isCursorVisible).toBe(false);

    tracker.collectingEvidence('Node.js version', 'at least 18');
    wait();
    expect(screen()).toMatch(/Scanning[^]*Node\.js version/);
    tracker.analyzing('Reading the sources', '120 files');
    wait();
    expect(screen()).toMatch(/Thinking[^]*Reading the sources/);
    tracker.executingTool('tsc', 'strict');
    wait();
    expect(screen()).toMatch(/Working[^]*tsc/);
    expect(screen()).not.toMatch(/Thinking|Scanning/);

    tracker.complete('All files compiled');
    expect(screen()).toMatch(/Completed[^]*Build[^]*All files compiled/);
    expect(terminal.lines.length).toBe(7);
    expect(terminal.isCursorVisible).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('that is over at once is shown at once', () => {
    const { tracker, screen } = follow();
    tracker.start('Build');
    tracker.complete('Nothing to do');
    expect(screen()).toMatch(/Completed[^]*Nothing to do/);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('that fails', () => {
    const { terminal, tracker, screen } = follow();
    tracker.start('Build');
    wait();
    tracker.failed('Build', new Error('disk is full'), null, { terminal: true });
    expect(screen()).toMatch(/Failed[^]*Build[^]*disk is full/);
    expect(terminal.isCursorVisible).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('with a failed check goes on', () => {
    const { terminal, tracker, screen } = follow();
    tracker.start('Build');
    tracker.failed('Lint', new Error('2 problems'));
    wait();
    expect(screen()).toMatch(/Check failed[^]*Lint[^]*2 problems/);
    expect(terminal.isCursorVisible).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
    tracker.executingTool('eslint --fix');
    wait();
    expect(screen()).toMatch(/Working[^]*eslint --fix/);
    expect(screen()).not.toContain('Check failed');
  });

  test('that is cancelled', () => {
    const { terminal, tracker, screen } = follow();
    tracker.start('Build');
    wait();
    tracker.cancel('by the user');
    expect(screen()).toMatch(/Cancelled[^]*by the user/);
    expect(screen()).not.toMatch(/Completed|Failed|Working/);
    expect(terminal.isCursorVisible).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('with warnings says so at the end', () => {
    const { tracker, screen } = follow();
    tracker.start('Build');
    tracker.warning('An old file was found');
    wait();
    expect(screen()).toMatch(/Working/);
    tracker.warning('Another old file was found');
    tracker.complete('Built');
    expect(screen()).toMatch(/Completed with 2 warnings/);
  });

  test('that needs approval stands still, with a cursor for the answer', () => {
    const { terminal, tracker, screen } = follow();
    tracker.start('Build');
    wait();
    tracker.approvalRequired('Delete the old build?', 'dist/ has 40 files');
    wait();
    expect(screen()).toMatch(/Needs attention[^]*Delete the old build\?/);
    expect(terminal.isCursorVisible).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('that failed can be tried again', () => {
    const { tracker, screen } = follow();
    tracker.start('Build');
    tracker.failed('Build', new Error('no network'), null, { terminal: true });
    tracker.retry(2, 3, 'network is back');
    wait();
    expect(screen()).toMatch(/Failed[^]*no network[^]*Working/);
    tracker.dispose?.();
  });

  test('does not come back to life after its end', () => {
    const { terminal, tracker } = follow();
    tracker.start('Build');
    tracker.complete('Built');
    const { output } = terminal;
    tracker.analyzing('A late message');
    tracker.warning('A late warning');
    wait(1000);
    expect(terminal.output).toBe(output);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('is not ended by its children', () => {
    const { tracker, screen } = follow();
    tracker.start('Build');
    const child = tracker.createChildTracker({ title: 'Styles' });
    child.start('Styles');
    child.complete('Styles built');
    wait();
    expect(screen()).toMatch(/Working/);
    expect(screen()).not.toContain('Styles built');
    tracker.complete('Built');
    expect(screen()).toMatch(/Completed[^]*Built/);
  });
});

describe('progress', () => {
  test('is counted as it was reported', () => {
    const { tracker, screen } = follow();
    tracker.start('Index');
    tracker.updateProgress({ current: 12, total: 40, unit: 'files' });
    wait();
    expect(screen()).toContain('12 of 40 files (30%)');
  });

  test('is not 100% before the end', () => {
    const { tracker, screen } = follow();
    tracker.start('Index');
    tracker.updateProgress({ current: 199, total: 200, unit: 'files' });
    wait();
    expect(screen()).toContain('199 of 200 files (99%)');
  });

  test('without a total has no percentage', () => {
    const { tracker, screen } = follow();
    tracker.start('Index');
    tracker.updateProgress({ current: 12, unit: 'files' });
    wait();
    expect(screen()).toContain('12 files so far');
    expect(screen()).not.toMatch(/%|null| of /);
  });
});

describe('many events', () => {
  test('are drawn at most 12 times in a second, and the last one is shown', () => {
    const { terminal, tracker, screen } = follow();
    tracker.start('Index');
    wait(1000);
    terminal.writes.length = 0;
    for (let i = 1; i <= 2000; i++) {
      tracker.updateProgress({ current: i, total: 2000, unit: 'files' });
      if (i % 2 === 0) jest.advanceTimersByTime(1);
    }
    expect(terminal.writes.length).toBeLessThanOrEqual(12);
    wait();
    expect(screen()).toContain('2000 of 2000 files (100%)');
  });

  test('a picture that does not change is not written', () => {
    const { terminal, tracker } = follow();
    tracker.start('Index');
    tracker.blocked('The database is locked', 'Close the other program');
    wait();
    terminal.writes.length = 0;
    wait(10000);
    expect(terminal.writes).toEqual([]);
  });

  test('while KERN works, only what moves is written', () => {
    const { terminal, tracker } = follow();
    tracker.start('Index');
    wait(1000);
    terminal.writes.length = 0;
    wait(1000);
    expect(terminal.writes.length).toBeGreaterThan(1);
    expect(terminal.writes.length).toBeLessThanOrEqual(12);
    // Neither the top of the hood nor its lower edge.
    expect(terminal.output).not.toMatch(/▄█████▄|▀██▄▄▄▄▄██▀/);
    terminal.writes.forEach(write => expect(write.length).toBeLessThan(400));
  });
});

describe('the rest of the terminal', () => {
  test('log lines stay, above KERN', () => {
    const { terminal, tracker } = follow();
    terminal.write('$ tk build\n');
    tracker.start('Build');
    for (let i = 1; i <= 3; i++) {
      wait();
      terminal.write(`log ${i}\n`);
    }
    wait();
    expect(terminal.lines.slice(0, 4)).toEqual(['$ tk build', 'log 1', 'log 2', 'log 3']);
    expect(terminal.lines.length).toBe(11);
  });

  test.each([20, 30, 39])('KERN is one line in %i columns', columns => {
    const { terminal, tracker } = follow({ size: { columns } });
    tracker.start('Compile everything that there is in this folder');
    wait();
    expect(terminal.lines.length).toBe(1);
    expect(visibleWidth(terminal.lines[0])).toBeLessThan(columns);
    expect(terminal.lines[0]).toMatch(/Working/);
  });

  test('KERN is one line in a low window', () => {
    const { terminal, tracker } = follow({ size: { rows: 6 } });
    tracker.start('Build');
    wait();
    expect(terminal.lines.length).toBe(1);
  });

  test('KERN follows the size of the window', () => {
    const { terminal, tracker } = follow({ size: { columns: 80 } });
    tracker.start('Build');
    wait();
    expect(terminal.lines.length).toBe(7);
    terminal.resize(30);
    wait();
    expect(terminal.lines.length).toBe(1);
    terminal.resize(80);
    wait();
    expect(terminal.lines.length).toBe(7);
  });

  test('control characters in a title do nothing', () => {
    const { tracker, screen } = follow();
    tracker.start('Build\x1b[2J\r\n\x07 all');
    wait();
    expect(screen()).toMatch(/Build +all/);
  });
});

describe('pause', () => {
  test('gives the terminal away, and takes it back', () => {
    const { terminal, tracker, view, screen } = follow();
    tracker.start('Build');
    wait();
    view.pause();
    expect(terminal.isCursorVisible).toBe(true);
    expect(screen()).toBe('');
    expect(jest.getTimerCount()).toBe(0);
    tracker.analyzing('Reading');
    wait(1000);
    expect(screen()).toBe('');
    view.resume();
    wait();
    expect(screen()).toMatch(/Thinking[^]*Reading/);
  });

  test('an operation that ends in a pause is still reported', () => {
    const { tracker, view, screen } = follow();
    tracker.start('Build');
    view.pause();
    tracker.complete('Built');
    view.resume();
    wait();
    expect(screen()).toMatch(/Completed[^]*Built/);
    expect(jest.getTimerCount()).toBe(0);
  });
});

test('after Ctrl+C nothing moves, while the program ends in its own time', () => {
  const { terminal, tracker, screen } = follow();
  const handler = () => {};
  process.on('SIGINT', handler);
  try {
    tracker.start('Build');
    wait();
    process.emit('SIGINT', 'SIGINT');
  } finally {
    process.removeListener('SIGINT', handler);
  }
  expect(terminal.isCursorVisible).toBe(true);
  wait();
  expect(jest.getTimerCount()).toBe(0);
  tracker.analyzing('Saving the state');
  wait();
  expect(screen()).toBe('');
  expect(jest.getTimerCount()).toBe(0);
  tracker.cancel('Ctrl+C');
  expect(screen()).toMatch(/Cancelled[^]*Ctrl\+C/);
});

describe('without animation', () => {
  const RUN = [
    tracker => tracker.start('Build', 'Compile everything'),
    tracker => tracker.collectingEvidence('Node.js version'),
    tracker => tracker.executingTool('tsc'),
    tracker =>
      tracker.updateProgress({ current: 1, total: 3 }, { title: 'Files', summary: 'a.ts' }),
    tracker =>
      tracker.updateProgress({ current: 2, total: 3 }, { title: 'Files', summary: 'b.ts' }),
    tracker =>
      tracker.updateProgress({ current: 3, total: 3 }, { title: 'Files', summary: 'c.ts' }),
    tracker => tracker.complete('3 files compiled'),
  ];
  const LINES = [
    'Working · Build',
    'Scanning · Collecting Evidence · Node.js version',
    'Working · Tool: tsc',
    'Working · Files',
    'Completed · Build · 3 files compiled',
  ];

  test.each([
    ['a pipe', { size: { isTTY: false } }],
    [
      'a pipe with forced colour',
      { size: { isTTY: false }, env: { ...TRUECOLOR, FORCE_COLOR: '3' } },
    ],
    ['NO_COLOR', { env: { ...TRUECOLOR, NO_COLOR: '1' } }],
    ['REDUCED_MOTION', { env: { ...TRUECOLOR, REDUCED_MOTION: '1' } }],
  ])('%s gets one line for each step', (_name, options) => {
    const { terminal, tracker } = follow(options);
    RUN.forEach(step => {
      step(tracker);
      expect(jest.getTimerCount()).toBe(0);
    });
    expect(terminal.lines.map(line => line.slice(6))).toEqual(LINES);
    expect(terminal.output).not.toMatch(/\x1b\[(?!\d+(;\d+)*m)/);
  });

  test.each([
    ['CI', { ...TRUECOLOR, CI: 'true' }],
    ['a dumb terminal', { TERM: 'dumb' }],
  ])('%s gets ASCII', (_name, env) => {
    const { terminal, tracker } = follow({ env, size: { columns: 200 } });
    tracker.start('Build');
    tracker.failed('Build', new Error('disk is full'), null, { terminal: true });
    expect(terminal.output).toMatch(/^[\x20-\x7e\n]+$/);
    expect(terminal.lines.map(line => line.slice(6))).toEqual([
      'Working - Build',
      'Failed - Build - disk is full',
    ]);
  });
});

test('the shared scheduler is the default', () => {
  const add = jest.spyOn(getScheduler(), 'add').mockImplementation(() => {});
  const stream = new FakeTerminal();
  const capabilities = detectCapabilities({ env: TRUECOLOR, stream, platform: 'linux' });
  const tracker = new ActivityTracker({ title: 'Build' });
  views.push(followOperation(tracker, { stream, capabilities }));
  tracker.start('Build');
  expect(add).toHaveBeenCalledTimes(1);
  add.mockRestore();
});

describe('the tracker', () => {
  test('keeps the listener that it had', () => {
    const seen = [];
    const onEvent = (...args) => seen.push(args);
    const { tracker, view } = follow({ tracker: { onEvent } });
    const result = tracker.start('Build');
    expect(seen).toEqual([[result.event, result.formatted]]);
    view.dispose();
    expect(tracker.onEvent).toBe(onEvent);
  });

  test('an error of that listener reaches the caller, as before', () => {
    const onEvent = () => {
      throw new Error('listener failed');
    };
    const { tracker, screen } = follow({ tracker: { onEvent } });
    expect(() => tracker.start('Build')).toThrow('listener failed');
    wait();
    expect(screen()).toContain('Working');
  });

  test('a broken terminal does not break the operation', () => {
    const { terminal, tracker } = follow();
    tracker.start('Build');
    wait();
    terminal.write = () => {
      throw new Error('EPIPE');
    };
    expect(() => {
      tracker.analyzing('Reading');
      wait(1000);
      tracker.complete('Built');
    }).not.toThrow();
    expect(tracker.getStatus()).toBe('completed');
    expect(jest.getTimerCount()).toBe(0);
  });

  test('nothing is drawn after dispose', () => {
    const { terminal, tracker, view } = follow();
    tracker.start('Build');
    wait();
    view.dispose();
    view.dispose();
    expect(terminal.isCursorVisible).toBe(true);
    const { output } = terminal;
    tracker.complete('Built');
    wait(1000);
    expect(terminal.output).toBe(output);
    expect(jest.getTimerCount()).toBe(0);
  });
});
