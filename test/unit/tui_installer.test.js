'use strict';

/** The panels of an installation. What all components share is in tui_components_rules. */

const { inTerminal, TRUECOLOR } = require('../helpers/terminal');
const { visibleWidth } = require('../../src/tui/text');
const ui = require('../../src/tui/components');

const at = (width, options) => ui.createLayout({ width, unicode: true, ...options });
const text = lines => lines.join('\n');

describe('installPanel', () => {
  const props = {
    title: 'Installation complete',
    status: 'completed',
    progress: { share: 1, percent: 100, caption: '24.8 / 24.8 MB' },
    time: '11.0s',
    steps: [
      { label: 'Check project', status: 'completed' },
      { label: 'Copy runtime', status: 'completed', detail: '871 files' },
    ],
  };

  test('is the panel of the design', () => {
    expect(ui.installPanel(props, at(44))).toEqual([
      '╭──────────────────────────────────────────╮',
      '│ ◆ Installation complete             100% │',
      '│                                          │',
      `│ ${'▌'.repeat(40)} │`,
      '│ 24.8 / 24.8 MB                     11.0s │',
      '│ ──────────────────────────────────────── │',
      '│ ✓ Check project                     Done │',
      '│ ✓ Copy runtime           871 files  Done │',
      '╰──────────────────────────────────────────╯',
    ]);
  });

  test('has no frame below 44 columns', () => {
    const lines = ui.installPanel(props, at(43));
    expect(lines[0]).toMatch(/^◆ Installation complete +100%$/);
    expect(text(lines)).not.toMatch(/[╭╰│]/);
  });

  test.each([
    [0, 0],
    [0.5, 20],
    [0.999, 40],
    [1, 40],
  ])('a share of %f fills %i of 40 segments', (share, filled) => {
    const progress = { share, percent: 1, caption: '' };
    const [, , , bar] = ui.installPanel({ ...props, progress }, at(44));
    expect(bar).toBe(`│ ${'▌'.repeat(filled)}${'·'.repeat(40 - filled)} │`);
  });

  test('without a total there is no percentage, and a light that goes along', () => {
    const draw = runner =>
      ui.installPanel(
        { ...props, progress: { share: null, percent: null, caption: 'Preparing', runner } },
        at(44),
      );
    expect(text(draw(0.5))).not.toContain('%');
    expect(draw(null)[3]).toBe(`│ ${'·'.repeat(40)} │`);
    const position = runner => draw(runner)[3].indexOf('▌');
    expect(position(0)).toBeLessThan(position(0.5));
    expect(position(0.5)).toBeLessThan(position(1));
  });

  test('every status has a symbol and a word of its own, so colour is not needed', () => {
    const statuses = ['running', 'retrying', 'completed', 'failed', 'cancelled', 'pending'];
    const lines = statuses.map(status => {
      const steps = [{ label: 'Step', status }];
      return ui.installPanel({ title: 'T', status: 'running', steps }, at(44)).at(-2);
    });
    expect(new Set(lines).size).toBe(statuses.length);
    expect(text(lines)).toMatch(/Running[^]*Retrying[^]*Done[^]*Failed[^]*Cancelled/);
  });

  test('without room the word goes first, and the name of the step stays', () => {
    const steps = [{ label: 'Copy runtime', status: 'cancelled', detail: '871 files' }];
    const line = width =>
      ui.installPanel({ title: 'T', status: 'running', steps }, at(width)).at(-2);
    expect(line(40)).toMatch(/^⊘ Copy runtime +871 files {2}Cancelled$/);
    expect(line(26)).toMatch(/^⊘ Copy runtime +Cancelled$/);
    expect(line(14)).toBe('⊘ Copy runtime');
  });

  test('an unknown status is a programming error', () => {
    expect(() => ui.installPanel({ ...props, status: 'great' }, at(80))).toThrow(TypeError);
    const steps = [{ label: 'x', status: 'great' }];
    expect(() => ui.installPanel({ ...props, steps }, at(80))).toThrow(TypeError);
  });

  test('its movements change colours, never the text or the place of anything', () => {
    const draw = extra =>
      inTerminal({ env: TRUECOLOR }, () => {
        const { installPanel, createLayout } = require('../../src/tui/components');
        return installPanel({ ...props, ...extra }, createLayout({ width: 60, unicode: true }));
      });
    const plain = draw({});
    for (const extra of [{ shown: 0.3 }, { pulse: 0.8 }]) {
      const moving = draw(extra);
      expect(moving).not.toEqual(plain);
      const { stripAnsi } = require('../../src/tui/text');
      expect(moving.map(stripAnsi)).toEqual(plain.map(stripAnsi));
    }
  });
});

describe('metricCards', () => {
  const metrics = [
    { label: 'Specialists', value: 64 },
    { label: 'Skills', value: 403 },
    { label: 'IDE bridges', value: 8 },
  ];

  test('stand beside each other, and are as wide as the panels', () => {
    for (let width = 60; width <= 100; width++) {
      const lines = ui.metricCards({ metrics }, at(width));
      expect(lines.map(visibleWidth)).toEqual(Array(5).fill(width));
    }
    expect(ui.metricCards({ metrics: metrics.slice(0, 2) }, at(50))).toEqual([
      '╭──────────────────────╮ ╭───────────────────────╮',
      '│ 64                   │ │ 403                   │',
      '│ Specialists          │ │ Skills                │',
      '│ ━━━━━━━━━━━━━━━━━━━━ │ │ ━━━━━━━━━━━━━━━━━━━━━ │',
      '╰──────────────────────╯ ╰───────────────────────╯',
    ]);
  });

  test('are lines when there is no room, with the numbers in one column', () => {
    expect(ui.metricCards({ metrics }, at(40))).toEqual([
      ' 64  Specialists',
      '403  Skills',
      '  8  IDE bridges',
      '',
    ]);
  });

  test('count up without ever showing more than there is', () => {
    const shownAt = count => {
      const lines = ui.metricCards({ metrics, motion: metrics.map(() => ({ count })) }, at(80));
      return Number(lines[1].match(/\d+/g)[1]);
    };
    const seen = [0, 0.2, 0.5, 0.99, 1].map(shownAt);
    expect(seen).toEqual([0, 80, 201, 398, 403]);
  });

  test('none are no lines', () => {
    expect(ui.metricCards({ metrics: [] }, at(80))).toEqual([]);
  });
});

describe('notePanel', () => {
  const props = {
    tone: 'success',
    title: 'Ready to engineer.',
    message: 'Version 9.5.1 is installed.',
    commands: [
      { command: 'tk status', about: 'Inspect workspace' },
      { command: 'tk --help', about: 'Explore commands' },
    ],
  };

  test('is the panel of the design', () => {
    expect(ui.notePanel(props, at(44))).toEqual([
      '╭──────────────────────────────────────────╮',
      '│ ✓ Ready to engineer.                     │',
      '│   Version 9.5.1 is installed.            │',
      '│                                          │',
      '│ ❯ tk status            Inspect workspace │',
      '│ ❯ tk --help             Explore commands │',
      '╰──────────────────────────────────────────╯',
    ]);
  });

  test('what a command does stands below it when there is no room beside it', () => {
    expect(ui.notePanel(props, at(24)).slice(-5)).toEqual([
      '❯ tk status',
      '  Inspect workspace',
      '❯ tk --help',
      '  Explore commands',
      '',
    ]);
  });

  test('is as high while it appears as it is at the end', () => {
    const facts = [['Project', '/home/shop']];
    const height = extra => ui.notePanel({ ...props, facts, ...extra }, at(80)).length;
    expect(height({ shown: 0.1, rows: [0, 0] })).toBe(height({}));
  });

  test('an unknown tone is a programming error', () => {
    expect(() => ui.notePanel({ ...props, tone: 'great' }, at(80))).toThrow(TypeError);
  });
});
