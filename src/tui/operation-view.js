'use strict';

/**
 * Shows the operation of a command: KERN while it runs, and a panel with the result at the end.
 * Everything in the panel comes from the events of the activity layer. The steps are the child
 * operations, so one that fails is a failed step and not the end.
 */

const { EVENT_TYPES } = require('../activity/types');
const { KernView } = require('./kern-view');
const { describeProgress } = require('./progress-text');
const { streamColumns } = require('./capabilities');

/** What the end of a child operation means for the step. */
const STEP_ENDS = {
  [EVENT_TYPES.OPERATION_COMPLETED]: 'completed',
  [EVENT_TYPES.OPERATION_CANCELLED]: 'cancelled',
  [EVENT_TYPES.VALIDATION_FAILED]: 'failed',
};

/** @type {Set<string>} */
const RETRIES = new Set([EVENT_TYPES.RETRY_STARTED, EVENT_TYPES.RETRY_IN_PROGRESS]);

/** @type {Set<string>} */
const WAITING = new Set([
  EVENT_TYPES.APPROVAL_REQUIRED,
  EVENT_TYPES.HUMAN_APPROVAL_REQUIRED,
  EVENT_TYPES.OPERATION_BLOCKED,
]);

const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Collects from the events what the panel says. */
class OperationSummary {
  /** @param {string | null} [operationId] By default the operation of the first event */
  constructor(operationId = null) {
    this.operationId = operationId;
    this.title = '';
    /** @type {Map<string, { label: string, status: string, detail: string, progress: any }>} */
    this.steps = new Map();
    /** @type {string[]} */
    this.warnings = [];
    /** What the operation waits for, until it goes on. */
    this.waiting = null;
  }

  add(event) {
    if (!this.operationId) this.operationId = event.operationId;
    if (event.eventType === EVENT_TYPES.WARNING_DETECTED) {
      this.warnings.push(event.warning.message);
    } else if (event.operationId !== this.operationId) {
      this._addToStep(event);
    } else {
      if (event.eventType === EVENT_TYPES.OPERATION_STARTED) this.title = event.title;
      this.waiting = WAITING.has(event.eventType) ? event : null;
    }
  }

  _addToStep(event) {
    const { operationId, eventType, title, summary, error } = event;
    const step = this.steps.get(operationId) || {
      label: title,
      status: 'pending',
      detail: '',
      progress: null,
    };
    this.steps.set(operationId, step);

    const isRetry = RETRIES.has(eventType);
    if (step.status === 'completed' || step.status === 'cancelled') return;
    if (step.status === 'failed' && !isRetry) return;
    step.status = STEP_ENDS[eventType] || (isRetry ? 'retrying' : 'running');
    const isOver = step.status === 'completed';
    // The count belongs to the work before, and the end of a step does not repeat it.
    step.progress = event.progress || (isOver ? step.progress : null);
    const count = describeProgress(step.progress, { isOver });
    // At its end a step can say more than its count, such as what the bytes were.
    step.detail = (error && error.message) || (isOver && summary) || count || summary || '';
  }

  /** @param {any} event The last one of the operation */
  draw(event, layout) {
    const ui = require('./components');
    const message = event.error ? event.error.message : event.summary;
    // Most of the time the error of the last step is the one of the operation.
    const steps = [...this.steps.values()].map(step =>
      event.error && step.detail === message ? { ...step, detail: '' } : step,
    );
    const warnings = this.warnings.map(message => ({ level: 'warning', message }));
    const result = {
      title: this.title || event.title,
      message,
      details: room =>
        ui.stack(
          [ui.stepIndicator({ steps }, room), ui.logOutput({ entries: warnings }, room)],
          room,
        ),
      facts: isRecord(event.evidence) ? Object.entries(event.evidence) : [],
      next: event.nextAction,
      kern: true,
    };

    switch (event.eventType) {
      case EVENT_TYPES.OPERATION_COMPLETED: {
        const hasWarnings = warnings.length > 0 || steps.some(step => step.status === 'failed');
        return ui.completionPanel({ ...result, hasWarnings }, layout);
      }
      case EVENT_TYPES.VALIDATION_FAILED:
        return ui.errorPanel(result, layout);
      case EVENT_TYPES.OPERATION_CANCELLED:
        return ui.cancellationPanel(result, layout);
      default:
        return ui.warningPanel({ ...result, ...describeWaiting(event) }, layout);
    }
  }
}

/** The tracker words its next action for an agent that waits. Here the command is over. */
function describeWaiting({ title, summary, error }) {
  if (error) return { message: error.message, next: error.suggestion };
  return { message: [title, summary].filter(Boolean).join('. '), next: null };
}

class OperationView extends KernView {
  /**
   * @param {ConstructorParameters<typeof KernView>[0] & { printsSteps?: boolean }} [options]
   *   Without animation every step gets a line, unless `printsSteps` is false
   */
  constructor({ printsSteps = true, ...options } = {}) {
    super(options);
    this._printsSteps = printsSteps;
    this._summary = new OperationSummary(options.operationId);
  }

  _print() {
    if (this._printsSteps) super._print();
  }

  _handle(event, operationStatus) {
    if (!this._machine.isFinal) this._summary.add(event);
    super._handle(event, operationStatus);
  }

  _ending() {
    const { createLayout, modeFor } = require('./components/layout');
    const columns = streamColumns(this._stream);
    const event = this._machine.isFinal ? this._machine.event : this._summary.waiting;
    const layout = createLayout({
      width: Math.max(1, columns - 1),
      mode: modeFor(columns),
      unicode: this._capabilities.hasUnicode,
    });
    return this._summary.draw(event, layout);
  }

  /** An operation that waits for a person does not end, but the command that shows it does. */
  dispose() {
    if (!this._isDisposed && !this.isEndShown && this._summary.waiting) {
      try {
        this._region.close([]);
        this._finish();
      } catch {
        // The terminal is gone, and the operation has its own result.
      }
    }
    super.dispose();
  }
}

module.exports = { OperationView };
