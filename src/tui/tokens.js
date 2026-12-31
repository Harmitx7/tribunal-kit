'use strict';

/**
 * Design tokens of the terminal interface. This file holds values only; theme.js decides how
 * a terminal shows them. The web design system in DESIGN.md is separate.
 */

const RGB = {
  // Pro-Max Deep Dark Theme
  SLATE_950: [9, 9, 11],
  SLATE_900: [15, 15, 20],
  SLATE_800: [28, 28, 35],
  SLATE_700: [45, 45, 55],

  ZINC_600: [82, 82, 91],
  ZINC_500: [113, 113, 122],
  ZINC_400: [161, 161, 170],
  ZINC_200: [228, 228, 231],
  WHITE: [250, 250, 250],
  PURE_WHITE: [255, 255, 255],

  // Surfaces of the terminal interface, neutral so that only the accent has a hue
  CANVAS: [12, 12, 12],
  CARD: [23, 23, 23],
  LINE: [56, 56, 56],

  // Tribunal Crimson, the terminal accent (#ED254E)
  CRIMSON: [237, 37, 78],
  CRIMSON_TINT: [255, 205, 214],

  // Accents
  FLAME: [225, 75, 45], // Punchier Orange-Red
  FLAME_MUTED: [180, 60, 40],
  FLAME_VERMILION: [255, 51, 0], // Kinetic Neo-Brutalist Flame
  CORAL_BRIGHT: [245, 120, 95],
  AMBER: [245, 158, 11],
  GOLD: [255, 215, 0],

  // Industrial & Surface (DESIGN.md Neo-Brutalist alignment)
  INK_VOID: [6, 7, 9],
  INK_CHARCOAL: [14, 17, 23],
  INK_SURFACE: [20, 24, 34],
  INK_BORDER: [34, 38, 52],
  TAPE_STEEL: [138, 146, 163],
  TAPE_SILVER: [212, 216, 224],

  // Status
  EMERALD: [35, 195, 105], // Sharper Green
  EMERALD_DIM: [20, 90, 50],
  CYAN: [56, 189, 248],
  ROSE: [244, 63, 94],
  VERMILION: [255, 110, 64], // Errors: ROSE cannot be told apart from CRIMSON
  PURPLE: [168, 85, 247],
};

/** What a colour is for. Components use these names, so the palette can change in one place. */
const COLORS = Object.freeze({
  accent: RGB.CRIMSON,
  accentTint: RGB.CRIMSON_TINT,
  onAccent: RGB.PURE_WHITE,

  background: RGB.CANVAS,
  surface: RGB.CARD,
  border: RGB.LINE,

  text: RGB.WHITE,
  textSecondary: RGB.ZINC_400,
  textMuted: RGB.ZINC_500,
  label: RGB.ZINC_200,

  success: RGB.EMERALD,
  warning: RGB.AMBER,
  error: RGB.VERMILION,
  info: RGB.CYAN,
});

/** Typography: a terminal has one font, so a role is a colour and a weight. */
const EMPHASIS = Object.freeze({
  brand: { color: COLORS.onAccent, background: COLORS.accent, bold: true },
  title: { color: COLORS.text, bold: true },
  value: { color: COLORS.text, bold: true },
  label: { color: COLORS.label },
  subtitle: { color: COLORS.textSecondary },
});

/** Columns of space. */
const SPACING = Object.freeze({
  indent: 2, // before every line
  padding: 1, // between a border and its content
  gutter: 2, // between things on one line
  tab: 2, // what a tab becomes
});

const PANEL = Object.freeze({
  maxWidth: 100,
  minWidth: 5, // borders, padding and one character
  minTitleWidth: 12, // below this the accessory gives way to the title
});

/** Layout modes, by the columns of the terminal. */
const LAYOUT = Object.freeze({
  standardFrom: 60,
  expandedFrom: 110,
});

const PROGRESS = Object.freeze({
  barWidth: 30,
  minBarWidth: 5,
  labelWidth: 15,
  minLabelWidth: 8, // below this the bar gives way to the label
  percentWidth: 5,
  segments: 10,
  segmentWidth: 2,
  minSegments: 5, // fewer than this say less than the text beside them
});

/** Milliseconds, and how things move. motion.js turns these into values. */
const MOTION = Object.freeze({
  quick: 160, // a change of state, such as a step that is done
  base: 240, // something that appears
  slow: 420, // something that fills or counts
  stagger: 60, // between neighbours that appear one after the other
  /** The most that a command may wait for the picture of its end. */
  settle: 900,
  /** x1, y1, x2, y2 of a cubic Bézier curve. */
  curves: Object.freeze({ enter: [0.16, 1, 0.3, 1], move: [0.4, 0, 0.2, 1] }),
  /** Of a mass of 1. The progress has no overshoot: it would show more than was done. */
  springs: Object.freeze({
    progress: Object.freeze({ stiffness: 484, damping: 44 }),
    meter: Object.freeze({ stiffness: 260, damping: 22 }),
  }),
});

const UTF8_GLYPHS = {
  bullet: '⏺',
  success: '✔',
  failure: '✖',
  warning: '⚠',
  branch: '⎿',
  treeMid: '├──',
  treeEnd: '└──',
  chevron: '❯',
  diamond: '◆',
  star: '✦',
  boxTl: '╭',
  boxTr: '╮',
  boxBl: '╰',
  boxBr: '╯',
  boxH: '─',
  boxV: '│',
  teeL: '├',
  teeR: '┤',
  cross: '┼',
  dot: '·',
  check: '[✔]',
  uncheck: '[ ]',
  barEmpty: '░',
  barFill: '█',
  pointer: '➜',
  marker: '▸',
  info: 'ℹ',
  pending: '○',
  waiting: '⏸',
  blocked: '■',
  retrying: '⟳',
  cancelled: '⊘',
  arrowUp: '↑',
  arrowDown: '↓',
  tick: '✓',
  barTick: '▌',
  meter: '━',
};

const ASCII_GLYPHS = {
  bullet: '*',
  success: '+',
  failure: 'x',
  warning: '!',
  branch: '\\-',
  treeMid: '|--',
  treeEnd: '`--',
  chevron: '>',
  diamond: '*',
  star: '*',
  boxTl: '+',
  boxTr: '+',
  boxBl: '+',
  boxBr: '+',
  boxH: '-',
  boxV: '|',
  teeL: '+',
  teeR: '+',
  cross: '+',
  dot: '.',
  check: '[x]',
  uncheck: '[ ]',
  barEmpty: '-',
  barFill: '=',
  pointer: '->',
  marker: '>',
  info: 'i',
  pending: 'o',
  waiting: '~',
  blocked: '#',
  retrying: '%',
  cancelled: '-',
  arrowUp: '^',
  arrowDown: 'v',
  tick: '+',
  barTick: '|',
  meter: '=',
};

module.exports = {
  RGB,
  COLORS,
  EMPHASIS,
  SPACING,
  PANEL,
  LAYOUT,
  PROGRESS,
  MOTION,
  UTF8_GLYPHS,
  ASCII_GLYPHS,
};
