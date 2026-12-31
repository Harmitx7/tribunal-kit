'use strict';

/** Titles of a section and of an operation. */

const { COLORS, SPACING, color, emphasize, visibleWidth } = require('../theme');
const { statusBadge } = require('./badge');
const { cleanLine, cleanValue, joinParts, muted, shorten, wrapBlock } = require('./content');
const { createLayout, indent, inset } = require('./layout');

/** @typedef {import('./layout').Layout} Layout */

/** A shorter line between a title and its subtitle looks like a dash. */
const MIN_RULE = 3;

/** ◆ Title, shortened to the room. */
const markedTitle = (glyph, title, room) =>
  `${color(COLORS.accent, glyph)} ${emphasize('title', shorten(title, Math.max(1, room - 2)))}`;

/** Text below a title, in line with it. */
const below = (text, layout) =>
  indent(wrapBlock(text, inset(layout, SPACING.indent).width).map(muted));

/**
 * ◆ Core lifecycle ──────────────────────── install, update
 *
 * The subtitle moves below the title when it does not fit, and always in the compact mode.
 *
 * @param {object} props
 * @param {string} props.title
 * @param {string} [props.subtitle]
 * @returns {string[]}
 */
function sectionHeading({ title, subtitle }, layout = createLayout()) {
  const name = cleanLine(title);
  const more = cleanLine(subtitle);
  const heading = markedTitle(layout.glyphs.diamond, name, layout.width);
  if (layout.isCompact) return [heading, ...below(more, layout)];

  const room = layout.width - visibleWidth(heading) - 1;
  const inline = more ? room - visibleWidth(more) - 1 : 0;
  const isInline = inline >= MIN_RULE;
  const length = isInline ? inline : room;
  const rule =
    length >= MIN_RULE ? ` ${color(COLORS.border, layout.glyphs.boxH.repeat(length))}` : '';
  return isInline ? [`${heading}${rule} ${muted(more)}`] : [heading + rule, ...below(more, layout)];
}

/**
 * ▸ Build                                          [▸ RUNNING]
 *   src/index.js
 *
 * @param {object} props
 * @param {string} props.title
 * @param {string} [props.status] A status of the activity layer
 * @param {string} [props.target] What it works on, such as a path
 * @param {ReadonlyArray<readonly [label: string, value: unknown]>} [props.meta] Shown in the
 *   expanded mode
 * @returns {string[]}
 */
function operationHeader({ title, status, target, meta = [] }, layout = createLayout()) {
  const name = cleanLine(title);
  const badge = status ? statusBadge({ status }, layout) : '';
  const room = badge ? layout.width - visibleWidth(badge) - SPACING.gutter : layout.width;
  const isInline = visibleWidth(name) + 2 <= room;
  const heading = markedTitle(layout.glyphs.marker, name, isInline ? room : layout.width);
  const gap = ' '.repeat(Math.max(0, layout.width - visibleWidth(heading) - visibleWidth(badge)));
  const lines = isInline && badge ? [heading + gap + badge] : [heading, ...(badge ? [badge] : [])];

  const place = shorten(cleanLine(target), inset(layout, SPACING.indent).width);
  if (place) lines.push(...indent([muted(place)]));
  if (layout.isExpanded) {
    const facts = meta.map(([label, value]) => `${cleanLine(label)} ${cleanValue(value)}`);
    lines.push(...below(joinParts(facts, layout), layout));
  }
  return lines;
}

module.exports = { sectionHeading, operationHeader };
