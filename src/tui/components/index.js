'use strict';

/**
 * Components of the terminal interface.
 *
 * A component is a pure function of its props and a layout. It returns text: an array of lines,
 * or one string for wordmark, badge and statusBadge. It prints nothing and keeps no time, so the
 * caller decides where the lines go: to a stream, or to a LiveRegion that is redrawn by the
 * scheduler. docs/tui/COMPONENTS.md describes each of them.
 *
 *   const layout = createLayout();
 *   const lines = panel({ title: 'Status', content: 'Ready' }, layout);
 */

const { createLayout, inset, stack, beside, indent } = require('./layout');
const { describeProgress } = require('../progress-text');
const { badge, statusBadge } = require('./badge');
const { wordmark, identityHeader, brandBanner } = require('./brand');
const { sectionHeading, operationHeader } = require('./heading');
const { installPanel, metricCards, notePanel } = require('./installer');
const { logOutput } = require('./log');
const { mascot } = require('./mascot');
const {
  panel,
  successPanel,
  warningPanel,
  errorPanel,
  completionPanel,
  cancellationPanel,
  completionSummary,
} = require('./panel');
const {
  segmentedProgress,
  indeterminateProgress,
  stepIndicator,
  currentOperation,
} = require('./progress');
const { table } = require('./table');
const { textBlock, keyValue } = require('./text-block');

module.exports = {
  // Layout
  createLayout,
  inset,
  stack,
  beside,
  indent,
  panel,
  sectionHeading,
  operationHeader,

  // Brand
  wordmark,
  identityHeader,
  brandBanner,
  mascot,

  // Status
  badge,
  statusBadge,

  // Progress
  segmentedProgress,
  indeterminateProgress,
  stepIndicator,
  currentOperation,
  describeProgress,

  // Information
  textBlock,
  keyValue,
  table,
  logOutput,

  // Installation
  installPanel,
  metricCards,
  notePanel,

  // Results
  successPanel,
  warningPanel,
  errorPanel,
  completionPanel,
  cancellationPanel,
  completionSummary,
};
