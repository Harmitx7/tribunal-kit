'use strict';

/**
 * Text measurement and layout for terminals. Widths are in terminal columns: escape
 * sequences take none, East Asian wide characters and emoji take two.
 */

const RESET = '\x1b[0m';
const ELLIPSIS = '...';

// Escape sequences by ECMA-48 form: OSC (titles, links), DCS/SOS/PM/APC strings,
// CSI (colours and cursor, `:` included), then two-character escapes.
const ANSI_SOURCE = [
  '(?:\\x1b\\]|\\x9d)[^\\x07\\x1b\\x9c]*(?:\\x07|\\x1b\\\\|\\x9c)',
  '(?:\\x1b[PX^_]|[\\x90\\x98\\x9e\\x9f])[^\\x1b\\x9c]*(?:\\x1b\\\\|\\x9c)',
  '(?:\\x1b\\[|\\x9b)[0-?]*[ -/]*[@-~]',
  '\\x1b[ -/]*[0-Z\\\\^-~]',
].join('|');
const ANSI_REGEX = new RegExp(ANSI_SOURCE, 'g');

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
const ZERO_WIDTH = /^[\p{Mn}\p{Me}\p{Cf}\p{Cc}\u1160-\u11ff\ud7b0-\ud7ff]$/u;
const EMOJI = /\p{Emoji_Presentation}|\p{Emoji}\ufe0f/u;
// Joiner, emoji style, keycap, flag letters and skin tones: these join code points into one emoji.
const EMOJI_SEQUENCE = /[\u200d\ufe0f\u20e3\u{1f1e6}-\u{1f1ff}\u{1f3fb}-\u{1f3ff}]/u;

// East Asian Wide and Fullwidth ranges. Emoji are handled by EMOJI above.
const WIDE_RANGES = [
  [0x1100, 0x115f],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0xa4cf],
  [0xa960, 0xa97f],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe6f],
  [0xff01, 0xff60],
  [0xffe0, 0xffe6],
  [0x16fe0, 0x18dff],
  [0x1b000, 0x1b2ff],
  [0x20000, 0x3fffd],
];

const toText = value => (value === null || value === undefined ? '' : String(value));

function stripAnsi(text) {
  return toText(text).replace(ANSI_REGEX, '');
}

let segmenter;

/**
 * Splits text into what a reader sees as characters. Only emoji sequences need Intl.Segmenter,
 * which takes tens of milliseconds to create. In other text a code point is enough, because
 * combining marks have no width and so stay with the letter before them.
 */
function graphemes(text) {
  if (!EMOJI_SEQUENCE.test(text)) return Array.from(text);
  if (segmenter === undefined) {
    segmenter = Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  }
  return segmenter ? Array.from(segmenter.segment(text), part => part.segment) : Array.from(text);
}

function isWide(codePoint) {
  return WIDE_RANGES.some(([first, last]) => codePoint >= first && codePoint <= last);
}

function codePointWidth(character) {
  if (isWide(character.codePointAt(0))) return 2;
  return ZERO_WIDTH.test(character) ? 0 : 1;
}

function graphemeWidth(grapheme) {
  if (PRINTABLE_ASCII.test(grapheme)) return grapheme.length;
  // Keycaps are a digit plus U+20E3; flags are pairs of regional indicators.
  if (EMOJI.test(grapheme) || grapheme.includes('\u20e3')) return 2;
  // Other scripts are measured by code point, as terminals do. How they group into
  // graphemes differs between ICU versions, so it must not affect the width.
  return Array.from(grapheme).reduce((width, character) => width + codePointWidth(character), 0);
}

/** Number of terminal columns that the text takes. */
function visibleWidth(text) {
  const clean = stripAnsi(text);
  if (PRINTABLE_ASCII.test(clean)) return clean.length;
  return graphemes(clean).reduce((width, grapheme) => width + graphemeWidth(grapheme), 0);
}

/** Splits text into escape sequences and the plain text between them. */
function tokenize(text) {
  const tokens = [];
  let last = 0;
  for (const match of text.matchAll(ANSI_REGEX)) {
    if (match.index > last) tokens.push({ text: text.slice(last, match.index), escape: false });
    tokens.push({ text: match[0], escape: true });
    last = match.index + match[0].length;
  }
  if (last < text.length) tokens.push({ text: text.slice(last), escape: false });
  return tokens;
}

/** The longest start of a plain string that fits in `max` columns. */
function takeColumns(text, max) {
  let taken = '';
  let width = 0;
  for (const grapheme of graphemes(text)) {
    const next = graphemeWidth(grapheme);
    if (width + next > max) break;
    taken += grapheme;
    width += next;
  }
  return { taken, width };
}

/**
 * Shortens text to at most `max` columns, ending it with an ellipsis. Colours are kept and
 * closed, and a character is never cut in half.
 */
function truncateText(value, max, ellipsis = ELLIPSIS) {
  const text = toText(value);
  if (max <= 0) return '';
  if (visibleWidth(text) <= max) return text;

  const ellipsisWidth = visibleWidth(ellipsis);
  if (ellipsisWidth >= max) return takeColumns(ellipsis, max).taken;

  let out = '';
  let room = max - ellipsisWidth;
  let styled = false;
  for (const token of tokenize(text)) {
    if (token.escape) {
      out += token.text;
      styled = true;
      continue;
    }
    const { taken, width } = takeColumns(token.text, room);
    out += taken;
    room -= width;
    if (taken.length < token.text.length) break;
  }
  return out + ellipsis + (styled ? RESET : '');
}

/** The longest end of a plain string that fits in `max` columns. */
function takeEnd(text, max) {
  const characters = graphemes(text);
  let first = characters.length;
  let room = max;
  while (first > 0) {
    room -= graphemeWidth(characters[first - 1]);
    if (room < 0) break;
    first--;
  }
  // A combining mark without its letter would land on what stands before it.
  while (first < characters.length && graphemeWidth(characters[first]) === 0) first++;
  return characters.slice(first).join('');
}

/** Shortens plain text at its start. For paths there is truncatePath, which knows their parts. */
function truncateStart(value, max, ellipsis = ELLIPSIS) {
  const text = stripAnsi(value);
  if (max <= 0) return '';
  if (visibleWidth(text) <= max) return text;

  const room = max - visibleWidth(ellipsis);
  if (room <= 0) return takeColumns(ellipsis, max).taken;
  return ellipsis + takeEnd(text, room);
}

/** Pads text on the right to `width` columns. Longer text is returned unchanged. */
function padText(value, width) {
  const text = toText(value);
  return text + ' '.repeat(Math.max(0, width - visibleWidth(text)));
}

/** Breaks a word that is wider than the line. Always takes at least one character. */
function splitWord(word, width) {
  if (visibleWidth(word) <= width) return word ? [word] : [];
  const parts = [];
  let part = '';
  let room = width;
  for (const grapheme of graphemes(word)) {
    const needed = graphemeWidth(grapheme);
    if (part && needed > room) {
      parts.push(part);
      part = '';
      room = width;
    }
    part += grapheme;
    room -= needed;
  }
  parts.push(part);
  return parts;
}

/**
 * Wraps plain text at spaces, to lines of at most `width` columns.
 *
 * @param {unknown} value
 * @param {number} width
 * @param {(word: string, width: number) => string[]} [split] Breaks a word
 */
function wrapText(value, width, split = splitWord) {
  const limit = Math.max(1, width);
  const lines = [];
  for (const paragraph of toText(value).split('\n')) {
    let line = '';
    for (const part of paragraph.split(' ').flatMap(word => split(word, limit))) {
      if (!line) line = part;
      else if (visibleWidth(line) + 1 + visibleWidth(part) <= limit) line += ` ${part}`;
      else {
        lines.push(line);
        line = part;
      }
    }
    lines.push(line);
  }
  return lines;
}

module.exports = {
  ANSI_REGEX,
  ELLIPSIS,
  stripAnsi,
  visibleWidth,
  takeColumns,
  takeEnd,
  truncateText,
  truncateStart,
  padText,
  splitWord,
  wrapText,
};
