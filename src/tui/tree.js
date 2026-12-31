'use strict';

/**
 * Hierarchical action tree nodes matching the Pro-Max design system.
 * Uses connected timeline visuals to group steps contextually.
 */

const {
  isTTY,
  RGB,
  COLORS,
  GLYPHS,
  color,
  bold,
  dim,
  emphasize,
  padText,
  sanitizeTerminal,
  visibleWidth,
} = require('./theme');
const { wrapLines } = require('./layout');

class ActionTree {
  constructor(options = {}) {
    this.staggerMs = isTTY ? (options.staggerMs ?? 15) : 0;
    this.inProgress = false;
  }

  sleep(ms) {
    if (ms <= 0) return Promise.resolve();
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  _drawConnector(glyph, itemColor, indent = '  ') {
    return `${indent}${color(itemColor, glyph)}`;
  }

  _printLine(line) {
    if (line === undefined) {
      console.log();
    } else {
      console.log(line);
    }
  }

  /**
   * Prints one or two texts after `lead`. In a narrow terminal the second text gets its own
   * line, and long texts continue under themselves; `side` keeps the timeline going there.
   *
   * @param {string} lead
   * @param {string} side
   * @param {Array<{ text: string, style: (text: string) => string }>} texts
   * @param {string} [separator]
   */
  _printParts(lead, side, texts, separator = '') {
    const indent = visibleWidth(lead);
    // A text can be the name of a folder, and that can contain anything.
    const parts = texts.map(({ text, style }) => ({
      text: sanitizeTerminal(text, { keepStyle: true, maxLength: Infinity }),
      style,
    }));
    const plain = parts.map(part => part.text).join(` ${separator}`);
    const isOneLine = wrapLines(plain, indent).length === 1;
    const lines = isOneLine
      ? [parts.map(part => part.style(part.text)).join(` ${separator}`)]
      : parts.flatMap(part => wrapLines(part.text, indent).map(part.style));
    lines.forEach((line, i) => this._printLine((i === 0 ? lead : padText(side, indent)) + line));
  }

  async action(verb, target = null) {
    if (this.inProgress) {
      // Close previous action visually if it was left open
      this._printLine(`  ${color(RGB.SLATE_700, GLYPHS.boxV)}`);
    }
    this.inProgress = true;

    const bullet = color(RGB.EMERALD, GLYPHS.bullet);
    const parts = [{ text: verb, style: text => emphasize('title', text) }];
    if (target) parts.push({ text: target, style: text => color(COLORS.info, text) });
    this._printParts(`  ${bullet} `, '', parts, `${dim(GLYPHS.pointer)} `);

    if (this.staggerMs > 0) {
      await this.sleep(this.staggerMs);
    }
  }

  async branch(message) {
    const pipe = color(RGB.SLATE_700, GLYPHS.boxV);
    const branchGlyph = color(RGB.ZINC_600, GLYPHS.treeMid);
    const style = text => color(COLORS.textSecondary, text);

    this._printLine(`  ${pipe}`);
    this._printParts(`  ${pipe} ${branchGlyph} `, `  ${pipe}`, [{ text: message, style }]);

    if (this.staggerMs > 0) {
      await this.sleep(this.staggerMs);
    }
  }

  async itemSuccess(title, detail = null) {
    const pipe = color(RGB.SLATE_700, GLYPHS.boxV);
    const check = color(RGB.EMERALD, GLYPHS.success);
    const connector = color(RGB.ZINC_600, GLYPHS.treeMid);
    const parts = [{ text: title, style: text => color(COLORS.text, text) }];
    if (detail) parts.push({ text: detail, style: text => color(COLORS.textMuted, text) });

    this._printLine(`  ${pipe}`);
    this._printParts(`  ${pipe} ${connector} ${check} `, `  ${pipe}`, parts);

    if (this.staggerMs > 0) {
      await this.sleep(this.staggerMs);
    }
  }

  itemWarning(message) {
    const pipe = color(RGB.SLATE_700, GLYPHS.boxV);
    const warn = color(RGB.AMBER, GLYPHS.warning);
    const style = text => color(COLORS.warning, text);
    const connector = color(RGB.ZINC_600, GLYPHS.treeMid);
    this._printLine(`  ${pipe}`);
    this._printParts(`  ${pipe} ${connector} ${warn} `, `  ${pipe}`, [{ text: message, style }]);
  }

  itemError(message) {
    const pipe = color(RGB.SLATE_700, GLYPHS.boxV);
    const err = color(COLORS.error, GLYPHS.failure);
    const style = text => color(COLORS.error, text);
    const connector = color(RGB.ZINC_600, GLYPHS.treeEnd);
    this._printLine(`  ${pipe}`);
    this._printParts(`  ${pipe} ${connector} ${err} `, `  ${pipe}`, [{ text: message, style }]);
    this.inProgress = false;
  }

  complete(message) {
    this.inProgress = false;
    const check = color(RGB.EMERALD, GLYPHS.success);
    const style = text => bold(color(RGB.PURE_WHITE, text));

    // Cap off the timeline
    this._printLine(`  ${color(RGB.SLATE_700, GLYPHS.treeEnd)}`);
    this._printLine();
    this._printParts(`  ${check} `, '', [{ text: message, style }]);
    this._printLine();
  }
}

module.exports = {
  ActionTree,
};
