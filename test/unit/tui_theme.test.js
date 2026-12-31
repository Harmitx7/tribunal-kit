'use strict';

/** Design tokens, colour output per terminal, and sanitizing of terminal text. */

const { inTerminal, TRUECOLOR } = require('../helpers/terminal');

const themeIn = terminal => inTerminal(terminal, () => require('../../src/tui/theme'));

const CRIMSON = [237, 37, 78]; // #ED254E

describe('design tokens', () => {
  const theme = themeIn({});

  test('the accent is Tribunal Crimson', () => {
    expect(theme.COLORS.accent).toEqual(CRIMSON);
    expect(theme.RGB.CRIMSON).toEqual(CRIMSON);
  });

  test('every semantic colour is an RGB value', () => {
    for (const rgb of Object.values(theme.COLORS)) {
      expect(rgb).toHaveLength(3);
      expect(rgb.every(channel => Number.isInteger(channel) && channel >= 0 && channel < 256)).toBe(
        true,
      );
    }
  });

  test('an error does not look like the accent or a warning', () => {
    const { accent, error, warning } = theme.COLORS;
    const distance = (a, b) => Math.hypot(...a.map((channel, i) => channel - b[i]));
    expect(distance(error, accent)).toBeGreaterThan(70);
    expect(distance(error, warning)).toBeGreaterThan(70);
  });

  test('both glyph sets have the same names, and the fallback is ASCII', () => {
    expect(Object.keys(theme.ASCII_GLYPHS)).toEqual(Object.keys(theme.UTF8_GLYPHS));
    expect(Object.values(theme.ASCII_GLYPHS).join('')).toMatch(/^[\x20-\x7e]+$/);
  });

  test('tokens cannot be changed by accident', () => {
    expect(Object.isFrozen(theme.COLORS)).toBe(true);
    expect(Object.isFrozen(theme.EMPHASIS)).toBe(true);
  });
});

describe('colour output', () => {
  test.each([
    ['truecolor', TRUECOLOR, '\x1b[38;2;237;37;78mx\x1b[0m'],
    ['256 colours', { TERM: 'xterm-256color' }, '\x1b[38;5;197mx\x1b[0m'],
    ['16 colours', { TERM: 'xterm' }, '\x1b[91mx\x1b[0m'],
    ['NO_COLOR', { ...TRUECOLOR, NO_COLOR: '1' }, 'x'],
    ['FORCE_COLOR=0', { ...TRUECOLOR, FORCE_COLOR: '0' }, 'x'],
  ])('crimson with %s', (_name, env, expected) => {
    expect(themeIn({ env }).color(CRIMSON, 'x')).toBe(expected);
  });

  test.each([
    ['EMERALD', 92],
    ['AMBER', 93],
    ['CYAN', 96],
    ['PURPLE', 95],
    ['WHITE', 97],
    ['ZINC_400', 37],
    ['ZINC_600', 90],
    ['SLATE_950', 90],
  ])('%s keeps its hue with 16 colours', (name, code) => {
    const theme = themeIn({ env: { TERM: 'xterm' } });
    expect(theme.color(theme.RGB[name], 'x')).toBe(`\x1b[${code}mx\x1b[0m`);
  });

  test('backgrounds follow the colour level too', () => {
    expect(themeIn({}).bg(CRIMSON, 'x')).toBe('\x1b[48;2;237;37;78mx\x1b[0m');
    expect(themeIn({ env: { TERM: 'xterm-256color' } }).bg(CRIMSON, 'x')).toBe(
      '\x1b[48;5;197mx\x1b[0m',
    );
    expect(themeIn({ env: { TERM: 'xterm' } }).bg(CRIMSON, 'x')).toBe('\x1b[101mx\x1b[0m');
  });

  test('emphasis roles combine colour and weight, and are plain text without colour', () => {
    expect(themeIn({}).emphasize('brand', ' KIT ')).toBe(
      '\x1b[38;2;255;255;255;48;2;237;37;78;1m KIT \x1b[0m',
    );
    expect(themeIn({ env: { NO_COLOR: '1' } }).emphasize('brand', ' KIT ')).toBe(' KIT ');
  });

  test('a pipe gets plain text', () => {
    const theme = themeIn({ isTTY: false });
    expect(theme.color(CRIMSON, 'x') + theme.bold('y') + theme.dim('z')).toBe('xyz');
  });

  test('NO_COLOR keeps Unicode glyphs', () => {
    const theme = themeIn({ env: { NO_COLOR: '1' } });
    expect(theme.GLYPHS).toEqual(theme.UTF8_GLYPHS);
  });
});

describe('sanitizeTerminal', () => {
  const { sanitizeTerminal } = themeIn({});
  const styled = text => sanitizeTerminal(text, { keepStyle: true });

  test('removes whole colour codes, not only the escape character', () => {
    expect(sanitizeTerminal('\x1b[38;2;1;2;3mred\x1b[0m')).toBe('red');
  });

  test('keepStyle keeps colour and weight', () => {
    const text = '\x1b[1m\x1b[38;2;1;2;3mred\x1b[0m \x1b[91;4mline\x1b[0m';
    expect(styled(text)).toBe(text);
  });

  test.each([
    ['clearing the screen', 'a\x1b[2Jb'],
    ['cursor movement', 'a\x1b[5Ab'],
    ['the alternate screen', 'a\x1b[?1049hb'],
    ['window titles', 'a\x1b]0;title\x07b'],
    ['links', 'a\x1b]8;;https://example.com\x07b\x1b]8;;\x07'],
    ['hidden text', 'a\x1b[8mb'],
    ['blinking text', 'a\x1b[1;5mb'],
    ['single-byte escapes', 'a\x9b2Jb'],
    ['control characters', 'a\x07\x08b'],
  ])('keepStyle still removes %s', (_name, text) => {
    expect(styled(text)).toBe('ab');
  });

  test('removing one sequence cannot build another', () => {
    for (const text of ['\x1b\x1b[0m[2J', '\x1b\x07[2J', '\x1b[\x1b[31m2J', '\x1b[2\x00J']) {
      // Only the allowed colour codes may still have an escape character.
      expect(styled(text).replace(/\x1b\[(?:0|31)m/g, '')).not.toMatch(/[\x1b\x9b]/);
      expect(sanitizeTerminal(text)).not.toMatch(/[\x1b\x9b]/);
    }
  });

  test('keepStyle closes a style that was left open', () => {
    expect(styled('\x1b[91mred')).toBe('\x1b[91mred\x1b[0m');
  });

  test('keepStyle never leaves half an escape code when it shortens text', () => {
    const text = '\x1b[38;2;10;20;30mabc\x1b[0m'.repeat(20);
    for (let maxLength = 20; maxLength < 60; maxLength++) {
      const short = sanitizeTerminal(text, { keepStyle: true, maxLength });
      expect(short.length).toBeLessThanOrEqual(maxLength);
      expect(short.endsWith('...\x1b[0m')).toBe(true);
      expect(short.replace(/\x1b\[[\d;]*m/g, '')).not.toContain('\x1b');
    }
  });

  test.each([{}, { keepStyle: true }])('colour codes cannot hide a secret (%j)', options => {
    const result = sanitizeTerminal('Bea\x1b[1mrer abc\x1b[0mdef123', options);
    expect(result).toBe('Bearer [REDACTED_TOKEN]');
  });
});
