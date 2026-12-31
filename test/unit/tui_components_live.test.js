'use strict';

/** Components on a screen that is redrawn: the scheduler gives the time, and they the lines. */

const { FakeTerminal } = require('../helpers/screen');
const { inTerminal, TRUECOLOR } = require('../helpers/terminal');

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  expect(jest.getTimerCount()).toBe(0);
  jest.useRealTimers();
});

/** Redraws a component as docs/tui/COMPONENTS.md describes it. */
function animate(terminal, env, draw) {
  return inTerminal({ env, columns: terminal.columns }, () => {
    const components = require('../../src/tui/components');
    const { LiveRegion } = require('../../src/tui/live-region');
    const { RenderScheduler } = require('../../src/tui/scheduler');
    const layout = components.createLayout();
    const region = new LiveRegion({ stream: terminal });
    const scheduler = new RenderScheduler();
    const client = {
      isAnimated: () => !region.isDisposed,
      render: tick => region.render(draw(components, tick, layout), { isMoving: true }),
    };
    scheduler.add(client);
    return {
      end(lines) {
        scheduler.remove(client);
        region.close(lines(components, layout));
        region.dispose();
      },
    };
  });
}

test.each([40, 80, 130])('an operation moves in place, %i columns wide', columns => {
  const terminal = new FakeTerminal({ columns });
  const progress = { current: 7, unit: 'files' };
  const { end } = animate(terminal, TRUECOLOR, ({ currentOperation }, tick, layout) => {
    const kern = { state: 'working', tick };
    return currentOperation({ title: 'Index', progress, tick, kern }, layout);
  });

  const screens = new Set();
  let height;
  for (let frame = 0; frame < 12; frame++) {
    jest.advanceTimersByTime(100);
    screens.add(terminal.lines.join('\n'));
    height = height || terminal.lines.length;
    expect(terminal.lines.length).toBe(height);
  }
  expect(screens.size).toBeGreaterThan(5);
  expect(terminal.isCursorVisible).toBe(false);

  end(({ completionSummary }, layout) =>
    completionSummary({ title: 'Index', status: 'completed' }, layout),
  );
  expect(terminal.lines).toEqual(['[✔ COMPLETED] Index']);
  expect(terminal.isCursorVisible).toBe(true);
});

test('nothing moves with REDUCED_MOTION', () => {
  const frames = inTerminal({ env: { ...TRUECOLOR, REDUCED_MOTION: '1' } }, () => {
    const { currentOperation, createLayout } = require('../../src/tui/components');
    const layout = createLayout();
    const draw = tick =>
      currentOperation({ title: 'x', tick, kern: { state: 'working', tick } }, layout);
    return Array.from({ length: 20 }, (_, tick) => draw(tick).join('\n'));
  });
  expect(new Set(frames).size).toBe(1);
});
