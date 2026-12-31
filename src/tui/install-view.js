'use strict';

/**
 * The screen of an installation: KERN with the name of the kit, how far the work is, and at the
 * end what was installed.
 *
 *   event  →  state of the steps, with the time of each change  →  _screen(now)  →  components
 *
 * A picture depends only on the events and on the time. The work never waits for it: while files
 * are copied it is drawn beside them, and only at the end it takes MOTION.settle to come to rest.
 * `settled` is for a command that writes to the terminal afterwards. When the program ends
 * before that, the finished screen is written at once.
 */

const { EVENT_TYPES } = require('../activity/types');
const { streamColumns } = require('./capabilities');
const { KERN_STATES, isMoving } = require('./kern');
const { EASE, Spring, keyframes, progressAt } = require('./motion');
const { OperationView } = require('./operation-view');
const { BYTES, formatBytes, percentOf, readProgress } = require('./progress-text');
const { MAX_FPS } = require('./scheduler');
const { ASCII_GLYPHS, COLORS, MOTION, UTF8_GLYPHS, color, sanitizeTerminal } = require('./theme');

/** Columns of the screen, without its margin. Wider lines are hard to follow. */
const MAX_WIDTH = 88;
const MARGIN = 1;
/** Frames in a second while only KERN and the spinner move. */
const CALM_FPS = 12;
const SPINNER_TICK = 80;

/** The light that goes over the name: how long it takes, and how long until the next one. */
const SWEEP = { duration: 1100, every: 3200, delay: 260 };
/** The light of a bar without a total goes there and back. */
const RUNNER_TIME = 1800;
const RUNNER_PATH = [
  { at: 0, value: 0 },
  { at: 0.5, value: 1, ease: EASE.move },
  { at: 1, value: 0, ease: EASE.move },
];

/** When the parts of the finished screen appear, after the end of the work. */
const ENTRANCE = { cards: 200, card: 70, note: 420, row: MOTION.stagger };
/** The frame of an error is bright at first, twice. */
const ALARM = [
  { at: 0, value: 0.8 },
  { at: 0.4, value: 0, ease: EASE.move },
  { at: 0.55, value: 0.45, ease: EASE.enter },
  { at: 1, value: 0, ease: EASE.move },
];
const ALARM_TIME = 420;

/** @type {Record<string, 'completed' | 'failed' | 'cancelled'>} */
const OUTCOMES = {
  [EVENT_TYPES.OPERATION_COMPLETED]: 'completed',
  [EVENT_TYPES.VALIDATION_FAILED]: 'failed',
  [EVENT_TYPES.OPERATION_CANCELLED]: 'cancelled',
};

/**
 * @typedef {object} Screen
 * @property {string} version
 * @property {string} [context] Beside the version
 * @property {string} [tagline]
 * @property {{ running: string, completed: string, warning: string, failed: string,
 *   cancelled: string }} titles
 * @property {string} [ready] The title of the last panel, when all went well
 * @property {readonly string[]} [steps] In their order, so that all are there from the start
 */

/** @typedef {{ metrics?: any[], commands?: any[], facts?: any[] }} Result */

class InstallView extends OperationView {
  /** @param {ConstructorParameters<typeof OperationView>[0] & { screen: Screen }} options */
  constructor({ screen, ...options }) {
    super(options);
    this._content = screen;
    this._plan = [...(screen.steps || [])];
    /** @type {Result} */
    this._result = {};
    /** When the status of a step changed, by its label. @type {Map<string, any>} */
    this._changes = new Map();
    /** The first step whose total is known. The bar belongs to it until the end. */
    this._measured = null;
    this._glide = new Spring(MOTION.springs.progress);
    this._startedAt = NaN;
    /** @type {number | null} */
    this._endedAt = null;
    /** @type {'running' | 'completed' | 'warning' | 'failed' | 'cancelled'} */
    this._outcome = 'running';
    this._isBrandPrinted = false;
    /** Whether the upper part is above the picture, because the window is too low for all. */
    this._isTopFinished = false;
    /** @type {NodeJS.Timeout | null} */
    this._deadline = null;
    /** @type {(value?: any) => void} */
    this._isSettled = () => {};
    /** Is there when the finished screen is. */
    this.settled = Promise.resolve();
  }

  /** The end is still being drawn. */
  get isSettling() {
    return this._deadline !== null;
  }

  /** The steps that are still to come may turn out different from what was announced. */
  plan(labels) {
    this._plan = [...labels];
    this._isStale = true;
  }

  /** What the finished screen shows besides the steps. @param {Result} result */
  present(result) {
    this._result = result;
  }

  dispose() {
    this._endSettling();
    super.dispose();
  }

  // ── Events ─────────────────────────────────────────────────────────────────

  _handle(event, operationStatus) {
    const now = performance.now();
    if (Number.isNaN(this._startedAt)) this._startedAt = now;
    super._handle(event, operationStatus);
    if (!this._machine.isFinal) this._follow(now);
  }

  /** Notes when a step changed, and how far the measured one is. */
  _follow(now) {
    for (const { label, status, progress } of this._summary.steps.values()) {
      const before = this._changes.get(label);
      if (!before || before.status !== status) this._changes.set(label, { status, at: now });
      const known = readProgress(progress);
      if (!known || known.total === null) continue;
      if (this._measured && this._measured.label !== label) continue;
      this._measured = { label, ...known };
      this._glide.moveTo(known.current / known.total, now);
    }
  }

  /** Without animation: the brand once, a line for each step, and the panels at the end. */
  _print() {
    if (!this._isBrandPrinted) {
      this._isBrandPrinted = true;
      this._region.close(this._onMargin(['', ...this._brand(KERN_STATES.SUCCESS), '']));
    }
    const { event } = this._machine;
    const isStep = event && event.operationId !== this._summary.operationId;
    if (!isStep || event.title === this._lastPrinted) return;
    this._lastPrinted = event.title;
    const glyphs = this._capabilities.hasUnicode ? UTF8_GLYPHS : ASCII_GLYPHS;
    const line = `${color(COLORS.accent, glyphs.chevron)} ${this._text.title}`;
    this._region.close(this._onMargin([line]));
  }

  _finish() {
    const now = performance.now();
    this._endedAt = now;
    this._follow(now);
    const { event } = this._machine;
    const hasFailedStep = [...this._summary.steps.values()].some(
      ({ status }) => status === 'failed',
    );
    const outcome = OUTCOMES[event ? event.eventType : ''] || 'completed';
    const isWarning = outcome === 'completed' && (this._summary.warnings.length || hasFailedStep);
    this._outcome = isWarning ? 'warning' : outcome;
    if (outcome === 'completed') this._glide.moveTo(1, now);

    this._isStale = true;
    if (!this._canAnimate || this._isPaused || !this._hasRoom()) {
      this._scheduler.remove(this._client);
      this._region.close(this._rest());
      this.isEndShown = true;
      return;
    }
    // The timer keeps the process alive until the end is drawn, and is the limit for it.
    this._deadline = setTimeout(() => this.dispose(), this._settleTime());
    this.settled = new Promise(resolve => {
      this._isSettled = resolve;
    });
    this._render(now);
    this._scheduler.add(this._client);
    this.isEndShown = true;
  }

  _settleTime() {
    const isShort = this._outcome === 'failed' || this._outcome === 'cancelled';
    return isShort ? ALARM_TIME : MOTION.settle;
  }

  _endSettling() {
    if (!this._deadline) return;
    clearTimeout(this._deadline);
    this._deadline = null;
    this._scheduler.remove(this._client);
    try {
      // After a signal the region has written the end already.
      if (!this._region.isDisposed) this._region.close(this._rest());
    } catch {
      // The work is done, and the command waits. The region still has the end from before.
      this._region.dispose();
    }
    this._isSettled();
  }

  // ── Movement ───────────────────────────────────────────────────────────────

  _background() {
    return this._capabilities.canFillLines ? COLORS.background : null;
  }

  _isAnimated() {
    return this.isSettling || (!this._machine.isFinal && isMoving(this.state));
  }

  /** Fast only while something glides. */
  _fps() {
    const now = performance.now();
    if (this.isSettling || !this._glide.isResting(now)) return MAX_FPS;
    const isChanging = [...this._changes.values()].some(({ at }) => now - at < MOTION.base);
    return isChanging || this._sweepAt(now) !== null ? MAX_FPS : CALM_FPS;
  }

  /** @returns {number | null} */
  _sweepAt(now) {
    if (now === Infinity || !this._capabilities.hasTrueColor) return null;
    const elapsed = now - this._startedAt - SWEEP.delay;
    // The one that has begun goes on to the end, and no other begins after the work.
    const last = this._endedAt === null ? now : this._endedAt;
    const round = Math.floor(Math.min(elapsed, last - this._startedAt - SWEEP.delay) / SWEEP.every);
    const position = (elapsed - Math.max(0, round) * SWEEP.every) / SWEEP.duration;
    return position > 0 && position < 1 ? EASE.move(position) : null;
  }

  _render(now) {
    if (this._deadline) return this._renderEnd(now);
    const { above, panel } = this._screen(now);
    this._region.render(this._onMargin(this._fit(above, panel)), {
      isMoving: isMoving(this.state),
    });
  }

  _renderEnd(now) {
    const { above, panel, below } = this._screen(now);
    const top = this._onMargin(this._fit(above, panel));
    const rest = this._onMargin(below);
    const ending = this._rest();
    if (!this._isTopFinished && below.length && top.length + this._restHeight() >= this._rows()) {
      const finished = this._onMargin(this._topAtRest());
      this._isTopFinished = true;
      return this._region.render(rest, { finished, ending: this._rest() });
    }
    this._region.render(this._isTopFinished ? rest : [...top, ...rest], { ending });
  }

  // ── The screen ─────────────────────────────────────────────────────────────

  _rows() {
    return this._stream.rows || 24;
  }

  _layout() {
    const { createLayout } = require('./components/layout');
    const columns = streamColumns(this._stream) - 1 - MARGIN;
    const width = Math.max(1, Math.min(MAX_WIDTH, columns));
    return createLayout({
      width,
      mode: width < 48 ? 'compact' : 'standard',
      unicode: this._capabilities.hasUnicode,
      canAnimate: this._canAnimate,
    });
  }

  _onMargin(lines) {
    return lines.map(line => (line ? ' '.repeat(MARGIN) + line : line));
  }

  /** The brand gives way when the window is too low for it and for the panel. */
  _fit(above, panel) {
    const all = ['', ...above, ...panel];
    if (all.length < this._rows()) return all;
    const { identityHeader } = require('./components');
    const small = identityHeader(
      { version: this._content.version, kern: this.state },
      this._layout(),
    );
    const short = [...small, ...panel];
    return short.length < this._rows() ? short : [this._line()];
  }

  /** The end can only be animated when what moves then fits into the window. */
  _hasRoom() {
    return this._restHeight() < this._rows();
  }

  _restHeight() {
    return this._screen(Infinity).below.length;
  }

  /** Complete in every window, because it is not redrawn. */
  _topAtRest() {
    const { above, panel } = this._screen(Infinity);
    return ['', ...above, ...panel];
  }

  /** Everything that is still to be written, as it stays. */
  _rest() {
    const { above, panel, below } = this._screen(Infinity);
    const top = this._isBrandPrinted ? panel : ['', ...above, ...panel];
    return this._onMargin([...(this._isTopFinished ? [] : top), ...below, '']);
  }

  /**
   * The picture for a moment, or the one that stays for Infinity.
   * @returns {{ above: string[], panel: string[], below: string[] }}
   */
  _screen(now) {
    const ui = require('./components');
    const layout = this._layout();
    const isAtRest = now === Infinity;
    const shown = progressAt(isAtRest ? Infinity : now - this._startedAt, MOTION.slow);
    const kern = { state: this.state, tick: isAtRest ? 0 : this._tickAt(now) };
    const above = this._brand(kern, { reveal: shown, sweep: this._sweepAt(now) });
    const panel = ui.installPanel(this._panelProps(now, shown), layout);
    return { above, panel, below: this._endedAt === null ? [] : this._below(ui, layout, now) };
  }

  _brand(kern, light) {
    const { version, context, tagline } = this._content;
    const layout = this._layout();
    const lines = require('./components').brandBanner(
      { version, context, tagline, kern, light },
      layout,
    );
    return layout.isCompact ? [...lines, ''] : lines;
  }

  _panelProps(now, shown) {
    const { titles } = this._content;
    const isOver = this._endedAt !== null;
    const end = isOver && (now === Infinity || now > this._endedAt) ? this._endedAt : now;
    const isFailed = this._outcome === 'failed';
    return {
      title: titles[this._outcome],
      status: this._outcome,
      progress: this._progressAt(now),
      time: end === Infinity ? '' : `${((end - this._startedAt) / 1000).toFixed(1)}s`,
      steps: this._steps(now),
      notices: isOver ? this._summary.warnings.map(message => ({ level: 'warning', message })) : [],
      spinner: now === Infinity ? 0 : Math.floor((now - this._startedAt) / SPINNER_TICK),
      shown,
      pulse: isFailed ? this._alarmAt(now) : 0,
    };
  }

  _alarmAt(now) {
    if (now === Infinity || this._endedAt === null) return 0;
    return keyframes(ALARM, Math.min(1, (now - this._endedAt) / ALARM_TIME));
  }

  _progressAt(now) {
    const isDone = this._outcome === 'completed' || this._outcome === 'warning';
    const measured = this._measured;
    if (!measured) {
      if (this._endedAt !== null) return null;
      const elapsed = now === Infinity ? 0 : (now - this._startedAt) % RUNNER_TIME;
      const runner = now === Infinity ? null : keyframes(RUNNER_PATH, elapsed / RUNNER_TIME);
      return { share: null, percent: null, caption: 'Preparing', runner };
    }
    const { current, total, unit } = measured;
    // 100% says that everything is done, and after the measured step there are others. When one of
    // those fails, no number says how far the whole was.
    const isUnknown = this._endedAt !== null && current >= total;
    const percent = isDone ? 100 : isUnknown ? null : Math.min(99, percentOf(current, total));
    const share = now === Infinity ? this._glide.target : this._glide.at(now);
    const [part, whole] =
      unit === BYTES ? formatBytes(current, total) : [current, `${total} ${unit || 'steps'}`];
    return { share, percent, caption: sanitizeTerminal(`${part} / ${whole}`) };
  }

  _steps(now) {
    const seen = [...this._summary.steps.values()];
    const isDone = this._outcome === 'completed' || this._outcome === 'warning';
    const planned = this._plan.filter(label => !seen.some(step => step.label === label));
    // What was planned and not needed is no part of the result.
    const waiting = isDone ? [] : planned.map(label => ({ label, status: 'pending', detail: '' }));
    return [...seen, ...waiting].map(({ label, status, detail }, index) => {
      const change = this._changes.get(label);
      const age = change && now !== Infinity ? now - change.at : Infinity;
      const isNews = status === 'completed' || status === 'failed';
      return {
        label,
        status,
        detail: this._detailOf(label, status, detail),
        flash: isNews ? 1 - progressAt(age, MOTION.base) : 0,
        shown:
          now === Infinity
            ? 1
            : progressAt(now - this._startedAt, MOTION.base, {
                delay: index * (MOTION.stagger / 2),
              }),
      };
    });
  }

  /** The panel has the count of the measured step, and the last panel says why it ended. */
  _detailOf(label, status, detail) {
    if (status === this._outcome && status !== 'completed') return '';
    const isMeasured = this._measured && this._measured.label === label;
    return isMeasured && status !== 'completed' ? '' : detail;
  }

  /** What appears after the work: the numbers, and what to do next. */
  _below(ui, layout, now) {
    const { event } = this._machine;
    if (!event) return [];
    const elapsed = now === Infinity ? Infinity : now - Number(this._endedAt);
    const message = event.error ? event.error.message : event.summary;
    const { metrics = [], commands = [], facts = [] } = this._result;

    if (this._outcome === 'failed') {
      const note = {
        tone: /** @type {const} */ ('error'),
        title: message,
        message: event.nextAction ? `Next: ${event.nextAction}` : '',
        pulse: this._alarmAt(now),
      };
      return ui.notePanel(note, layout);
    }
    if (this._outcome === 'cancelled') {
      // The panel above has that word in its title.
      const reason = String(message || '').replace(/^Cancelled: /, '');
      return ui.notePanel({ tone: 'neutral', title: reason, commands }, layout);
    }

    const cards =
      elapsed < ENTRANCE.cards
        ? []
        : ui.metricCards(
            { metrics, motion: metrics.map((_, index) => this._cardAt(elapsed, index)) },
            layout,
          );
    if (elapsed < ENTRANCE.note) return cards;
    const { ready } = this._content;
    const note = ui.notePanel(
      {
        tone: 'success',
        title: ready || message,
        message: ready ? message : '',
        facts,
        commands,
        shown: progressAt(elapsed, MOTION.base, { delay: ENTRANCE.note }),
        rows: commands.map((_, index) =>
          progressAt(elapsed, MOTION.base, { delay: ENTRANCE.note + (index + 1) * ENTRANCE.row }),
        ),
      },
      layout,
    );
    return [...cards, ...note];
  }

  _cardAt(elapsed, index) {
    if (elapsed === Infinity) return {};
    const delay = ENTRANCE.cards + index * ENTRANCE.card;
    const meter = new Spring(MOTION.springs.meter);
    meter.moveTo(1, delay);
    return {
      shown: progressAt(elapsed, MOTION.base, { delay }),
      count: progressAt(elapsed, MOTION.slow, { delay }),
      meter: meter.at(Math.max(delay, elapsed)),
    };
  }
}

module.exports = { InstallView };
