'use strict';

/** Long paths: what is left of them inside panels, and where they break in other places. */

const { breakPath, isPath, truncatePath } = require('../../src/tui/paths');
const { visibleWidth } = require('../../src/tui/text');
const ui = require('../../src/tui/components');

const WINDOWS = 'C:\\Users\\someone\\projects\\shop\\src\\components\\Checkout.test.tsx';
const POSIX = '/home/someone/projects/shop/src/components/Checkout.test.tsx';
const SPACES = 'C:\\Users\\some one\\My Projects\\shop\\src\\components\\Checkout form.tsx';
const at = (width, options) => ui.createLayout({ width, unicode: true, ...options });
const text = lines => lines.join('\n');

describe('truncatePath', () => {
  test.each([
    [WINDOWS, 100, WINDOWS],
    [WINDOWS, 45, '...\\shop\\src\\components\\Checkout.test.tsx'],
    [WINDOWS, 32, '...\\components\\Checkout.test.tsx'],
    [WINDOWS, 31, '...\\Checkout.test.tsx'],
    [WINDOWS, 17, 'Checkout.test.tsx'],
    [POSIX, 32, '.../components/Checkout.test.tsx'],
    [SPACES, 34, '...\\components\\Checkout form.tsx'],
    ['\\\\server\\share\\reports\\2026\\summary.pdf', 24, '...\\2026\\summary.pdf'],
    ['~/projects/shop/.env', 14, '.../shop/.env'],
    ['src/tui/components/', 18, '.../components/'],
    ['C:\\projects/mixed\\separators/file.js', 25, '...\\separators/file.js'],
  ])('%s in %i columns', (path, width, shown) => {
    expect(truncatePath(path, width)).toBe(shown);
  });

  test('a name that is too long keeps its start, its end and its extension', () => {
    const name = 'a-component-with-a-very-long-descriptive-name.test.tsx';
    const shown = truncatePath(`src/${name}`, 30);
    expect(shown).toMatch(/^a-comp.*\.\.\..*tive-name\.test\.tsx$/);
    expect(visibleWidth(shown)).toBe(30);
    expect(truncatePath(`src/${name}`, 12)).toMatch(/^a.*\.\.\..*\.tsx$/);
    expect(truncatePath(`src/${'x'.repeat(60)}`, 20)).toMatch(/^x+\.\.\.x+$/);
  });

  test('the place in a file belongs to its name', () => {
    expect(truncatePath('/home/someone/shop/src/index.js:120:14', 24)).toBe(
      '.../src/index.js:120:14',
    );
    expect(truncatePath(`src/${'x'.repeat(60)}.js:120:14`, 24)).toMatch(/\.js:120:14$/);
  });

  test('wide characters are never cut, and never make it too wide', () => {
    const path =
      'C:\\ユーザー\\プロジェクト\\👨‍👩‍👧\\e\u0301tude\\とても長いファイル名のテスト.test.js';
    for (let width = 0; width <= visibleWidth(path); width++) {
      const shown = truncatePath(path, width);
      expect(visibleWidth(shown)).toBeLessThanOrEqual(width);
      expect(shown).not.toMatch(/\.\.\.[\u0301\u200d]/);
    }
    expect(truncatePath(path, 40)).toBe('...\\とても長いファイル名のテスト.test.js');
    expect(truncatePath(path, 24)).toMatch(/^と.*\.\.\..*\.test\.js$/);
  });

  test('a path with very many folders does not take quadratic time', () => {
    const start = process.hrtime.bigint();
    expect(truncatePath(`${'folder/'.repeat(100000)}file.js`, 30)).toBe(
      '.../folder/folder/file.js',
    );
    expect(Number(process.hrtime.bigint() - start) / 1e6).toBeLessThan(1000);
  });
});

describe('isPath', () => {
  test.each([
    WINDOWS,
    POSIX,
    SPACES,
    './a/b',
    '../a b/c.js',
    '~/notes',
    'src/index.js',
    '\\\\s\\d',
  ])('%s is one', path => expect(isPath(path)).toBe(true));
  test.each([
    'index.js',
    'https://example.com/a/very/long/link.html',
    'C:\\a.js could not be copied to D:\\b.js',
    '/a/b.js could not be copied to /c/d.js',
    'Copy a/b.js to c/d.js',
    '',
  ])('%s is none', value => expect(isPath(value)).toBe(false));
});

test('breakPath keeps everything, and breaks after a folder', () => {
  const lines = breakPath(WINDOWS, 24);
  expect(lines).toEqual([
    'C:\\Users\\someone\\',
    'projects\\shop\\src\\',
    'components\\',
    'Checkout.test.tsx',
  ]);
  expect(breakPath(POSIX, 200)).toEqual([POSIX]);
  const narrow = breakPath(SPACES, 9);
  expect(narrow.join('')).toBe(SPACES);
  narrow.forEach(line => expect(visibleWidth(line)).toBeLessThanOrEqual(9));
});

describe('inside a panel', () => {
  const MODES = [
    [70, 'standard'],
    [50, 'compact'],
  ];
  const NAME = 'Checkout.test.tsx';
  const long = root => `${root}${'a-long-folder-name/'.repeat(5)}shop/src/components/${NAME}`;
  const PATHS = [
    ['Windows', long('C:/Users/someone/').replace(/\//g, '\\')],
    ['POSIX', long('/home/someone/')],
    ['Windows with spaces', long('C:/Users/some one/My Projects/').replace(/\//g, '\\')],
  ];

  describe.each(PATHS)('a %s path', (_name, path) => {
    test.each(MODES)('at %i columns (%s)', (width, mode) => {
      const layout = at(width, { mode });
      const panels = {
        title: ui.panel({ title: path }, layout),
        content: ui.panel({ title: 'Files', content: path }, layout),
        message: ui.errorPanel({ title: 'Build', message: path }, layout),
        facts: ui.completionPanel({ title: 'Build', facts: [['Target', path]] }, layout),
        next: ui.warningPanel({ title: 'Build', next: path }, layout),
        steps: ui.panel(
          {
            title: 'Steps',
            content: room => ui.currentOperation({ title: 'Copy', detail: path }, room),
          },
          layout,
        ),
      };
      for (const [place, lines] of Object.entries(panels)) {
        const shown = text(lines);
        expect([place, shown]).toEqual([place, expect.stringContaining(NAME)]);
        expect([place, shown]).toEqual([place, expect.stringMatching(/\.\.\.[\\/]\S*Checkout/)]);
        lines.forEach(line => expect(visibleWidth(line)).toBeLessThanOrEqual(width));
      }
      // A folder is there as well, wherever a line belongs to the path alone.
      expect(text(panels.content)).toMatch(/components[\\/]Checkout\.test\.tsx/);
    });
  });

  test('a path in a sentence is shortened, and the sentence stays', () => {
    const lines = ui.errorPanel(
      { title: 'Build', message: `Cannot read "${PATHS[1][1]}", because it is locked.` },
      at(62),
    );
    const shown = text(lines).replace(/[│\s]+/g, ' ');
    expect(shown).toMatch(/Cannot read "\.\.\.\/[^ ]*Checkout\.test\.tsx", because it is locked\./);
  });

  test('a link is not a path: nothing of it gets lost', () => {
    const link = `https://example.com/${'documentation/'.repeat(6)}index.html`;
    const lines = ui.panel({ title: 'Help', content: `See ${link}` }, at(62));
    expect(text(lines).replace(/[│\s]/g, '')).toContain(link);
  });

  test('a path that fits is not touched', () => {
    const lines = ui.panel({ title: 'Files', content: `  ${WINDOWS}  (new)` }, at(90));
    expect(lines[3]).toContain(`  ${WINDOWS}  (new)`);
  });
});

describe('where nothing may get lost', () => {
  const path = WINDOWS;
  test.each([
    ['a text', layout => ui.textBlock({ text: path }, layout)],
    ['a log', layout => ui.logOutput({ entries: [{ level: 'info', message: path }] }, layout)],
    [
      'a table that became records',
      layout => ui.table({ columns: [{ key: 'a' }, { key: 'b' }], rows: [[path, path]] }, layout),
    ],
  ])('%s breaks between folders', (_name, draw) => {
    const lines = draw(at(40));
    expect(text(lines)).toContain('Checkout.test.tsx');
    expect(text(lines).replace(/\s/g, '')).toContain(path);
    lines.forEach(line => expect(visibleWidth(line)).toBeLessThanOrEqual(40));
  });
});
