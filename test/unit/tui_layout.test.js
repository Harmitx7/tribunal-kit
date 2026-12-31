'use strict';

/** Terminal components: they fit the terminal, keep colour, and work in ASCII. */

const { EventEmitter } = require('events');
const { inTerminal, linesPrintedIn, TRUECOLOR } = require('../helpers/terminal');
const { visibleWidth, stripAnsi } = require('../../src/tui/text');

const LONG_LINE =
  'A line with \x1b[92mcolour\x1b[0m, 日本語 and 🚀 that is wider than the terminal';
const WIDTHS = [20, 40, 59, 80, 130];

const tui = () => require('../../src/tui');
const reviewers = () => {
  const { ALL_REVIEWERS, renderReviewerGrid } = tui();
  renderReviewerGrid(ALL_REVIEWERS.map(([name]) => ({ name, status: 'PASSED' })));
};
const wizardSummary = () =>
  new (tui().WizardPrompt)().displaySummary('Which bridges should be written?', [
    { label: 'Cursor', detail: '.cursorrules in the project folder', selected: true },
    { label: 'Windsurf', detail: '.windsurfrules in the project folder', selected: false },
  ]);

const actionTree = () => {
  const tree = new (tui().ActionTree)({ staggerMs: 0 });
  tree.action('Validating the payload', 'some/long/folder/with/a/payload.json');
  tree.branch('Reading the rules of the project folder');
  tree.itemSuccess('Structure check passed', 'for the .agent/ folder');
  tree.itemWarning('The payload has fields that nobody reads');
  tree.itemError('The payload is missing the field "status"');
  tree.complete('Finished with one warning and one error');
};

const COMPONENTS = {
  'action tree': actionTree,
  banner: () => tui().renderBanner('9.5.1', false),
  'section header': () => tui().renderSectionHeader('Core Lifecycle', 'install, update and sync'),
  panel: () =>
    tui().renderPanel('A panel title that is quite long', [LONG_LINE, 'tab\there', { a: 1 }], {
      accessory: 'v9.5.1 [TELEMETRY]',
    }),
  'progress bar': () => console.log(tui().renderProgressBar('Skill Certification', 50)),
  'unmetered progress': () => console.log(tui().renderProgressBar('Indexing Files', null)),
  metric: () => console.log(tui().renderMetric('Context Token Budget', '12.5k / 128k (9.8%)')),
  'reviewer grid': reviewers,
  'wizard summary': wizardSummary,
  help: () => require('../../src/cli').cmdHelp(false),
};

test('names in the action tree cannot control the terminal, and colours of the kit stay', () => {
  const hostile = 'a\x1b]0;title\x07b\x1b[2Jc\x9b31md\re';
  const lines = linesPrintedIn({ env: TRUECOLOR }, () => {
    const tree = new (tui().ActionTree)({ staggerMs: 0 });
    tree.action(hostile, hostile);
    tree.branch(hostile);
    tree.itemSuccess(hostile, `\x1b[92m${hostile}\x1b[0m`);
    tree.itemWarning(hostile);
    tree.itemError(hostile);
    tree.complete(hostile);
  });
  const text = lines.join('\n');
  expect(text.replace(/\x1b\[[\d;]*m/g, '')).not.toMatch(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/);
  expect(stripAnsi(text).match(/abcd e/g)).toHaveLength(8);
  expect(text).toContain('\x1b[92m');
});

describe.each(Object.entries(COMPONENTS))('%s', (_name, render) => {
  test.each(WIDTHS)('fits in %i columns', columns => {
    const tooWide = linesPrintedIn({ columns }, render).filter(
      line => visibleWidth(line) > columns,
    );
    expect(tooWide).toEqual([]);
  });

  test('uses only ASCII in a terminal without Unicode', () => {
    const lines = linesPrintedIn({ env: {}, platform: 'win32', columns: 60 }, render).filter(
      line => !line.includes('A line with'),
    );
    expect(lines.filter(line => /[^\x20-\x7e]/.test(stripAnsi(line)))).toEqual([]);
  });

  test('has no escape codes with NO_COLOR, FORCE_COLOR=0 or a pipe', () => {
    for (const terminal of [
      { env: { ...TRUECOLOR, NO_COLOR: '1' } },
      { env: { ...TRUECOLOR, FORCE_COLOR: '0' } },
      { isTTY: false },
    ]) {
      const lines = linesPrintedIn(terminal, render);
      expect(lines.join('\n')).not.toMatch(/\x1b|\[\d+(;\d+)*m/);
      expect(lines.join('').trim()).not.toBe('');
    }
  });
});

describe('panel', () => {
  const panel = (terminal, ...args) =>
    inTerminal(terminal, () =>
      tui().renderPanel(args[0], args[1], { returnLines: true, ...args[2] }),
    );

  test('keeps the colour of its lines', () => {
    const lines = panel({}, 'Title', ['\x1b[92mGreen\x1b[0m line']);
    expect(lines[3]).toContain('\x1b[92mGreen\x1b[0m line');
  });

  test('keeps colour in a shortened line, and closes it before the border', () => {
    const [, , , line] = panel({}, 'Title', [`\x1b[92m${'x'.repeat(60)}\x1b[0m`], { width: 30 });
    expect(line).toContain(`\x1b[92m${'x'.repeat(23)}...\x1b[0m`);
  });

  test.each(WIDTHS)('has straight borders at %i columns', columns => {
    const lines = panel({ columns }, 'タイトル', [
      'ASCII',
      '日本語',
      '✅ 👨‍👩‍👧 e\u0301',
      'a\tb',
      LONG_LINE,
    ]);
    expect(new Set(lines.map(visibleWidth)).size).toBe(1);
  });

  test('leaves out the accessory when there is no room for the title', () => {
    const text = panel({ columns: 24 }, 'Governance', [], { accessory: '[NOT INSTALLED]' }).join(
      '',
    );
    expect(stripAnsi(text)).toContain('Governance');
    expect(stripAnsi(text)).not.toContain('INSTALLED');
  });

  test('a line break in the title does not break the border', () => {
    const lines = panel({}, 'One\nTwo', ['x']);
    expect(lines).toHaveLength(5);
    expect(stripAnsi(lines[1])).toContain('One Two');
    expect(lines.join('')).not.toContain('\n');
  });

  test('still neutralizes harmful escape codes', () => {
    expect(panel({}, 'T\x1b[2J', ['a\x1b[2Jb\x1b]0;x\x07']).join('')).not.toMatch(
      /\x1b\[2J|\x1b\]/,
    );
  });
});

describe('action tree', () => {
  test('shows whole messages in a narrow terminal, beside the timeline', () => {
    const lines = linesPrintedIn({ columns: 30 }, actionTree).map(stripAnsi);
    const start = lines.findIndex(line => line.includes('✖'));
    const message = lines.slice(start, lines.indexOf('', start)).filter(line => /[a-z]/.test(line));
    expect(message.slice(0, 3)).toEqual([
      '  │ └── ✖ The payload is',
      '  │       missing the field',
      '  │       "status"',
    ]);
  });
});

describe('interactive wizard', () => {
  // It moves the cursor up by the number of lines it drew, so a wrapped line breaks the redraw.
  test.each([20, 40, 80])('draws no line wider than %i columns', columns => {
    const stdin = new EventEmitter();
    Object.assign(stdin, { isTTY: true, setRawMode() {}, resume() {}, pause() {} });
    const original = Object.getOwnPropertyDescriptor(process, 'stdin');
    Object.defineProperty(process, 'stdin', { value: stdin, configurable: true });
    const written = [];
    const write = jest.spyOn(process.stdout, 'write').mockImplementation(text => {
      written.push(text);
      return true;
    });
    try {
      const options = Array.from({ length: 20 }, (_, i) => ({
        label: `Bridge number ${i}`,
        detail: 'a file in the project folder with a long name',
        selected: i % 2 === 0,
      }));
      inTerminal({ columns }, () => {
        new (tui().WizardPrompt)().selectMultiple('Which bridges should be written?', options);
        stdin.emit('keypress', '', { name: 'down' });
        stdin.emit('keypress', '', { name: 'return' });
      });
    } finally {
      write.mockRestore();
      Object.defineProperty(process, 'stdin', original);
    }
    const lines = written.join('').split('\n');
    expect(lines.join('\n')).toContain('Bridge');
    expect(lines.filter(line => visibleWidth(line) > columns)).toEqual([]);
  });
});

describe('progress bar', () => {
  const bar = (terminal, ...args) => inTerminal(terminal, () => tui().renderProgressBar(...args));

  test('keeps the percentage when space is short', () => {
    expect(stripAnsi(bar({ columns: 24 }, 'Skill Certification', 50))).toMatch(/50%$/);
  });

  test('maxWidth fits it inside a panel', () => {
    expect(visibleWidth(bar({ columns: 80 }, 'Certification', 50, { maxWidth: 34 }))).toBe(34);
  });

  test('is not shortened in a pipe, which has no width', () => {
    const label = 'A label that is a good deal longer than any terminal is likely to be'.repeat(2);
    expect(bar({ isTTY: false }, label, 50)).toContain(label);
  });

  test('aligns labels by display width', () => {
    const start = text => stripAnsi(text).search(/[█░]/);
    const wide = stripAnsi(bar({}, '日本', 50, { labelWidth: 10 }));
    expect(visibleWidth(wide.slice(0, start(wide)))).toBe(2 + 10 + 1);
  });
});

describe('brand', () => {
  test('the banner title is white on crimson', () => {
    const lines = linesPrintedIn({}, COMPONENTS.banner);
    expect(lines.join('\n')).toContain('\x1b[38;2;255;255;255;48;2;237;37;78;1m TRIBUNAL-KIT ');
  });

  test('help uses the crimson accent', () => {
    expect(linesPrintedIn({}, COMPONENTS.help).join('\n')).toContain('\x1b[38;2;237;37;78m');
  });

  test('piped help is not wrapped', () => {
    const lines = linesPrintedIn({ isTTY: false }, COMPONENTS.help);
    expect(Math.max(...lines.map(visibleWidth))).toBeGreaterThan(80);
  });

  test('the shimmer moves between crimson and a lighter tint', () => {
    const text = inTerminal({}, () => tui().renderShimmerText('Thinking about it', 0));
    expect(text).toContain('\x1b[38;2;237;37;78m');
  });

  test.each([{ NO_COLOR: '1' }, { FORCE_COLOR: '0' }])('no shimmer with %j', env => {
    expect(inTerminal({ env }, () => tui().renderShimmerText('Thinking', 0))).toBe('Thinking');
  });
});
