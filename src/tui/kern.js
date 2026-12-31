'use strict';

/**
 * KERN, the guardian of the kit: how it looks, and which state the events of an operation put
 * it in. Nothing here prints or keeps time; see kern-view.js for that.
 *
 * docs/tui/KERN_ANIMATION.md explains the states and the events.
 */

const { EVENT_TYPES, LIFECYCLE_STATES } = require('../activity/types');
const { drawPixels, inkRow } = require('./pixels');
const { COLORS, isUtf8 } = require('./theme');

const KERN_STATES = Object.freeze({
  IDLE: 'idle',
  SCANNING: 'scanning',
  THINKING: 'thinking',
  WORKING: 'working',
  SUCCESS: 'success',
  WARNING: 'warning',
  ERROR: 'error',
});

// ── Drawing ──────────────────────────────────────────────────────────────────

/**
 * KERN is drawn in pixels, two in each character: `#` is the hood, `o` an eye, and `.` nothing.
 * The face is a hole in the hood, so no character needs a background, and without colour KERN
 * looks the same.
 */
const HOOD = [
  '....#####....',
  '...#######...',
  '..#########..',
  '.###########.',
  '.##.......##.',
  '###.......###',
  '###.......###',
  '###.......###',
  '.###.....###.',
  '..#########..',
];
/** Where the eyes are drawn. */
const FACE = { row: 4, column: 3 };

const LEGS = {
  stand: ['...##...##...', '..###...###..', '.###.....###.'],
  left: ['..###...##...', '........###..', '.........###.'],
  right: ['...##...###..', '..###........', '.###.........'],
};

const EYES = {
  open: ['.......', '.o...o.', '.o...o.'],
  blink: ['.......', '.......', '.o...o.'],
  left: ['.......', 'o...o..', 'o...o..'],
  right: ['.......', '..o...o', '..o...o'],
  up: ['.o...o.', '.o...o.', '.......'],
  wide: ['.o...o.', '.o...o.', '.o...o.'],
  cross: ['.......', '.o...o.', '..o.o..', '.o...o.'],
  shut: ['.......', '.......', 'oo...oo'],
};

/** The same in ASCII, where a character has no halves. */
const ASCII_HOOD = [
  '    .###.    ',
  '  .#######.  ',
  ' ##       ## ',
  '###EEEEEEE###',
  ' ########### ',
];
const ASCII_LEGS = {
  stand: ['  ##     ##  ', ' ###     ### '],
  left: [' ###     ##  ', '         ### '],
  right: ['  ##     ### ', ' ###         '],
};
const ASCII_EYES = {
  open: ' o   o ',
  blink: ' -   - ',
  left: 'o   o  ',
  right: '  o   o',
  up: ' "   " ',
  wide: ' O   O ',
  cross: ' x   x ',
  shut: ' _   _ ',
};

/** KERN in one row: the sides of the hood, and the eyes between them. */
const COMPACT_EYES = {
  open: { unicode: '▀ ▀', ascii: 'o o' },
  blink: { unicode: '▁ ▁', ascii: '- -' },
  left: { unicode: '▀▀ ', ascii: 'oo ' },
  right: { unicode: ' ▀▀', ascii: ' oo' },
  up: { unicode: '▘ ▘', ascii: '" "' },
  wide: { unicode: '█ █', ascii: 'O O' },
  cross: { unicode: '▚ ▞', ascii: 'x x' },
  shut: { unicode: '▄ ▄', ascii: '_ _' },
};
const COMPACT_HOOD = { unicode: '▟▙', ascii: '[]' };

const still = eyes => ({ frames: [[eyes, 'stand']] });

/**
 * What KERN does in each state: eyes and legs of every frame. A state with one frame stands
 * still. `ticks` is how long a frame stays, in tenths of a second.
 */
const POSES = {
  idle: { light: COLORS.textMuted, ...still('shut') },
  scanning: {
    ticks: 2,
    frames: [
      ['left', 'stand'],
      ['open', 'stand'],
      ['right', 'stand'],
      ['open', 'stand'],
    ],
  },
  thinking: {
    ticks: 3,
    frames: [
      ['up', 'stand'],
      ['up', 'stand'],
      ['up', 'stand'],
      ['blink', 'stand'],
    ],
  },
  working: {
    ticks: 2,
    frames: [
      ['right', 'left'],
      ['right', 'right'],
      ['open', 'left'],
      ['open', 'right'],
      ['blink', 'left'],
      ['open', 'right'],
    ],
  },
  success: still('open'),
  warning: { light: COLORS.warning, ...still('wide') },
  error: { light: COLORS.error, ...still('cross') },
};

const SIZES = ['full', 'compact'];
const own = (object, key) =>
  Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined;

/** The hood with its eyes and legs. The last row is empty, because two make one of text. */
function drawBody(eyes, legs, light) {
  const pixels = [...HOOD, ...LEGS[legs], '.'.repeat(HOOD[0].length)].map(row => Array.from(row));
  EYES[eyes].forEach((row, y) =>
    Array.from(row).forEach((pixel, x) => {
      if (pixel === 'o') pixels[FACE.row + y][FACE.column + x] = pixel;
    }),
  );
  return drawPixels(
    pixels.map(row => row.join('')),
    pixel => (pixel === 'o' ? light : COLORS.accent),
  );
}

/** Characters between those of the hood are eyes. */
function drawCharacters(rows, light) {
  return rows.map(([row, eyes]) => {
    const cells = Array.from(row);
    const inks = cells.map(() => COLORS.accent);
    const first = cells.indexOf('E');
    if (first >= 0) {
      Array.from(eyes).forEach((eye, index) => {
        cells[first + index] = eye;
        inks[first + index] = light;
      });
    }
    return inkRow(cells, inks);
  });
}

function drawFrame([eyes, legs], light, size, unicode) {
  if (size === 'compact') {
    const charset = unicode ? 'unicode' : 'ascii';
    const [left, right] = COMPACT_HOOD[charset];
    return drawCharacters([[`${left}EEE${right}`, COMPACT_EYES[eyes][charset]]], light);
  }
  if (unicode) return drawBody(eyes, legs, light);
  const rows = [...ASCII_HOOD, ...ASCII_LEGS[legs]];
  return drawCharacters(
    rows.map(row => [row, ASCII_EYES[eyes]]),
    light,
  );
}

const drawn = new Map();

/**
 * KERN as lines of text. The same frame is the same array, so a caller can see that nothing
 * changed without comparing text.
 *
 * @param {object} options
 * @param {string} options.state One of KERN_STATES
 * @param {number} [options.tick] Tenths of a second in this state. Leave it out for a still picture
 * @param {'full' | 'compact'} [options.size]
 * @param {boolean} [options.unicode] Defaults to what the terminal can show
 * @returns {readonly string[]}
 */
function renderKern({ state, tick = 0, size = 'full', unicode = isUtf8 }) {
  const pose = own(POSES, state);
  if (!pose) throw new TypeError(`Unknown KERN state: ${state}`);
  if (!SIZES.includes(size)) throw new TypeError(`Unknown KERN size: ${size}`);

  const { frames, ticks = 1, light = COLORS.onAccent } = pose;
  const frame = frames[Math.floor(tick / ticks) % frames.length];
  const key = `${frame} ${light} ${size} ${unicode}`;
  let lines = drawn.get(key);
  if (!lines) {
    lines = Object.freeze(drawFrame(frame, light, size, unicode));
    drawn.set(key, lines);
  }
  return lines;
}

/** Whether a state has more than one frame. */
function isMoving(state) {
  const pose = own(POSES, state);
  return Boolean(pose) && pose.frames.length > 1;
}

// ── Events ───────────────────────────────────────────────────────────────────

/** The state that each event of the activity layer asks for. null leaves KERN as it is. */
const EVENT_STATES = Object.freeze({
  [EVENT_TYPES.OPERATION_STARTED]: KERN_STATES.WORKING,
  [EVENT_TYPES.EVIDENCE_COLLECTING]: KERN_STATES.SCANNING,
  [EVENT_TYPES.ANALYSIS_STARTED]: KERN_STATES.THINKING,
  [EVENT_TYPES.ANALYSIS_IN_PROGRESS]: KERN_STATES.THINKING,
  [EVENT_TYPES.TOOL_EXECUTION_STARTED]: KERN_STATES.WORKING,
  [EVENT_TYPES.TOOL_EXECUTING]: KERN_STATES.WORKING,
  [EVENT_TYPES.TESTS_RUNNING]: KERN_STATES.WORKING,
  [EVENT_TYPES.PROGRESS_UPDATED]: KERN_STATES.WORKING,
  [EVENT_TYPES.PROGRESS_BATCH]: KERN_STATES.WORKING,
  [EVENT_TYPES.RETRY_STARTED]: KERN_STATES.WORKING,
  [EVENT_TYPES.RETRY_IN_PROGRESS]: KERN_STATES.WORKING,

  // The operation stands still, so an animation would claim work that nobody sees.
  [EVENT_TYPES.APPROVAL_REQUIRED]: KERN_STATES.WARNING,
  [EVENT_TYPES.HUMAN_APPROVAL_REQUIRED]: KERN_STATES.WARNING,
  [EVENT_TYPES.OPERATION_BLOCKED]: KERN_STATES.WARNING,
  [EVENT_TYPES.STALL_SUSPECTED]: KERN_STATES.WARNING,

  // These four depend on the operation, see handle().
  [EVENT_TYPES.WARNING_DETECTED]: KERN_STATES.WARNING,
  [EVENT_TYPES.VALIDATION_FAILED]: KERN_STATES.ERROR,
  [EVENT_TYPES.OPERATION_COMPLETED]: KERN_STATES.SUCCESS,
  [EVENT_TYPES.OPERATION_CANCELLED]: KERN_STATES.IDLE,

  [EVENT_TYPES.AGENT_ACTIVATED]: null,
  [EVENT_TYPES.SKILL_ACTIVATED]: null,
  [EVENT_TYPES.EVIDENCE_COLLECTED]: null,
  [EVENT_TYPES.VALIDATION_PASSED]: null,
});

/**
 * Events that only the followed operation can use, because they are about how it ends.
 * @type {Set<string>}
 */
const OUTCOMES = new Set([
  EVENT_TYPES.OPERATION_COMPLETED,
  EVENT_TYPES.OPERATION_CANCELLED,
  EVENT_TYPES.VALIDATION_FAILED,
]);

/** @type {Set<string>} */
const RETRIES = new Set([EVENT_TYPES.RETRY_STARTED, EVENT_TYPES.RETRY_IN_PROGRESS]);

/**
 * Follows one operation. It never throws: a display must not break the work that it shows.
 * Once the operation has ended, only a retry of a failure or another operation begins again.
 */
class KernStateMachine {
  /** @param {{ operationId?: string }} [options] Follow this operation and no other */
  constructor({ operationId } = {}) {
    this.isPinned = Boolean(operationId);
    this._begin(operationId);
  }

  _begin(operationId) {
    this.operationId = operationId || null;
    this.state = KERN_STATES.IDLE;
    this.isFinal = false;
    this.warnings = 0;
    /** The last event that KERN shows. Ignored events are not among them. */
    this.event = null;
  }

  /**
   * @param {{ eventType: string, operationId?: string }} event From the activity layer
   * @param {string | null} [operationStatus] Status of the operation. A failed check looks the
   *   same whether the operation goes on or not, and only this tells them apart.
   * @returns {boolean} Whether the state changed
   */
  handle(event, operationStatus) {
    const type = event && event.eventType;
    const asked = own(EVENT_STATES, type);
    if (asked === undefined) return false;

    const isOther = Boolean(
      event.operationId && this.operationId && event.operationId !== this.operationId,
    );
    if (this.isFinal) {
      const isRetry = this.state === KERN_STATES.ERROR && !isOther && RETRIES.has(type);
      const isNew = type === EVENT_TYPES.OPERATION_STARTED && !this.isPinned && isOther;
      if (isNew) this._begin(event.operationId);
      else if (!isRetry) return false;
    }
    if (isOther && OUTCOMES.has(type)) return false;
    if (!this.operationId) this.operationId = event.operationId || null;

    switch (type) {
      case EVENT_TYPES.WARNING_DETECTED:
        this.warnings++;
        // A warning does not stop the work, so it does not hide it either.
        return this.state === KERN_STATES.IDLE && this._enter(asked, false, event);
      case EVENT_TYPES.VALIDATION_FAILED:
        return this._enter(asked, operationStatus === LIFECYCLE_STATES.FAILED, event);
      case EVENT_TYPES.OPERATION_COMPLETED:
        return this._enter(this.warnings ? KERN_STATES.WARNING : asked, true, event);
      case EVENT_TYPES.OPERATION_CANCELLED:
        return this._enter(asked, true, event);
      default:
        return asked !== null && this._enter(asked, false, event);
    }
  }

  _enter(state, isFinal, event) {
    this.event = event;
    if (state === this.state && isFinal === this.isFinal) return false;
    this.state = state;
    this.isFinal = isFinal;
    return true;
  }
}

module.exports = {
  KERN_STATES,
  EVENT_STATES,
  KernStateMachine,
  renderKern,
  isMoving,
};
