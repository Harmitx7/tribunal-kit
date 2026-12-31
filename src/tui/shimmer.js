'use strict';

/**
 * Shimmering gradient text animation & zero-flicker Braille spinner.
 * Mirrors the Brainless CSS shimmer effect in Node.js ANSI TrueColor.
 */

const { colorOverride } = require('./capabilities');
const { canAnimate, hasTrueColor, isUtf8, RGB, COLORS, GLYPHS, color, bold } = require('./theme');

function renderShimmerText(text, frame) {
  if (colorOverride() === false) return String(text || '');
  let out = '';
  const characters = Array.from(text);
  const numChars = characters.length;
  const wavePos = ((frame * 0.18) % (numChars + 4)) - 2;

  for (let i = 0; i < numChars; i++) {
    const dist = Math.abs(i - wavePos);
    const intensity = Math.max(0, Math.min(1, 1.0 - dist / 3.0));

    const [r, g, b] = COLORS.accent.map((channel, index) =>
      Math.floor(channel + intensity * (COLORS.accentTint[index] - channel)),
    );

    out += `\x1b[38;2;${r};${g};${b}m\x1b[1m${characters[i]}\x1b[0m`;
  }
  return out;
}

const FRAMES = {
  unicode: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'],
  ascii: ['|', '/', '-', '\\'],
};

/** A line that moves while work goes on. It uses the timer and live region that KERN uses. */
class ShimmerSpinner {
  constructor(verb, details = '') {
    this.verb = verb;
    this.details = details;
    /** What the shared scheduler draws while the spinner runs, otherwise null. */
    this.timer = null;
    this.frame = 0;
    this.startTime = Date.now();
    this._region = null;
    this._scheduler = null;
  }

  start() {
    if (this.timer) return this;
    if (!canAnimate || !process.stderr.isTTY) {
      console.log(`  · ${this.verb} (${this.details})`);
      return this;
    }

    // Loaded here, because most commands start no spinner.
    const { LiveRegion } = require('./live-region');
    const { getScheduler } = require('./scheduler');
    const region = new LiveRegion({ stream: process.stderr });
    this._region = region;
    this._scheduler = getScheduler();
    this.timer = {
      isAnimated: () => !region.isDisposed,
      render: () => region.render([this._line()]),
      onError: () => this.finish(),
    };
    this._scheduler.add(this.timer);
    return this;
  }

  _line() {
    const elapsed = ((Date.now() - this.startTime) / 1000).toFixed(1);
    const frames = isUtf8 ? FRAMES.unicode : FRAMES.ascii;
    const spinner = color(COLORS.accent, frames[this.frame % frames.length]);
    const verb = hasTrueColor ? renderShimmerText(this.verb, this.frame) : bold(this.verb);
    const dot = color(COLORS.accent, GLYPHS.dot);
    this.frame++;
    return `  ${dot} ${spinner} ${verb} ${color(
      RGB.ZINC_500,
      `(${elapsed}s ${GLYPHS.dot} ${this.details})`,
    )}`;
  }

  finish(successMsg = null) {
    if (this.timer) {
      this._scheduler.remove(this.timer);
      this.timer = null;
      this._region.dispose();
    }

    if (successMsg) {
      console.log(`  ${color(RGB.EMERALD, GLYPHS.success)} ${bold(successMsg)}`);
    }

    return this;
  }
}

module.exports = {
  renderShimmerText,
  ShimmerSpinner,
};
