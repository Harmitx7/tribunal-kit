'use strict';

/** What every component promises: it fits, it is safe to print, and it only returns text. */

const fs = require('fs');
const path = require('path');
const { FakeTerminal } = require('../helpers/screen');
const { inTerminal, TRUECOLOR } = require('../helpers/terminal');
const { componentSamples } = require('../helpers/component_samples');
const { stripAnsi, visibleWidth } = require('../../src/tui/text');

const load = () => require('../../src/tui/components');
const SAMPLES = componentSamples(load);
const MODES = ['compact', 'standard', 'expanded'];
const INLINE = ['wordmark', 'badge', 'statusBadge'];
const HELPERS = ['createLayout', 'inset', 'stack', 'beside', 'indent', 'describeProgress'];

test('every component has a sample here', () => {
  const names = Object.keys(load()).filter(name => ![...INLINE, ...HELPERS].includes(name));
  expect(SAMPLES.map(({ name }) => name).sort()).toEqual(names.sort());
});

describe.each(SAMPLES)('$name', ({ name, render }) => {
  test.each([40, 59, 80, 130])('fits a terminal of %i columns', columns => {
    const terminal = new FakeTerminal({ columns, rows: 500 });
    const lines = inTerminal({ columns, env: TRUECOLOR }, () => render());
    terminal.write(lines.map(line => `${line}\n`).join(''));
    // A line that is too wide would take two rows.
    expect(terminal.row).toBe(lines.length);
    expect(Math.max(0, ...lines.map(visibleWidth))).toBeLessThan(columns);
  });

  test('fits every width in every mode', () => {
    const tooWide = [];
    for (const mode of MODES) {
      for (let width = 8; width <= 140; width++) {
        for (const line of render({ width, mode, unicode: width % 2 === 0 })) {
          if (visibleWidth(line) > width) tooWide.push([mode, width, line]);
        }
      }
    }
    expect(tooWide.slice(0, 3)).toEqual([]);
  });

  test('returns separate lines without control characters or loose ends', () => {
    for (const mode of MODES) {
      const lines = render({ width: 70, mode });
      expect(Array.isArray(lines)).toBe(true);
      expect(lines.length).toBeGreaterThan(0);
      expect(lines.filter(line => /[\x00-\x1f\x7f-\x9f]/.test(line))).toEqual([]);
      // The mascot is the picture of the engine, unchanged.
      if (name !== 'mascot') expect(lines.filter(line => line !== line.trimEnd())).toEqual([]);
      expect(lines.join('')).not.toMatch(/undefined|null|NaN|\[object/);
    }
  });

  test('has the same text with colour and without', () => {
    const options = { width: 80, unicode: true };
    const coloured = inTerminal({ env: TRUECOLOR }, () => render(options));
    const plain = [
      { env: { ...TRUECOLOR, NO_COLOR: '1' } },
      { env: { ...TRUECOLOR, FORCE_COLOR: '0' } },
      { isTTY: false },
    ].map(terminal => inTerminal(terminal, () => render(options)));
    expect(coloured.join('')).toContain('\x1b[');
    for (const lines of plain) {
      expect(lines.join('')).not.toContain('\x1b');
      const words = text => text.replace(/[[\]\s]+/g, ' ').trim();
      expect(words(lines.join('\n'))).toBe(words(stripAnsi(coloured.join('\n'))));
    }
  });

  test('paints no background, except for the wordmark', () => {
    const text = inTerminal({ env: TRUECOLOR }, () => render({ width: 80 }).join('\n'));
    const painted = text.match(/\x1b\[(?:[\d;]*;)?48;[\d;]*m[^\x1b]*/g) || [];
    expect(painted.filter(part => !part.includes('TRIBUNAL-KIT'))).toEqual([]);
  });

  test('uses only ASCII without Unicode', () => {
    for (const mode of MODES) {
      const foreign = render({ width: 90, mode, unicode: false })
        .join('')
        .replace(/[日本語テストの🚀👨👩👧\u200d]/gu, '');
      expect(foreign.match(/[^\x20-\x7e]/g)).toBeNull();
    }
  });

  test('gives the same lines for the same input', () => {
    expect(render({ width: 77 })).toEqual(render({ width: 77 }));
  });
});

test('rendering changes nothing in the process', () => {
  const events = ['exit', 'SIGINT', 'SIGTERM', 'SIGWINCH', 'uncaughtException', 'beforeExit'];
  const handlers = () => events.map(name => process.listenerCount(name));
  const writers = () => [process.stdout.write, process.stderr.write, console.log, console.error];
  const spies = [
    ...['setTimeout', 'setInterval', 'setImmediate'].map(name => jest.spyOn(global, name)),
    jest.spyOn(process.stdout, 'write').mockReturnValue(true),
    jest.spyOn(process.stderr, 'write').mockReturnValue(true),
    ...['log', 'error', 'warn', 'info'].map(name =>
      jest.spyOn(console, name).mockImplementation(() => {}),
    ),
  ];
  const [handlersBefore, writersBefore] = [handlers(), writers()];
  try {
    jest.isolateModules(() => {
      for (const { render } of SAMPLES) for (const mode of MODES) render({ width: 80, mode });
    });
    expect(spies.map(spy => spy.mock.calls.length)).toEqual(spies.map(() => 0));
    expect(handlers()).toEqual(handlersBefore);
    expect(writers()).toEqual(writersBefore);
  } finally {
    spies.forEach(spy => spy.mockRestore());
  }
});

test('the animation, the cursor and the streams stay with the engine', () => {
  const folder = path.join(__dirname, '../../src/tui/components');
  const owned =
    /scheduler'|live-region'|kern-view'|setTimeout|setInterval|process\.|console\.|\.write\(|\\x1b|\\u001b/;
  const offenders = fs
    .readdirSync(folder)
    .filter(file => owned.test(fs.readFileSync(path.join(folder, file), 'utf8')));
  expect(offenders).toEqual([]);
});

test('the components are part of the TUI, and load on first use', () => {
  jest.isolateModules(() => {
    const tui = require('../../src/tui');
    expect(tui.components).toBe(require('../../src/tui/components'));
  });
});
