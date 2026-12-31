'use strict';

/**
 * The room that a component has, and how blocks of lines are put together.
 *
 * A layout says how wide a component may be, how much it shows (its mode) and which characters
 * it may use. Components read nothing else about the terminal.
 */

const {
  ASCII_GLYPHS,
  LAYOUT,
  PANEL,
  SPACING,
  UTF8_GLYPHS,
  canAnimate: canTerminalAnimate,
  getColumns,
  isUtf8,
  padText,
  visibleWidth,
} = require('../theme');

const MODES = ['compact', 'standard', 'expanded'];

/**
 * @typedef {object} Layout
 * @property {number} width Columns that a line may take
 * @property {'compact' | 'standard' | 'expanded'} mode
 * @property {boolean} unicode
 * @property {boolean} canAnimate Whether something may move
 * @property {typeof UTF8_GLYPHS} glyphs
 * @property {boolean} isCompact
 * @property {boolean} isExpanded
 */

function modeFor(columns) {
  if (columns >= LAYOUT.expandedFrom) return 'expanded';
  return columns >= LAYOUT.standardFrom ? 'standard' : 'compact';
}

/**
 * Describes the terminal, or any other room.
 *
 * Without a width it takes the terminal, except for the last column: some terminals wrap a line
 * that ends there. Lines get at most 100 columns, unless the mode is expanded.
 *
 * @param {object} [options]
 * @param {number} [options.width]
 * @param {string} [options.mode] 'compact', 'standard' or 'expanded'. By default, by the width
 * @param {boolean} [options.unicode]
 * @param {boolean} [options.canAnimate]
 * @returns {Readonly<Layout>}
 */
function createLayout(options = {}) {
  const columns = options.width === undefined ? getColumns() : options.width;
  if (!Number.isInteger(columns) || columns < 1) {
    throw new RangeError(`A layout needs a width of at least 1 column, not ${columns}`);
  }
  const { mode = modeFor(columns), unicode = isUtf8, canAnimate = canTerminalAnimate } = options;
  if (!MODES.includes(mode)) throw new TypeError(`Unknown layout mode: ${mode}`);

  const room = options.width === undefined ? Math.max(1, columns - 1) : columns;
  return build({
    width: mode === 'expanded' ? room : Math.min(room, PANEL.maxWidth),
    mode,
    unicode,
    canAnimate,
  });
}

/** @returns {Readonly<Layout>} */
function build({ width, mode, unicode, canAnimate }) {
  return Object.freeze({
    width,
    mode,
    unicode,
    canAnimate,
    glyphs: unicode ? UTF8_GLYPHS : ASCII_GLYPHS,
    isCompact: mode === 'compact',
    isExpanded: mode === 'expanded',
  });
}

/**
 * The room that is left beside or inside something. The mode stays, so everything on one
 * screen shows the same amount of detail.
 *
 * @param {Layout} layout
 * @param {number} columns
 */
function inset(layout, columns) {
  return build({ ...layout, width: Math.max(1, layout.width - columns) });
}

/**
 * Width of the widest line. Not Math.max(...widths): that fails with very many lines.
 * @param {readonly string[]} lines
 */
function widestOf(lines) {
  return lines.reduce((width, line) => Math.max(width, visibleWidth(line)), 0);
}

/**
 * Puts blocks under each other, with space between those that have content.
 * @param {ReadonlyArray<readonly string[]>} blocks
 * @param {Layout} layout
 * @returns {string[]}
 */
function stack(blocks, layout) {
  const lines = [];
  for (const block of blocks) {
    if (!block.length) continue;
    if (lines.length && !layout.isCompact) lines.push('');
    for (const line of block) lines.push(line);
  }
  return lines;
}

/**
 * Puts two blocks beside each other. Neither is shortened.
 * @param {readonly string[]} left
 * @param {readonly string[]} right
 * @param {number} [gutter]
 * @returns {string[]}
 */
function beside(left, right, gutter = SPACING.gutter) {
  const start = widestOf(left) + gutter;
  return Array.from({ length: Math.max(left.length, right.length) }, (_, index) => {
    const line = left[index] || '';
    return right[index] ? padText(line, start) + right[index] : line;
  });
}

/**
 * @param {readonly string[]} lines
 * @param {number} [columns]
 * @returns {string[]}
 */
function indent(lines, columns = SPACING.indent) {
  const space = ' '.repeat(columns);
  return lines.map(line => (line ? space + line : line));
}

module.exports = { createLayout, modeFor, inset, stack, beside, indent, widestOf };
