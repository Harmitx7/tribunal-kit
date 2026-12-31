'use strict';

/** Progress in words. Nothing here is estimated: what was not reported is not shown. */

const { sanitizeTerminal } = require('./theme');

/**
 * @typedef {object} Progress As the activity layer reports it
 * @property {number | null} [current]
 * @property {number | null} [total]
 * @property {string | null} [unit]
 * @property {boolean} [isAuthoritative] false when the total is a guess
 */

/**
 * @param {Progress | null | undefined} progress
 * @returns {{ current: number, total: number | null, unit: string | null } | null} null when
 *   nothing was counted. The total is null when it is unknown, a guess or impossible.
 */
function readProgress(progress) {
  if (!progress || !Number.isFinite(progress.current) || progress.current < 0) return null;
  const { current, total, unit, isAuthoritative } = progress;
  const isKnown =
    isAuthoritative !== false && Number.isFinite(total) && total > 0 && current <= total;
  return { current, total: isKnown ? total : null, unit: unit || null };
}

const BYTE_UNITS = ['B', 'kB', 'MB', 'GB', 'TB'];
/** The unit of a progress that counts bytes. */
const BYTES = 'bytes';

/** Bytes in the unit of the total, so that both numbers can be compared: ['5.2', '11.6 MB']. */
function formatBytes(current, total = current) {
  const power = Math.min(BYTE_UNITS.length - 1, Math.floor(Math.log10(Math.max(1, total)) / 3));
  const inUnit = bytes => (bytes / 1000 ** power).toFixed(power ? 1 : 0);
  // Rounded down until everything is there: 11.59 of 11.6 MB is not everything.
  const step = power ? 1000 ** power / 10 : 1;
  const part = current >= total ? current : Math.floor(current / step) * step;
  return [inUnit(part), `${inUnit(total)} ${BYTE_UNITS[power]}`];
}

/** Rounded down, so that 100% means that everything is done. */
const percentOf = (current, total) => Math.floor((current * 100) / total);

/**
 * "12 of 40 files (30%)", or "12 files so far" without a total.
 *
 * @param {Progress | null | undefined} progress
 * @param {{ isOver?: boolean }} [options] Whether nothing more will be counted
 */
function describeProgress(progress, { isOver = false } = {}) {
  const known = readProgress(progress);
  if (!known) return '';
  const { current, total } = known;
  if (known.unit === BYTES) {
    if (total === null) return `${formatBytes(current)[1]}${isOver ? '' : ' so far'}`;
    const [part, whole] = formatBytes(current, total);
    return `${part} of ${whole} (${percentOf(current, total)}%)`;
  }
  const unit = sanitizeTerminal(known.unit).replace(/\s+/g, ' ').trim();
  if (total === null) {
    return `${current} ${unit || (current === 1 ? 'step' : 'steps')}${isOver ? '' : ' so far'}`;
  }
  return `${current} of ${total} ${unit || 'steps'} (${percentOf(current, total)}%)`;
}

module.exports = { BYTES, readProgress, describeProgress, formatBytes, percentOf };
