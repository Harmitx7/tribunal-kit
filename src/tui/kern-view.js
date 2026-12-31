'use strict';

/**
 * Shows an operation with KERN: events of the activity layer go in, and pictures come out in
 * the live region, at the pace of the shared scheduler. Without animation it prints one line
 * for each step.
 *
 *   const view = followOperation(tracker);
 *   try { …the work, which reports to the tracker… } finally { view.dispose(); }
 */

const { detectCapabilities, streamColumns } = require('./capabilities');
const { KERN_STATES, KernStateMachine, renderKern, isMoving } = require('./kern');
const { LiveRegion } = require('./live-region');
const { describeProgress, readProgress } = require('./progress-text');
const { getScheduler, DEFAULT_FPS } = require('./scheduler');
const {
  ASCII_GLYPHS,
  COLORS,
  SPACING,
  UTF8_GLYPHS,
  bold,
  color,
  sanitizeTerminal,
} = require('./theme');

/** Below this there is no room for the full picture and text beside it. */
const FULL_SIZE = { columns: 40, rows: 10 };
const MAX_TEXT = 200;
/** Milliseconds of a tick of renderKern. */
const TICK = 100;

const STATE_COLORS = {
  [KERN_STATES.IDLE]: COLORS.textSecondary,
  [KERN_STATES.SUCCESS]: COLORS.success,
  [KERN_STATES.WARNING]: COLORS.warning,
  [KERN_STATES.ERROR]: COLORS.error,
};

const ACTIVE_LABELS = {
  [KERN_STATES.SCANNING]: 'Scanning',
  [KERN_STATES.THINKING]: 'Thinking',
  [KERN_STATES.WORKING]: 'Working',
  [KERN_STATES.WARNING]: 'Needs attention',
  [KERN_STATES.ERROR]: 'Check failed',
};

const BAR_WIDTH = 24;
const muted = text => color(COLORS.textSecondary, text);

/** @param {KernStateMachine} machine */
function describeState({ state, isFinal, warnings }) {
  if (!isFinal) return ACTIVE_LABELS[state];
  switch (state) {
    case KERN_STATES.SUCCESS:
      return 'Completed';
    case KERN_STATES.WARNING:
      return `Completed with ${warnings} warning${warnings === 1 ? '' : 's'}`;
    case KERN_STATES.ERROR:
      return 'Failed';
    default:
      return 'Cancelled';
  }
}

const oneLine = value =>
  sanitizeTerminal(value, { maxLength: MAX_TEXT }).replace(/\s+/g, ' ').trim();

class KernView {
  /**
   * @param {object} [options]
   * @param {string} [options.operationId] Follow this operation and no other
   * @param {any} [options.stream] Defaults to stderr, so that the output of a command stays clean
   * @param {ReturnType<typeof detectCapabilities>} [options.capabilities] Of the terminal
   * @param {import('./scheduler').RenderScheduler} [options.scheduler]
   */
  constructor(options = {}) {
    this._stream = options.stream || process.stderr;
    this._capabilities = options.capabilities || detectCapabilities();
    this._scheduler = options.scheduler || getScheduler();
    this._machine = new KernStateMachine({ operationId: options.operationId });
    // stdout decides about colour, but the picture goes to the stream.
    this._canAnimate = this._capabilities.canAnimate && Boolean(this._stream.isTTY);
    this._region = new LiveRegion({
      stream: this._stream,
      onRedraw: () => this._redraw(),
      background: this._background(),
    });

    /** @type {import('./scheduler').RenderClient} */
    this._client = {
      render: (_tick, now) => this._render(now),
      isAnimated: () => this._isAnimated() && !this._region.isDisposed,
      fps: () => this._fps(),
      onError: () => this.dispose(),
    };
    this._text = { label: '', title: '', detail: '' };
    /** @type {import('./progress-text').Progress | null} */
    this._progress = null;
    /** @type {readonly string[] | null} */
    this._kern = null;
    /** @type {number | null} When KERN came into its state */
    this._stateSince = null;
    this._isStale = true;
    this._isPaused = false;
    this._isDisposed = false;
    this._lastPrinted = '';
    /** Whether the end of the operation was written to the terminal. */
    this.isEndShown = false;
    this.onDispose = () => {};
  }

  /** One of KERN_STATES. */
  get state() {
    return this._machine.state;
  }

  get canAnimate() {
    return this._canAnimate;
  }

  /**
   * Never throws, because a display must not break the work that it shows.
   *
   * @param {any} event From the activity layer
   * @param {string | null} [operationStatus] Tells a failed operation from a failed check
   */
  handleEvent(event, operationStatus) {
    if (this._isDisposed) return;
    try {
      this._handle(event, operationStatus);
    } catch {
      this.dispose();
    }
  }

  /** Gives the terminal away, for a question or a program that writes to it directly. */
  pause() {
    this._isPaused = true;
    this._scheduler.remove(this._client);
    this._region.close();
  }

  resume() {
    this._isPaused = false;
    if (!this._isDisposed && this._machine.event && !this._machine.isFinal) this._show();
  }

  dispose() {
    if (this._isDisposed) return;
    this._isDisposed = true;
    this._scheduler.remove(this._client);
    this._region.dispose();
    this.onDispose();
  }

  _handle(event, operationStatus) {
    const { event: previous, state } = this._machine;
    this._machine.handle(event, operationStatus);
    if (this._machine.event === previous) return;

    if (this._machine.state !== state) this._stateSince = null;
    this._describe(event);
    if (this._machine.isFinal) this._finish();
    else if (!this._isPaused) this._show();
  }

  _describe(event) {
    const problem = event.error || event.warning;
    const detail = describeProgress(event.progress) || (problem && problem.message);
    this._text = {
      label: describeState(this._machine),
      title: oneLine(event.title),
      detail: oneLine(detail || event.summary),
    };
    this._progress = event.progress || null;
    this._isStale = true;
  }

  _show() {
    if (this._canAnimate) this._redraw();
    else this._print();
  }

  /** @returns {number[] | null} The colour behind the picture, or null for that of the terminal */
  _background() {
    return null;
  }

  _isAnimated() {
    return isMoving(this.state);
  }

  _fps() {
    return DEFAULT_FPS;
  }

  /** The end does not wait for the next frame, because the process may be over by then. */
  _finish() {
    this._scheduler.remove(this._client);
    const ending = this._ending();
    if (this._canAnimate) this._region.close(ending || this._picture(0));
    else if (ending) this._stream.write(`${ending.join('\n')}\n`);
    else this._print();
    this.isEndShown = true;
  }

  /**
   * What to show at the end instead of KERN with one line of text.
   * @returns {string[] | null}
   */
  _ending() {
    return null;
  }

  _redraw() {
    this._isStale = true;
    this._scheduler.add(this._client);
  }

  /** How long KERN is in its state, in the ticks of renderKern. */
  _tickAt(now) {
    if (this._stateSince === null) this._stateSince = now;
    return Math.floor((now - this._stateSince) / TICK);
  }

  _render(now) {
    const tick = this._tickAt(now);
    if (!this._isStale && this._drawKern(tick) === this._kern) return;
    this._isStale = false;
    this._region.render(this._picture(tick), { isMoving: isMoving(this.state) });
  }

  /** @returns {'full' | 'compact'} */
  _size() {
    const isRoomy =
      streamColumns(this._stream) >= FULL_SIZE.columns &&
      (this._stream.rows || FULL_SIZE.rows) >= FULL_SIZE.rows;
    return isRoomy ? 'full' : 'compact';
  }

  _drawKern(tick, size = this._size()) {
    return renderKern({ state: this.state, tick, size, unicode: this._capabilities.hasUnicode });
  }

  _label() {
    return bold(color(STATE_COLORS[this.state] || COLORS.accent, this._text.label));
  }

  _picture(tick) {
    const size = this._size();
    this._kern = this._drawKern(tick, size);
    if (size === 'compact') return [this._line()];

    const { title, detail } = this._text;
    const gutter = ' '.repeat(SPACING.gutter);
    // The text stands beside the face of KERN.
    const text = ['', '', this._label(), color(COLORS.text, title), detail && muted(detail)];
    const bar = this._bar();
    if (bar) text.push(bar);
    return this._kern.map((row, index) => (text[index] ? row + gutter + text[index] : row));
  }

  /** How far the step is, when somebody knows. */
  _bar() {
    const known = readProgress(this._progress);
    if (!known || known.total === null) return '';
    const { barFill, barEmpty } = this._capabilities.hasUnicode ? UTF8_GLYPHS : ASCII_GLYPHS;
    const filled = Math.floor((known.current * BAR_WIDTH) / known.total);
    const rest = color(COLORS.border, barEmpty.repeat(BAR_WIDTH - filled));
    return color(COLORS.accent, barFill.repeat(filled)) + rest;
  }

  /** KERN and the text on one line. */
  _line({ isBrief = false } = {}) {
    const { title, detail } = this._text;
    const separator = this._capabilities.hasUnicode ? ` ${UTF8_GLYPHS.dot} ` : ' - ';
    const parts = [this._label(), title, isBrief ? '' : detail && muted(detail)];
    const [kern] = this._drawKern(0, 'compact');
    return `${kern} ${parts.filter(Boolean).join(separator)}`;
  }

  /** Details of a running step change too often for output that cannot be redrawn. */
  _print() {
    const line = this._line({ isBrief: isMoving(this.state) });
    if (line === this._lastPrinted) return;
    this._lastPrinted = line;
    this._stream.write(`${line}\n`);
  }
}

/**
 * Lets KERN follow an operation. The tracker keeps the listener that it has.
 *
 * @param {any} tracker An ActivityTracker
 * @param {ConstructorParameters<typeof KernView>[0] & { View?: any }} [options] The rest of the
 *   options goes to the View, which is KernView or a class made from it
 */
function followOperation(tracker, { View = KernView, ...options } = {}) {
  const view = new View({ operationId: tracker.operationId, ...options });
  const previous = tracker.onEvent;

  function onEvent(event, formatted) {
    try {
      if (previous) previous.call(this, event, formatted);
    } finally {
      view.handleEvent(event, tracker.getStatus());
    }
  }
  tracker.onEvent = onEvent;
  view.onDispose = () => {
    if (tracker.onEvent === onEvent) tracker.onEvent = previous;
  };
  return view;
}

module.exports = { KernView, followOperation };
