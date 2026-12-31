'use strict';

/** Progress whose total is not known: it is counted, and never turned into a percentage. */

const { ActivityTracker } = require('../../src/activity');

const follow = (options = {}) => {
  const events = [];
  const tracker = new ActivityTracker({
    title: 'Index files',
    onEvent: (event, formatted) => events.push({ event, formatted }),
    ...options,
  });
  return { tracker, last: () => events[events.length - 1] };
};

const UNKNOWN = { total: null, percentage: null, isAuthoritative: false };

describe('progress without a total', () => {
  test.each([
    ['no total', { current: 5 }],
    ['total null', { current: 5, total: null }],
    ['a claim to be authoritative', { current: 5, isAuthoritative: true }],
    ['a percentage that nothing supports', { current: 5, percentage: 40 }],
  ])('is accepted with %s', (_name, progress) => {
    const { tracker, last } = follow();
    tracker.updateProgress(progress);
    expect(last().event.progress).toMatchObject({ current: 5, ...UNKNOWN });
    expect(tracker.getOperation().progress).toMatchObject({ current: 5, ...UNKNOWN });
  });

  test('is accepted for running tests', () => {
    const { tracker, last } = follow();
    tracker.runningTests('unit', { current: 3, isAuthoritative: true });
    expect(last().event.progress).toMatchObject({ current: 3, ...UNKNOWN });
  });

  test('becomes measurable when the total is found', () => {
    const { tracker, last } = follow();
    tracker.updateProgress({ current: 5 });
    tracker.updateProgress({ current: 6, total: 10 });
    expect(last().event.progress).toMatchObject({ current: 6, total: 10, percentage: 60 });
  });

  test('still cannot go backwards', () => {
    const { tracker } = follow();
    tracker.updateProgress({ current: 5 });
    expect(() => tracker.updateProgress({ current: 4 })).toThrow(/cannot regress/);
  });

  test.each(['terminal', 'plaintext', 'markdown'])('is shown as unmetered in %s', environment => {
    const { tracker, last } = follow({ environment });
    tracker.updateProgress({ current: 5 });
    expect(last().formatted).toContain('unmetered');
    expect(last().formatted).not.toMatch(/%|null|undefined|NaN/);
  });
});

test.each([
  ['a total of zero', { current: 0, total: 0 }],
  ['a negative total', { current: 1, total: -1 }],
  ['a total that is not a number', { current: 1, total: NaN }],
  ['a text total', { current: 1, total: '10' }],
  ['a negative count', { current: -1 }],
  ['a count above the total', { current: 11, total: 10 }],
])('%s is still an error', (_name, progress) => {
  expect(() => follow().tracker.updateProgress(progress)).toThrow(/progress/i);
});
