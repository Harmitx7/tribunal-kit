'use strict';

/**
 * What a command is doing, told to the activity layer. The command names its steps and its
 * result, and knows nothing about how they are shown, or whether anybody sees them:
 *
 *   const operation = startOperation('Install Tribunal Kit', { isQuiet });
 *   operation.step('Copying files');
 *   operation.progress(12, 40, 'files');
 *   const isShown = operation.complete('40 files were installed.', { Project: folder });
 *   if (!isShown) console.log('Installed 40 files');
 *
 * No method throws. An event that is wrong, or a display that breaks, must not change what the
 * command does or how it ends.
 */

const { ActivityTracker } = require('../activity');
const { detectCapabilities } = require('../tui/capabilities');

/**
 * Whether a person sees the output at a terminal. A pipe, a file and CI get the plain text of
 * the command and nothing else.
 */
function hasViewer() {
  if (process.env.NODE_ENV === 'test' || !process.stderr.isTTY) return false;
  return detectCapabilities().isInteractive;
}

/** @returns {import('../tui/operation-view').OperationView | null} */
function openView(tracker, options) {
  try {
    // Loaded here, because without a terminal nobody needs them.
    const { followOperation } = require('../tui/kern-view');
    const View = options.screen
      ? require('../tui/install-view').InstallView
      : require('../tui/operation-view').OperationView;
    return /** @type {any} */ (followOperation(tracker, { View, ...options }));
  } catch {
    return null;
  }
}

/** Reporting must not break the command, see above. */
function attempt(tell) {
  try {
    tell();
  } catch {
    // The command has its own result and its own error handling.
  }
}

class CommandOperation {
  /**
   * @param {string} title
   * @param {{ isWatched: boolean, printsSteps: boolean, screen?: any }} options
   */
  constructor(title, { isWatched, printsSteps, screen }) {
    this.tracker = new ActivityTracker({ title });
    this._view = isWatched ? openView(this.tracker, { printsSteps, screen }) : null;
    this._settled = Promise.resolve();
    /** @type {import('../activity/tracker').ActivityTracker | null} */
    this._step = null;
    this._isOver = false;
    attempt(() => this.tracker.start(title));
  }

  /** Whether the operation is shown at a terminal, so that the command can print less. */
  get isShown() {
    return this._view !== null;
  }

  /** Whether something moves while a step takes its time. */
  get isAnimated() {
    return this._view !== null && this._view.canAnimate;
  }

  /** A step that looks whether something is as it should be. */
  check(title, summary) {
    this._begin(title, step => step.collectingEvidence(title, summary, { title }));
  }

  /** A step that compares or decides something. */
  analyze(title, summary) {
    this._begin(title, step => step.analyzing(title, summary));
  }

  /** A step that changes something. */
  step(title, summary) {
    this._begin(title, step => step.start(title, summary));
  }

  /**
   * How far the current step is. Without a total only the count is shown.
   *
   * @param {number} current
   * @param {number | null} total
   * @param {string} unit
   */
  progress(current, total, unit) {
    const step = this._step;
    if (step) attempt(() => step.updateProgress({ current, total, unit }));
  }

  /**
   * The current step is done. The next step says that as well, and so does complete().
   * @param {string} [summary] What was done, such as "871 files"
   */
  completeStep(summary) {
    this._endStep(step => step.complete(summary));
  }

  /** The steps that are still to come. Only a screen that shows them in advance uses it. */
  plan(titles) {
    const view = /** @type {any} */ (this._view);
    if (view && view.plan) attempt(() => view.plan(titles));
  }

  /**
   * What the screen shows at the end besides the steps, see InstallView.
   * @param {{ metrics?: any[], commands?: any[], facts?: any[] }} result
   */
  present(result) {
    const view = /** @type {any} */ (this._view);
    if (view && view.present) attempt(() => view.present(result));
  }

  /**
   * Is there when the end is drawn. Only a command that goes on writing has to wait for it: when
   * the program ends before, the end is written at once.
   */
  settled() {
    return this._settled;
  }

  /** The current step failed, and the operation goes on. */
  failStep(error) {
    this._endStep(step => step.failed(step.title, error, null, { terminal: true }));
  }

  /** Something that the user should know, and that is no failure. */
  warn(message) {
    if (!this._isOver) attempt(() => this.tracker.warning(message));
  }

  /** Gives the terminal away, for work that blocks Node or a program that uses it directly. */
  pause() {
    const view = this._view;
    if (view) attempt(() => view.pause());
  }

  resume() {
    const view = this._view;
    if (view) attempt(() => view.resume());
  }

  /**
   * @param {string} summary
   * @param {Record<string, unknown> | null} [facts] Labels with their values
   * @param {string | null} [next] What the user can do now
   * @returns {boolean} Whether the result was shown. If not, the command has to print it
   */
  complete(summary, facts = null, next = null) {
    this.completeStep();
    return this._end(() => this.tracker.complete(summary, facts, [], next));
  }

  /**
   * The current step failed with it, unless completeStep() was called.
   *
   * @param {unknown} error Stays as it is
   * @param {{ next?: string }} [options]
   * @returns {boolean} See complete()
   */
  fail(error, { next } = {}) {
    this.failStep(error);
    const { tracker } = this;
    return this._end(() => tracker.failed(tracker.title, error, next, { terminal: true }));
  }

  /** @returns {boolean} See complete() */
  cancel(reason) {
    this._endStep(step => step.cancel(reason));
    return this._end(() => this.tracker.cancel(reason));
  }

  _begin(title, tell) {
    if (this._isOver) return;
    this.completeStep();
    attempt(() => {
      const step = this.tracker.createChildTracker({ title });
      this._step = step;
      tell(step);
    });
  }

  _endStep(tell) {
    const step = this._step;
    this._step = null;
    if (!step) return;
    attempt(() => tell(step));
    attempt(() => step.dispose());
  }

  _end(tell) {
    const view = this._view;
    if (this._isOver) return false;
    this._isOver = true;
    this._view = null;
    attempt(tell);
    attempt(() => this.tracker.dispose());
    const isShown = Boolean(view && view.isEndShown);
    // A view that is still drawing the end closes itself.
    const isSettling = isShown && /** @type {any} */ (view).isSettling;
    if (isSettling) this._settled = /** @type {any} */ (view).settled;
    else if (view) attempt(() => view.dispose());
    return isShown;
  }
}

/**
 * @param {string} title Such as "Install Tribunal Kit"
 * @param {object} [options]
 * @param {boolean} [options.isQuiet]
 * @param {boolean} [options.printsSteps] False when the command prints its steps itself. Then
 *   a terminal without animation does not show them twice
 * @param {import('../tui/install-view').Screen} [options.screen] For an installation, which has a
 *   screen of its own
 */
function startOperation(title, { isQuiet = false, printsSteps = true, screen } = {}) {
  return new CommandOperation(title, { isWatched: !isQuiet && hasViewer(), printsSteps, screen });
}

module.exports = { startOperation, hasViewer, CommandOperation };
