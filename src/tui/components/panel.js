'use strict';

/** A frame around content, and the panels that say how something ended. */

const {
  COLORS,
  EMPHASIS,
  PANEL,
  SPACING,
  color,
  padText,
  paint,
  truncateText,
  visibleWidth,
} = require('../theme');
const { toneOf, toneOfStatus } = require('./badge');
const { cleanLine, muted, renderContent, separatorOf, shorten, wrapBlock } = require('./content');
const { createLayout, indent, inset, stack } = require('./layout');
const { besideKern, kernPrefix } = require('./mascot');
const { titleWithBadge } = require('./progress');
const { keyValue } = require('./text-block');

/** @typedef {import('./layout').Layout} Layout */
/** @typedef {import('./content').Content} Content */
/** @typedef {import('./mascot').Kern} Kern */

/** Borders and padding at both sides. */
const FRAME = 2 * (1 + SPACING.padding);

/** The title after its prefix, which stays when the title has to be shortened. */
function fitTitle({ prefix = '', title }, room) {
  return truncateText(prefix + shorten(title, room - visibleWidth(prefix)), room).trimEnd();
}

/**
 * A line with something at both ends. What is at the right gives way when it would leave too
 * little of the title.
 */
function drawTitle({ mark, prefix, title, accessory, titleColor }, layout) {
  const start = visibleWidth(mark);
  const room = layout.width - start - visibleWidth(accessory) - SPACING.gutter;
  const isShown = accessory && room >= Math.min(visibleWidth(prefix + title), PANEL.minTitleWidth);
  const name = fitTitle({ prefix, title }, isShown ? room : layout.width - start);
  const heading = mark + paint({ color: titleColor, bold: true }, name);
  if (!isShown) return heading;
  return padText(heading, layout.width - visibleWidth(accessory)) + muted(accessory);
}

/** A line across a panel, which does not touch its frame. */
const ruleOf = (layout, lineColor = COLORS.border) =>
  color(lineColor, layout.glyphs.boxH.repeat(layout.width));

/** The room inside of a frame. */
const insideOf = layout => inset(layout, FRAME);

/**
 * Puts a frame around lines that fit insideOf(layout).
 *
 * @param {readonly string[]} lines
 * @param {Layout} layout
 * @param {readonly number[]} [lineColor]
 * @returns {string[]}
 */
function drawBox(lines, layout, lineColor = COLORS.border) {
  const { boxTl, boxTr, boxBl, boxBr, boxH, boxV } = layout.glyphs;
  const line = text => color(lineColor, text);
  const across = boxH.repeat(layout.width - 2);
  const padding = ' '.repeat(SPACING.padding);
  const room = insideOf(layout).width;
  return [
    line(boxTl + across + boxTr),
    ...lines.map(text => line(boxV) + padding + padText(text, room) + padding + line(boxV)),
    line(boxBl + across + boxBr),
  ];
}

/**
 * @param {object} frame
 * @param {string} [frame.prefix] Clean text before the title
 * @param {string} frame.title Clean text
 * @param {string} [frame.accessory] Clean text
 * @param {number[]} [frame.titleColor]
 * @param {number[]} [frame.lineColor]
 * @param {string} [frame.mark] Stands before the title
 * @param {Kern} [frame.kern]
 * @param {(layout: Layout) => string[]} frame.render
 * @param {Layout} layout
 * @returns {string[]}
 */
function drawFrame(frame, layout) {
  const { prefix = '', title, accessory = '', mark = '', kern, render } = frame;
  const titleColor = frame.titleColor || EMPHASIS.title.color;

  if (layout.isCompact || layout.width < PANEL.minWidth + SPACING.indent) {
    const start = kernPrefix(kern, layout) + mark;
    const room = layout.width - visibleWidth(start);
    const heading =
      (prefix || title) &&
      start + paint({ color: titleColor, bold: true }, fitTitle({ prefix, title }, room));
    const lines = render(heading ? inset(layout, SPACING.indent) : layout);
    if (!heading) return lines;
    const isRoomy = visibleWidth(heading) + visibleWidth(accessory) + 2 <= layout.width;
    return [accessory && isRoomy ? `${heading}  ${muted(accessory)}` : heading, ...indent(lines)];
  }

  const inner = insideOf(layout);
  const content = besideKern(kern, inner, render);
  const heading =
    prefix || title ? [drawTitle({ mark, prefix, title, accessory, titleColor }, inner)] : [];
  const rule = heading.length && content.length ? [ruleOf(inner)] : [];
  return drawBox([...heading, ...rule, ...content], layout, frame.lineColor);
}

/**
 * ╭─────────────────────────╮
 * │ ◆ Title                 │
 * │ ─────────────────────── │
 * │ Content                 │
 * ╰─────────────────────────╯
 *
 * The compact mode has no frame: the content stands below the title.
 *
 * @param {object} props
 * @param {string} [props.title]
 * @param {string} [props.accessory] At the right of the title. Left out when space is short
 * @param {string} [props.tone] Gives the title a symbol and a colour, see badge
 * @param {Content} [props.content]
 * @param {Kern} [props.kern]
 * @returns {string[]}
 */
function panel({ title, accessory, tone, content, kern }, layout = createLayout()) {
  const found = tone ? toneOf(tone) : null;
  return drawFrame(
    {
      prefix: found ? `${layout.glyphs[found.glyph]} ` : '',
      title: cleanLine(title),
      accessory: cleanLine(accessory),
      titleColor: found ? found.color : undefined,
      mark: found ? '' : `${color(COLORS.accent, layout.glyphs.diamond)} `,
      kern,
      render: inner => renderContent(content, inner),
    },
    layout,
  );
}

/**
 * @typedef {object} Result
 * @property {string} title What it is about
 * @property {string} [message] What happened
 * @property {Content} [details]
 * @property {readonly import('./text-block').Entry[]} [facts] Such as a duration, if it is known
 * @property {string} [next] What the reader can do now
 */

/**
 * @param {Omit<Result, 'title'>} result
 * @param {Layout} layout
 * @returns {string[]}
 */
function drawResult({ message, details, facts = [], next }, layout) {
  const advice = cleanLine(next);
  const pointer = `${layout.glyphs.pointer} `;
  const start = visibleWidth(pointer);
  const [first, ...rest] = wrapBlock(
    advice && `Next: ${advice}`,
    Math.max(1, layout.width - start),
  );
  return stack(
    [
      renderContent(message, layout),
      renderContent(details, layout),
      keyValue({ entries: facts }, layout),
      first ? [color(COLORS.accent, pointer) + first, ...indent(rest, start)] : [],
    ],
    layout,
  );
}

/** Success has the frame of the brand. Its symbol and its words say that it is one. */
const frameColorOf = tone => (tone.color === COLORS.success ? COLORS.accent : tone.color);

/** @returns {string[]} */
function resultPanel({ tone, label, state }, props, layout) {
  const title = cleanLine(props.title);
  return drawFrame(
    {
      prefix: `${layout.glyphs[tone.glyph]} ${label}${title && separatorOf(layout)}`,
      title,
      titleColor: tone.color,
      lineColor: frameColorOf(tone),
      kern: props.kern === true ? state : props.kern,
      render: inner => drawResult(props, inner),
    },
    layout,
  );
}

/**
 * In all result panels, `kern: true` shows KERN in the state of the result.
 * @typedef {Result & { kern?: boolean | Kern }} PanelResult
 */

/** @param {PanelResult} props */
const successPanel = (props, layout = createLayout()) =>
  resultPanel({ tone: toneOf('success'), label: 'SUCCESS', state: 'success' }, props, layout);

/** @param {PanelResult} props */
const warningPanel = (props, layout = createLayout()) =>
  resultPanel({ tone: toneOf('warning'), label: 'WARNING', state: 'warning' }, props, layout);

/** @param {PanelResult} props */
const errorPanel = (props, layout = createLayout()) =>
  resultPanel({ tone: toneOf('error'), label: 'ERROR', state: 'error' }, props, layout);

/**
 * The end of an operation.
 * @param {PanelResult & { hasWarnings?: boolean }} props
 */
const completionPanel = (props, layout = createLayout()) =>
  props.hasWarnings
    ? resultPanel(
        { tone: toneOf('warning'), label: 'COMPLETED WITH WARNINGS', state: 'warning' },
        props,
        layout,
      )
    : resultPanel({ tone: toneOf('success'), label: 'COMPLETED', state: 'success' }, props, layout);

/** @param {PanelResult} props */
const cancellationPanel = (props, layout = createLayout()) =>
  resultPanel(
    { tone: toneOfStatus('cancelled'), label: 'CANCELLED', state: 'idle' },
    props,
    layout,
  );

const ENDINGS = ['completed', 'warning', 'failed', 'cancelled'];

/**
 * How an operation ended, without a frame.
 *
 * @param {Result & { status: string }} props The status is 'completed', 'warning', 'failed' or
 *   'cancelled'
 * @returns {string[]}
 */
function completionSummary(props, layout = createLayout()) {
  const { title, status } = props;
  if (!ENDINGS.includes(status)) throw new TypeError(`Not the end of an operation: ${status}`);
  return [
    ...titleWithBadge({ title, status }, layout),
    ...indent(drawResult(props, inset(layout, SPACING.indent))),
  ];
}

module.exports = {
  drawBox,
  insideOf,
  ruleOf,
  panel,
  successPanel,
  warningPanel,
  errorPanel,
  completionPanel,
  cancellationPanel,
  completionSummary,
};
