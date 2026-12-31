'use strict';

/**
 * The rule for percentages of counted work: they are rounded down, so 100% means that everything
 * is done. See docs/tui/CLI_INTEGRATION.md.
 */

const { ActivityTracker } = require('../../src/activity');
const { detectCapabilities } = require('../../src/tui/capabilities');
const { followOperation } = require('../../src/tui/kern-view');
const { describeProgress, formatBytes, percentOf } = require('../../src/tui/progress-text');
const { RenderScheduler } = require('../../src/tui/scheduler');
const { segmentedProgress, createLayout } = require('../../src/tui/components');
const { FakeTerminal } = require('../helpers/screen');
const { TRUECOLOR, linesPrintedIn } = require('../helpers/terminal');

const COUNTS = [
  [0, 200, 0],
  [1, 200, 0],
  [99, 200, 49],
  [199, 200, 99],
  [200, 200, 100],
  [2, 3, 66],
  [99999, 100000, 99],
];

describe('counted work', () => {
  test.each(COUNTS)('%i of %i is %i%%', (current, total, percent) => {
    expect(percentOf(current, total)).toBe(percent);
    const text = `${current} of ${total} files (${percent}%)`;
    expect(describeProgress({ current, total, unit: 'files' })).toBe(text);
    const lines = segmentedProgress(
      { progress: { current, total, unit: 'files' } },
      createLayout({ width: 80 }),
    );
    expect(lines.join('\n')).toContain(text);
  });

  test.each([
    ['no total', { current: 7, total: null }],
    ['a total of zero', { current: 7, total: 0 }],
    ['a total that is a guess', { current: 7, total: 200, isAuthoritative: false }],
    ['a total below the count', { current: 201, total: 200 }],
  ])('has no percentage with %s', (_name, progress) => {
    expect(describeProgress({ ...progress, unit: 'files' })).toBe(
      `${progress.current} files so far`,
    );
  });

  test('is never 100% before the end, whatever the numbers are', () => {
    for (let total = 1; total <= 400; total++) {
      expect(percentOf(total - 1, total)).toBeLessThan(100);
      expect(percentOf(total, total)).toBe(100);
    }
  });
});

describe('bytes', () => {
  test.each([
    [0, 11566434, '0.0', '11.6 MB'],
    [5783217, 11566434, '5.7', '11.6 MB'],
    [11566433, 11566434, '11.5', '11.6 MB'],
    [11566434, 11566434, '11.6', '11.6 MB'],
    [24800000, 24800000, '24.8', '24.8 MB'],
    [512, 900, '512', '900 B'],
    [1500, 2000, '1.5', '2.0 kB'],
    [0, 0, '0', '0 B'],
  ])('%i of %i are %s of %s', (current, total, part, whole) => {
    expect(formatBytes(current, total)).toEqual([part, whole]);
  });

  test('are told in words with the rule for percentages', () => {
    const describe = (current, total, options) =>
      describeProgress({ current, total, unit: 'bytes' }, options);
    expect(describe(11566433, 11566434)).toBe('11.5 of 11.6 MB (99%)');
    expect(describe(11566434, 11566434)).toBe('11.6 of 11.6 MB (100%)');
    expect(describe(2000, null)).toBe('2.0 kB so far');
    expect(describe(2000, null, { isOver: true })).toBe('2.0 kB');
  });
});

test('KERN shows 99% for 199 of 200, although the event of the activity layer says 100', () => {
  jest.useFakeTimers();
  try {
    const terminal = new FakeTerminal();
    const tracker = new ActivityTracker({ title: 'Build' });
    const view = followOperation(tracker, {
      stream: terminal,
      capabilities: detectCapabilities({ env: TRUECOLOR, stream: terminal, platform: 'linux' }),
      scheduler: new RenderScheduler(),
    });
    const { event } = tracker.updateProgress({ current: 199, total: 200, unit: 'files' });
    jest.advanceTimersByTime(200);
    expect(terminal.lines.join('\n')).toContain('199 of 200 files (99%)');
    // An answer of the MCP server has this number, so it stays as it is.
    expect(event.progress.percentage).toBe(100);
    view.dispose();
  } finally {
    jest.useRealTimers();
  }
});

describe('a bar that gets a percentage instead of a count', () => {
  const draw = (percentage, options) =>
    linesPrintedIn({ env: { NO_COLOR: '1' } }, () => {
      const { renderProgressBar } = require('../../src/tui');
      console.log(renderProgressBar('Scan', percentage, options));
    }).join('');

  test.each([
    [99.5, {}, '99%'],
    [99.99, {}, '99%'],
    [99.96, { decimals: 1 }, '99.9%'],
    [100, {}, '100%'],
  ])('shows %d with %j as %s', (percentage, options, text) => {
    expect(draw(percentage, options).trim().split(/\s+/).pop()).toBe(text);
  });

  test('rounds other numbers to the nearest, as before', () => {
    expect(draw(66.7)).toContain('67%');
  });

  test('is full only at 100', () => {
    const cells = percentage => new Set(draw(percentage).trim().split(/\s+/)[1]).size;
    expect(cells(99.5)).toBe(2);
    expect(cells(100)).toBe(1);
  });
});
