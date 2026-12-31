'use strict';

/** Short labels for a kind of message or the status of a step. Each has a symbol and a word. */

const { COLORS, color, truncateText } = require('../theme');
const { cleanLine, shorten } = require('./content');
const { createLayout } = require('./layout');

/** @typedef {import('./layout').Layout} Layout */
/** @typedef {{ color: number[], glyph: string, label: string }} Tone */

/** Kinds of message. `glyph` is a name in the glyph tables. */
const TONES = {
  success: { color: COLORS.success, glyph: 'success', label: 'PASS' },
  warning: { color: COLORS.warning, glyph: 'warning', label: 'WARN' },
  error: { color: COLORS.error, glyph: 'failure', label: 'FAIL' },
  info: { color: COLORS.info, glyph: 'info', label: 'INFO' },
  neutral: { color: COLORS.textSecondary, glyph: 'pending', label: 'NOTE' },
};

/** The statuses of the activity layer. */
const STATUS_TONES = {
  pending: { color: COLORS.textSecondary, glyph: 'pending' },
  running: { color: COLORS.accent, glyph: 'marker' },
  waiting: { color: COLORS.info, glyph: 'waiting' },
  blocked: { color: COLORS.warning, glyph: 'blocked' },
  retrying: { color: COLORS.warning, glyph: 'retrying' },
  completed: { color: COLORS.success, glyph: 'success' },
  passed: { color: COLORS.success, glyph: 'success' },
  warning: { color: COLORS.warning, glyph: 'warning' },
  failed: { color: COLORS.error, glyph: 'failure' },
  cancelled: { color: COLORS.textSecondary, glyph: 'cancelled' },
};

function lookUp(table, name, kind) {
  if (Object.prototype.hasOwnProperty.call(table, name)) return table[name];
  throw new TypeError(`Unknown ${kind}: ${name}`);
}

/** @returns {Tone} */
const toneOf = tone => lookUp(TONES, tone, 'tone');

/** @returns {Tone} */
const toneOfStatus = status => ({
  ...lookUp(STATUS_TONES, status, 'status'),
  label: status.toUpperCase(),
});

/**
 * @param {Tone} tone
 * @param {string} label
 * @param {Layout} layout
 */
function drawBadge(tone, label, layout) {
  const text = shorten(cleanLine(label), layout.width - 4);
  const badge = `[${layout.glyphs[tone.glyph]} ${text}]`;
  return color(tone.color, truncateText(badge, layout.width));
}

/**
 * [✔ PASS]
 *
 * @param {object} props
 * @param {string} props.tone 'success', 'warning', 'error', 'info' or 'neutral'
 * @param {string} [props.label] Defaults to PASS, WARN, FAIL, INFO or NOTE
 * @returns {string}
 */
function badge({ tone, label }, layout = createLayout()) {
  const found = toneOf(tone);
  return drawBadge(found, label || found.label, layout);
}

/**
 * [▸ RUNNING]
 *
 * @param {object} props
 * @param {string} props.status A status of the activity layer
 * @param {string} [props.label] Defaults to the status
 * @returns {string}
 */
function statusBadge({ status, label }, layout = createLayout()) {
  const found = toneOfStatus(status);
  return drawBadge(found, label || found.label, layout);
}

module.exports = { badge, statusBadge, toneOf, toneOfStatus };
