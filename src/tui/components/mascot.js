'use strict';

/** KERN as part of a layout. kern.js draws it, and whoever redraws the screen counts the ticks. */

const { SPACING, visibleWidth } = require('../theme');
const { renderKern } = require('../kern');
const { createLayout, inset, beside } = require('./layout');

/** @typedef {import('./layout').Layout} Layout */

/**
 * A state, or a state with the tick of an animation.
 * @typedef {string | { state: string, tick?: number }} Kern
 */

/** Beside KERN, text needs this much room to be worth reading. */
const MIN_TEXT = 16;

/**
 * The lines of renderKern. The same picture is the same array.
 *
 * @param {object} props
 * @param {string} props.state One of KERN_STATES
 * @param {number} [props.tick] From the scheduler. Has no effect where nothing may move
 * @param {'full' | 'compact'} [props.size] By default compact in the compact mode, else full
 * @returns {readonly string[]} Empty when there is no room
 */
function mascot({ state, tick, size }, layout = createLayout()) {
  const draw = wanted =>
    renderKern({
      state,
      size: wanted,
      tick: layout.canAnimate ? tick : undefined,
      unicode: layout.unicode,
    });
  const fits = lines => visibleWidth(lines[0]) <= layout.width;

  const picture = draw(size || (layout.isCompact ? 'compact' : 'full'));
  if (fits(picture)) return picture;
  const small = draw('compact');
  return fits(small) ? small : [];
}

const propsOf = kern => (typeof kern === 'string' ? { state: kern } : kern);

/**
 * Draws something with KERN at its left, in the middle of KERN's height when it is short.
 * Without KERN, or without room for it, the content gets all the room.
 *
 * @param {Kern | undefined} kern
 * @param {Layout} layout
 * @param {(layout: Layout) => string[]} render
 * @returns {string[]}
 */
function besideKern(kern, layout, render) {
  const picture = kern ? mascot(propsOf(kern), layout) : [];
  const taken = picture.length ? visibleWidth(picture[0]) + SPACING.gutter : 0;
  if (!taken || layout.width - taken < MIN_TEXT) return render(layout);

  const lines = render(inset(layout, taken));
  const above = Math.max(0, Math.floor((picture.length - lines.length) / 2));
  return beside(picture, [...Array(above).fill(''), ...lines]).map(line => line.trimEnd());
}

/** KERN on one line, to stand before a title. Empty without KERN or without room for it. */
function kernPrefix(kern, layout) {
  if (!kern) return '';
  const [picture] = mascot({ ...propsOf(kern), size: 'compact' }, layout);
  return picture && layout.width - visibleWidth(picture) - 1 >= MIN_TEXT ? `${picture} ` : '';
}

module.exports = { mascot, besideKern, kernPrefix };
