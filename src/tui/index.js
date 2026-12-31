'use strict';

/**
 * Tribunal-Kit TUI Primitives & Design System.
 */

const theme = require('./theme');
const layout = require('./layout');
const banner = require('./banner');
const tree = require('./tree');
const shimmer = require('./shimmer');
const reviewerGrid = require('./reviewer-grid');
const wizard = require('./wizard');
const panel = require('./panel');
const progress = require('./progress');
const activity = require('../activity');

module.exports = {
  ...theme,
  ...layout,
  ...banner,
  ...tree,
  ...shimmer,
  ...reviewerGrid,
  ...wizard,
  ...panel,
  ...progress,
  activity,
  formatActivity: activity.formatActivity,
  announceAgent: activity.announceAgent,
  announceSkill: activity.announceSkill,
  ActivityTracker: activity.ActivityTracker,

  // Loaded on first use, because most commands show no animation and no components.
  get components() {
    return require('./components');
  },
  get KERN_STATES() {
    return require('./kern').KERN_STATES;
  },
  get renderKern() {
    return require('./kern').renderKern;
  },
  get KernView() {
    return require('./kern-view').KernView;
  },
  get followOperation() {
    return require('./kern-view').followOperation;
  },
  get LiveRegion() {
    return require('./live-region').LiveRegion;
  },
  get getScheduler() {
    return require('./scheduler').getScheduler;
  },
  get renderCockpitFrame() {
    return require('../commands/cockpit').renderCockpitFrame;
  },
  get cmdCockpit() {
    return require('../commands/cockpit').cmdCockpit;
  },
};
