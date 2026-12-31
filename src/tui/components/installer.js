'use strict';

/**
 * The panels of an installation: how far it is, what was installed, and what to do next.
 *
 * Like all components these are pure. What moves comes in as numbers between 0 and 1, and
 * without them everything is drawn as it is at the end. install-view.js calculates them.
 */

const { COLORS, SPACING, color, paint, truncateText, visibleWidth } = require('../theme');
const { clamp, mixColor } = require('../motion');
const { inkRow } = require('../pixels');
const { cleanLine, cleanText, shorten, wrapBlock } = require('./content');
const { createLayout, inset } = require('./layout');
const { drawBox, insideOf, ruleOf } = require('./panel');
const { keyValue } = require('./text-block');

/** @typedef {import('./layout').Layout} Layout */

/** Below this a frame takes more than it gives. */
const FRAMED_FROM = 44;
/** A card needs this much beside its frame. */
const MIN_CARD = 12;
const CARD_GAP = 1;
/** The least that is left for the name of a step, with its symbol and the space after it. */
const MIN_LABEL = 8;
/** The light that goes along a bar without a total, as a part of the bar. */
const RUNNER = 0.2;

const SPINNER = {
  unicode: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'],
  ascii: ['|', '/', '-', '\\'],
};

/** A colour that is not there yet, or not quite. */
const faded = (rgb, shown = 1) => (shown >= 1 ? rgb : mixColor(COLORS.background, rgb, shown));
const ink = (rgb, text, shown) => (text ? color(faded(rgb, shown), text) : '');
const strong = (rgb, text, shown) => paint({ color: faded(rgb, shown), bold: true }, text);

const isFramed = layout => layout.width >= FRAMED_FROM;
const roomOf = layout => (isFramed(layout) ? insideOf(layout) : layout);

/** Without a frame the parts of the screen are kept apart by an empty line. */
const frame = (lines, layout, lineColor) =>
  isFramed(layout) ? drawBox(lines, layout, lineColor) : [...lines, ''];

/** Two texts at both ends of a line. The left one is already short enough. */
const spread = (left, right, width) =>
  left + ' '.repeat(Math.max(1, width - visibleWidth(left) - visibleWidth(right))) + right;

/** How a panel looks for each state of what it shows. */
const LOOKS = {
  running: { glyph: 'diamond', mark: COLORS.accent, line: COLORS.border, bar: COLORS.accent },
  completed: { glyph: 'diamond', mark: COLORS.accent, line: COLORS.border, bar: COLORS.accent },
  warning: { glyph: 'warning', mark: COLORS.warning, line: COLORS.warning, bar: COLORS.accent },
  failed: { glyph: 'failure', mark: COLORS.error, line: COLORS.error, bar: COLORS.error },
  cancelled: {
    glyph: 'cancelled',
    mark: COLORS.textSecondary,
    line: COLORS.border,
    bar: COLORS.textMuted,
  },
};

/** What stands at the right of a step. The words are there because colour is not enough. */
const STEP_LOOKS = {
  pending: { glyph: 'dot', color: COLORS.textMuted, label: COLORS.textSecondary, word: '' },
  running: { color: COLORS.accent, label: COLORS.text, word: 'Running' },
  retrying: { color: COLORS.warning, label: COLORS.text, word: 'Retrying' },
  completed: { glyph: 'tick', color: COLORS.success, label: COLORS.text, word: 'Done' },
  failed: { glyph: 'failure', color: COLORS.error, label: COLORS.text, word: 'Failed' },
  cancelled: {
    glyph: 'cancelled',
    color: COLORS.textSecondary,
    label: COLORS.textSecondary,
    word: 'Cancelled',
  },
};

/**
 * ▌▌▌▌▌▌▌▌▌▌▌▌▌·········
 *
 * What is filled has another symbol than what is not, so the bar can be read without colour.
 *
 * @param {object} props
 * @param {number | null} props.share From 0 to 1, or null when nobody knows the total
 * @param {readonly number[]} props.fill
 * @param {number | null} [props.runner] Where the light of a bar without a total is, from 0 to 1
 * @param {boolean} [props.isLit] The end of the bar is brighter while it grows
 * @param {Layout} layout
 */
function segmentBar({ share, fill, runner = null, isLit = false }, layout) {
  const { width, glyphs } = layout;
  const levelAt = column => {
    if (share !== null) return clamp(share * width - column);
    if (runner === null) return 0;
    return clamp(1 - Math.abs(column - runner * (width - 1)) / (width * RUNNER * 0.5));
  };
  const head = isLit && share !== null && share < 1 ? Math.ceil(share * width) - 1 : -1;
  const cells = [];
  const inks = [];
  for (let column = 0; column < width; column++) {
    // Quarters: enough to look smooth, and few enough for neighbours to share an escape sequence.
    const level = Math.floor(levelAt(column) * 4 + 1e-6) / 4;
    cells.push(level > 0 ? glyphs.barTick : glyphs.dot);
    const shade = level > 0 ? mixColor(COLORS.border, fill, level) : COLORS.textMuted;
    inks.push(column === head && level > 0 ? mixColor(shade, COLORS.accentTint, 0.6) : shade);
  }
  return inkRow(cells, inks);
}

/**
 * @typedef {object} InstallStep
 * @property {string} label
 * @property {string} status 'pending', 'running', 'retrying', 'completed', 'failed', 'cancelled'
 * @property {string} [detail]
 * @property {number} [flash] From 1, when the status has just changed, to 0
 * @property {number} [shown] From 0 to 1
 */

/** @param {InstallStep} step */
function stepLine({ label, status, detail, flash = 0, shown = 1 }, spinner, layout) {
  const look = STEP_LOOKS[status];
  if (!look) throw new TypeError(`Unknown status of a step: ${status}`);
  const bright = rgb => mixColor(rgb, COLORS.onAccent, flash * 0.7);
  const frames = SPINNER[layout.unicode ? 'unicode' : 'ascii'];
  const glyph = look.glyph ? layout.glyphs[look.glyph] : frames[spinner % frames.length];

  const { width } = layout;
  // The symbol says the same, so the word gives way to the name of the step.
  const word = width >= look.word.length + MIN_LABEL ? look.word : '';
  const labelRoom = Math.max(1, width - 2 - (word ? word.length + 1 : 0));
  const name = shorten(cleanLine(label), labelRoom);
  const left = `${ink(bright(look.color), glyph, shown)} ${ink(look.label, name, shown)}`;
  if (!word) return left;

  const room = width - visibleWidth(left) - word.length - 2 * SPACING.gutter;
  const more = cleanLine(detail);
  const isShown = more && room >= Math.min(visibleWidth(more), 12);
  const about = isShown ? `${ink(COLORS.textSecondary, shorten(more, room), shown)}  ` : '';
  return spread(left, about + ink(bright(look.color), word, shown), width);
}

/** A problem below the steps, with its symbol before the first line. */
function noticeLines({ level, message }, layout) {
  const { glyph, tone } =
    level === 'error'
      ? { glyph: layout.glyphs.failure, tone: COLORS.error }
      : { glyph: layout.glyphs.warning, tone: COLORS.warning };
  return wrapBlock(cleanText(message), Math.max(1, layout.width - 2)).map((line, index) =>
    index ? `  ${line}` : `${color(tone, glyph)} ${line}`,
  );
}

/**
 * ╭──────────────────────────────────────╮
 * │ ◆ Installation complete         100% │
 * │                                      │
 * │ ▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌ │
 * │ 11.6 / 11.6 MB                  0.7s │
 * │ ──────────────────────────────────── │
 * │ ✓ Copy runtime       871 files  Done │
 * ╰──────────────────────────────────────╯
 *
 * @param {object} props
 * @param {string} props.title
 * @param {'running' | 'completed' | 'warning' | 'failed' | 'cancelled'} props.status
 * @param {{ share: number | null, percent: number | null, caption: string, runner?: number | null }
 *   | null} [props.progress] `share` is what the bar shows, `percent` what was really done
 * @param {string} [props.time]
 * @param {readonly InstallStep[]} [props.steps]
 * @param {readonly { level: string, message: string }[]} [props.notices]
 * @param {number} [props.spinner] Counts the pictures of the spinner
 * @param {number} [props.shown] From 0 to 1
 * @param {number} [props.pulse] Makes the frame brighter, from 0 to 1
 * @returns {string[]}
 */
function installPanel(props, layout = createLayout()) {
  const { title, status, progress, time = '', steps = [], notices = [] } = props;
  const { spinner = 0, shown = 1, pulse = 0 } = props;
  const look = LOOKS[status];
  if (!look) throw new TypeError(`Unknown status of an installation: ${status}`);
  const room = roomOf(layout);
  const { width } = room;

  const percent = progress && progress.percent !== null ? `${progress.percent}%` : '';
  const name = truncateText(cleanLine(title), Math.max(1, width - 3 - percent.length));
  const lines = [
    spread(
      `${ink(look.mark, layout.glyphs[look.glyph], shown)} ${strong(COLORS.text, name, shown)}`,
      percent && strong(look.bar, percent, shown),
      width,
    ),
  ];
  if (progress) {
    // The bar is as high as its line, so without space it would touch the title.
    if (isFramed(layout)) lines.push('');
    lines.push(segmentBar({ ...progress, fill: look.bar, isLit: status === 'running' }, room));
    const caption = truncateText(progress.caption, Math.max(1, width - time.length - 1));
    lines.push(
      spread(ink(COLORS.textSecondary, caption, shown), ink(look.bar, time, shown), width),
    );
  }
  if (steps.length) lines.push(ruleOf(room, faded(COLORS.border, shown)));
  for (const step of steps) lines.push(stepLine(step, spinner, room));
  if (notices.length) lines.push(ruleOf(room), ...notices.flatMap(each => noticeLines(each, room)));

  const line = mixColor(faded(look.line, shown), COLORS.onAccent, pulse);
  return frame(lines, layout, line);
}

/** @typedef {{ shown?: number, count?: number, meter?: number }} CardMotion */

/**
 * ╭────────────╮ ╭────────────╮
 * │ 64         │ │ 403        │
 * │ Agents     │ │ Skills     │
 * │ ━━━━━━━━━━ │ │ ━━━━━━━━━━ │
 * ╰────────────╯ ╰────────────╯
 *
 * One line for each of them when there is no room for cards beside each other.
 *
 * @param {object} props
 * @param {readonly { label: string, value: number }[]} props.metrics
 * @param {readonly CardMotion[]} [props.motion] One for each of them
 * @returns {string[]}
 */
function metricCards({ metrics, motion = [] }, layout = createLayout()) {
  if (!metrics.length) return [];
  const gaps = CARD_GAP * (metrics.length - 1);
  const width = Math.floor((layout.width - gaps) / metrics.length);
  const counted = (value, count = 1) => String(Math.floor(value * count + 1e-9));

  if (!isFramed(layout) || width - 4 < MIN_CARD) {
    const start = Math.max(...metrics.map(({ value }) => String(value).length));
    const margin = isFramed(layout) ? '  ' : '';
    const lines = metrics.map(({ label, value }, index) => {
      const { shown, count } = motion[index] || {};
      const number = strong(COLORS.accent, counted(value, count).padStart(start), shown);
      const line = `${margin}${number}  ${ink(COLORS.label, cleanLine(label), shown)}`;
      return truncateText(line, layout.width);
    });
    return margin ? lines : [...lines, ''];
  }

  // The last card takes what is left, so the cards are as wide as the panels.
  const cards = metrics.map(({ label, value }, index) => {
    const { shown = 1, count, meter = 1 } = motion[index] || {};
    const isLast = index === metrics.length - 1;
    const room = isLast ? layout.width - (width + CARD_GAP) * index : width;
    const card = inset(layout, layout.width - room);
    const inner = insideOf(card).width;
    const filled = Math.round(clamp(meter) * inner);
    return drawBox(
      [
        strong(COLORS.text, counted(value, count), shown),
        ink(COLORS.label, truncateText(cleanLine(label), inner), shown),
        ink(COLORS.accent, layout.glyphs.meter.repeat(filled), shown),
      ],
      card,
      faded(COLORS.border, shown),
    );
  });
  return cards[0].map((_, row) => cards.map(card => card[row]).join(' '.repeat(CARD_GAP)));
}

/** @typedef {{ command: string, about: string }} Command */

/** What the panel at the end is about. */
const NOTES = {
  success: { glyph: 'tick', mark: COLORS.success, title: COLORS.accent, line: COLORS.accent },
  error: { glyph: 'failure', mark: COLORS.error, title: COLORS.error, line: COLORS.error },
  neutral: { glyph: 'info', mark: COLORS.info, title: COLORS.text, line: COLORS.border },
};

/**
 * ╭──────────────────────────────────────╮
 * │ ✓ Ready to engineer.                 │
 * │   Version 9.5.1 is installed.        │
 * │                                      │
 * │ ❯ tk status        Inspect workspace │
 * ╰──────────────────────────────────────╯
 *
 * @param {object} props
 * @param {'success' | 'error' | 'neutral'} props.tone
 * @param {string} props.title May have several lines
 * @param {string} [props.message]
 * @param {readonly import('./text-block').Entry[]} [props.facts]
 * @param {readonly Command[]} [props.commands]
 * @param {number} [props.shown] From 0 to 1
 * @param {number} [props.pulse] Makes the frame brighter, from 0 to 1
 * @param {readonly number[]} [props.rows] How much is shown of each command, from 0 to 1
 * @returns {string[]}
 */
function notePanel(props, layout = createLayout()) {
  const { tone, title, message, facts = [], commands = [] } = props;
  const { shown = 1, pulse = 0, rows = [] } = props;
  const look = NOTES[tone];
  if (!look) throw new TypeError(`Unknown tone of a note: ${tone}`);
  const room = roomOf(layout);
  const { width } = room;
  const beside = inset(room, 2);

  const lines = wrapBlock(cleanText(title), beside.width).map((line, index) => {
    const mark = index ? ' ' : ink(look.mark, layout.glyphs[look.glyph], shown);
    return `${mark} ${strong(look.title, line, shown)}`;
  });
  for (const line of wrapBlock(cleanText(message), beside.width)) {
    lines.push(`  ${ink(COLORS.label, line, shown)}`);
  }
  // While these appear their place is kept, so that the panel does not grow.
  const about = keyValue({ entries: facts }, beside).map(line => (shown < 1 ? '' : `  ${line}`));
  if (about.length) lines.push('', ...about);

  if (commands.length) lines.push('');
  const texts = commands.map(({ command }) => cleanLine(command));
  const longest = Math.max(0, ...texts.map(visibleWidth));
  commands.forEach(({ about: use }, index) => {
    const row = rows[index] === undefined ? 1 : rows[index];
    const name = shorten(texts[index], width - 2);
    const left = `${ink(COLORS.accent, layout.glyphs.chevron, row)} ${strong(COLORS.text, name, row)}`;
    const text = cleanLine(use);
    const hasRoom = 2 + longest + SPACING.gutter + visibleWidth(text) <= width;
    if (hasRoom) lines.push(spread(left, ink(COLORS.label, text, row), width));
    else
      lines.push(left, ...(text ? [`  ${ink(COLORS.label, shorten(text, width - 2), row)}`] : []));
  });
  return frame(lines, layout, mixColor(faded(look.line, shown), COLORS.onAccent, pulse));
}

module.exports = { installPanel, metricCards, notePanel };
