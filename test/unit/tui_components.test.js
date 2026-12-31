'use strict';

/** What each component shows. The rules that all of them share are in tui_components_rules. */

const { inTerminal, TRUECOLOR } = require('../helpers/terminal');
const { LONG_PATH } = require('../helpers/component_samples');
const { stripAnsi, visibleWidth } = require('../../src/tui/text');
const ui = require('../../src/tui/components');

const at = (width, options) => ui.createLayout({ width, unicode: true, ...options });
const text = lines => lines.join('\n');

describe('layout', () => {
  test.each([
    [39, 'compact'],
    [59, 'compact'],
    [60, 'standard'],
    [80, 'standard'],
    [109, 'standard'],
    [110, 'expanded'],
    [130, 'expanded'],
  ])('%i columns are %s', (width, mode) => {
    expect(at(width).mode).toBe(mode);
  });

  test('takes the terminal by default, and leaves its last column free', () => {
    const layout = terminal => inTerminal(terminal, () => ({ ...load().createLayout() }));
    const load = () => require('../../src/tui/components');
    expect(layout({ columns: 80, env: TRUECOLOR })).toMatchObject({
      width: 79,
      unicode: true,
      canAnimate: true,
    });
    expect(layout({ columns: 80, env: {}, platform: 'win32' })).toMatchObject({ unicode: false });
    expect(layout({ env: { ...TRUECOLOR, REDUCED_MOTION: '1' } }).canAnimate).toBe(false);
    // The mode goes by the terminal, not by what is left of it.
    expect(layout({ columns: 60 })).toMatchObject({ width: 59, mode: 'standard' });
    expect(layout({ columns: 110 })).toMatchObject({ width: 109, mode: 'expanded' });
  });

  test('can be chosen, and does not change', () => {
    const layout = at(80, { mode: 'compact' });
    expect(layout.mode).toBe('compact');
    expect(Object.isFrozen(layout)).toBe(true);
    expect(ui.inset(layout, 4)).toMatchObject({ width: 76, mode: 'compact', unicode: true });
    expect(ui.inset(layout, 500).width).toBe(1);
  });

  test.each([0, -1, NaN, Infinity, '80'])('%p is not a width', width => {
    expect(() => ui.createLayout({ width })).toThrow(RangeError);
  });

  test('an unknown mode is a programming error', () => {
    expect(() => at(80, { mode: 'wide' })).toThrow(TypeError);
  });

  test('stack puts space between blocks that have content', () => {
    const blocks = [['a'], [], ['b', 'c']];
    expect(ui.stack(blocks, at(80))).toEqual(['a', '', 'b', 'c']);
    expect(ui.stack(blocks, at(40))).toEqual(['a', 'b', 'c']);
  });

  test('beside keeps the right side straight', () => {
    expect(ui.beside(['日本', 'a'], ['one', 'two', 'three'])).toEqual([
      '日本  one',
      'a     two',
      '      three',
    ]);
  });
});

describe('branding', () => {
  test('the wordmark is bold white on crimson, or plain text in brackets', () => {
    const wordmark = env =>
      inTerminal({ env: { ...TRUECOLOR, ...env } }, () =>
        require('../../src/tui/components').wordmark(),
      );
    expect(wordmark({})).toBe('\x1b[38;2;255;255;255;48;2;237;37;78;1m TRIBUNAL-KIT \x1b[0m');
    expect(wordmark({ NO_COLOR: '1' })).toBe('[TRIBUNAL-KIT]');
  });

  test('the banner grows with the layout', () => {
    const banner = width =>
      ui.brandBanner(
        { version: '9.5.1', tagline: 'Governance layer', facts: [['Engine', 'JavaScript']] },
        at(width),
      );
    expect(banner(39)).toEqual(['[TRIBUNAL-KIT]  v9.5.1']);
    expect(banner(56)).toEqual(['[TRIBUNAL-KIT]  v9.5.1']);
    expect(banner(60).slice(4)).toEqual(['', 'Governance layer', 'v9.5.1']);
    expect(text(banner(80))).not.toContain('Engine');
    expect(text(banner(130))).toMatch(/Engine\s+JavaScript/);
  });

  test('the large name is drawn in pixels', () => {
    expect(ui.brandBanner({}, at(80)).slice(0, 4)).toEqual([
      ' ▄         ▀  █                   ▀█      █     ▀   ▄',
      '▀█▀▀ █▄▀▀ ▀█  █▀▀▄ █  █ █▀▀▄  ▀▀▄  █      █ ▄▀ ▀█  ▀█▀▀',
      ' █   █     █  █  █ █  █ █  █ ▄▀▀█  █  ▀▀▀ █▀▄   █   █',
      '  ▀▀ ▀    ▀▀▀ ▀▀▀   ▀▀▀ ▀  ▀  ▀▀▀ ▀▀▀     ▀  ▀ ▀▀▀   ▀▀',
    ]);
  });

  test('the light on the name changes its colours, not its letters', () => {
    const draw = (env, light) =>
      inTerminal({ env: { ...TRUECOLOR, ...env } }, () => {
        const { brandBanner, createLayout } = require('../../src/tui/components');
        return text(brandBanner({ light }, createLayout({ width: 80, unicode: true })));
      });
    const plain = draw({});
    const lit = draw({}, { sweep: 0.5 });
    expect(lit).not.toBe(plain);
    expect(stripAnsi(lit)).toBe(stripAnsi(plain));
    // At the end nothing is left of it.
    expect(draw({}, { reveal: 1, sweep: null })).toBe(plain);
    // A palette of 256 colours would show steps, so there it stays as it is.
    const COARSE = { COLORTERM: '' };
    expect(draw(COARSE, { reveal: 0.5, sweep: 0.5 })).toBe(draw(COARSE));
  });

  test('KERN is optional', () => {
    const banner = (width, kern) => text(ui.brandBanner({ version: '1', kern }, at(width)));
    expect(banner(80)).not.toContain('▄█████▄');
    expect(banner(80, 'idle')).toContain('▄█████▄');
    expect(banner(39, 'idle')).toContain('▟▄ ▄▙');
  });

  test('a version may have its v already', () => {
    expect(ui.identityHeader({ version: 'v2.0.0' }, at(80))).toEqual(['[TRIBUNAL-KIT]  v2.0.0']);
  });

  test('the ASCII banner names the product', () => {
    const lines = ui.brandBanner({ version: '1.2.3' }, at(80, { unicode: false }));
    expect(text(lines)).toMatch(/tribunal-kit/);
    expect(text(lines)).toMatch(/v1\.2\.3/);
  });

  test('the identity header drops what has no room, never the name', () => {
    const header = width => ui.identityHeader({ version: '9.5.1', context: LONG_PATH }, at(width));
    expect(header(130)).toEqual([expect.stringMatching(/^\[TRIBUNAL-KIT\] {2}v9\.5\.1 .*jsx$/)]);
    expect(header(39)[0]).toBe('[TRIBUNAL-KIT]  v9.5.1');
    const narrow = width =>
      ui.identityHeader({ version: '9.5.1', context: LONG_PATH }, at(width, { mode: 'standard' }));
    expect(narrow(36)[0]).toBe('[TRIBUNAL-KIT]  v9.5.1');
    expect(narrow(37)[0]).toBe('[TRIBUNAL-KIT]  v9.5.1 · Lo...orm.jsx');
  });
});

describe('KERN', () => {
  const { KERN_STATES, renderKern } = require('../../src/tui/kern');

  test.each(Object.values(KERN_STATES))('%s is the picture of the engine', state => {
    const draw = (size, unicode) => renderKern({ state, size, unicode });
    expect(ui.mascot({ state }, at(80))).toBe(draw('full', true));
    expect(ui.mascot({ state }, at(40))).toBe(draw('compact', true));
    expect(ui.mascot({ state }, at(80, { unicode: false }))).toBe(draw('full', false));
    expect(ui.mascot({ state, size: 'compact' }, at(80))).toBe(draw('compact', true));
  });

  test('moves only when the terminal can animate', () => {
    const frames = canAnimate =>
      new Set(
        Array.from({ length: 20 }, (_, tick) =>
          text(ui.mascot({ state: 'scanning', tick }, at(80, { canAnimate }))),
        ),
      ).size;
    // To the left, straight ahead, and to the right.
    expect(frames(true)).toBe(3);
    expect(frames(false)).toBe(1);
  });

  test('an unknown state is a programming error', () => {
    expect(() => ui.mascot({ state: 'sleeping' }, at(80))).toThrow(TypeError);
  });

  test('gives way when there is no room', () => {
    expect(ui.mascot({ state: 'idle' }, at(4))).toEqual([]);
    expect(visibleWidth(ui.mascot({ state: 'idle' }, at(8, { mode: 'standard' }))[0])).toBe(5);
  });
});

describe('badges', () => {
  test.each([
    ['success', '[✔ PASS]', '[+ PASS]'],
    ['warning', '[⚠ WARN]', '[! WARN]'],
    ['error', '[✖ FAIL]', '[x FAIL]'],
    ['info', '[ℹ INFO]', '[i INFO]'],
    ['neutral', '[○ NOTE]', '[o NOTE]'],
  ])('%s has a symbol and a word', (tone, unicode, ascii) => {
    expect(ui.badge({ tone }, at(80))).toBe(unicode);
    expect(ui.badge({ tone }, at(80, { unicode: false }))).toBe(ascii);
    expect(ui.badge({ tone, label: 'CUSTOM\n TEXT' }, at(80))).toBe(
      unicode.replace(/[A-Z]+/, 'CUSTOM TEXT'),
    );
  });

  test('every status of the activity layer has a badge of its own', () => {
    const { STATUSES } = require('../../src/activity/types');
    const badges = Object.values(STATUSES).map(status => ui.statusBadge({ status }, at(80)));
    expect(new Set(badges).size).toBe(badges.length);
    badges.forEach((badge, i) => expect(badge).toContain(Object.values(STATUSES)[i].toUpperCase()));
  });

  test('an unknown tone or status is a programming error', () => {
    expect(() => ui.badge({ tone: 'great' }, at(80))).toThrow(TypeError);
    expect(() => ui.badge({ tone: 'toString' }, at(80))).toThrow(TypeError);
    expect(() => ui.statusBadge({ status: 'great' }, at(80))).toThrow(TypeError);
  });

  test('a long label is shortened inside its brackets', () => {
    expect(ui.badge({ tone: 'info', label: 'x'.repeat(50) }, at(12))).toBe('[ℹ xxxxx...]');
  });
});

describe('panel', () => {
  test('has rounded borders around its text', () => {
    expect(ui.panel({ title: 'Title', content: 'One\nTwo' }, at(24, { mode: 'standard' }))).toEqual(
      [
        '╭──────────────────────╮',
        '│ ◆ Title              │',
        '│ ──────────────────── │',
        '│ One                  │',
        '│ Two                  │',
        '╰──────────────────────╯',
      ],
    );
  });

  test('has ASCII borders without Unicode', () => {
    const layout = at(24, { mode: 'standard', unicode: false });
    expect(ui.panel({ title: 'Title', content: 'One' }, layout)).toEqual([
      '+----------------------+',
      '| * Title              |',
      '| -------------------- |',
      '| One                  |',
      '+----------------------+',
    ]);
  });

  test('has straight borders around wide characters', () => {
    const lines = ui.panel(
      { title: 'タイトル', content: ['日本語', '✅ 👨‍👩‍👧 e\u0301', 'a\tb', 'x'.repeat(99)] },
      at(60),
    );
    expect(new Set(lines.map(visibleWidth))).toEqual(new Set([60]));
  });

  test('has no frame in the compact mode', () => {
    expect(ui.panel({ title: 'Title', content: 'One\nTwo' }, at(40))).toEqual([
      '◆ Title',
      '  One',
      '  Two',
    ]);
  });

  test('shows the accessory while there is room for the title', () => {
    const panel = width =>
      ui.panel({ title: 'Governance', accessory: 'v9.5.1' }, at(width, { mode: 'standard' }))[1];
    expect(panel(40)).toMatch(/^│ ◆ Governance {2,}v9\.5\.1 │$/);
    expect(panel(20)).toMatch(/^│ ◆ Governance +│$/);
  });

  test('uses at most 100 columns, and all of them when expanded', () => {
    const width = layout => visibleWidth(ui.panel({ content: 'x' }, layout)[0]);
    expect(width(at(105))).toBe(100);
    expect(width(at(130))).toBe(130);
  });

  test('wraps text, and shortens finished lines', () => {
    const layout = at(24, { mode: 'standard' });
    const words = 'one two three four five six';
    expect(ui.panel({ content: words }, layout).slice(1, -1)).toEqual([
      '│ one two three four   │',
      '│ five six             │',
    ]);
    expect(ui.panel({ content: [words] }, layout).slice(1, -1)).toEqual([
      '│ one two three fou... │',
    ]);
  });

  test('gives a component inside it the room that is left', () => {
    let inner;
    const content = layout => {
      inner = layout;
      return ui.keyValue({ entries: [['Key', 'value']] }, layout);
    };
    const lines = ui.panel({ content }, at(80));
    expect(inner).toMatchObject({ width: 76, mode: 'standard' });
    expect(lines[1]).toMatch(/^│ Key {2}value +│$/);
  });

  test('finished lines of another type are shown as data', () => {
    const lines = ui.panel({ content: [{ a: 1 }, 5, null, 'x\ny'] }, at(40, { mode: 'standard' }));
    expect(lines.slice(1, -1).map(line => line.slice(1, -1).trim())).toEqual([
      '{"a":1}',
      '5',
      '',
      'x',
      'y',
    ]);
  });

  test.each([undefined, null, '', [], () => []])('%p is an empty panel', content => {
    expect(ui.panel({ title: 'Empty', content }, at(80)).length).toBe(3);
    expect(ui.panel({ content }, at(80)).length).toBe(2);
  });

  test('NO_COLOR also removes the colour of finished lines', () => {
    const lines = inTerminal({ env: { ...TRUECOLOR, NO_COLOR: '1' } }, () => {
      const { panel, createLayout } = require('../../src/tui/components');
      return panel({ content: ['\x1b[92mgreen\x1b[0m'] }, createLayout({ width: 80 }));
    });
    expect(lines[1]).toMatch(/^│ green +│$/);
  });

  test('keeps the colour of finished lines, and removes it from text', () => {
    const lines = inTerminal({ env: TRUECOLOR }, () => {
      const { panel, createLayout } = require('../../src/tui/components');
      const line = '\x1b[92mgreen\x1b[0m\x1b[2J';
      return panel({ content: [line] }, createLayout({ width: 80 })).concat(
        panel({ content: line }, createLayout({ width: 80 })),
      );
    });
    expect(lines[1]).toContain('\x1b[92mgreen\x1b[0m');
    expect(lines[4]).not.toContain('\x1b[92m');
    expect(text(lines)).not.toContain('\x1b[2J');
  });
});

describe('headings', () => {
  test('a section has a line in the standard mode', () => {
    const heading = width => ui.sectionHeading({ title: 'Core', subtitle: 'install' }, at(width));
    expect(heading(80)).toEqual([expect.stringMatching(/^◆ Core ─+ install$/)]);
    expect(visibleWidth(heading(80)[0])).toBe(80);
    expect(heading(40)).toEqual(['◆ Core', '  install']);
  });

  test('an operation shows more in the expanded mode', () => {
    const header = width =>
      text(
        ui.operationHeader(
          { title: 'Build', status: 'running', target: 'src/', meta: [['Id', 'op_1']] },
          at(width),
        ),
      );
    expect(header(80)).toMatch(/^▸ Build +\[▸ RUNNING\]\n {2}src\/$/);
    expect(header(130)).toContain('Id op_1');
    expect(header(80)).not.toContain('op_1');
  });

  test('an operation needs no status', () => {
    expect(ui.operationHeader({ title: 'Build' }, at(80))).toEqual(['▸ Build']);
  });
});

describe('progress', () => {
  const bar = (progress, width = 80, options) =>
    ui.segmentedProgress({ label: 'Build', progress }, at(width, options));

  test.each([
    [{ current: 0, total: 40 }, '░░ ░░ ░░ ░░ ░░ ░░ ░░ ░░ ░░ ░░', '0 of 40 steps (0%)'],
    [{ current: 1, total: 40 }, '░░ ░░ ░░ ░░ ░░ ░░ ░░ ░░ ░░ ░░', '1 of 40 steps (2%)'],
    [{ current: 12, total: 40 }, '██ ██ ██ ░░ ░░ ░░ ░░ ░░ ░░ ░░', '12 of 40 steps (30%)'],
    [{ current: 399, total: 400 }, '██ ██ ██ ██ ██ ██ ██ ██ ██ ░░', '399 of 400 steps (99%)'],
    [{ current: 29, total: 100 }, '██ ██ ░░ ░░ ░░ ░░ ░░ ░░ ░░ ░░', '29 of 100 steps (29%)'],
    [{ current: 40, total: 40 }, '██ ██ ██ ██ ██ ██ ██ ██ ██ ██', '40 of 40 steps (100%)'],
    [{ current: 2, total: 5, unit: 'files' }, '██ ██ ░░ ░░ ░░', '2 of 5 files (40%)'],
  ])('%j', (progress, segments, figure) => {
    expect(bar(progress)).toEqual([`Build  ${segments}  ${figure}`]);
  });

  test('the unit is cleaned like all other text', () => {
    const progress = { current: 1, total: 2, unit: 'files\x1b[2J\n\u202ex' };
    expect(bar(progress)[0]).toContain('1 of 2 files \u202ex (50%)');
    expect(ui.describeProgress(progress)).not.toMatch(/[\x00-\x1f]/);
  });

  test('an indeterminate bar never has a percentage', () => {
    const progress = { current: 1, total: 2, unit: 'files' };
    expect(ui.indeterminateProgress({ progress }, at(80))[0]).toMatch(/1 files so far$/);
  });

  test('is ASCII without Unicode', () => {
    expect(bar({ current: 2, total: 4 }, 80, { unicode: false })[0]).toContain('== == -- --');
  });

  test.each([
    ['no total', { current: 7, unit: 'files' }, '7 files so far'],
    ['a total that is null', { current: 7, total: null }, '7 steps so far'],
    ['a total that is zero', { current: 0, total: 0 }, '0 steps so far'],
    ['a count above the total', { current: 7, total: 5 }, '7 steps so far'],
    [
      'a total that is not certain',
      { current: 1, total: 2, isAuthoritative: false },
      '1 step so far',
    ],
    ['a percentage that nothing supports', { current: 7, percentage: 40 }, '7 steps so far'],
    ['nothing', undefined, 'total unknown'],
    ['a negative count', { current: -1, total: 5 }, 'total unknown'],
    ['no number', { current: NaN, total: 5 }, 'total unknown'],
  ])('never invents a percentage with %s', (_name, progress, figure) => {
    const [line] = bar(progress);
    expect(line.endsWith(figure)).toBe(true);
    expect(line).not.toMatch(/%|█/);
  });

  test('the bars of several operations can start in one column', () => {
    const progress = { current: 1, total: 2 };
    const lines = ['A', 'Build'].flatMap(label =>
      ui.segmentedProgress({ label, labelWidth: 8, progress }, at(80)),
    );
    expect(lines.map(line => line.indexOf('█'))).toEqual([10, 10]);
  });

  test('has another colour when everything is done', () => {
    const colours = inTerminal({ env: TRUECOLOR }, () => {
      const { segmentedProgress, createLayout } = require('../../src/tui/components');
      const layout = createLayout();
      return [39, 40].map(
        current => segmentedProgress({ progress: { current, total: 40 } }, layout)[0].split('█')[0],
      );
    });
    expect(colours).toEqual(['\x1b[38;2;237;37;78m', '\x1b[38;2;35;195;105m']);
  });

  test('uses two lines when one is too narrow, and then only the text', () => {
    expect(bar({ current: 12, total: 40 }, 39)).toEqual([
      'Build              12 of 40 steps (30%)',
      '██ ██ ██ ░░ ░░ ░░ ░░ ░░ ░░ ░░',
    ]);
    expect(text(bar({ current: 12, total: 40 }, 8))).not.toMatch(/█|░/);
  });

  test('without a total something moves only when the terminal can animate', () => {
    const frame = (tick, canAnimate) =>
      ui.indeterminateProgress({ label: 'Index', tick }, at(80, { canAnimate }))[0];
    expect(frame(undefined, true)).not.toContain('█');
    expect(frame(3, true)).not.toBe(frame(4, true));
    expect(frame(3, true).match(/██/g).length).toBe(1);
    expect(frame(3, false)).toBe(frame(4, false));
  });
});

test('a long path keeps its name, wherever it stands', () => {
  const file = 'packages/web/src/features/checkout/PaymentMethodSelector.jsx';
  const layout = at(44, { mode: 'standard' });
  const shown = {
    panel: ui.panel({ title: file }, layout),
    section: ui.sectionHeading({ title: file }, layout),
    header: ui.operationHeader({ title: 'Build', target: file }, layout),
    bar: ui.segmentedProgress({ label: file, progress: { current: 1, total: 2 } }, layout),
    steps: ui.stepIndicator({ steps: [{ label: file, status: 'running' }] }, layout),
    detail: ui.currentOperation({ title: 'Build', detail: file }, at(44)),
    table: ui.table({ columns: [{ key: 'a' }, { key: 'b' }], rows: [[file, 1]] }, layout),
    windows: ui.panel(
      { title: 'C:\\Program Files\\some folder\\another folder\\Selector.jsx' },
      layout,
    ),
  };
  for (const [name, lines] of Object.entries(shown)) {
    expect([name, text(lines)]).toEqual([name, expect.stringMatching(/\.\.\.[^]*Selector\.jsx/)]);
  }
  const sentence = 'Compile the files in packages/web and then those in packages/api';
  expect(ui.sectionHeading({ title: sentence }, layout)[0]).toMatch(/Compile the .*\.\.\.$/);
});

describe('steps', () => {
  const steps = [
    { label: 'Scan', status: 'completed', detail: '120 files' },
    { label: 'Build', status: 'running', detail: 'tsc' },
    { label: 'Test', status: 'pending', detail: '468 suites' },
  ];

  test('standard shows every step with its status in words', () => {
    expect(ui.stepIndicator({ steps }, at(80))).toEqual([
      '✔ Scan   completed',
      '▸ Build  running    tsc',
      '○ Test   pending',
    ]);
  });

  test('expanded shows every detail', () => {
    expect(text(ui.stepIndicator({ steps }, at(130)))).toMatch(/120 files[^]*tsc[^]*468 suites/);
  });

  test('compact shows where the work is', () => {
    const compact = change => ui.stepIndicator({ steps: change(steps) }, at(40));
    expect(compact(all => all)).toEqual(['▸ Step 2 of 3 · Build · running']);
    expect(compact(([a, b, c]) => [a, { ...b, status: 'failed' }, c])).toEqual([
      '✖ Step 2 of 3 · Build · failed',
    ]);
    expect(compact(all => all.map(step => ({ ...step, status: 'completed' })))).toEqual([
      '✔ 3 of 3 steps completed',
    ]);
    expect(compact(all => all.map(step => ({ ...step, status: 'pending' })))).toEqual([
      '○ 0 of 3 steps completed',
    ]);
  });

  test('compact shows a failure first, and how the steps ended', () => {
    const compact = statuses =>
      ui.stepIndicator({ steps: statuses.map(status => ({ label: 'x', status })) }, at(40))[0];
    expect(compact(['running', 'failed'])).toBe('✖ Step 2 of 2 · x · failed');
    expect(compact(['warning', 'completed'])).toBe('⚠ 2 of 2 steps completed');
    expect(compact(['completed', 'cancelled'])).toBe('⊘ 1 of 2 steps completed');
  });

  test('no steps are no lines', () => {
    expect(ui.stepIndicator({ steps: [] }, at(80))).toEqual([]);
    expect(ui.stepIndicator({ steps: [] }, at(40))).toEqual([]);
  });

  test.each([40, 80, 130])('an unknown status is a programming error at %i columns', width => {
    const wrong = [...steps, { label: 'Publish', status: 'done' }];
    expect(() => ui.stepIndicator({ steps: wrong }, at(width))).toThrow(TypeError);
  });
});

describe('operation', () => {
  test('what is going on, with KERN beside it', () => {
    const lines = ui.currentOperation(
      {
        title: 'Compile',
        detail: '120 files',
        progress: { current: 1, total: 2 },
        kern: 'working',
      },
      at(80),
    );
    expect(lines.length).toBe(7);
    expect(lines[2]).toMatch(/▄██▄ {2}\[▸ RUNNING\] Compile$/);
    expect(lines[3]).toMatch(/▀███ {2}120 files$/);
    expect(lines[4]).toMatch(/██▀ {3}██ ░░ {2}1 of 2 steps \(50%\)$/);
  });

  test('a short text stands beside the face of KERN', () => {
    const lines = ui.currentOperation({ title: 'Compile', kern: 'working' }, at(80));
    expect(lines.findIndex(line => line.includes('Compile'))).toBe(3);
  });

  test('without progress there is no bar', () => {
    expect(ui.currentOperation({ title: 'Compile' }, at(80))).toEqual(['[▸ RUNNING] Compile']);
  });
});

describe('results', () => {
  const props = {
    title: 'Build',
    message: 'All files compiled',
    facts: [['Duration', '4.2 s']],
    next: 'Run the tests',
  };

  test.each([
    ['successPanel', '✔ SUCCESS · Build'],
    ['warningPanel', '⚠ WARNING · Build'],
    ['errorPanel', '✖ ERROR · Build'],
    ['completionPanel', '✔ COMPLETED · Build'],
    ['cancellationPanel', '⊘ CANCELLED · Build'],
  ])('%s says what happened in words', (name, title) => {
    const lines = ui[name](props, at(80));
    expect(lines[1]).toMatch(new RegExp(`^│ ${title} +│$`));
    expect(text(lines)).toMatch(
      /All files compiled[^]*Duration {2}4\.2 s[^]*➜ Next: Run the tests/,
    );
    expect(ui[name](props, at(40))[0]).toBe(title);
  });

  test.each([
    ['completed', '[✔ COMPLETED] Build'],
    ['warning', '[⚠ WARNING] Build'],
    ['failed', '[✖ FAILED] Build'],
    ['cancelled', '[⊘ CANCELLED] Build'],
  ])('a summary of %s', (status, first) => {
    const lines = ui.completionSummary({ ...props, status }, at(80));
    expect(lines[0]).toBe(first);
    expect(text(lines)).toContain('All files compiled');
  });

  test('a summary has to say how it ended', () => {
    expect(() => ui.completionSummary(props, at(80))).toThrow(TypeError);
    expect(() => ui.completionSummary({ ...props, status: 'running' }, at(80))).toThrow(TypeError);
  });

  test('KERN shows the same result', () => {
    const { renderKern } = require('../../src/tui/kern');
    const visor = state => renderKern({ state, unicode: true })[2];
    const panel = (name, extra) => text(ui[name]({ ...props, kern: true, ...extra }, at(80)));
    expect(panel('successPanel')).toContain(visor('success'));
    expect(panel('errorPanel')).toContain(visor('error'));
    expect(panel('completionPanel', { hasWarnings: true })).toContain(visor('warning'));
    expect(panel('cancellationPanel')).toContain(visor('idle'));
    expect(text(ui.successPanel(props, at(80)))).not.toContain('▄█████▄');
  });

  test('a panel needs only a title', () => {
    expect(ui.errorPanel({ title: 'Build' }, at(80)).length).toBe(3);
  });
});

test('text of any type is shown as it is written', () => {
  const values = [12n, 1.5, true, new Date(0), { a: 1 }];
  expect(ui.keyValue({ entries: values.map(value => ['x', value]) }, at(80))).toEqual(
    ['12', '1.5', 'true', '"1970-01-01T00:00:00.000Z"', '{"a":1}'].map(value => `x  ${value}`),
  );
});

describe('an Error is shown in words', () => {
  const error = new TypeError('provider is undefined');
  const words = 'TypeError: provider is undefined';

  test.each([
    ['errorPanel', { title: 'Build', message: error }],
    ['errorPanel', { title: 'Build', details: [error] }],
    ['logOutput', { entries: [{ level: 'error', message: error }] }],
    ['logOutput', { entries: [{ level: 'error', message: 'Failed', fields: { error } }] }],
    ['keyValue', { entries: [['Reason', error]] }],
    ['table', { columns: [{ key: 'reason' }], rows: [[error]] }],
    ['textBlock', { text: error }],
  ])('%s with %j', (name, props) => {
    expect(text(ui[name](props, at(80)))).toContain(words);
  });
});

describe('text', () => {
  test('keeps lines, indentation and empty lines', () => {
    const block = 'Error: it broke\n    at build (build.js:3)\n\nEnd';
    expect(ui.textBlock({ text: block }, at(80))).toEqual(block.split('\n'));
  });

  test('a wrapped line keeps its indentation', () => {
    expect(ui.textBlock({ text: '    one two three four' }, at(16))).toEqual([
      '    one two',
      '    three four',
    ]);
  });

  test('nothing is lost when a word is too long', () => {
    expect(ui.textBlock({ text: LONG_PATH }, at(20)).join('').replace(/\s/g, '')).toBe(
      LONG_PATH.replace(/\s/g, ''),
    );
  });

  test('long text is not cut', () => {
    const long = Array.from({ length: 3000 }, (_, i) => `line ${i}`);
    expect(ui.textBlock({ text: long.join('\n') }, at(80))).toEqual(long);
  });

  test('secrets are hidden', () => {
    const secret = `ghp_${'a1B2'.repeat(10)}`;
    expect(text(ui.textBlock({ text: `token ${secret}` }, at(80)))).not.toContain(secret);
  });
});

describe('key and value', () => {
  test('values start in one column, and wrap there', () => {
    const entries = [
      ['Name', 'KERN'],
      ['Length', 0],
      ['日本', 'one two three'],
      ['Path', undefined],
    ];
    expect(ui.keyValue({ entries }, at(20, { mode: 'standard' }))).toEqual([
      'Name    KERN',
      'Length  0',
      '日本    one two',
      '        three',
      'Path    -',
    ]);
  });

  test('a long label puts the value below it', () => {
    const entries = [['A rather long label', 'value']];
    expect(ui.keyValue({ entries }, at(24))).toEqual(['A rather long label', '  value']);
  });

  test('expanded uses two columns, and shows details', () => {
    const entries = [
      ['One', '1'],
      ['Two', '2'],
      ['Three', '3'],
      { label: 'Four', value: '4', isDetail: true },
    ];
    const expanded = ui.keyValue({ entries }, at(130));
    expect(expanded.length).toBe(2);
    expect(expanded[0]).toMatch(/^One +1 +Three +3$/);
    expect(expanded[0].indexOf('Three')).toBe(40);
    const long = [['One', 'x'.repeat(50)], ...entries.slice(1)];
    expect(ui.keyValue({ entries: long }, at(130))[0].indexOf('Three')).toBe(59);
    expect(text(ui.keyValue({ entries }, at(80)))).not.toContain('Four');
  });

  test('expanded uses one column when a value needs more than half', () => {
    const entries = ['One', 'Two', 'Three', 'Four'].map(label => [label, 'x'.repeat(80)]);
    const lines = ui.keyValue({ entries }, at(130));
    expect(lines).toEqual(entries.map(([, value]) => expect.stringContaining(value)));
  });

  test('no entries are no lines', () => {
    expect(ui.keyValue({ entries: [] }, at(80))).toEqual([]);
  });
});

describe('table', () => {
  const columns = [
    { key: 'file', label: 'File', shorten: 'start' },
    { key: 'size', label: 'Size', align: 'right' },
    { key: 'owner', label: 'Owner', isDetail: true },
  ];
  const rows = [
    { file: 'a.js', size: 1200, owner: 'core' },
    { file: '日本語.js', size: 7, owner: 'docs' },
  ];

  test('columns are straight', () => {
    expect(ui.table({ columns, rows }, at(80))).toEqual([
      'File       Size',
      '─────────  ────',
      'a.js       1200',
      '日本語.js     7',
    ]);
  });

  test('expanded shows the detail columns', () => {
    expect(ui.table({ columns, rows }, at(130))[0]).toMatch(/^File +Size +Owner$/);
  });

  test('rows can be arrays', () => {
    const lines = ui.table({ columns, rows: [['b.js', 5, 'core']] }, at(130));
    expect(lines[2]).toMatch(/^b\.js +5 +core$/);
  });

  test('a column can always lose the start of its cells', () => {
    const cell = `${'word '.repeat(20)}end`;
    const show = shorten =>
      ui.table({ columns: [{ key: 'a', shorten }], rows: [[cell]] }, at(60))[2];
    expect(show('start')).toMatch(/^\.\.\..* end$/);
    expect(show()).toMatch(/^word .*\.\.\.$/);
  });

  test('a long path keeps its end, other text its start', () => {
    const wide = [
      { key: 'file', shorten: 'start' },
      { key: 'why', label: 'Why' },
    ];
    const row = { file: LONG_PATH, why: 'because '.repeat(20) };
    const [, , line] = ui.table({ columns: wide, rows: [row] }, at(60));
    expect(line).toMatch(/^\.\.\.\\components\\LoginForm\.jsx {2,}because .*\.\.\.$/);
    expect(visibleWidth(line)).toBe(60);
  });

  test('a small column keeps its text when a big one gives way', () => {
    const row = { file: LONG_PATH, size: 1200 };
    expect(ui.table({ columns, rows: [row] }, at(62))[2]).toMatch(/ {2}1200$/);
  });

  test('a cell can have a colour, and text that says the same', () => {
    const cell = { text: 'failed', tone: 'error' };
    const draw = () => {
      const { table, createLayout } = require('../../src/tui/components');
      return table({ columns: [{ key: 'state' }], rows: [[cell]] }, createLayout({ width: 80 }));
    };
    expect(inTerminal({ env: TRUECOLOR }, draw)[2]).toBe('\x1b[38;2;255;110;64mfailed\x1b[0m');
    expect(inTerminal({ isTTY: false }, draw)[2]).toBe('failed');
    expect(() =>
      ui.table({ columns: [{ key: 'a' }], rows: [[{ text: 'x', tone: 'red' }]] }),
    ).toThrow(TypeError);
  });

  test('a coloured cell stays coloured in a record', () => {
    const lines = inTerminal({ env: TRUECOLOR }, () => {
      const { table, createLayout } = require('../../src/tui/components');
      const row = ['x'.repeat(50), { text: 'failed', tone: 'error' }];
      return table(
        { columns: [{ key: 'a' }, { key: 'b' }], rows: [row] },
        createLayout({ width: 40 }),
      );
    });
    expect(lines[lines.length - 1]).toMatch(/b.*  \x1b\[38;2;255;110;64mfailed\x1b\[0m$/);
  });

  test('the first cell keeps its colour as the title of a record', () => {
    const columns = [{ key: 'file' }, { key: 'note' }];
    const draw = tone =>
      inTerminal({ env: TRUECOLOR }, () => {
        const { table, createLayout } = require('../../src/tui/components');
        const rows = [{ file: { text: 'a.js', tone }, note: 'x'.repeat(50) }];
        return table({ columns, rows }, createLayout({ width: 40 }))[0];
      });
    expect(draw('error')).toBe('\x1b[38;2;255;110;64;1ma.js\x1b[0m');
    expect(() => draw('wrong')).toThrow('Unknown tone: wrong');
  });

  test('a cell can wrap', () => {
    const wrapping = [
      { key: 'id', label: 'Id' },
      { key: 'text', label: 'Text', shorten: 'wrap' },
    ];
    const lines = ui.table(
      { columns: wrapping, rows: [{ id: 1, text: 'one two three\nfour' }] },
      at(14, { mode: 'standard' }),
    );
    expect(lines.slice(2)).toEqual(['1   one two', '    three', '    four']);
  });

  test('compact shows records when a table does not fit', () => {
    const row = { file: LONG_PATH, size: 1200 };
    const lines = ui.table({ columns, rows: [row] }, at(40));
    expect(lines[0]).toMatch(/^C:\\Users/);
    expect(lines[lines.length - 1]).toBe('  Size  1200');
    expect(lines.join('').replace(/\s/g, '')).toContain('LoginForm.jsx');
    expect(ui.table({ columns, rows }, at(40))[1]).toMatch(/^─/);
  });

  test('without rows it says so', () => {
    expect(ui.table({ columns, rows: [] }, at(80)).slice(2)).toEqual(['No entries']);
    expect(text(ui.table({ columns, empty: 'No files' }, at(80)))).toContain('No files');
  });

  test('a cell without a value is a dash, zero and false are values', () => {
    const values = [null, undefined, '', 0, false].map(size => ({ file: 'a', size }));
    const cells = ui.table({ columns, rows: values }, at(80)).slice(2);
    expect(cells.map(line => line.trim().split(/ +/)[1])).toEqual(['-', '-', '-', '0', 'false']);
  });
});

describe('log', () => {
  const entries = [
    { level: 'info', message: 'Started', time: '10:02:11', source: 'build' },
    { level: 'warning', message: 'Old file', fields: { path: 'a.js', count: 2 } },
    { level: 'error', message: 'It broke\n  at main', time: '10:02:12' },
    { level: 'success', message: 'Done' },
    { level: 'debug', message: 'Details' },
  ];

  test('standard shows time, level and message', () => {
    expect(ui.logOutput({ entries }, at(80))).toEqual([
      '10:02:11  ℹ INFO   Started',
      '          ⚠ WARN   Old file  path=a.js count=2',
      '10:02:12  ✖ ERROR  It broke',
      '                     at main',
      '          ✔ OK     Done',
      '          · DEBUG  Details',
    ]);
  });

  test('compact leaves out the time, expanded adds the source', () => {
    expect(ui.logOutput({ entries }, at(40))[0]).toBe('ℹ INFO   Started');
    expect(ui.logOutput({ entries }, at(130))[0]).toMatch(/^10:02:11 +ℹ INFO +build +Started$/);
  });

  test('a field with spaces or without a value is in quotes', () => {
    const fields = { file: 'a b.js', empty: '', count: 0 };
    expect(ui.logOutput({ entries: [{ level: 'info', message: '', fields }] }, at(80))).toEqual([
      'ℹ INFO   file="a b.js" empty="" count=0',
    ]);
  });

  test('has no time column when no entry has a time', () => {
    expect(ui.logOutput({ entries: entries.slice(3) }, at(80))[0]).toBe('✔ OK     Done');
  });

  test('a date shows its time of day, and a wrong one shows none', () => {
    const line = time =>
      ui.logOutput({ entries: [{ level: 'info', message: 'x', time }] }, at(80))[0];
    expect(line(new Date(2026, 0, 2, 3, 4, 5))).toBe('03:04:05  ℹ INFO   x');
    expect(line(new Date(NaN))).toBe('ℹ INFO   x');
  });

  test('an unknown level keeps its name', () => {
    expect(ui.logOutput({ entries: [{ level: 'trace', message: 'x' }] }, at(80))).toEqual([
      '○ TRACE  x',
    ]);
  });
});

test.each([
  ['logOutput', { entries: Array(150000).fill({ level: 'info', message: 'x' }) }],
  ['textBlock', { text: 'x\n'.repeat(150000) }],
  ['panel', { content: 'x\n'.repeat(150000), kern: 'idle' }],
  ['currentOperation', { title: 'x', detail: 'x\n'.repeat(150000) }],
  ['table', { columns: [{ key: 'a', shorten: 'wrap' }], rows: [['x\n'.repeat(150000)]] }],
])('%s can be very long', (name, props) => {
  expect(ui[name](props, at(80)).length).toBeGreaterThanOrEqual(150000);
});

test('colour never carries the meaning alone', () => {
  const plain = lines => stripAnsi([].concat(lines).join('\n'));
  const tones = ['success', 'warning', 'error', 'info', 'neutral'];
  expect(new Set(tones.map(tone => plain(ui.badge({ tone }, at(80))))).size).toBe(tones.length);
  const panels = [
    'successPanel',
    'warningPanel',
    'errorPanel',
    'completionPanel',
    'cancellationPanel',
  ];
  expect(new Set(panels.map(name => plain(ui[name]({ title: 'x' }, at(80))))).size).toBe(
    panels.length,
  );
});
