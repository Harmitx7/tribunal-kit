'use strict';

/**
 * Tells what is known about the reviewers: how many exist, how many ran, and how many passed.
 * Only a record of a run counts. A reviewer without one is NOT_RUN, never PASSED.
 */

const { VALIDATION_STATUS } = require('../execution/validation_runner');

const { PASSED, FAILED, ERROR, TIMEOUT, SKIPPED, UNSUPPORTED } = VALIDATION_STATUS;
const NOT_RUN = 'NOT_RUN';
const INCONCLUSIVE = 'INCONCLUSIVE';

// Words that the dispatch telemetry uses.
const STATUS_WORDS = new Map([
  ['PASSED', PASSED],
  ['SUCCESS', PASSED],
  ['SUCCEEDED', PASSED],
  ['APPROVED', PASSED],
  ['FAILED', FAILED],
  ['FAILURE', FAILED],
  ['REJECTED', FAILED],
  ['ERROR', ERROR],
  ['TIMEOUT', TIMEOUT],
  ['TIMED_OUT', TIMEOUT],
  ['SKIPPED', SKIPPED],
  ['UNSUPPORTED', UNSUPPORTED],
  ['NOT_RUN', NOT_RUN],
  ['PENDING', NOT_RUN],
  ['RUNNING', NOT_RUN],
  ['NO_TESTS_EXECUTED', SKIPPED],
  // The reviewer ended, but the record does not say what it found.
  ['COMPLETE', INCONCLUSIVE],
  ['COMPLETED', INCONCLUSIVE],
  ['INCONCLUSIVE', INCONCLUSIVE],
]);
const DID_NOT_EXECUTE = new Set([NOT_RUN, SKIPPED, UNSUPPORTED]);
const PROBLEMS = [FAILED, ERROR, TIMEOUT, UNSUPPORTED];

/** A result that cannot be read is an error, because it proves nothing. */
function normalizeStatus(value) {
  return (typeof value === 'string' && STATUS_WORDS.get(value.trim().toUpperCase())) || ERROR;
}

function getOverallStatus(statuses) {
  for (const problem of PROBLEMS) {
    if (statuses.includes(problem)) return problem;
  }
  if (statuses.length === 0) return NOT_RUN;
  return statuses.every(status => status === statuses[0]) ? statuses[0] : INCONCLUSIVE;
}

/**
 * @param {string[]} names - the reviewers that exist
 * @param {Array<{name: string, status: string}|null>} [records] - results, oldest first. An entry
 *   that cannot be read, or that is not a pass of somebody not in `names`, counts for nobody in
 *   the list. The summary then cannot be a clean result.
 * @returns {{available: number, executed: number, passed: number, status: string,
 *   reviewers: Array<{name: string, status: string}>, others: Array<{name: string, status: string}>}}
 *   `status` is PASSED only if every reviewer ran and passed. `others` are the problems reported by
 *   somebody not in `names`.
 */
function summarizeReviewers(names, records) {
  const latest = new Map();
  let hasUnclearRecord = false;
  for (const record of Array.isArray(records) ? records : []) {
    if (record && typeof record.name === 'string') {
      latest.set(record.name, normalizeStatus(record.status));
    } else {
      hasUnclearRecord = true;
    }
  }
  const others = [];
  for (const [name, status] of latest) {
    if (names.includes(name) || status === PASSED) continue;
    hasUnclearRecord = true;
    if (PROBLEMS.includes(status)) others.push({ name, status });
  }
  const reviewers = [...new Set(names)].map(name => ({
    name,
    status: latest.get(name) || NOT_RUN,
  }));
  const statuses = reviewers.map(({ status }) => status);
  let status = getOverallStatus(statuses);
  if (hasUnclearRecord && [PASSED, NOT_RUN, SKIPPED].includes(status)) status = INCONCLUSIVE;
  return {
    available: reviewers.length,
    executed: statuses.filter(result => !DID_NOT_EXECUTE.has(result)).length,
    passed: statuses.filter(result => result === PASSED).length,
    status,
    reviewers,
    others,
  };
}

module.exports = { normalizeStatus, summarizeReviewers };
