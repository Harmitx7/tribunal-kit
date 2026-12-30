'use strict';

const config = require('./package.json').jest;

module.exports = {
  ...config,
  testMatch: [
    '**/test/unit/security_reproduction.test.js',
    '**/test/unit/governance_fail_closed.test.js',
    '**/test/unit/evidence_aggregator.test.js',
    '**/test/unit/structured_validation_results.test.js',
    '**/test/unit/validation_runner.test.js',
    '**/test/integration/validation_argument_safety.test.js',
    '**/test/integration/validation_truthfulness.test.js',
  ],
  collectCoverageFrom: [
    'src/execution/security_reproduction.js',
    'src/execution/resolution_policy.js',
    'src/execution/validation_runner.js',
  ],
  coverageDirectory: 'coverage/governance',
  coverageThreshold: {
    './src/execution/resolution_policy.js': {
      statements: 60,
      branches: 50,
      functions: 60,
      lines: 60,
    },
    './src/execution/security_reproduction.js': {
      statements: 85,
      branches: 80,
      functions: 90,
      lines: 85,
    },
    './src/execution/validation_runner.js': {
      statements: 90,
      branches: 80,
      functions: 85,
      lines: 90,
    },
  },
};
