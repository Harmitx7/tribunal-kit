'use strict';

/** ShimmerSpinner keeps its interface, and uses the shared timer and live region. */

const { FakeTerminal } = require('../helpers/screen');
const { inTerminal, TRUECOLOR } = require('../helpers/terminal');

/** Runs `use` with a spinner whose stderr is a fake terminal. */
function withSpinner({ size, ...terminalOptions }, use) {
  const screen = new FakeTerminal(size);
  const stderr = Object.getOwnPropertyDescriptor(process, 'stderr');
  const log = jest.spyOn(console, 'log').mockImplementation(() => {});
  Object.defineProperty(process, 'stderr', { value: screen, configurable: true });
  jest.useFakeTimers();
  try {
    return inTerminal(terminalOptions, () => {
      const { ShimmerSpinner } = require('../../src/tui');
      const spinner = new ShimmerSpinner('Verifying', '28 reviewers');
      return use({ spinner, screen, printed: () => log.mock.calls.map(([line]) => line) });
    });
  } finally {
    jest.useRealTimers();
    Object.defineProperty(process, 'stderr', stderr);
    log.mockRestore();
  }
}

test('shows the work with the time that it really took', () => {
  withSpinner({}, ({ spinner, screen, printed }) => {
    expect(spinner.start()).toBe(spinner);
    jest.advanceTimersByTime(1500);
    expect(screen.lines).toEqual([
      expect.stringMatching(/^ {2}· \S Verifying \(1\.[45]s · 28 reviewers\)$/),
    ]);
    expect(screen.isCursorVisible).toBe(false);
    expect(spinner.frame).toBeGreaterThan(5);
    expect(spinner.timer).toBeTruthy();

    expect(spinner.finish('All passed')).toBe(spinner);
    expect(screen.lines).toEqual(['']);
    expect(screen.isCursorVisible).toBe(true);
    expect(spinner.timer).toBeNull();
    expect(jest.getTimerCount()).toBe(0);
    expect(printed().join('')).toContain('All passed');
  });
});

test('draws at most 12 times in a second', () => {
  withSpinner({}, ({ spinner, screen }) => {
    spinner.start();
    jest.advanceTimersByTime(1000);
    screen.writes.length = 0;
    jest.advanceTimersByTime(1000);
    expect(screen.writes.length).toBeGreaterThan(5);
    expect(screen.writes.length).toBeLessThanOrEqual(12);
    spinner.finish();
  });
});

test('starting twice and finishing twice is harmless', () => {
  withSpinner({}, ({ spinner, screen, printed }) => {
    spinner.start().start();
    expect(jest.getTimerCount()).toBe(1);
    jest.advanceTimersByTime(300);
    spinner.finish();
    const writes = screen.writes.length;
    spinner.finish();
    expect(screen.writes.length).toBe(writes);
    expect(printed()).toEqual([]);
    expect(jest.getTimerCount()).toBe(0);
  });
});

test('fits a narrow terminal, and has an ASCII form', () => {
  const terminal = { env: {}, platform: 'win32', size: { columns: 20 } };
  withSpinner(terminal, ({ spinner, screen }) => {
    spinner.start();
    jest.advanceTimersByTime(500);
    expect(screen.lines.length).toBe(1);
    expect(screen.lines[0]).toMatch(/^[\x20-\x7e]{1,19}$/);
    spinner.finish();
  });
});

test.each([
  ['a pipe', { isTTY: false }],
  ['NO_COLOR', { env: { ...TRUECOLOR, NO_COLOR: '1' } }],
  ['CI', { env: { ...TRUECOLOR, CI: 'true' } }],
  ['REDUCED_MOTION', { env: { ...TRUECOLOR, REDUCED_MOTION: '1' } }],
  ['an error output that is a file', { size: { isTTY: false } }],
])('prints one line with %s', (_name, terminal) => {
  withSpinner(terminal, ({ spinner, screen, printed }) => {
    spinner.start();
    jest.advanceTimersByTime(1000);
    expect(jest.getTimerCount()).toBe(0);
    expect(printed()).toEqual(['  · Verifying (28 reviewers)']);
    spinner.finish();
    expect(screen.output).toBe('');
  });
});
