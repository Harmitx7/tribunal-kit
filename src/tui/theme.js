'use strict';

/**
 * Terminal theme: what this terminal can show, and how the design tokens look in it.
 *
 * The logger loads this file, and the kit copies it with what it requires into user projects.
 * So it must stay small, have no side effects, and require its parts by literal name.
 */

const { detectCapabilities, streamColumns } = require('./capabilities');
const tokens = require('./tokens');
const {
  stripAnsi,
  visibleWidth,
  truncateText,
  truncateStart,
  padText,
  wrapText,
} = require('./text');

const { EMPHASIS, UTF8_GLYPHS, ASCII_GLYPHS } = tokens;

const {
  isTTY,
  isInteractive,
  canAnimate,
  colorLevel,
  hasColor,
  hasTrueColor,
  hasUnicode: isUtf8,
} = detectCapabilities();

const GLYPHS = isUtf8 ? UTF8_GLYPHS : ASCII_GLYPHS;

const RESET = '\x1b[0m';

function visibleLength(text) {
  return visibleWidth(text);
}

// Colours and weights that a message may use. Blinking and hidden text are not among them.
const STYLE_CODE =
  '(?:[012347]|9|2[1-479]|[349][0-7]|[34]9|10[0-7]|[34]8;5;\\d{1,3}|[34]8;2;\\d{1,3};\\d{1,3};\\d{1,3})';
const STYLE_SEQUENCE = new RegExp(`\\x1b\\[(?:${STYLE_CODE}(?:;${STYLE_CODE})*)?m`, 'g');
const CONTROL_CHARACTERS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/g;

function redactSecrets(text) {
  return text
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/g, 'Bearer [REDACTED_TOKEN]')
    .replace(/ghp_[A-Za-z0-9]{36,}/g, 'ghp_[REDACTED_GITHUB_TOKEN]')
    .replace(/sk-ant-[A-Za-z0-9\-._~]+/g, 'sk-ant-[REDACTED_API_KEY]')
    .replace(/sk-proj-[A-Za-z0-9\-._~]+/g, 'sk-proj-[REDACTED_API_KEY]')
    .replace(/eyJ[A-Za-z0-9\-_]+\.eyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+/g, '[REDACTED_JWT]')
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
      '[REDACTED_PRIVATE_KEY]',
    );
}

/** Removes every escape sequence and control character. A lone \r would overwrite its line. */
function toPlainText(text) {
  return stripAnsi(text).replace(/\r\n/g, '\n').replace(/\r/g, ' ').replace(CONTROL_CHARACTERS, '');
}

/**
 * Like toPlainText, but keeps the allowed styles. The text between them is cleaned piece by
 * piece, so what is removed cannot leave a new escape sequence behind.
 */
function toStyledText(text) {
  let out = '';
  let last = 0;
  let isOpen = false;
  for (const match of text.matchAll(STYLE_SEQUENCE)) {
    out += toPlainText(text.slice(last, match.index)) + match[0];
    isOpen = match[0] !== RESET && match[0] !== '\x1b[m';
    last = match.index + match[0].length;
  }
  out += toPlainText(text.slice(last));
  return isOpen ? out + RESET : out;
}

/**
 * Makes text safe to print: removes escape sequences and control characters, redacts secrets
 * and limits the length.
 *
 * @param {unknown} input
 * @param {object} [options]
 * @param {boolean} [options.keepStyle] Keep colours and weights, for text that the kit coloured
 * @param {boolean} [options.redactSecrets] Defaults to true
 * @param {number} [options.maxLength] Defaults to 4096 characters
 * @param {boolean} [options.stripAnsi] No longer needed: escape sequences are always removed
 */
function sanitizeTerminal(input, options = {}) {
  if (input === null || input === undefined) return '';
  const raw = typeof input === 'string' ? input : String(JSON.stringify(input));

  const plain = toPlainText(raw);
  const safe = options.redactSecrets === false ? plain : redactSecrets(plain);
  // A style in the middle of a secret would hide it from the patterns above, so text with a
  // secret loses its styles.
  const isStyled = Boolean(options.keepStyle) && safe === plain && raw.includes('\x1b');
  const text = isStyled ? toStyledText(raw) : safe;

  const maxLength = options.maxLength || 4096;
  if (text.length <= maxLength) return text;
  if (!isStyled) return text.slice(0, Math.max(0, maxLength - 3)) + '...';
  const kept = text.slice(0, Math.max(0, maxLength - 3 - RESET.length));
  return kept.replace(/\x1b[^m]*$/, '') + '...' + RESET;
}

const CUBE_STEPS = [0, 95, 135, 175, 215, 255];

function nearest(values, target) {
  return values.reduce(
    (best, value, index) =>
      Math.abs(value - target) < Math.abs(values[best] - target) ? index : best,
    0,
  );
}

/** Closest entry of the 256-colour table: its 6x6x6 cube, or its grey ramp. */
function toAnsi256(rgb) {
  const cube = rgb.map(channel => nearest(CUBE_STEPS, channel));
  const average = (rgb[0] + rgb[1] + rgb[2]) / 3;
  const step = Math.max(0, Math.min(23, Math.round((average - 8) / 10)));
  const distance = shown => Math.hypot(...rgb.map((channel, i) => channel - shown[i]));
  const grey = 8 + step * 10;
  return distance([grey, grey, grey]) < distance(cube.map(index => CUBE_STEPS[index]))
    ? 232 + step
    : 16 + cube[0] * 36 + cube[1] * 6 + cube[2];
}

/** Entry of the 16-colour table with the same hue. The nearest one is often a grey. */
function toAnsi16(rgb) {
  const strongest = Math.max(...rgb);
  const hue = rgb.reduce((bits, value, i) => bits | (value >= strongest * 0.6 ? 1 << i : 0), 0);
  if (hue !== 7) return hue + (strongest >= 128 ? 8 : 0);
  if (strongest >= 200) return 15;
  if (strongest >= 128) return 7;
  return strongest >= 64 ? 8 : 0;
}

function colorCode(rgb, isBackground) {
  const target = isBackground ? 48 : 38;
  if (colorLevel === 3) return `${target};2;${rgb.join(';')}`;
  if (colorLevel === 2) return `${target};5;${toAnsi256(rgb)}`;
  // Black text would not be visible on a dark terminal, so it becomes dark grey.
  const index = toAnsi16(rgb) || (isBackground ? 0 : 8);
  const base = isBackground ? 40 : 30;
  return String(index < 8 ? base + index : base + 60 + index - 8);
}

/**
 * Colours text with any mix of a text colour, a background and bold.
 * @param {{ color?: number[], background?: number[], bold?: boolean }} style
 */
function paint(style, text) {
  if (!hasColor) return String(text);
  const codes = [];
  if (Array.isArray(style.color)) codes.push(colorCode(style.color, false));
  if (Array.isArray(style.background)) codes.push(colorCode(style.background, true));
  if (style.bold) codes.push('1');
  return codes.length ? `\x1b[${codes.join(';')}m${text}${RESET}` : String(text);
}

/** Styles text by its role, see EMPHASIS in tokens.js. */
function emphasize(role, text) {
  return paint(EMPHASIS[role], text);
}

function color(rgb, text) {
  return paint({ color: rgb }, text);
}

function bg(rgb, text) {
  return paint({ background: rgb }, text);
}

/**
 * Fills a line up to the edge of the terminal. Every reset in it would end the colour, so the
 * colour starts again after each.
 */
function fillLine(rgb, line) {
  const code = `\x1b[${colorCode(rgb, true)}m`;
  return `${code}${line.split(RESET).join(RESET + code)}\x1b[K${RESET}`;
}

function bold(text) {
  if (!hasColor) return String(text);
  return `\x1b[1m${text}\x1b[0m`;
}

function dim(text) {
  if (!hasColor) return String(text);
  return `\x1b[90m${text}\x1b[0m`;
}

function inverse(text) {
  if (!hasColor) return String(text);
  return `\x1b[7m${text}\x1b[0m`;
}

function italic(text) {
  if (!hasColor) return String(text);
  return `\x1b[3m${text}\x1b[0m`;
}

function underline(text) {
  if (!hasColor) return String(text);
  return `\x1b[4m${text}\x1b[0m`;
}

/** Current width. Read on every call, because the window can be resized. */
function getColumns() {
  return streamColumns(process.stdout);
}

const cursor = {
  up: (n = 1) => (isTTY ? `\x1b[${n}A` : ''),
  down: (n = 1) => (isTTY ? `\x1b[${n}B` : ''),
  right: (n = 1) => (isTTY ? `\x1b[${n}C` : ''),
  left: (n = 1) => (isTTY ? `\x1b[${n}D` : ''),
  clearLine: () => (isTTY ? '\x1b[2K' : ''),
  hide: () => (isTTY ? '\x1b[?25l' : ''),
  show: () => (isTTY ? '\x1b[?25h' : ''),
};

module.exports = {
  ...tokens,
  isTTY,
  isInteractive,
  canAnimate,
  colorLevel,
  hasColor,
  hasTrueColor,
  isUtf8,
  GLYPHS,
  color,
  bg,
  paint,
  fillLine,
  emphasize,
  bold,
  dim,
  inverse,
  italic,
  underline,
  stripAnsi,
  visibleWidth,
  visibleLength,
  truncateText,
  truncateStart,
  padText,
  wrapText,
  sanitizeTerminal,
  getColumns,
  cursor,
};
