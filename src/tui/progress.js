'use strict';

const {
  COLORS,
  GLYPHS,
  PROGRESS,
  SPACING,
  isTTY,
  color,
  dim,
  emphasize,
  getColumns,
  padText,
  paint,
  truncateText,
  visibleWidth,
} = require('./theme');
const { fitLine } = require('./layout');

const INDENT = ' '.repeat(SPACING.indent);
const GUTTER = ' '.repeat(SPACING.gutter);

/**
 * Divides a line between its label and its bar. When space is short the bar shrinks, then the
 * label, then the bar goes; the figure after them always stays. A pipe has no width to fit.
 */
function divideLine(label, figure, options) {
  const wantedBar = options.width || PROGRESS.barWidth;
  const wantedLabel = Math.max(options.labelWidth || PROGRESS.labelWidth, visibleWidth(label));
  const limit = options.maxWidth || (isTTY ? getColumns() : Infinity);
  const room = limit - visibleWidth(`${INDENT} ${GUTTER}${figure}`);

  const minBar = Math.min(PROGRESS.minBarWidth, wantedBar);
  const hasBar = room >= minBar + PROGRESS.minLabelWidth;
  const barWidth = hasBar ? Math.max(minBar, Math.min(wantedBar, room - wantedLabel)) : 0;
  const labelWidth = Math.max(1, Math.min(wantedLabel, room - barWidth));
  const labelText = padText(truncateText(label, labelWidth), labelWidth);
  return { barWidth, labelText: emphasize('label', labelText) };
}

/** Rounds to the nearest number, except that only 100 becomes 100. */
function formatPercentage(value, decimals) {
  const text = value.toFixed(decimals);
  if (value === 100 || Number(text) < 100) return text;
  return (100 - 10 ** -decimals).toFixed(decimals);
}

/**
 * Render an authoritative progress bar or metric visualization.
 * Aligns with Phase 5 execution telemetry principles (zero fabricated progress).
 *
 * @param {string} label Text label displayed to the left of the bar
 * @param {number|null} percentage Progress percentage (0–100), or null for unmetered
 * @param {object} [options]
 * @param {number} [options.width] Max width of the bar (defaults to 30)
 * @param {number} [options.maxWidth] Max width of the whole line (defaults to the terminal width)
 * @param {number[]} [options.color] RGB array for filled progress bar color
 * @param {number} [options.labelWidth] Minimum padded width for the label (defaults to 15)
 * @param {number} [options.decimals] Decimal places for percentage (defaults to 0)
 * @param {string} [options.status] Optional label for indeterminate state
 * @param {boolean} [options.isTerminal] Whether the underlying task is in a confirmed terminal state
 * @param {boolean} [options.requireTerminalConfirmation] If true, caps at 99% until confirmed complete
 */
function renderProgressBar(label, percentage, options = {}) {
  const g = GLYPHS;
  const isMetered = percentage !== null && percentage !== undefined && !isNaN(Number(percentage));

  // Indeterminate / Unmetered task
  if (!isMetered) {
    const statusText = options.status || '[unmetered]';
    const { barWidth, labelText } = divideLine(label, statusText, options);
    const unmeteredBar = color(COLORS.border, g.barEmpty.repeat(barWidth));
    return `${INDENT}${labelText} ${unmeteredBar}${GUTTER}${dim(statusText)}`;
  }

  let pct = Math.max(0, Math.min(100, Number(percentage)));

  // Phase 5 Invariant: Avoid premature 100% claims before confirmed terminal receipt
  if (options.requireTerminalConfirmation && !options.isTerminal && pct >= 100) {
    pct = 99;
  }

  const pctText = `${formatPercentage(pct, options.decimals || 0)}%`.padStart(
    PROGRESS.percentWidth,
  );
  const { barWidth, labelText } = divideLine(label, pctText, options);

  const isFull = pct === 100;
  const filledCount = Math.min(
    Math.round((pct / 100) * barWidth),
    isFull ? barWidth : Math.max(0, barWidth - 1),
  );
  const filled = g.barFill.repeat(filledCount);
  const filledChars = filled && color(options.color || COLORS.info, filled);
  const emptyChars = color(COLORS.border, g.barEmpty.repeat(barWidth - filledCount));

  return `${INDENT}${labelText} ${filledChars}${emptyChars}${GUTTER}${dim(pctText)}`;
}

function renderMetric(label, value, options = {}) {
  const labelText = dim(padText(label, options.labelWidth || PROGRESS.labelWidth));
  const valText = options.color
    ? paint({ color: options.color, bold: true }, String(value))
    : emphasize('value', String(value));

  return fitLine(`${INDENT}${labelText} ${valText}`);
}

module.exports = {
  renderProgressBar,
  renderMetric,
};
