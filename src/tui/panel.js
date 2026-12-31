'use strict';

const {
  COLORS,
  EMPHASIS,
  GLYPHS,
  PANEL,
  SPACING,
  hasColor,
  color,
  dim,
  paint,
  getColumns,
  padText,
  sanitizeTerminal,
  truncateText,
  visibleWidth,
} = require('./theme');

const TAB = ' '.repeat(SPACING.tab);

/** Text of one panel value. Colours are kept only when this terminal shows them. */
function toPanelText(value, sanitize) {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  const safe = sanitize ? sanitizeTerminal(text, { keepStyle: hasColor }) : text;
  return safe.replace(/\t/g, TAB);
}

/**
 * Render a bordered panel with an optional title and content.
 * Follows the Neo-Brutalist & Kinetic high-density aesthetic with precise box geometry.
 *
 * @param {string} title The title of the panel
 * @param {Array<string|object>} lines Array of strings/objects to render inside the panel
 * @param {object} [options]
 * @param {string} [options.accessory] Right-aligned header text, left out when space is short
 * @param {number} [options.width] Max width of the panel (defaults to terminal width or 100)
 * @param {number[]} [options.borderColor] RGB array for border color
 * @param {number[]} [options.titleColor] RGB array for title color
 * @param {boolean} [options.returnLines] If true, returns array of lines instead of printing
 * @param {boolean} [options.sanitize] If true (default), sanitizes untrusted input against control codes
 */
function renderPanel(title, lines = [], options = {}) {
  const g = GLYPHS;
  const sanitize = options.sanitize !== false;

  const available = Math.max(PANEL.minWidth, getColumns() - SPACING.indent);
  const width = Math.min(options.width || PANEL.maxWidth, available);
  const innerWidth = Math.max(1, width - 2 * (1 + SPACING.padding));

  const indent = ' '.repeat(SPACING.indent);
  const padding = ' '.repeat(SPACING.padding);
  const border = text => color(options.borderColor || COLORS.border, text);
  const rule = (left, right) =>
    indent + border(left + g.boxH.repeat(innerWidth + 2 * SPACING.padding) + right);
  const row = text => {
    const content = padText(truncateText(text, innerWidth), innerWidth);
    return indent + border(g.boxV) + padding + content + padding + border(g.boxV);
  };

  const out = [rule(g.boxTl, g.boxTr)];

  if (title) {
    const titleText = toPanelText(title, sanitize).replace(/\n/g, ' ');
    let accessory = toPanelText(options.accessory, sanitize).replace(/\n/g, ' ');
    let titleRoom = innerWidth - visibleWidth(accessory) - 1;
    if (titleRoom < Math.min(visibleWidth(titleText), PANEL.minTitleWidth)) {
      accessory = '';
      titleRoom = innerWidth;
    }

    const style = { ...EMPHASIS.title, color: options.titleColor || EMPHASIS.title.color };
    const heading = paint(style, truncateText(titleText, titleRoom));
    const headingWidth = innerWidth - visibleWidth(accessory);
    out.push(row(padText(heading, headingWidth) + (accessory && dim(accessory))));
    out.push(rule(g.teeL, g.teeR));
  }

  // Embedded newlines become rows of their own, so that they cannot break the border.
  for (const value of Array.isArray(lines) ? lines : [lines]) {
    for (const line of toPanelText(value, sanitize).split('\n')) out.push(row(line));
  }

  out.push(rule(g.boxBl, g.boxBr));

  if (options.returnLines) {
    return out;
  }

  console.log();
  out.forEach(l => console.log(l));
  console.log();
  return out;
}

module.exports = {
  renderPanel,
};
