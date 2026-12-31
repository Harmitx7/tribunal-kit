'use strict';

/** The name of the kit. What stands beside it, such as the version, comes from the caller. */

const {
  COLORS,
  SPACING,
  color,
  emphasize,
  hasColor,
  hasTrueColor,
  paint,
  truncateText,
  visibleWidth,
} = require('../theme');
const { clamp, mixColor } = require('../motion');
const { drawPixels } = require('../pixels');
const { cleanLine, joinParts, muted, separatorOf, shorten } = require('./content');
const { createLayout, stack } = require('./layout');
const { besideKern, kernPrefix } = require('./mascot');
const { keyValue } = require('./text-block');

/** @typedef {import('./layout').Layout} Layout */
/** @typedef {import('./mascot').Kern} Kern */

const NAME = 'TRIBUNAL-KIT';
const GUTTER = ' '.repeat(SPACING.gutter);
/** A context shorter than this says nothing. */
const MIN_CONTEXT = 12;

const PLAIN_NAME = 'tribunal-kit';

/** The letters of the name, eight pixels high. */
const LETTERS = {
  t: ['     ', ' #   ', '#### ', ' #   ', ' #   ', ' #   ', '  ## ', '     '],
  r: ['     ', '     ', '# ## ', '##   ', '#    ', '#    ', '#    ', '     '],
  i: [' #  ', '    ', '##  ', ' #  ', ' #  ', ' #  ', '### ', '    '],
  b: ['#    ', '#    ', '###  ', '#  # ', '#  # ', '#  # ', '###  ', '     '],
  u: ['     ', '     ', '#  # ', '#  # ', '#  # ', '#  # ', ' ### ', '     '],
  n: ['     ', '     ', '###  ', '#  # ', '#  # ', '#  # ', '#  # ', '     '],
  a: ['     ', '     ', ' ##  ', '   # ', ' ### ', '#  # ', ' ### ', '     '],
  l: ['##  ', ' #  ', ' #  ', ' #  ', ' #  ', ' #  ', '### ', '    '],
  '-': ['    ', '    ', '    ', '    ', '### ', '    ', '    ', '    '],
  k: ['#    ', '#    ', '#  # ', '# #  ', '##   ', '# #  ', '#  # ', '     '],
};
const NAME_PIXELS = LETTERS.t
  .map((_, row) =>
    Array.from(PLAIN_NAME, letter => LETTERS[letter][row])
      .join('')
      .trimEnd(),
  )
  .map((row, _, rows) => row.padEnd(Math.max(...rows.map(each => each.length))));
const NAME_WIDTH = NAME_PIXELS[0].length;

/** Half of the width of the light, in columns, and how far it leans with each row. */
const LIGHT = { radius: 9, lean: 2, strength: 0.75, levels: 6 };

/** The name on one line, bold white on crimson. Without colour, brackets take the same room. */
function wordmark() {
  return hasColor ? emphasize('brand', ` ${NAME} `) : `[${NAME}]`;
}

const versionText = version => {
  const text = cleanLine(version);
  return text && `v${text.replace(/^v/i, '')}`;
};

/**
 * [TRIBUNAL-KIT]  v9.5.1 · C:\projects\app
 *
 * @param {object} props
 * @param {string} [props.version]
 * @param {string} [props.context] Such as the folder. Not shown in the compact mode
 * @param {Kern} [props.kern]
 * @returns {string[]} One line
 */
function identityHeader({ version, context, kern }, layout = createLayout()) {
  let line = kernPrefix(kern, layout) + wordmark();
  const add = (text, separator) => {
    if (text && visibleWidth(line) + visibleWidth(separator + text) <= layout.width) {
      line += separator + muted(text);
    }
  };
  add(versionText(version), GUTTER);
  if (!layout.isCompact) {
    const separator = separatorOf(layout);
    const room = layout.width - visibleWidth(line) - visibleWidth(separator);
    if (room >= MIN_CONTEXT) add(shorten(cleanLine(context), room), separator);
  }
  return [truncateText(line, layout.width)];
}

/**
 * How the large name is lit, for one picture of an animation.
 *
 * @typedef {object} Light
 * @property {number} [reveal] From 0, when nothing of the name is there, to 1
 * @property {number | null} [sweep] Where a light is that goes over the name, from 0 to 1
 */

/** Few levels, so that neighbours have the same colour and need one escape sequence. */
const inLevels = value => Math.round(value * LIGHT.levels) / LIGHT.levels;

/**
 * The name in pixels. Without truecolor its colour is always the same.
 * @param {Light} light
 */
function pixelName({ reveal = 1, sweep = null }) {
  if (!hasTrueColor) return drawPixels(NAME_PIXELS, () => COLORS.accent);
  const { radius, lean, strength } = LIGHT;
  const center = sweep === null ? -Infinity : sweep * (NAME_WIDTH + 2 * radius + 6) - radius;
  return drawPixels(NAME_PIXELS, (_pixel, column, row) => {
    const shown = inLevels(clamp(reveal * 2 - column / NAME_WIDTH));
    const glow = inLevels(clamp(1 - Math.abs(column + row * lean - center) / radius));
    const lit = mixColor(COLORS.accent, COLORS.accentTint, glow * strength);
    return mixColor(COLORS.background, lit, shown);
  });
}

/**
 * KERN with the name of the kit beside it. The name is drawn in pixels where there is room for
 * it, and the compact mode shows the identity header instead.
 *
 * @param {object} props
 * @param {string} [props.version]
 * @param {string} [props.context] Beside the version
 * @param {string} [props.tagline]
 * @param {readonly import('./text-block').Entry[]} [props.facts] Shown in the expanded mode
 * @param {Kern} [props.kern]
 * @param {Light} [props.light]
 * @returns {string[]}
 */
function brandBanner(props, layout = createLayout()) {
  const { version, context, tagline, facts = [], kern, light = {} } = props;
  if (layout.isCompact) return identityHeader({ version, context, kern }, layout);

  const brand = besideKern(kern, layout, room => {
    const isLarge = layout.unicode && NAME_WIDTH <= room.width;
    const name = isLarge
      ? [...pixelName(light).map(line => line.trimEnd()), '']
      : [paint({ color: COLORS.accent, bold: true }, truncateText(PLAIN_NAME, room.width))];
    const fit = text => truncateText(text, room.width);
    const about = cleanLine(tagline);
    const release = joinParts([versionText(version), cleanLine(context)], layout);
    return [
      ...name,
      ...(about ? [muted(fit(about))] : []),
      ...(release ? [color(COLORS.label, fit(release))] : []),
    ];
  });
  return stack([brand, layout.isExpanded ? keyValue({ entries: facts }, layout) : []], layout);
}

module.exports = { wordmark, identityHeader, brandBanner };
