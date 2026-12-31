'use strict';

/** The operation of a command on a screen: KERN while it runs, and a panel with its result. */

const { ActivityTracker } = require('../../src/activity');
const { detectCapabilities } = require('../../src/tui/capabilities');
const { followOperation } = require('../../src/tui/kern-view');
const { OperationView } = require('../../src/tui/operation-view');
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

function follow({ env = TRUECOLOR, size, ...options } = {}) {
  const terminal = new FakeTerminal(size);
  const capabilities = detectCapabilities({ env, stream: terminal, platform: 'linux' });
  const tracker = new ActivityTracker({ title: 'Install' });
  const scheduler = new RenderScheduler();
  const view = followOperation(tracker, {
    View: OperationView,
    stream: terminal,
    capabilities,
    scheduler,
    ...options,
  });
  views.push(view);
  return { terminal, tracker, view, scheduler, screen: () => terminal.lines.join('\n') };
}
const wait = (ms = 200) => jest.advanceTimersByTime(ms);

/** A command with three steps, of which the caller decides the end. */
function work(tracker) {
  tracker.start('Install');
  const check = tracker.createChildTracker({ title: 'Checking the project' });
  check.collectingEvidence('project', 'C:/shop', { title: 'Checking the project' });
  check.complete('ok');
  const copy = tracker.createChildTracker({ title: 'Copying files' });
  copy.start('Copying files');
  copy.updateProgress({ current: 3, total: null, unit: 'files' });
  return copy;
}

describe('while it runs', () => {
  test('KERN shows the step that is going on, and its count', () => {
    const { terminal, tracker, screen } = follow();
    work(tracker);
    wait();
    expect(screen()).toMatch(/Working[^]*Copying files[^]*3 files so far/);
    expect(terminal.isCursorVisible).toBe(false);
  });

  test('it uses the scheduler that it is given, and no timer of its own', () => {
    const { tracker, scheduler } = follow();
    work(tracker);
    expect(scheduler.isRunning).toBe(true);
    expect(jest.getTimerCount()).toBe(1);
    expect(getScheduler().isRunning).toBe(false);
  });

  test('lines that others print stay above it', () => {
    const { terminal, tracker, screen } = follow();
    const copy = work(tracker);
    wait();
    terminal.write('  a line of the command\n');
    wait();
    copy.complete('3 files');
    tracker.complete('All done');
    expect(screen()).toMatch(/^ {2}a line of the command\n[^]*COMPLETED/);
    expect(screen()).not.toContain('Working');
  });
});

describe('the result', () => {
  test('success has the steps, the facts and what to do next', () => {
    const { terminal, tracker, view, screen } = follow();
    work(tracker).complete('3 files');
    wait();
    tracker.complete(
      '3 files were installed.',
      { Project: '/home/shop', Files: 3 },
      [],
      'tk status',
    );
    expect(view.isEndShown).toBe(true);
    expect(screen()).toMatch(/✔ COMPLETED · Install/);
    expect(screen()).toMatch(/3 files were installed\./);
    expect(screen()).toMatch(/✔ Checking the project +completed[^]*✔ Copying files +completed/);
    expect(screen()).toMatch(/Project +\/home\/shop[^]*Files +3[^]*Next: tk status/);
    expect(terminal.isCursorVisible).toBe(true);
  });

  test('in a wide window a finished step keeps its count, which is no longer "so far"', () => {
    const { tracker, screen } = follow({ size: { columns: 120 } });
    const copy = work(tracker);
    copy.complete();
    const compare = tracker.createChildTracker({ title: 'Comparing' });
    compare.start('Comparing');
    compare.updateProgress({ current: 199, total: 200, unit: 'files' });
    compare.complete();
    tracker.complete('Done');
    expect(screen()).toMatch(/Copying files +completed +3 files(?! so far)/);
    // It ended without the last file, and nothing pretends that it did not.
    expect(screen()).toMatch(/Comparing +completed +199 of 200 files \(99%\)/);
  });

  test('failure has the message, and the step in which it happened', () => {
    const { tracker, screen } = follow();
    const copy = work(tracker);
    const error = Object.assign(new Error('disk is full'), { code: 'ENOSPC' });
    copy.failed('Copying files', error, null, { terminal: true });
    tracker.failed('Install', error, 'Free some space', { terminal: true });
    expect(screen()).toMatch(/✖ ERROR · Install[^]*disk is full/);
    expect(screen()).toMatch(/✔ Checking the project +completed[^]*✖ Copying files +failed/);
    expect(screen()).toMatch(/Next: Free some space/);
  });

  test('an error that ended both the step and the operation is there once', () => {
    const { tracker, screen } = follow({ size: { columns: 100 } });
    const copy = work(tracker);
    const error = new Error('disk is full');
    copy.failed('Copying files', error, null, { terminal: true });
    tracker.failed('Install', error, null, { terminal: true });
    expect(screen().split('disk is full')).toHaveLength(2);
    expect(screen()).toMatch(/Copying files +failed/);
  });

  test('warnings are listed, and do not make it a failure', () => {
    const { tracker, screen } = follow();
    const copy = work(tracker);
    tracker.warning('AGENTS.md was not changed');
    copy.complete();
    tracker.complete('Done');
    expect(screen()).toMatch(/⚠ COMPLETED WITH WARNINGS · Install/);
    expect(screen()).toMatch(/WARN +AGENTS\.md was not changed/);
    expect(screen()).not.toContain('ERROR');
  });

  test('a cancelled operation says so', () => {
    const { tracker, screen } = follow();
    const copy = work(tracker);
    copy.cancel('Stopped by the user');
    tracker.cancel('Stopped by the user');
    expect(screen()).toMatch(/CANCELLED · Install[^]*Stopped by the user/);
    expect(screen()).toMatch(/Copying files +cancelled/);
  });

  test('a retry is shown as one, and the step can still succeed', () => {
    const { tracker, screen } = follow();
    const copy = work(tracker);
    copy.failed('Copying files', new Error('no network'), null, { terminal: true });
    copy.retry(2, 3, 'no network');
    wait();
    expect(screen()).toMatch(/Working[^]*Retrying/);
    copy.start('Copying files');
    copy.complete();
    tracker.complete('Done');
    expect(screen()).toMatch(/✔ COMPLETED · Install/);
    expect(screen()).toMatch(/✔ Copying files +completed/);
  });

  test('an operation that waits for a person is not shown as completed', () => {
    const { tracker, view, screen } = follow();
    tracker.start('Autopilot execution');
    tracker.approvalRequired('Write approval required', 'Use the controlled write tools.');
    wait();
    view.dispose();
    expect(screen()).toMatch(/⚠ WARNING · Autopilot execution/);
    expect(screen()).toMatch(/Write approval required\. Use the controlled write tools\./);
    expect(screen()).not.toMatch(/COMPLETED|Needs attention/);
  });

  test('one that went on after it was blocked shows how it ended', () => {
    const { tracker, view, screen } = follow();
    tracker.start('Deploy');
    tracker.blocked('Tests are missing', 'Add tests');
    wait();
    tracker.start('Deploy');
    tracker.complete('Done');
    view.dispose();
    expect(screen()).toMatch(/COMPLETED · Deploy/);
    expect(screen()).not.toMatch(/WARNING · Deploy|Tests are missing/);
  });
});

describe('nested operations', () => {
  test('a child that fails, completes or is cancelled does not end the operation', () => {
    for (const end of [
      child => child.failed('Lint', new Error('2 problems'), null, { terminal: true }),
      child => child.complete('ok'),
      child => child.cancel('not needed'),
    ]) {
      const { tracker, view, screen } = follow();
      tracker.start('Build');
      const child = tracker.createChildTracker({ title: 'Lint' });
      child.start('Lint');
      end(child);
      wait();
      expect(view.isEndShown).toBe(false);
      expect(screen()).not.toMatch(/COMPLETED|ERROR|CANCELLED/);
      tracker.complete('Built');
      expect(screen()).toMatch(/COMPLETED/);
    }
  });

  test('a failed child leaves a mark on the result', () => {
    const { tracker, screen } = follow();
    tracker.start('Configure');
    const child = tracker.createChildTracker({ title: 'Aider CLI' });
    child.start('Aider CLI');
    child.failed('Aider CLI', new Error('EACCES'), null, { terminal: true });
    tracker.complete('1 of 2 agents');
    expect(screen()).toMatch(/COMPLETED WITH WARNINGS[^]*✖ Aider CLI +failed/);
  });

  test('events that come late change nothing', () => {
    const { terminal, tracker, screen } = follow();
    const copy = work(tracker);
    tracker.complete('Done');
    const before = screen();
    copy.updateProgress({ current: 9, total: null, unit: 'files' });
    copy.complete();
    wait(1000);
    expect(screen()).toBe(before);
    expect(terminal.isCursorVisible).toBe(true);
  });
});

describe('without animation', () => {
  test('a command that prints its steps itself gets only the result', () => {
    const { tracker, screen } = follow({ env: { NO_COLOR: '1' }, printsSteps: false });
    work(tracker);
    expect(screen()).toBe('');
    tracker.complete('All done');
    expect(screen()).toMatch(/COMPLETED/);
  });

  test.each([
    ['NO_COLOR', { ...TRUECOLOR, NO_COLOR: '1' }],
    ['FORCE_COLOR=0', { ...TRUECOLOR, FORCE_COLOR: '0' }],
    ['REDUCED_MOTION', { ...TRUECOLOR, REDUCED_MOTION: '1' }],
  ])('%s: a line for each step, the panel, and no cursor codes', (_name, env) => {
    const { terminal, tracker } = follow({ env });
    const copy = work(tracker);
    copy.updateProgress({ current: 7, total: null, unit: 'files' });
    copy.complete();
    tracker.complete('Done');
    const lines = terminal.lines.join('\n');
    expect(lines).toMatch(/Working.*Install\n.*Scanning.*Checking the project\n/);
    expect(lines).toMatch(/Working.*Copying files\n[^]*COMPLETED · Install/);
    expect(lines.match(/Copying files/g)).toHaveLength(2);
    expect(terminal.output).not.toMatch(/\x1b\[[^m]*[A-Za-ln-z]/);
  });
});

describe('sizes', () => {
  test.each([[30], [59], [60], [80], [110], [130]])('fits in %i columns', columns => {
    const { terminal, tracker } = follow({ size: { columns, rows: 40 } });
    const copy = work(tracker);
    wait();
    copy.complete();
    tracker.warning('a warning that is long enough to need a second line in most terminals');
    tracker.complete('Done', {
      Project: 'C:\\Users\\someone\\projects\\a-long-folder-name\\another-one\\shop\\Checkout.tsx',
    });
    terminal.lines.forEach(line => expect(visibleWidth(line)).toBeLessThan(columns));
    expect(terminal.lines.join('\n')).toContain('Checkout.tsx');
    expect(terminal.lines.join('\n').includes('╰')).toBe(columns >= 60);
  });

  test('a panel that is higher than the window is still complete', () => {
    const { terminal, tracker } = follow({ size: { columns: 80, rows: 8 } });
    tracker.start('Configure');
    for (let i = 0; i < 12; i++) {
      const child = tracker.createChildTracker({ title: `Agent ${i}` });
      child.start(`Agent ${i}`);
      wait();
      child.complete();
    }
    tracker.complete('12 agents');
    const lines = terminal.lines;
    expect(lines.filter(line => /Agent \d+ +completed/.test(line))).toHaveLength(12);
    expect(lines[lines.length - 1]).toMatch(/^╰─+╯$/);
  });

  test('a new width is used at once', () => {
    const { terminal, tracker, screen } = follow({ size: { columns: 100, rows: 30 } });
    const copy = work(tracker);
    wait();
    terminal.resize(50);
    wait();
    copy.complete();
    tracker.complete('Done');
    terminal.lines.forEach(line => expect(visibleWidth(line)).toBeLessThan(50));
    expect(screen()).toMatch(/COMPLETED/);
  });
});

test('very many events at once give few drawings', () => {
  const { terminal, tracker } = follow();
  const copy = work(tracker);
  wait();
  const before = terminal.writes.length;
  for (let i = 4; i < 1000; i++) {
    copy.updateProgress({ current: i, total: null, unit: 'files' });
  }
  wait(100);
  expect(terminal.writes.length - before).toBeLessThanOrEqual(2);
  expect(terminal.lines.join('\n')).toContain('999 files so far');
});

test('a result that cannot be drawn does not reach the operation, and says that it is missing', () => {
  const { tracker, view, terminal } = follow();
  work(tracker);
  terminal.write = () => {
    throw new Error('EPIPE');
  };
  expect(() => tracker.complete('Done')).not.toThrow();
  expect(tracker.getStatus()).toBe('completed');
  expect(view.isEndShown).toBe(false);
});
