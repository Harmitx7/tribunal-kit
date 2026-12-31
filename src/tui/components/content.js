'use strict';

/**
 * Turns what a caller passes into lines that are safe to print and fit the layout.
 *
 * - A string is plain text. It is wrapped, and any colour in it is removed.
 * - An array holds finished lines. They keep their colour, and are shortened instead.
 * - A function gets the layout of the room that is left, and returns finished lines.
 */

const {
  COLORS,
  SPACING,
  color,
  hasColor,
  sanitizeTerminal,
  truncateText,
  visibleWidth,
  wrapText,
} = require('../theme');
const { isPath, truncatePath, breakPath, shortenPathInText, breakPathInText } = require('../paths');

/** @typedef {import('./layout').Layout} Layout */
/** @typedef {string | readonly string[] | ((layout: Layout) => readonly string[])} Content */

const TAB = ' '.repeat(SPACING.tab);
const NO_VALUE = '-';

function clean(value, keepStyle) {
  if (value === null || value === undefined) return '';
  // An Error has nothing that JSON shows, so it would become {}.
  const isData = typeof value === 'object' && !(value instanceof Error);
  const text = isData ? value : String(value);
  return sanitizeTerminal(text, { keepStyle, maxLength: Infinity }).replace(/\t/g, TAB);
}

/** Plain text that may have several lines. */
const cleanText = value => clean(value, false);

/** Plain text on one line. */
const cleanLine = value => cleanText(value).replace(/\s+/g, ' ').trim();

/** Plain text on one line, or a dash: an empty place could be a mistake. */
const cleanValue = value => cleanLine(value) || NO_VALUE;

/** Shortens clean text on one line. A path keeps its end, where the name is. */
const shorten = (text, max) => (isPath(text) ? truncatePath : truncateText)(text, max);

/**
 * Wraps clean text. A line that fits keeps its spaces, and others keep their indentation.
 *
 * A path that is longer than a line loses folders from its start, or with `isLossless` goes on
 * in the next line after a folder.
 *
 * @param {string} text
 * @param {number} width
 * @param {{ isLossless?: boolean }} [options]
 */
function wrapBlock(text, width, { isLossless = false } = {}) {
  const wrapPath = isLossless ? breakPath : (path, max) => [truncatePath(path, max)];
  const splitWord = isLossless ? breakPathInText : shortenPathInText;
  const lines = [];
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    if (visibleWidth(line) <= width) {
      lines.push(line);
      continue;
    }
    const start = Math.min(line.length - line.trimStart().length, Math.floor(width / 2));
    const space = ' '.repeat(start);
    const words = line.trimStart();
    const room = Math.max(1, width - start);
    // Only here a path can have spaces. Beside other words nobody knows where it ends.
    const isWholePath = /\s/.test(words) && isPath(words);
    const parts = isWholePath ? wrapPath(words, room) : wrapText(words, room, splitWord);
    for (const part of parts) lines.push(space + part);
  }
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  return lines;
}

/** Splits lines first: a colour that runs over a line break would colour what is beside it. */
function finishedLines(lines, width) {
  const out = [];
  for (const value of lines) {
    const text = typeof value === 'string' ? value : cleanText(value);
    for (const line of text.split('\n')) {
      out.push(truncateText(clean(line, hasColor), width).trimEnd());
    }
  }
  return out;
}

/**
 * @param {Content | null | undefined} content
 * @param {Layout} layout
 * @returns {string[]}
 */
function renderContent(content, layout) {
  if (typeof content === 'function') return finishedLines(content(layout), layout.width);
  if (Array.isArray(content)) return finishedLines(content, layout.width);
  return wrapBlock(cleanText(content), layout.width);
}

/** What stands between two parts of a line. */
const separatorOf = layout => (layout.unicode ? ` ${layout.glyphs.dot} ` : ' - ');

/** Joins the parts that have text. */
const joinParts = (parts, layout) => parts.filter(Boolean).join(separatorOf(layout));

const muted = text => (text ? color(COLORS.textSecondary, text) : text);

module.exports = {
  cleanText,
  cleanLine,
  cleanValue,
  shorten,
  wrapBlock,
  renderContent,
  separatorOf,
  joinParts,
  muted,
};
