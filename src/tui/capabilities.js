'use strict';

/**
 * Terminal capability detection.
 *
 * Everything is derived from the arguments, so requiring this file has no side effects and
 * tests can describe any terminal. Colour and Unicode are separate questions: NO_COLOR asks
 * for no colour, it does not say that the terminal cannot draw a box.
 */

const DEFAULT_COLUMNS = 80;

const TRUECOLOR_TERM = /kitty|alacritty|ghostty|wezterm|-direct/;
const TRUECOLOR_PROGRAMS = new Set(['iterm.app', 'vscode', 'wezterm', 'ghostty']);

const lower = value => String(value || '').toLowerCase();
const isOff = value => value === '0' || value === 'false';

/**
 * The user's explicit choice about colour: true, false, or null when they made none.
 * NO_COLOR (any non-empty value, see no-color.org) wins over FORCE_COLOR.
 */
function colorOverride(env = process.env) {
  if (env.NO_COLOR) return false;
  if (env.FORCE_COLOR) return !isOff(lower(env.FORCE_COLOR));
  return null;
}

/** Best colour level that the terminal announces: 0 none, 1 = 16, 2 = 256, 3 = truecolor. */
function terminalColorLevel(env, platform) {
  const term = lower(env.TERM);
  const colorTerm = lower(env.COLORTERM);
  if (term === 'dumb') return 0;
  if (colorTerm === 'truecolor' || colorTerm === '24bit') return 3;
  if (env.WT_SESSION || platform === 'win32') return 3;
  if (TRUECOLOR_PROGRAMS.has(lower(env.TERM_PROGRAM)) || TRUECOLOR_TERM.test(term)) return 3;
  if (term.includes('256color')) return 2;
  return 1;
}

function detectColorLevel(env, platform, automatic) {
  const override = colorOverride(env);
  if (override === false) return 0;
  const level = terminalColorLevel(env, platform);
  if (override === true) {
    const requested = Number(env.FORCE_COLOR);
    return Math.max(level, requested === 2 || requested === 3 ? requested : 1);
  }
  return automatic ? level : 0;
}

function detectUnicode(env, platform, isCI) {
  const term = lower(env.TERM);
  if (isCI || term === 'dumb' || term === 'linux') return false;
  if (platform !== 'win32') return true;
  return Boolean(env.WT_SESSION || env.TERM_PROGRAM || lower(env.LANG).includes('utf'));
}

/** Current width of a stream, or 80 when it has none. */
function streamColumns(stream) {
  return (stream && stream.columns) || DEFAULT_COLUMNS;
}

/**
 * Whether erasing the rest of a line fills it with the background colour. With 16 colours there
 * is no near-black, and GNU screen erases with the colour of the terminal.
 */
function canFillLines(env, colorLevel) {
  return colorLevel >= 2 && !(lower(env.TERM).startsWith('screen') && !env.TMUX);
}

/**
 * @param {object} [options]
 * @param {Record<string, string | undefined>} [options.env]
 * @param {{ isTTY?: boolean, columns?: number }} [options.stream]
 * @param {string} [options.platform]
 */
function detectCapabilities(options = {}) {
  const { env = process.env, platform = process.platform } = options;
  const stream = 'stream' in options ? options.stream : process.stdout;

  const isTTY = Boolean(stream && stream.isTTY);
  const isCI = Boolean(env.CI) && !isOff(lower(env.CI));
  const colorLevel = detectColorLevel(env, platform, isTTY && !isCI);
  const isInteractive = isTTY && !isCI && lower(env.TERM) !== 'dumb';
  const isMotionReduced = Boolean(env.REDUCED_MOTION) && !isOff(lower(env.REDUCED_MOTION));

  return Object.freeze({
    isTTY,
    isCI,
    isInteractive,
    // Animation redraws with escape codes, so without colour there is none either.
    canAnimate: isInteractive && colorLevel > 0 && !isMotionReduced,
    colorLevel,
    hasColor: colorLevel > 0,
    hasTrueColor: colorLevel === 3,
    canFillLines: canFillLines(env, colorLevel),
    hasUnicode: detectUnicode(env, platform, isCI),
    columns: streamColumns(stream),
  });
}

module.exports = { detectCapabilities, colorOverride, streamColumns };
