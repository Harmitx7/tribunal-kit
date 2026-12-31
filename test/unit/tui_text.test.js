'use strict';

/** ANSI stripping, display width, truncation, padding and wrapping. */

const {
  stripAnsi,
  visibleWidth,
  truncateText,
  truncateStart,
  padText,
  wrapText,
} = require('../../src/tui/text');

const RED = '\x1b[31m';
const RESET = '\x1b[0m';

describe('stripAnsi', () => {
  test.each([
    ['truecolor', '\x1b[38;2;1;2;3mhi\x1b[0m'],
    ['colon-separated colour', '\x1b[38:2::1:2:3mhi\x1b[0m'],
    ['cursor movement and line clearing', '\x1b[2K\x1b[3Ahi\x1b[?25l'],
    ['a link', '\x1b]8;;https://example.com\x07hi\x1b]8;;\x1b\\'],
    ['a window title', '\x1b]0;title\x07hi'],
    ['a device control string', '\x1bPsecret\x1b\\hi'],
    ['single-byte CSI', '\x9b31mhi\x9b0m'],
    ['cursor save and restore', '\x1b7hi\x1b8'],
  ])('removes %s', (_name, text) => {
    expect(stripAnsi(text)).toBe('hi');
  });

  test('keeps brackets that are not escape codes', () => {
    expect(stripAnsi('[31m] array[0]')).toBe('[31m] array[0]');
  });

  test.each([
    [null, ''],
    [undefined, ''],
    [0, '0'],
  ])('accepts %s', (value, expected) => {
    expect(stripAnsi(value)).toBe(expected);
  });
});

describe('visibleWidth', () => {
  test.each([
    ['ASCII', 'abc', 3],
    ['CJK', '日本', 4],
    ['CJK outside the basic plane', '𠮷', 2],
    ['Hangul', '한국', 4],
    ['Hangul from separate letters', '\u1112\u1161\u11ab', 2],
    ['fullwidth letters', 'ＡＢ', 4],
    ['a combining accent', 'e\u0301', 1],
    ['Devanagari with vowel signs', 'नमस्ते', 4],
    ['an emoji', '🚀', 2],
    ['an emoji in the basic plane', '✅', 2],
    ['a text symbol', '✔', 1],
    ['a symbol shown as emoji', '⚠️', 2],
    ['a keycap', '1️⃣', 2],
    ['a joined family', '👨‍👩‍👧', 2],
    ['a flag', '🇮🇳', 2],
    ['a skin tone', '👍🏽', 2],
    ['mathematical letters', '𝒜𝒷', 2],
    ['box drawing', '╭─╮', 3],
    ['colour codes', `${RED}hi${RESET}`, 2],
    ['control characters', 'a\x07b', 2],
    ['nothing', '', 0],
  ])('%s', (_name, text, width) => {
    expect(visibleWidth(text)).toBe(width);
  });

  test('works without Intl.Segmenter', () => {
    const original = Intl.Segmenter;
    let isolated;
    try {
      Object.defineProperty(Intl, 'Segmenter', { value: undefined, configurable: true });
      jest.isolateModules(() => {
        isolated = require('../../src/tui/text');
      });
      expect(isolated.visibleWidth('日本 e\u0301 🚀')).toBe(9);
      expect(isolated.truncateText('日本語テキスト', 7)).toBe('日本...');
    } finally {
      Object.defineProperty(Intl, 'Segmenter', {
        value: original,
        configurable: true,
        writable: true,
      });
    }
  });
});

test('ordinary text does not start the slow Intl.Segmenter', () => {
  // Creating one takes tens of milliseconds, and every command loads this module.
  const { Segmenter } = Intl;
  const create = jest
    .spyOn(Intl, 'Segmenter')
    .mockImplementation((...options) => new Segmenter(...options));
  try {
    jest.isolateModules(() => {
      const text = require('../../src/tui/text');
      expect(text.visibleWidth('╭─ 日本語 ✔ e\u0301 🚀 ─╮')).toBe(19);
      expect(text.truncateText('日本語テキスト ✅', 9)).toBe('日本語...');
      expect(create).not.toHaveBeenCalled();
      expect(text.visibleWidth('👨‍👩‍👧')).toBe(2);
      expect(create).toHaveBeenCalledTimes(1);
    });
  } finally {
    create.mockRestore();
  }
});

describe('truncateStart', () => {
  test('keeps the end, such as the name of a file', () => {
    expect(truncateStart('src/tui/wizard.js', 12)).toBe('...wizard.js');
    expect(truncateStart('src/a.js', 8)).toBe('src/a.js');
  });

  test('never cuts a character in half, or gets wider than asked', () => {
    expect(truncateStart('日本語テキスト', 8)).toBe('...スト');
    expect(truncateStart('a👨‍👩‍👧👨‍👩‍👧', 5)).toBe('a👨‍👩‍👧👨‍👩‍👧');
    expect(truncateStart('ab👨‍👩‍👧👨‍👩‍👧', 5)).toBe('...👨‍👩‍👧');
    expect(truncateStart('abcde\u0301fgh', 6)).toBe('...fgh');
    for (let width = 0; width < 12; width++) {
      expect(visibleWidth(truncateStart('日本語 text 🚀 more', width))).toBeLessThanOrEqual(width);
    }
  });
});

describe('truncateText', () => {
  test('returns text that fits unchanged', () => {
    expect(truncateText('hello', 5)).toBe('hello');
    expect(truncateText(`${RED}hello${RESET}`, 5)).toBe(`${RED}hello${RESET}`);
  });

  test('ends shortened text with an ellipsis', () => {
    expect(truncateText('hello world', 8)).toBe('hello...');
  });

  test('keeps the colour of what remains and closes it', () => {
    expect(truncateText(`${RED}hello world${RESET}`, 8)).toBe(`${RED}hello...${RESET}`);
  });

  test('does not add a reset to text without colour', () => {
    expect(truncateText('hello world', 8)).not.toContain('\x1b');
  });

  test.each([
    ['wide characters', '日本語テキスト'],
    ['joined emoji', '👨‍👩‍👧👨‍👩‍👧👨‍👩‍👧👨‍👩‍👧👨‍👩‍👧'],
    ['mixed text', 'path/日本/🚀/e\u0301/file.js'],
  ])('never exceeds the width with %s', (_name, text) => {
    for (let width = 0; width <= 12; width++) {
      expect(visibleWidth(truncateText(text, width))).toBeLessThanOrEqual(width);
    }
  });

  test('does not split a joined emoji', () => {
    expect(truncateText('👨‍👩‍👧 family album', 6)).toBe('👨‍👩‍👧 ...');
  });

  test('widths smaller than the ellipsis cut the ellipsis', () => {
    expect(truncateText('hello', 2)).toBe('..');
    expect(truncateText('hello', 0)).toBe('');
    expect(truncateText('hello', -3)).toBe('');
  });
});

describe('padText', () => {
  test('pads by columns, not by string length', () => {
    expect(padText('日本', 6)).toBe('日本  ');
    expect(padText(`${RED}hi${RESET}`, 4)).toBe(`${RED}hi${RESET}  `);
  });

  test('leaves longer text alone', () => {
    expect(padText('hello', 3)).toBe('hello');
  });
});

describe('wrapText', () => {
  test('a character that is wider than the line stands alone', () => {
    expect(wrapText('日本', 1)).toEqual(['日', '本']);
  });

  test('a very long word does not take quadratic time', () => {
    const word = '0123456789'.repeat(30000);
    const start = process.hrtime.bigint();
    const lines = wrapText(word, 80);
    expect(Number(process.hrtime.bigint() - start) / 1e6).toBeLessThan(2000);
    expect(lines.length).toBe(3750);
    expect(lines.join('')).toBe(word);
  });

  test('breaks between words', () => {
    expect(wrapText('one two three', 8)).toEqual(['one two', 'three']);
  });

  test('keeps existing line breaks', () => {
    expect(wrapText('one\n\ntwo', 10)).toEqual(['one', '', 'two']);
  });

  test('breaks a word that is longer than the line', () => {
    expect(wrapText('abcdefgh', 3)).toEqual(['abc', 'def', 'gh']);
  });

  test('counts wide characters as two columns', () => {
    expect(wrapText('日本 語', 4)).toEqual(['日本', '語']);
  });

  test('always makes progress, also when a character is wider than the line', () => {
    expect(wrapText('日本', 1)).toEqual(['日', '本']);
  });
});
