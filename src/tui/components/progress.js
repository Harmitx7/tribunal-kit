'use strict';

/** How far an operation is. A bar is filled only by a total that the caller knows. */

const {
  COLORS,
  PROGRESS,
  SPACING,
  bold,
  color,
  padText,
  truncateText,
  visibleWidth,
} = require('../theme');
const { readProgress, describeProgress } = require('../progress-text');
const { statusBadge, toneOfStatus } = require('./badge');
const { cleanLine, cleanText, joinParts, muted, shorten, wrapBlock } = require('./content');
const { createLayout, indent, inset, widestOf } = require('./layout');
const { besideKern, kernPrefix } = require('./mascot');

/** @typedef {import('./layout').Layout} Layout */
/** @typedef {import('../progress-text').Progress} Progress */

const GUTTER = ' '.repeat(SPACING.gutter);
const UNKNOWN = 'total unknown';
/** Below this the columns of a list of steps are too narrow to read. */
const MIN_STEP_COLUMNS = 40;

/** How many segments fit. None when they would be too few to show anything. */
function segmentsFor(wanted, layout) {
  const room = Math.floor((layout.width + 1) / (PROGRESS.segmentWidth + 1));
  return room >= Math.min(wanted, PROGRESS.minSegments) ? Math.min(wanted, room) : 0;
}

/** @param {(index: number) => boolean} isFilled */
function drawSegments(count, isFilled, fill, layout) {
  const { barFill, barEmpty } = layout.glyphs;
  return Array.from({ length: count }, (_, index) =>
    isFilled(index)
      ? color(fill, barFill.repeat(PROGRESS.segmentWidth))
      : color(COLORS.textMuted, barEmpty.repeat(PROGRESS.segmentWidth)),
  ).join(' ');
}

/**
 * Label, bar and figure on one line, or the bar below the other two.
 *
 * @param {{ label?: string, labelWidth?: number, bar: string, figure: string }} parts
 * @param {Layout} layout
 * @returns {string[]}
 */
function placeBar({ label, labelWidth = 0, bar, figure }, layout) {
  const name = cleanLine(label);
  const start = name || labelWidth ? padText(name, labelWidth) + GUTTER : '';
  const text = muted(figure);
  const line = start + (bar ? bar + GUTTER : '') + text;
  if (visibleWidth(line) <= layout.width) return [line];

  const room = layout.width - visibleWidth(figure) - SPACING.gutter;
  const bars = bar ? [bar] : [];
  if (!name) return [truncateText(text, layout.width), ...bars];
  if (room < Math.min(visibleWidth(name), PROGRESS.minLabelWidth)) {
    return [shorten(name, layout.width), ...wrapBlock(figure, layout.width).map(muted), ...bars];
  }
  return [padText(shorten(name, room), room) + GUTTER + text, ...bars];
}

/**
 * Build  ██ ██ ██ ░░ ░░ ░░ ░░ ░░ ░░ ░░  12 of 40 files (30%)
 *
 * Without a total that is known, this is an indeterminate progress.
 *
 * @param {object} props
 * @param {string} [props.label]
 * @param {Progress} [props.progress]
 * @param {number} [props.labelWidth] Lines up the bars of several operations
 * @param {number} [props.tick] See indeterminateProgress
 * @returns {string[]}
 */
function segmentedProgress(props, layout = createLayout()) {
  const known = readProgress(props.progress);
  if (!known || known.total === null) return indeterminateProgress(props, layout);

  const { current, total } = known;
  const count = segmentsFor(Math.min(PROGRESS.segments, Math.ceil(total)), layout);
  const filled = Math.floor((current * count) / total);
  const fill = current === total ? COLORS.success : COLORS.accent;
  const bar = drawSegments(count, index => index < filled, fill, layout);
  return placeBar({ ...props, bar, figure: describeProgress(props.progress) }, layout);
}

/**
 * Index  ░░ ░░ ██ ░░ ░░ ░░ ░░ ░░ ░░ ░░  7 files so far
 *
 * A segment is lit only while `tick` is given, because it says that something is going on.
 *
 * @param {object} props
 * @param {string} [props.label]
 * @param {Progress} [props.progress] For the count
 * @param {number} [props.labelWidth]
 * @param {number} [props.tick] From the scheduler. Has no effect where nothing may move
 * @returns {string[]}
 */
function indeterminateProgress(props, layout = createLayout()) {
  const { progress, tick } = props;
  const figure = describeProgress({ ...progress, total: null }) || UNKNOWN;
  const count = segmentsFor(PROGRESS.segments, layout);
  const lit = layout.canAnimate && Number.isInteger(tick) ? tick % count : -1;
  const bar = drawSegments(count, index => index === lit, COLORS.accent, layout);
  return placeBar({ ...props, bar, figure }, layout);
}

/** @typedef {{ label: string, status: string, detail?: string }} Step */

const DONE = ['completed', 'passed', 'warning'];
const STILL = [...DONE, 'pending', 'cancelled'];

/** The step to look at: the one that failed, or else the one that is going on. */
function currentStep(steps) {
  const failed = steps.findIndex(step => step.status === 'failed');
  return failed >= 0 ? failed : steps.findIndex(step => !STILL.includes(step.status));
}

/** The status that describes all steps, when none is going on. */
function overallStatus(steps, done) {
  if (done === steps.length) {
    return steps.some(step => step.status === 'warning') ? 'warning' : 'completed';
  }
  return steps.some(step => step.status === 'cancelled') ? 'cancelled' : 'pending';
}

function summarizeSteps(steps, layout) {
  // Only one status is shown here, but a wrong one is a mistake at every width.
  steps.forEach(step => toneOfStatus(step.status));

  const index = currentStep(steps);
  const done = steps.filter(step => DONE.includes(step.status)).length;
  const status = index >= 0 ? steps[index].status : overallStatus(steps, done);
  const text =
    index >= 0
      ? joinParts(
          [`Step ${index + 1} of ${steps.length}`, cleanLine(steps[index].label), status],
          layout,
        )
      : `${done} of ${steps.length} steps completed`;

  const tone = toneOfStatus(status);
  const [first, ...rest] = wrapBlock(text, Math.max(1, layout.width - 2));
  return [`${color(tone.color, layout.glyphs[tone.glyph])} ${first}`, ...indent(rest, 2)];
}

/**
 * ✔ Scan   completed
 * ▸ Build  running    src/index.js
 * ○ Test   pending
 *
 * The compact mode shows one line: "▸ Step 2 of 3 · Build · running". The standard mode shows
 * the details of the steps that are going on, and the expanded mode those of all steps.
 *
 * @param {object} props
 * @param {readonly Step[]} props.steps With the statuses of the activity layer
 * @returns {string[]}
 */
function stepIndicator({ steps }, layout = createLayout()) {
  if (!steps.length) return [];
  if (layout.isCompact || layout.width < MIN_STEP_COLUMNS) return summarizeSteps(steps, layout);

  const labels = steps.map(step => cleanLine(step.label));
  const labelWidth = Math.min(widestOf(labels), Math.floor(layout.width / 2));
  const statusWidth = widestOf(steps.map(step => step.status));
  return steps.map(({ status, detail }, index) => {
    const tone = toneOfStatus(status);
    const label = shorten(labels[index], labelWidth);
    const start = `${color(tone.color, layout.glyphs[tone.glyph])} ${padText(label, labelWidth)}`;
    const isShown = layout.isExpanded || !STILL.includes(status);
    const more = isShown ? cleanLine(detail) : '';
    if (!more) return start + GUTTER + color(tone.color, status);

    const room = layout.width - (2 + labelWidth + statusWidth + 2 * SPACING.gutter);
    const state = color(tone.color, padText(status, statusWidth));
    return start + GUTTER + state + GUTTER + muted(shorten(more, room));
  });
}

/**
 * What is going on now: a badge with the title, the detail, and the progress when there is one.
 *
 * @param {object} props
 * @param {string} props.title
 * @param {string} [props.status] Defaults to 'running'
 * @param {string} [props.detail]
 * @param {Progress} [props.progress]
 * @param {number} [props.tick]
 * @param {import('./mascot').Kern} [props.kern]
 * @returns {string[]}
 */
function currentOperation(props, layout = createLayout()) {
  const { title, status = 'running', detail, progress, tick, kern } = props;
  const render = room => {
    const prefix = layout.isCompact ? kernPrefix(kern, room) : '';
    const more = room.isCompact
      ? [shorten(cleanLine(detail), room.width)].filter(Boolean)
      : wrapBlock(cleanText(detail), room.width);
    return [
      ...titleWithBadge({ title, status, prefix }, room),
      ...more.map(muted),
      ...(progress ? segmentedProgress({ progress, tick }, room) : []),
    ];
  };
  return layout.isCompact ? render(layout) : besideKern(kern, layout, render);
}

/** [▸ RUNNING] Title, or the title below its badge when one line is too short for both. */
function titleWithBadge({ title, status, prefix = '' }, layout) {
  const label = prefix + statusBadge({ status }, inset(layout, visibleWidth(prefix)));
  const text = cleanLine(title);
  const room = layout.width - visibleWidth(label) - 1;
  if (visibleWidth(text) <= room) return [text ? `${label} ${bold(text)}` : label];
  return [label, ...wrapBlock(text, layout.width).map(bold)];
}

module.exports = {
  segmentedProgress,
  indeterminateProgress,
  stepIndicator,
  currentOperation,
  titleWithBadge,
};
