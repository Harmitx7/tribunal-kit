'use strict';

/**
 * Keeps printed lines inside the terminal. A pipe has no width, so there text stays whole:
 * programs that read it get every word, on the same lines as before.
 */

const { isTTY, SPACING, getColumns, truncateText, wrapText, visibleWidth } = require('./theme');

// A column narrower than this is harder to read than text on its own line.
const MIN_COLUMN = 24;

/** Shortens one line to the terminal width. For lines that are laid out in columns. */
function fitLine(line) {
  return isTTY ? truncateText(line, getColumns()) : line;
}

/**
 * Splits plain text into lines that fit the terminal after `indent` columns.
 * @param {string} text
 * @param {number} [indent]
 */
function wrapLines(text, indent = SPACING.indent) {
  return isTTY ? wrapText(text, getColumns() - indent) : [text];
}

/**
 * A term and its description, such as a command and what it does. Long descriptions continue
 * under themselves, or under the term when the terminal is narrow.
 *
 * @param {string} term Already padded and coloured
 * @param {string} description Plain text
 * @param {(text: string) => string} style Applied to each line of the description
 */
function renderEntry(term, description, style) {
  const start = visibleWidth(term) + 1;
  if (!isTTY || start + visibleWidth(description) <= getColumns()) {
    return `${term} ${style(description)}`;
  }
  const isNarrow = getColumns() - start < MIN_COLUMN;
  const indent = isNarrow ? SPACING.indent * 3 : start;
  const lines = wrapLines(description, indent).map(style);
  const first = isNarrow ? fitLine(term) : `${term} ${lines.shift()}`;
  return [first, ...lines.map(line => ' '.repeat(indent) + line)].join('\n');
}

module.exports = { fitLine, wrapLines, renderEntry };
