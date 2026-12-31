'use strict';

/**
 * Terminal capability detection. The environment and stream are passed in, so these tests
 * do not depend on the terminal or CI system that runs them.
 */

const { detectCapabilities, colorOverride } = require('../../src/tui/capabilities');

const TTY = { isTTY: true, columns: 100 };
const PIPE = {};

const detect = (env, { stream = TTY, platform = 'linux' } = {}) =>
  detectCapabilities({ env, stream, platform });

describe('colour detection', () => {
  test.each([
    ['COLORTERM=truecolor', { TERM: 'xterm-256color', COLORTERM: 'truecolor' }, 3],
    ['COLORTERM=24bit in capitals', { COLORTERM: '24BIT' }, 3],
    ['Windows Terminal', { WT_SESSION: 'abc' }, 3],
    ['a terminal known for truecolor', { TERM: 'xterm-kitty' }, 3],
    ['256 colours without COLORTERM', { TERM: 'xterm-256color' }, 2],
    ['Apple Terminal', { TERM: 'xterm-256color', TERM_PROGRAM: 'Apple_Terminal' }, 2],
    ['basic xterm', { TERM: 'xterm' }, 1],
    ['a TTY that says nothing about itself', {}, 1],
    ['a dumb terminal', { TERM: 'dumb' }, 0],
  ])('%s', (_name, env, level) => {
    expect(detect(env).colorLevel).toBe(level);
  });

  test('the Windows console has truecolor', () => {
    expect(detect({}, { platform: 'win32' }).colorLevel).toBe(3);
  });

  test('hasColor and hasTrueColor follow the level', () => {
    expect(detect({ TERM: 'dumb' })).toMatchObject({ hasColor: false, hasTrueColor: false });
    expect(detect({ TERM: 'xterm' })).toMatchObject({ hasColor: true, hasTrueColor: false });
    expect(detect({ COLORTERM: 'truecolor' })).toMatchObject({
      hasColor: true,
      hasTrueColor: true,
    });
  });

  test('a pipe gets no colour', () => {
    expect(detect({ COLORTERM: 'truecolor' }, { stream: PIPE }).colorLevel).toBe(0);
  });

  test('CI gets no colour, also with a TTY', () => {
    expect(detect({ CI: 'true', COLORTERM: 'truecolor' }).colorLevel).toBe(0);
  });

  test('CI=false is not CI', () => {
    expect(detect({ CI: 'false', COLORTERM: 'truecolor' })).toMatchObject({
      isCI: false,
      colorLevel: 3,
    });
  });
});

describe('NO_COLOR and FORCE_COLOR', () => {
  test.each(['1', 'true', '0', 'false'])('NO_COLOR=%s turns colour off', value => {
    expect(detect({ NO_COLOR: value, COLORTERM: 'truecolor' }).colorLevel).toBe(0);
  });

  test('an empty NO_COLOR counts as not set', () => {
    expect(detect({ NO_COLOR: '', COLORTERM: 'truecolor' }).colorLevel).toBe(3);
  });

  test.each(['0', 'false', 'FALSE'])('FORCE_COLOR=%s turns colour off', value => {
    expect(detect({ FORCE_COLOR: value, COLORTERM: 'truecolor' }).colorLevel).toBe(0);
  });

  test.each([PIPE, TTY])('FORCE_COLOR=1 turns colour on, with and without a TTY', stream => {
    expect(detect({ FORCE_COLOR: '1', TERM: 'dumb' }, { stream }).colorLevel).toBe(1);
  });

  test('FORCE_COLOR=1 keeps the better colours that the terminal has', () => {
    expect(detect({ FORCE_COLOR: '1', COLORTERM: 'truecolor' }).colorLevel).toBe(3);
  });

  test.each([
    ['2', 2],
    ['3', 3],
  ])('FORCE_COLOR=%s asks for at least that level', (value, level) => {
    expect(detect({ FORCE_COLOR: value }, { stream: PIPE }).colorLevel).toBe(level);
  });

  test('FORCE_COLOR overrides CI, as docs/host_capability_matrix.md says', () => {
    expect(detect({ FORCE_COLOR: '1', CI: 'true' }).hasColor).toBe(true);
  });

  test('an empty FORCE_COLOR counts as not set', () => {
    expect(detect({ FORCE_COLOR: '' }, { stream: PIPE }).hasColor).toBe(false);
  });

  test('NO_COLOR wins over FORCE_COLOR', () => {
    expect(detect({ NO_COLOR: '1', FORCE_COLOR: '3' }).colorLevel).toBe(0);
  });

  test('colorOverride tells an explicit choice from no choice', () => {
    expect(colorOverride({})).toBeNull();
    expect(colorOverride({ NO_COLOR: '1' })).toBe(false);
    expect(colorOverride({ FORCE_COLOR: '0' })).toBe(false);
    expect(colorOverride({ FORCE_COLOR: '1' })).toBe(true);
  });
});

describe('Unicode detection', () => {
  test('NO_COLOR and FORCE_COLOR=0 are about colour, not about Unicode', () => {
    expect(detect({ NO_COLOR: '1' }).hasUnicode).toBe(true);
    expect(detect({ FORCE_COLOR: '0' }).hasUnicode).toBe(true);
  });

  test.each([
    ['CI logs', { CI: 'true' }, 'linux', false],
    ['the Linux kernel console', { TERM: 'linux' }, 'linux', false],
    ['a dumb terminal', { TERM: 'dumb' }, 'linux', false],
    ['other POSIX terminals', { TERM: 'xterm' }, 'darwin', true],
    ['the old Windows console', {}, 'win32', false],
    ['Windows Terminal', { WT_SESSION: 'abc' }, 'win32', true],
    ['an editor terminal on Windows', { TERM_PROGRAM: 'vscode' }, 'win32', true],
    ['Git Bash with a UTF-8 locale', { LANG: 'en_US.UTF-8' }, 'win32', true],
  ])('%s', (_name, env, platform, expected) => {
    expect(detect(env, { platform }).hasUnicode).toBe(expected);
  });
});

describe('a background up to the edge', () => {
  test.each([
    ['truecolor', { TERM: 'xterm-256color', COLORTERM: 'truecolor' }, true],
    ['256 colours', { TERM: 'xterm-256color' }, true],
    ['16 colours, which have no near-black', { TERM: 'xterm' }, false],
    ['NO_COLOR', { TERM: 'xterm-256color', NO_COLOR: '1' }, false],
    ['GNU screen, which erases with its own colour', { TERM: 'screen-256color' }, false],
    ['tmux, which calls itself screen', { TERM: 'screen-256color', TMUX: '/tmp/tmux' }, true],
  ])('%s', (_name, env, expected) => {
    expect(detect(env).canFillLines).toBe(expected);
  });
});

describe('interactivity and width', () => {
  test.each([
    ['a TTY', {}, TTY, true],
    ['a pipe', {}, PIPE, false],
    ['CI', { CI: '1' }, TTY, false],
    ['a dumb terminal', { TERM: 'dumb' }, TTY, false],
    ['NO_COLOR', { NO_COLOR: '1' }, TTY, true],
  ])('%s', (_name, env, stream, expected) => {
    expect(detect(env, { stream }).isInteractive).toBe(expected);
  });

  test('columns come from the stream, with 80 as the fallback', () => {
    expect(detect({}).columns).toBe(100);
    expect(detect({}, { stream: PIPE }).columns).toBe(80);
    expect(detect({}, { stream: { isTTY: true, columns: 0 } }).columns).toBe(80);
  });

  test('a missing stream is treated as a pipe', () => {
    expect(detectCapabilities({ env: {}, stream: undefined, platform: 'linux' }).isTTY).toBe(false);
  });
});

describe('animation', () => {
  const TRUECOLOR = { TERM: 'xterm-256color', COLORTERM: 'truecolor' };

  test('needs an interactive terminal with colour', () => {
    expect(detect(TRUECOLOR).canAnimate).toBe(true);
  });

  test.each([
    ['a pipe', TRUECOLOR, { stream: PIPE }],
    ['a pipe with forced colour', { ...TRUECOLOR, FORCE_COLOR: '3' }, { stream: PIPE }],
    ['CI', { ...TRUECOLOR, CI: 'true' }],
    ['CI with forced colour', { ...TRUECOLOR, CI: 'true', FORCE_COLOR: '3' }],
    ['a dumb terminal', { TERM: 'dumb' }],
    ['NO_COLOR', { ...TRUECOLOR, NO_COLOR: '1' }],
    ['FORCE_COLOR=0', { ...TRUECOLOR, FORCE_COLOR: '0' }],
    ['REDUCED_MOTION', { ...TRUECOLOR, REDUCED_MOTION: '1' }],
  ])('is off with %s', (_name, env, terminal = {}) => {
    expect(detect(env, terminal).canAnimate).toBe(false);
  });

  test('REDUCED_MOTION=0 leaves it on', () => {
    expect(detect({ ...TRUECOLOR, REDUCED_MOTION: '0' }).canAnimate).toBe(true);
  });
});

/**
 * The rules of docs/tui/TERMINAL_SUPPORT.md, written a second time, for every combination. A
 * setting that is right alone could still lose against another one.
 */
describe('what wins when several are set', () => {
  const VALUES = {
    NO_COLOR: [undefined, '', '1'],
    FORCE_COLOR: [undefined, '', '0', 'false', '1', '3'],
    REDUCED_MOTION: [undefined, '0', '1'],
    CI: [undefined, 'false', 'true'],
    TERM: [undefined, 'dumb', 'linux', 'xterm-256color'],
    COLORTERM: [undefined, 'truecolor'],
  };
  const combinations = Object.entries(VALUES).reduce(
    (all, [name, values]) => all.flatMap(env => values.map(value => ({ ...env, [name]: value }))),
    [{}],
  );
  const terminals = [TTY, PIPE].flatMap(stream =>
    ['linux', 'darwin', 'win32'].map(platform => ({ stream, platform })),
  );
  const violations = isRight =>
    combinations.flatMap(env =>
      terminals.filter(terminal => !isRight(env, terminal)).map(terminal => ({ env, terminal })),
    );
  const isOn = value => Boolean(value) && value !== '0' && value !== 'false';
  const isLive = (env, { stream }) => stream === TTY && !isOn(env.CI) && env.TERM !== 'dumb';
  const withoutColour = found =>
    JSON.stringify([found.isTTY, found.isCI, found.isInteractive, found.hasUnicode, found.columns]);

  test('colour: NO_COLOR, then FORCE_COLOR, then the terminal', () => {
    const expected = (env, terminal) => {
      if (env.NO_COLOR) return false;
      if (env.FORCE_COLOR) return isOn(env.FORCE_COLOR);
      return isLive(env, terminal);
    };
    const isRight = (env, terminal) =>
      detect(env, terminal).hasColor === expected(env, terminal) &&
      detect(env, terminal).colorLevel > 0 === expected(env, terminal);
    expect(violations(isRight)).toEqual([]);
  });

  test('animation needs a live terminal, colour and no wish for less motion', () => {
    const isRight = (env, terminal) => {
      const { canAnimate, hasColor } = detect(env, terminal);
      return canAnimate === (isLive(env, terminal) && hasColor && !isOn(env.REDUCED_MOTION));
    };
    expect(violations(isRight)).toEqual([]);
  });

  test('no colour setting changes anything but colour and animation', () => {
    const isRight = (env, terminal) =>
      withoutColour(detect(env, terminal)) ===
      withoutColour(detect({ CI: env.CI, TERM: env.TERM }, terminal));
    expect(violations(isRight)).toEqual([]);
  });

  test('REDUCED_MOTION changes nothing but the animation', () => {
    const isRight = (env, terminal) => {
      const found = detect(env, terminal);
      const still = detect({ ...env, REDUCED_MOTION: '1' }, terminal);
      return JSON.stringify({ ...found, canAnimate: false }) === JSON.stringify(still);
    };
    expect(violations(isRight)).toEqual([]);
  });
});
