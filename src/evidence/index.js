'use strict';

/**
 * src/evidence/index.js — Canonical Persistence & Evidence Public Entrypoint
 */

const schema = require('./schema');
const ledger = require('./ledger');
const storeRegistry = require('./store_registry');

module.exports = {
  ...schema,
  ...ledger,
  ...storeRegistry,
};
