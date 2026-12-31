'use strict';

/**
 * The screen of `init` and `update`: what it shows, how it comes to rest, and that it leaves
 * nothing behind. Time is faked, so every picture is the same in each run.
 */

const { ActivityTracker } = require('../../src/activity');
const { detectCapabilities } = require('../../src/tui/capabilities');
const { InstallView } = require('../../src/tui/install-view');
const { followOperation } = require('../../src/tui/kern-view');
const { RenderScheduler } = require('../../src/tui/scheduler');
const { MOTION } = require('../../src/tui/theme');
const { stripAnsi, visibleWidth } = require('../../src/tui/text');
const { FakeTerminal } = require('../helpers/screen');
const { TRUECOLOR } = require('../helpers/terminal');

const STEPS = ['Check project', 'Copy runtime', 'Write integrity manifest'];
const SCREEN = {
  version: '9.5.1',
  context: 'Local workspace',
  tagline: 'Engineering governance runtime',
  titles: {
    running: 'Installing',
    completed: 'Installation complete',
    warning: 'Installation complete, with warnings',
    failed: 'Installation failed',
    cancelled: 'Installation cancelled',
  },
  ready: 'Ready to engineer.',
  steps: STEPS,
};
const RESULT = {
  metrics: [
    { label: 'Specialists', value: 64 },
    { label: 'Skills', value: 403 },
    { label: 'IDE bridges', value: 8 },
  ],
  commands: [
    { command: 'tk status', about: 'Inspect workspace' },
    { command: 'tk --help', about: 'Explore commands' },
  ],
  facts: [['Project', '/home/shop']],
};
const TOTAL = 11600000;
const HANDLED = ['exit', 'SIGINT', 'SIGTERM', 'SIGTSTP'];
const handlers = () => HANDLED.map(name => process.listenerCount(name));

const views = [];
let handlersBefore;
beforeEach(() => {
  jest.useFakeTimers();
  handlersBefore = handlers();
});
afterEach(() => {
  views.splice(0).forEach(view => view.dispose());
  expect(jest.getTimerCount()).toBe(0);
  expect(handlers()).toEqual(handlersBefore);
  jest.useRealTimers();
});
const wait = (ms = 200) => jest.advanceTimersByTime(ms);

function install({ env = TRUECOLOR, size, screen = SCREEN, platform = 'linux' } = {}) {
  const terminal = new FakeTerminal({ rows: 60, ...size });
  const capabilities = detectCapabilities({ env, stream: terminal, platform });
  const tracker = new ActivityTracker({ title: 'Install' });
  const view = /** @type {any} */ (
    followOperation(tracker, {
      View: InstallView,
      stream: terminal,
      capabilities,
      scheduler: new RenderScheduler(),
      screen,
    })
  );
  views.push(view);
  const step = title => {
    const child = tracker.createChildTracker({ title });
    child.start(title);
    return child;
  };
  return { terminal, tracker, view, step, screen: () => terminal.lines.join('\n') };
}

/** Everything up to the moment before the end. */
function work(run) {
  run.tracker.start('Install');
  run.step(STEPS[0]).complete();
  const copy = run.step(STEPS[1]);
  for (const part of [0.25, 0.5, 1]) {
    copy.updateProgress({ current: TOTAL * part, total: TOTAL, unit: 'bytes' });
    wait(100);
  }
  copy.complete('871 files');
  run.step(STEPS[2]).complete('871 hashes');
  run.view.present(RESULT);
}
function finish(run) {
  work(run);
  run.tracker.complete('Version 9.5.1 is installed.');
}

const FINISHED = [
  /▄█████▄ +▄ +▀ {2}█/g,
  /Engineering governance runtime/g,
  /v9\.5\.1 · Local workspace/g,
  /◆ Installation complete +100%/g,
  /11\.6 \/ 11\.6 MB/g,
  /✓ Check project +Done/g,
  /✓ Copy runtime +871 files {2}Done/g,
  /✓ Write integrity manifest +871 hashes {2}Done/g,
  /│ 64 +│ │ 403 +│ │ 8 +│/g,
  /│ Specialists +│ │ Skills +│ │ IDE bridges +│/g,
  /✓ Ready to engineer\./g,
  /Version 9\.5\.1 is installed\./g,
  /Project {2}\/home\/shop/g,
  /❯ tk status +Inspect workspace/g,
  /❯ tk --help +Explore commands/g,
];
/** Each part of the finished screen is there, and only once. */
function expectFinished(text) {
  for (const part of FINISHED) expect([part, text.match(part)?.length]).toEqual([part, 1]);
}

describe('while it runs', () => {
  test('the brand, the bar and every step are there, also the steps to come', () => {
    const run = install();
    run.tracker.start('Install');
    const copy = run.step(STEPS[1]);
    copy.updateProgress({ current: TOTAL / 2, total: TOTAL, unit: 'bytes' });
    wait(1000);
    expect(run.screen()).toMatch(/◆ Installing +50%/);
    expect(run.screen()).toMatch(/5\.8 \/ 11\.6 MB +1\.0s/);
    expect(run.screen()).toMatch(/\S Copy runtime +Running/);
    expect(run.screen()).toMatch(/· Write integrity manifest +│/);
    expect(run.terminal.isCursorVisible).toBe(false);
  });

  test('the bar glides to its value and does not go beyond', () => {
    const run = install();
    run.tracker.start('Install');
    const copy = run.step(STEPS[1]);
    copy.updateProgress({ current: 1, total: 100, unit: 'files' });
    wait(500);
    const filled = () => (run.screen().match(/▌/g) || []).length;
    const seen = [filled()];
    copy.updateProgress({ current: 50, total: 100, unit: 'files' });
    for (let i = 0; i < 20; i++) {
      wait(40);
      seen.push(filled());
    }
    expect(new Set(seen).size).toBeGreaterThan(4);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(Math.abs(seen.at(-1) - 74 / 2)).toBeLessThanOrEqual(1);
  });

  test('no percentage without a total, and no more than 99% before the end', () => {
    const run = install();
    run.tracker.start('Install');
    wait();
    expect(run.screen()).not.toMatch(/%/);
    const copy = run.step(STEPS[1]);
    copy.updateProgress({ current: 100, total: 100, unit: 'files' });
    copy.complete();
    run.step(STEPS[2]);
    wait(500);
    expect(run.screen()).toMatch(/Installing +99%/);
    expect(run.screen()).toMatch(/100 \/ 100 files/);
  });

  test('a step that others follow does not take the bar', () => {
    const run = install();
    run.tracker.start('Install');
    run.step(STEPS[1]).updateProgress({ current: 80, total: 100, unit: 'files' });
    run.step(STEPS[2]).updateProgress({ current: 1, total: 2, unit: 'files' });
    wait(500);
    expect(run.screen()).toMatch(/Installing +80%/);
  });

  test('it is never drawn more than 30 times in a second, and less while little moves', () => {
    const run = install();
    run.tracker.start('Install');
    const copy = run.step(STEPS[1]);
    const writesIn = work => {
      run.terminal.writes.length = 0;
      work();
      return run.terminal.writes.length;
    };
    expect(
      writesIn(() => {
        for (let i = 1; i <= 1000; i++) {
          copy.updateProgress({ current: i, total: 2000, unit: 'files' });
          wait(1);
        }
      }),
    ).toBeLessThanOrEqual(31);
    wait(1000);
    // The light over the name has gone by, and the next one is not there yet.
    expect(writesIn(() => wait(1000))).toBeLessThanOrEqual(13);
  });
});

describe('the end', () => {
  test('comes to rest in its time, and then nothing moves', async () => {
    const run = install();
    finish(run);
    expect(run.view.isSettling).toBe(true);
    let isSettled = false;
    const settled = run.view.settled.then(() => (isSettled = true));
    wait(MOTION.settle - 1);
    expect(run.view.isSettling).toBe(true);
    wait(1);
    await settled;
    expect(isSettled).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
    expect(run.terminal.isCursorVisible).toBe(true);
    expectFinished(run.screen());
    const { output } = run.terminal;
    wait(5000);
    expect(run.terminal.output).toBe(output);
  });

  test('its parts appear one after the other, and what is there stays in its place', () => {
    const run = install();
    finish(run);
    const seen = { cards: null, ready: null, command: null };
    const rows = [];
    for (let time = 0; time < MOTION.settle; time += 20) {
      wait(20);
      const lines = run.terminal.lines;
      const title = lines.findIndex(line => line.includes('Installation complete'));
      if (title >= 0) rows.push(title);
      if (seen.cards === null && run.screen().includes('Specialists')) seen.cards = time;
      if (seen.ready === null && run.screen().includes('Ready to')) seen.ready = time;
      if (seen.command === null && run.screen().includes('tk --help')) seen.command = time;
    }
    expect(seen.cards).toBeGreaterThan(100);
    expect(seen.ready).toBeGreaterThan(seen.cards);
    expect(new Set(rows).size).toBe(1);
  });

  test('the process waits for it, but not for longer', () => {
    jest.useRealTimers();
    const run = install();
    const timers = jest.spyOn(global, 'setTimeout');
    run.tracker.start('Install');
    run.tracker.complete('Done');
    const deadline = timers.mock.calls.findIndex(([, delay]) => delay === MOTION.settle);
    expect(timers.mock.results[deadline].value.hasRef()).toBe(true);
    timers.mockRestore();
    run.view.dispose();
    jest.useFakeTimers();
  });

  test('a program that ends before that leaves the finished screen', async () => {
    const run = install();
    finish(run);
    wait(250);
    run.view.dispose();
    await run.view.settled;
    expectFinished(run.screen());
    expect(run.terminal.isCursorVisible).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  test.each(['SIGINT', 'SIGTERM'])('so does %s', signal => {
    const run = install();
    const handler = () => {};
    process.on(signal, handler);
    try {
      finish(run);
      wait(250);
      process.emit(signal, signal);
      expectFinished(run.screen());
      expect(run.terminal.isCursorVisible).toBe(true);
      wait(2000);
      expectFinished(run.screen());
    } finally {
      process.removeListener(signal, handler);
    }
  });

  test('a failure: the step, the reason once, and what to do', () => {
    const run = install();
    run.tracker.start('Install');
    run.step(STEPS[0]).complete();
    const copy = run.step(STEPS[1]);
    copy.updateProgress({ current: 42, total: 100, unit: 'files' });
    const error = new Error('disk is full');
    copy.failed(STEPS[1], error, null, { terminal: true });
    run.tracker.failed('Install', error, 'Free some space', { terminal: true });
    wait(MOTION.slow);
    expect(run.view.isSettling).toBe(false);
    const text = run.screen();
    expect(text).toMatch(/✖ Installation failed +42%/);
    expect(text).toMatch(/✖ Copy runtime +Failed/);
    expect(text).toMatch(/· Write integrity manifest +│/);
    expect(text).toMatch(/✖ disk is full[^]*Next: Free some space/);
    expect(text.match(/disk is full/g)).toHaveLength(1);
    expect(text).not.toMatch(/Ready|complete/);
  });

  test('a failure after the measured step has no percentage', () => {
    const run = install();
    work(run);
    run.tracker.failed('Install', new Error('no access'), null, { terminal: true });
    wait(1000);
    expect(run.screen()).toMatch(/✖ Installation failed +│/);
    expect(run.screen()).not.toMatch(/\d%/);
  });

  test('cancelled: the reason once, and other commands', () => {
    const run = install();
    run.tracker.start('Install');
    const check = run.step(STEPS[0]);
    run.view.present({ commands: RESULT.commands });
    check.cancel('It is there already.');
    run.tracker.cancel('It is there already.');
    wait(1000);
    expect(run.screen()).toMatch(/⊘ Installation cancelled/);
    expect(run.screen()).toMatch(/ℹ It is there already\.[^]*❯ tk status/);
    expect(run.screen().match(/It is there already/g)).toHaveLength(1);
  });

  test('warnings are listed, and the title says that there are some', () => {
    const run = install();
    work(run);
    run.tracker.warning('An old file was found');
    run.tracker.complete('Version 9.5.1 is installed.');
    wait(1000);
    expect(run.screen()).toMatch(/⚠ Installation complete, with warnings +100%/);
    expect(run.screen()).toMatch(/⚠ An old file was found/);
  });

  test('planned steps that were not needed are no part of the result', () => {
    const run = install();
    run.tracker.start('Install');
    run.step(STEPS[0]).complete();
    wait();
    expect(run.screen()).toContain(STEPS[2]);
    run.view.plan([STEPS[0], STEPS[1]]);
    wait();
    expect(run.screen()).not.toContain(STEPS[2]);
    run.tracker.complete('Done');
    wait(1000);
    expect(run.screen()).not.toContain(STEPS[1]);
  });
});

describe('the window', () => {
  test.each([12, 20, 40, 48, 60, 80, 120, 200])('%i columns: no line is too long', columns => {
    const run = install({ size: { columns } });
    const widest = () => Math.max(...run.terminal.lines.map(visibleWidth));
    run.tracker.start('Install');
    wait();
    expect(widest()).toBeLessThan(columns);
    run.step(STEPS[0]).complete();
    run.view.present(RESULT);
    run.tracker.complete('Version 9.5.1 is installed.');
    wait(1000);
    expect(widest()).toBeLessThan(columns);
    // Wide lines are hard to follow, so there is a limit.
    expect(widest()).toBeLessThanOrEqual(89);
    expect(run.terminal.output).not.toMatch(/undefined|NaN|\[object/);
  });

  test('narrow: no frames, one line for each number, and the same facts', () => {
    const run = install({ size: { columns: 40 } });
    finish(run);
    wait(1000);
    const text = run.screen();
    expect(text).not.toMatch(/[╭╰│]/);
    expect(text).toMatch(/◆ Installation complete +100%/);
    expect(text).toMatch(/ 64 {2}Specialists\n +403 {2}Skills\n +8 {2}IDE bridges/);
    expect(text).toMatch(/❯ tk status +Inspect workspace/);
  });

  // The end is 34 rows high, so these are windows that show only a part of it at a time.
  test.each([4, 6, 10, 14, 18, 24, 30, 36])('%i rows: everything is there, once', rows => {
    const run = install({ size: { rows } });
    run.terminal.write('$ tk init\n');
    finish(run);
    wait(1000);
    expect(run.terminal.lines[0]).toBe('$ tk init');
    expectFinished(run.screen());
    expect(run.terminal.isCursorVisible).toBe(true);
  });

  test.each([
    [120, 40],
    [40, 120],
    [80, 60],
  ])('from %i to %i columns while it runs, and while it ends', (from, to) => {
    const run = install({ size: { columns: from } });
    run.tracker.start('Install');
    run.step(STEPS[0]).complete();
    wait();
    run.terminal.resize(to);
    wait();
    expect(run.screen().match(/Installing/g)).toHaveLength(1);
    run.view.present(RESULT);
    run.tracker.complete('Version 9.5.1 is installed.');
    wait(300);
    run.terminal.resize(from);
    wait(1000);
    const text = run.screen();
    expect(text.match(/Installation complete/g)).toHaveLength(1);
    expect(text.match(/Ready to engineer/g)).toHaveLength(1);
    expect(text).not.toContain('Installing');
    expect(Math.max(...run.terminal.lines.map(visibleWidth))).toBeLessThan(from);
  });
});

describe('what the terminal can', () => {
  test('nothing moves with REDUCED_MOTION: the brand, a line for each step, the panels', () => {
    const run = install({ env: { ...TRUECOLOR, REDUCED_MOTION: '1' } });
    finish(run);
    expect(run.view.isSettling).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
    expectFinished(run.screen());
    expect(run.screen()).toMatch(/❯ Check project\n ❯ Copy runtime\n ❯ Write integrity manifest\n/);
    // Colours, and the background to the end of a line. The cursor only goes down.
    expect(run.terminal.output).not.toMatch(/\x1b\[(?!\d*(?:;\d+)*m|K)/);
  });

  test('NO_COLOR has the same text without any escape code', () => {
    const run = install({ env: { ...TRUECOLOR, NO_COLOR: '1' } });
    finish(run);
    expectFinished(run.screen());
    expect(run.terminal.output).not.toContain('\x1b');
  });

  test('the text is the same in every depth of colour', () => {
    const texts = [
      TRUECOLOR,
      { TERM: 'xterm-256color' },
      { TERM: 'xterm' },
      { ...TRUECOLOR, TMUX: '/tmp/tmux', TERM: 'screen-256color' },
    ].map(env => {
      const run = install({ env });
      finish(run);
      wait(1000);
      const text = run.screen();
      run.view.dispose();
      return text;
    });
    expect(new Set(texts).size).toBe(1);
    expectFinished(texts[0]);
  });

  test('only a terminal that keeps the background gets one', () => {
    const outputOf = env => {
      const run = install({ env });
      finish(run);
      wait(1000);
      run.view.dispose();
      return run.terminal.output;
    };
    const BACKGROUND = /\x1b\[(?:[\d;]*;)?4[0-8][;m]/;
    expect(outputOf(TRUECOLOR)).toMatch(BACKGROUND);
    expect(outputOf({ TERM: 'xterm' })).not.toMatch(BACKGROUND);
    expect(outputOf({ TERM: 'screen-256color' })).not.toMatch(BACKGROUND);
  });

  test('without Unicode everything is ASCII', () => {
    const run = install({ env: { TERM: 'linux' } });
    finish(run);
    wait(1000);
    expect(stripAnsi(run.screen())).toMatch(/^[\x20-\x7e\n]+$/);
    expect(run.screen()).toMatch(/\* Installation complete +100%/);
    expect(run.screen()).toMatch(/\+ Copy runtime +871 files {2}Done/);
  });
});

describe('the rest of the terminal', () => {
  test('lines of others stay above it, while it runs and while it ends', () => {
    const run = install();
    run.terminal.write('$ tk init\n');
    run.tracker.start('Install');
    wait();
    run.terminal.write('a line while it runs\n');
    wait();
    run.view.present(RESULT);
    run.tracker.complete('Done');
    wait(300);
    run.terminal.write('a line while it ends\n');
    wait(1000);
    run.terminal.write('a line after it\n');
    const { lines } = run.terminal;
    expect(lines.slice(0, 3)).toEqual([
      '$ tk init',
      'a line while it runs',
      'a line while it ends',
    ]);
    expect(lines.at(-1)).toBe('a line after it');
    expect(run.screen().match(/Installation complete/g)).toHaveLength(1);
    expect(run.screen()).not.toContain('Installing');
  });

  test('a question while it ends keeps its line', () => {
    const run = install();
    finish(run);
    wait(300);
    run.terminal.write('Go on? [Y/n] ');
    wait(300);
    expect(run.terminal.lines.at(-1)).toBe('Go on? [Y/n]');
    expect(run.terminal.isCursorVisible).toBe(true);
    wait(1000);
    expect(run.screen().match(/Ready to engineer/g)).toHaveLength(1);
    expect(run.screen()).toContain('Go on? [Y/n]');
  });

  test('a terminal that is gone does not break the work', async () => {
    const run = install();
    run.tracker.start('Install');
    wait();
    run.terminal.write = () => {
      throw new Error('EPIPE');
    };
    expect(() => {
      run.step(STEPS[0]).complete();
      wait();
      run.tracker.complete('Done');
      wait(2000);
    }).not.toThrow();
    expect(run.tracker.getStatus()).toBe('completed');
    await run.view.settled;
    expect(jest.getTimerCount()).toBe(0);
  });

  test.each([
    ['while it is drawn', '_screen'],
    ['when it comes to rest', '_rest'],
  ])('an error of the end %s: it stays, and nobody waits for ever', async (_when, method) => {
    const run = install();
    finish(run);
    wait(100);
    run.view[method] = () => {
      throw new Error('a component failed');
    };
    expect(() => wait(2000)).not.toThrow();
    await run.view.settled;
    expectFinished(run.screen());
    expect(run.terminal.isCursorVisible).toBe(true);
    expect(handlers()).toEqual(handlersBefore);
  });

  test('control characters and secrets in a message do nothing', () => {
    const run = install();
    run.tracker.start('Install');
    run.tracker.failed('Install', new Error('no\x1b[2J file\x07'), null, { terminal: true });
    wait(1000);
    expect(run.screen()).toMatch(/✖ no file/);
  });
});

test('the same events at the same times give the same bytes', () => {
  const outputOf = () => {
    const run = install();
    finish(run);
    wait(1000);
    run.view.dispose();
    return run.terminal.output;
  };
  const first = outputOf();
  expect(first.length).toBeGreaterThan(1000);
  expect(outputOf()).toBe(first);
});
