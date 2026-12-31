'use strict';

/** Log entries, with the level in words. Nothing is added: an entry without a time has none. */

const { COLORS, SPACING, color, padText, truncateText, visibleWidth } = require('../theme');
const { toneOf } = require('./badge');
const { cleanLine, cleanText, muted, wrapBlock } = require('./content');
const { createLayout, indent, widestOf } = require('./layout');

/** @typedef {import('./layout').Layout} Layout */

/**
 * @typedef {object} LogEntry
 * @property {string} level 'debug', 'info', 'success', 'warning', 'error' or any other word
 * @property {string} message May have several lines
 * @property {Date | string} [time] A date is shown as its time of day
 * @property {string} [source] Shown in the expanded mode
 * @property {Record<string, unknown>} [fields] Shown after the message, except in the compact mode
 */

const LEVELS = {
  debug: { color: COLORS.textSecondary, glyph: 'dot', label: 'DEBUG' },
  info: { ...toneOf('info'), label: 'INFO' },
  success: { ...toneOf('success'), label: 'OK' },
  warning: { ...toneOf('warning'), label: 'WARN' },
  error: { ...toneOf('error'), label: 'ERROR' },
};
const LABEL_WIDTH = 5;
const MAX_LABEL = 8;
const MAX_SOURCE = 16;
const MAX_TIME = 24;
/** With less room than this, a message starts below its level. */
const MIN_MESSAGE = 16;
/** A log is a record, so it keeps long paths whole. */
const LOSSLESS = { isLossless: true };

function readLevel(level) {
  if (Object.prototype.hasOwnProperty.call(LEVELS, level)) return LEVELS[level];
  const label = truncateText(cleanLine(level).toUpperCase(), MAX_LABEL);
  return { ...toneOf('neutral'), ...(label && { label }) };
}

function readTime(time) {
  if (!(time instanceof Date)) return truncateText(cleanLine(time), MAX_TIME);
  if (Number.isNaN(time.getTime())) return '';
  return [time.getHours(), time.getMinutes(), time.getSeconds()]
    .map(part => String(part).padStart(2, '0'))
    .join(':');
}

/** count=3 path="a b.js" */
function readFields(fields) {
  return Object.entries(fields || {})
    .map(([name, value]) => {
      const text = cleanLine(value);
      return `${cleanLine(name)}=${/\s/.test(text) || !text ? JSON.stringify(text) : text}`;
    })
    .join(' ');
}

/** Puts the fields after the last line of the message, or below it. */
function addFields(lines, fields, room) {
  if (!fields) return lines;
  const last = lines[lines.length - 1];
  const gutter = ' '.repeat(SPACING.gutter);
  if (last && visibleWidth(last + gutter + fields) <= room) {
    return [...lines.slice(0, -1), last + gutter + muted(fields)];
  }
  return [...lines, ...wrapBlock(fields, room, LOSSLESS).map(muted)];
}

/**
 * 10:02:11  ℹ INFO   Started
 *
 * @param {object} props
 * @param {readonly LogEntry[]} props.entries
 * @returns {string[]}
 */
function logOutput({ entries }, layout = createLayout()) {
  const rows = entries.map(entry => ({
    level: readLevel(entry.level),
    message: cleanText(entry.message),
    time: layout.isCompact ? '' : readTime(entry.time),
    source: layout.isExpanded ? truncateText(cleanLine(entry.source), MAX_SOURCE) : '',
    fields: layout.isCompact ? '' : readFields(entry.fields),
  }));
  const timeWidth = widestOf(rows.map(row => row.time));
  const sourceWidth = widestOf(rows.map(row => row.source));
  const labelWidth = Math.max(LABEL_WIDTH, widestOf(rows.map(row => row.level.label)));

  const cell = (text, width, style) =>
    width ? style(padText(text, width)) + ' '.repeat(SPACING.gutter) : '';
  const taken = [timeWidth, 2 + labelWidth, sourceWidth]
    .filter(Boolean)
    .reduce((sum, width) => sum + width + SPACING.gutter, 0);
  const isNarrow = layout.width - taken < MIN_MESSAGE;
  const start = isNarrow ? SPACING.indent : taken;
  const room = Math.max(1, layout.width - start);

  return rows.flatMap(({ level, message, time, source, fields }) => {
    const head =
      cell(time, timeWidth, muted) +
      cell(`${layout.glyphs[level.glyph]} ${level.label}`, 2 + labelWidth, text =>
        color(level.color, text),
      ) +
      cell(source, sourceWidth, muted);

    const lines = addFields(wrapBlock(message, room, LOSSLESS), fields, room);
    if (isNarrow) return [truncateText(head.trimEnd(), layout.width), ...indent(lines, start)];
    const [first = '', ...rest] = lines;
    return [(head + first).trimEnd(), ...indent(rest, start)];
  });
}

module.exports = { logOutput };
