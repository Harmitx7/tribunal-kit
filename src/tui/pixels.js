'use strict';

/** Pictures made of pixels, two in each character: ▀ and ▄ are the halves of █. */

const { color } = require('./theme');

const EMPTY = new Set([' ', '.', undefined]);

const isSameInk = (a, b) => a === b || Boolean(a && b && a.join() === b.join());

/**
 * Colours a row, one escape sequence for each run of the same colour.
 *
 * @param {readonly string[]} cells
 * @param {ReadonlyArray<readonly number[] | undefined>} inks
 */
function inkRow(cells, inks) {
  let out = '';
  for (let start = 0; start < cells.length;) {
    let end = start + 1;
    while (end < cells.length && isSameInk(inks[end], inks[start])) end++;
    const run = cells.slice(start, end).join('');
    out += inks[start] && run.trim() ? color(inks[start], run) : run;
    start = end;
  }
  return out;
}

/**
 * @param {readonly string[]} pixels Rows of the same length. A dot or a space is empty
 * @param {(pixel: string, column: number, row: number) => readonly number[]} inkOf The colour of
 *   a character, by its upper pixel, or the lower one when that is empty. `row` is of the text
 * @returns {string[]}
 */
function drawPixels(pixels, inkOf) {
  const rows = [];
  for (let y = 0; y < pixels.length; y += 2) {
    const below = pixels[y + 1] || '';
    const inks = [];
    const cells = Array.from(pixels[y], (upper, x) => {
      const hasUpper = !EMPTY.has(upper);
      const hasLower = !EMPTY.has(below[x]);
      if (!hasUpper && !hasLower) return ' ';
      inks[x] = inkOf(hasUpper ? upper : below[x], x, y / 2);
      if (hasUpper) return hasLower ? '█' : '▀';
      return '▄';
    });
    rows.push(inkRow(cells, inks));
  }
  return rows;
}

module.exports = { drawPixels, inkRow };
