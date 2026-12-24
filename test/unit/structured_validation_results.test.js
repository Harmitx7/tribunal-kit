'use strict';

const {
  TestResultParser,
  ValidationRunner,
  VALIDATION_REGISTRY,
} = require('../../src/execution/validation_runner');
const fs = require('fs');
const os = require('os');
const path = require('path');

const report = {
  success: false,
  numPassedTests: 12,
  numFailedTests: 1,
  numPendingTests: 2,
  numTodoTests: 0,
  numTotalTests: 15,
  numTotalTestSuites: 3,
  testResults: [],
};

it('parses structured Jest counts and reports malformed data as unknown', () => {
  expect(TestResultParser.parse(JSON.stringify(report), 'jest')).toMatchObject({
    testsPassed: 12,
    testsFailed: 1,
    testsSkipped: 2,
    suiteCount: 3,
    valid: true,
  });
  expect(TestResultParser.parse('{broken', 'jest')).toMatchObject({
    testsPassed: null,
    testsFailed: null,
    testsSkipped: null,
    valid: false,
  });
  expect(
    TestResultParser.parse(JSON.stringify({ ...report, numPassedTests: -1 }), 'jest').valid,
  ).toBe(false);
});

it('reads an isolated Jest JSON result file and fails closed if it is missing', async () => {
  const script = `const fs=require('fs'); const file=process.argv.find(a=>a.startsWith('--outputFile=')).slice(13); if (!process.argv.includes('missing')) fs.writeFileSync(file, ${JSON.stringify(JSON.stringify({ ...report, success: true, numFailedTests: 0, numPassedTests: 13 }))});`;
  VALIDATION_REGISTRY.test_json = {
    command: process.execPath,
    args: ['-e', script, '--'],
    timeout: 5000,
    parser: 'jest',
  };
  try {
    const runner = new ValidationRunner();
    const ok = await runner.run('test_json');
    expect(ok.status).toBe('PASSED');
    expect(ok.testsPassed).toBe(13);
    expect(ok.testsSkipped).toBe(2);
    const missing = await runner.run('test_json', ['missing']);
    expect(missing.status).toBe('CRASHED');
    expect(missing.testsPassed).toBeNull();
  } finally {
    delete VALIDATION_REGISTRY.test_json;
  }
});

it('consumes output from the installed Jest runner', async () => {
  VALIDATION_REGISTRY.real_jest = {
    command: process.execPath,
    args: [
      require.resolve('jest/bin/jest'),
      '--runInBand',
      '--no-coverage',
      '--runTestsByPath',
      'test/unit/skill_mirror_parity.test.js',
    ],
    timeout: 30000,
    parser: 'jest',
  };
  try {
    const result = await new ValidationRunner({
      workspaceRoot: path.resolve(__dirname, '../..'),
    }).run('real_jest');
    expect(result.status).toBe('PASSED');
    expect(result.testsPassed).toBe(1);
  } finally {
    delete VALIDATION_REGISTRY.real_jest;
  }
}, 35000);

it('forwards Jest output options through npm scripts', async () => {
  const prevCwd = process.cwd();
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-jest-npm-')));
  try {
    process.chdir(root);
    fs.writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({
        name: 'structured-output-fixture',
        version: '1.0.0',
        scripts: { test: 'node runner.js' },
      }),
    );
    fs.writeFileSync(
      path.join(root, 'runner.js'),
      `const fs=require('fs');const file=process.argv.find(a=>a.startsWith('--outputFile=')).slice(13);fs.writeFileSync(file,${JSON.stringify(JSON.stringify({ ...report, success: true, numFailedTests: 0, numPassedTests: 13 }))});`,
    );
    VALIDATION_REGISTRY.npm_jest_fixture = {
      command: 'npm',
      args: ['run', 'test'],
      timeout: 15000,
      parser: 'jest',
    };
    const result = await new ValidationRunner({ workspaceRoot: root }).run('npm_jest_fixture');
    expect(result.status).toBe('PASSED');
    expect(result.testsPassed).toBe(13);
  } finally {
    process.chdir(prevCwd);
    delete VALIDATION_REGISTRY.npm_jest_fixture;
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 20000);
