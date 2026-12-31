'use strict';

/** Rows in columns, or as records when there is no room for columns. */

const { COLORS, SPACING, color, paint, truncateStart, visibleWidth } = require('../theme');
const { toneOf } = require('./badge');
const { isPath } = require('../paths');
const { cleanLine, cleanText, cleanValue, muted, shorten, wrapBlock } = require('./content');
const { createLayout, indent, inset, widestOf } = require('./layout');
const { keyValue } = require('./text-block');

/** @typedef {import('./layout').Layout} Layout */

/**
 * @typedef {object} Column
 * @property {string} key Where the value is in a row that is an object
 * @property {string} [label] Defaults to the key
 * @property {'left' | 'right'} [align]
 * @property {'start' | 'wrap'} [shorten] What a cell that is too long does: lose its start, or
 *   continue on the next line. By default it loses its end, unless it is a path
 * @property {boolean} [isDetail] Shown in the expanded mode only
 */

/** A column is not made narrower than this, unless its text is shorter. */
const MIN_COLUMN = 8;
const GUTTER = ' '.repeat(SPACING.gutter);

/**
 * Takes columns from the widest cells first, so that short ones stay readable.
 * @param {readonly number[]} natural
 * @returns {number[] | null} null when there is no room for all columns
 */
function shareWidth(natural, room) {
  if (natural.reduce((sum, width) => sum + width, 0) <= room) return [...natural];
  if (natural.reduce((sum, width) => sum + Math.min(width, MIN_COLUMN), 0) > room) return null;

  const order = natural.map((_, index) => index).sort((a, b) => natural[a] - natural[b]);
  const widths = [];
  let rest = room;
  order.forEach((column, position) => {
    const fair = Math.floor(rest / (order.length - position));
    widths[column] = Math.min(natural[column], fair);
    rest -= widths[column];
  });
  return widths;
}

/** The lines of one cell. `width` is known already when the cell fits. */
function fitCell(cell, column, room) {
  const { text, width } = cell;
  if (width <= room && !text.includes('\n')) return [cell];
  if (column.shorten === 'wrap') {
    return wrapBlock(text, room, { isLossless: true }).map(line => ({
      ...cell,
      text: line,
      width: visibleWidth(line),
    }));
  }
  const isStartLost = column.shorten === 'start' && !isPath(text);
  const short = (isStartLost ? truncateStart : shorten)(text, room);
  return [{ ...cell, text: short, width: visibleWidth(short) }];
}

/** Puts one line of cells together. The last cell gets no spaces after it. */
function joinCells(cells, columns, widths) {
  let line = '';
  cells.forEach((cell, index) => {
    const space = ' '.repeat(widths[index] - (cell ? cell.width : 0));
    const text = !cell ? '' : cell.tone ? color(toneOf(cell.tone).color, cell.text) : cell.text;
    line +=
      (index ? GUTTER : '') + (columns[index].align === 'right' ? space + text : text + space);
  });
  return line.trimEnd();
}

function drawRow(cells, columns, widths) {
  const fitted = cells.map((cell, index) => fitCell(cell, columns[index], widths[index]));
  const height = Math.max(...fitted.map(lines => lines.length));
  return Array.from({ length: height }, (_, row) => {
    const line = fitted.map(lines => lines[row]);
    return joinCells(line, columns, widths);
  });
}

/** One record: the first cell as a title, and the others with their labels. */
function drawRecord(cells, columns, layout) {
  const entries = cells.slice(1).map((cell, index) => ({
    label: columns[index + 1].label,
    value: cell.text,
    tone: cell.tone,
  }));
  const [{ text, tone }] = cells;
  const style = { color: tone ? toneOf(tone).color : undefined, bold: true };
  return [
    ...wrapBlock(text, layout.width, { isLossless: true }).map(line => paint(style, line)),
    ...indent(keyValue({ entries, isLossless: true }, inset(layout, SPACING.indent))),
  ];
}

/**
 * A table without a frame. The compact mode never shortens a cell: a table that does not fit
 * becomes a list of records there. Other modes do that when the columns would be too narrow.
 *
 * @param {object} props
 * @param {readonly Column[]} props.columns
 * @param {ReadonlyArray<Record<string, any> | readonly unknown[]>} [props.rows] Objects, or
 *   arrays in the order of the columns. A value that is missing or empty is shown as a dash. A
 *   value of the form { text, tone } gets the colour of the tone, see badge
 * @param {string} [props.empty] What to say when there are no rows
 * @returns {string[]}
 */
function table({ columns, rows = [], empty = 'No entries' }, layout = createLayout()) {
  const shown = columns
    .map((column, index) => ({ ...column, index, label: cleanLine(column.label || column.key) }))
    .filter(column => layout.isExpanded || !column.isDetail);
  if (!shown.length) return [];

  const cells = rows.map(row =>
    shown.map(column => {
      const given = Array.isArray(row) ? row[column.index] : row[column.key];
      const isToned = Boolean(given) && typeof given === 'object' && 'tone' in given;
      const value = isToned ? given.text : given;
      const isWrapped = column.shorten === 'wrap' && cleanText(value).trim();
      const text = isWrapped || cleanValue(value);
      return { text, width: widestOf(text.split('\n')), tone: isToned ? given.tone : null };
    }),
  );
  const heads = shown.map(({ label }) => ({
    text: label,
    width: visibleWidth(label),
    tone: 'neutral',
  }));
  const natural = heads.map((head, index) =>
    cells.reduce((width, row) => Math.max(width, row[index].width), head.width),
  );

  const room = layout.width - SPACING.gutter * (shown.length - 1);
  const isTooWide = natural.reduce((sum, width) => sum + width, 0) > room;
  const widths = layout.isCompact && isTooWide ? null : shareWidth(natural, room);
  if (!widths) {
    if (!rows.length) return wrapBlock(cleanText(empty), layout.width).map(muted);
    return cells.flatMap(row => drawRecord(row, shown, layout));
  }

  const header = heads.map((head, index) => fitCell(head, {}, widths[index])[0]);
  const rule = widths.map(width => layout.glyphs.boxH.repeat(width)).join(GUTTER);
  const body = rows.length
    ? cells.flatMap(row => drawRow(row, shown, widths))
    : wrapBlock(cleanText(empty), layout.width).map(muted);
  return [joinCells(header, shown, widths), color(COLORS.border, rule), ...body];
}

module.exports = { table };
