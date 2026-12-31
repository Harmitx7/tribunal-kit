'use strict';

/** Text with several lines, and lists of labels with their values. */

const { SPACING, color, padText, visibleWidth } = require('../theme');
const { toneOf } = require('./badge');
const { cleanLine, cleanText, cleanValue, muted, wrapBlock } = require('./content');
const { createLayout, beside, indent, widestOf } = require('./layout');

/** @typedef {import('./layout').Layout} Layout */

/** A label may take this share of the width. A longer one has its value below it. */
const MAX_LABEL_SHARE = 0.4;
/** Two columns: fewer entries than this stay in one, and the second one starts no earlier. */
const TWO_COLUMNS = { entries: 4, width: 36 };

/**
 * Text that keeps its lines and indentation. Lines that are too long are wrapped.
 *
 * @param {object} props
 * @param {string} props.text
 * @param {boolean} [props.isMuted] For text of less importance
 * @returns {string[]}
 */
function textBlock({ text, isMuted = false }, layout = createLayout()) {
  const lines = wrapBlock(cleanText(text), layout.width, { isLossless: true });
  return isMuted ? lines.map(muted) : lines;
}

/**
 * @typedef {readonly [label: string, value: unknown]
 *   | { label: string, value: unknown, tone?: string, isDetail?: boolean }} Entry
 */

const readEntry = entry => (Array.isArray(entry) ? { label: entry[0], value: entry[1] } : entry);

/** @returns {string[]} */
function drawColumn(entries, labelWidth, width, options) {
  const start = labelWidth + SPACING.gutter;
  return entries.flatMap(({ label, value, tone }) => {
    const style = text => (tone ? color(toneOf(tone).color, text) : text);
    if (visibleWidth(label) > labelWidth) {
      const room = Math.max(1, width - SPACING.indent);
      return [
        ...wrapBlock(label, width).map(muted),
        ...indent(wrapBlock(value, room, options).map(style)),
      ];
    }
    const [first, ...rest] = wrapBlock(value, Math.max(1, width - start), options).map(style);
    const name = muted(label) + ' '.repeat(start - visibleWidth(label));
    return [name + first, ...indent(rest, start)];
  });
}

/**
 * Labels with their values, which start in the same column.
 *
 * A `tone` colours the value, see badge. Entries with `isDetail` appear in the expanded mode
 * only. That mode also uses two columns, when every entry fits on one line there.
 *
 * @param {object} props
 * @param {readonly Entry[]} props.entries A value that is missing or empty is shown as a dash
 * @param {boolean} [props.isLossless] Long paths continue on the next line, and lose nothing
 * @returns {string[]}
 */
function keyValue({ entries, isLossless = false }, layout = createLayout()) {
  const shown = entries
    .map(readEntry)
    .filter(entry => layout.isExpanded || !entry.isDetail)
    .map(entry => ({ ...entry, label: cleanLine(entry.label), value: cleanValue(entry.value) }));
  if (!shown.length) return [];

  const widthFor = (list, width) => {
    const limit = Math.floor(width * MAX_LABEL_SHARE);
    return widestOf(list.map(({ label }) => label).filter(label => visibleWidth(label) <= limit));
  };

  const gutter = 2 * SPACING.gutter;
  const half = Math.floor((layout.width - gutter) / 2);
  const isWide = layout.isExpanded && half >= TWO_COLUMNS.width;
  if (isWide && shown.length >= TWO_COLUMNS.entries) {
    const middle = Math.ceil(shown.length / 2);
    const columns = [shown.slice(0, middle), shown.slice(middle)].map(list =>
      drawColumn(list, widthFor(list, half), half, { isLossless }),
    );
    if (columns[0].length + columns[1].length === shown.length) {
      const [left, right] = columns;
      return beside([padText(left[0], TWO_COLUMNS.width), ...left.slice(1)], right, gutter);
    }
  }
  return drawColumn(shown, widthFor(shown, layout.width), layout.width, { isLossless });
}

module.exports = { textBlock, keyValue };
