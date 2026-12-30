'use strict';

/** U34: a validation that checked nothing is never reported as passed. Uses real runners. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { ValidationRunner, VALIDATION_REGISTRY } = require('../../src/execution/validation_runner');
const { EvidenceAggregator } = require('../../src/execution/evidence_aggregator');
const { VerdictAggregator } = require('../../src/execution/verdict_aggregator');
const { CorrectionVerifier } = require('../../src/execution/correction_verifier');
const { ReviewExecutor } = require('../../src/execution/review_executor');
const { startLocalReviewServer } = require('../helpers/local_review_server');
const { classifyTestRun } = require('../../.agent/scripts/_utils');

const REPO = path.resolve(__dirname, '../..');
const SCRIPTS = path.join(REPO, '.agent/scripts');
const quoted = file => JSON.stringify(path.join(REPO, 'node_modules', file).replace(/\\/g, '/'));
const JEST = `node ${quoted('jest/bin/jest.js')}`;
const ESLINT = `node ${quoted('eslint/bin/eslint.js')} --no-config-lookup --rule no-debugger:2`;
const PASS = "test('real', () => {});";

describe('validation results say what was checked', () => {
  let dir;
  const project = (test, lint, files = {}) => {
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'v', private: true, scripts: { test, lint } }),
    );
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  };
  const validate = async (id, args) => {
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      return await new ValidationRunner({ workspaceRoot: dir }).run(id, args);
    } finally {
      process.chdir(cwd);
    }
  };

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-truth-')));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

  test.each([
    ['a passing test', JEST, { 'a.test.js': PASS }, [], 'PASSED'],
    ['a filter that matches', JEST, { 'a.test.js': PASS }, ['-t', 'real'], 'PASSED'],
    ['a failing test', JEST, { 'a.test.js': "test('x', () => { throw 1 })" }, [], 'FAILED'],
    ['a test file that cannot load', JEST, { 'a.test.js': 'syntax error' }, [], 'FAILED'],
    [
      'a filter that matches nothing',
      JEST,
      { 'a.test.js': PASS },
      ['-t', 'zzz'],
      'NO_TESTS_EXECUTED',
    ],
    [
      'a joined filter that matches nothing',
      JEST,
      { 'a.test.js': PASS },
      ['--testNamePattern=zzz'],
      'NO_TESTS_EXECUTED',
    ],
    ['a path that matches nothing', JEST, { 'a.test.js': PASS }, ['other'], 'NO_TESTS_EXECUTED'],
    ['no test files', JEST, {}, [], 'NO_TESTS_EXECUTED'],
    [
      'no test files, allowed by the project',
      `${JEST} --passWithNoTests`,
      {},
      [],
      'NO_TESTS_EXECUTED',
    ],
    ['only skipped tests', JEST, { 'a.test.js': "test.skip('x', () => {})" }, [], 'SKIPPED'],
    ['only planned tests', JEST, { 'a.test.js': "test.todo('x')" }, [], 'SKIPPED'],
    ['a script that runs no tests', 'node -e 0', {}, [], 'ERROR'],
    ['a script that stops without a result', 'node -e "process.exit(3)"', {}, [], 'ERROR'],
    ['no test script', undefined, {}, [], 'UNSUPPORTED'],
  ])(
    'unit_tests with %s',
    async (_label, script, files, args, status) => {
      project(script, undefined, files);
      const result = await validate('unit_tests', args);
      expect([result.status, result.stderr]).toEqual([status, expect.any(String)]);
    },
    30000,
  );

  test.each([
    ['a clean file', { 'a.js': 'let a;' }, 'a.js', 'PASSED'],
    ['a problem', { 'a.js': 'debugger;' }, 'a.js', 'FAILED'],
    ['only ignored files', { 'a.js': 'debugger;' }, '--ignore-pattern a.js a.js', 'SKIPPED'],
    ['no files', {}, '--no-error-on-unmatched-pattern nothing.js', 'NO_TESTS_EXECUTED'],
    ['a wrong option', {}, '--no-such-option', 'ERROR'],
  ])(
    'lint with %s',
    async (_label, files, rest, status) => {
      project(undefined, `${ESLINT} ${rest}`, files);
      expect((await validate('lint')).status).toBe(status);
    },
    30000,
  );

  test('requests that cannot be served are UNSUPPORTED, and too slow ones TIMEOUT', async () => {
    project(JEST, ESLINT);
    expect((await validate('nope')).status).toBe('UNSUPPORTED');
    expect((await validate('unit_tests', ['--config=x'])).status).toBe('UNSUPPORTED');
    VALIDATION_REGISTRY.slow = {
      command: 'node',
      args: ['-e', 'setTimeout(()=>{},9e4)'],
      timeout: 100,
    };
    try {
      expect((await validate('slow')).status).toBe('TIMEOUT');
    } finally {
      delete VALIDATION_REGISTRY.slow;
    }
  });

  const UNPROVEN = [
    'FAILED',
    'NO_TESTS_EXECUTED',
    'SKIPPED',
    'TIMEOUT',
    'ERROR',
    'UNSUPPORTED',
    'CRASHED',
    'made up',
  ];

  test.each(UNPROVEN)('evidence and corrections do not accept %s', async status => {
    const evidence = new EvidenceAggregator();
    evidence.addEvidence({ type: 'EXECUTION', source: 'unit_tests', status });
    expect(evidence.hasPassingEvidence('EXECUTION')).toBe(false);
    expect(evidence.hasFailingEvidence('EXECUTION')).toBe(true);

    const verifier = new CorrectionVerifier({
      workspace: dir,
      fingerprintWorkspace: () => 'f'.repeat(64),
      validationRunner: { run: async () => ({ status }) },
    });
    const result = await verifier.verify({ category: 'Logic' }, {}, 'f'.repeat(64));
    expect(result.hasPassingEvidence('EXECUTION')).toBe(false);
  });

  test('a verdict counts checks as proof only when they passed', async () => {
    const server = await startLocalReviewServer(() => ({
      verdict: 'APPROVED',
      confidence: 0.99,
      findings: [],
    }));
    try {
      const executor = new ReviewExecutor({ provider: server.createProvider(), repoRoot: REPO });
      const reviewRun = await executor.executeReview({
        reviewers: ['security-auditor'],
        code: '+ const z = 1;',
        task: 'Audit test',
      });
      const verified = checks =>
        VerdictAggregator.aggregate({ results: reviewRun.results, reviewRun, checks, tier: 1 })
          .trustSummary.claimCorrectnessVerified;
      expect(verified([{ check: 'c', result: 'PASSED' }])).toBe(true);
      expect(verified([{ check: 'c', passed: true }])).toBe(true);
      for (const result of UNPROVEN) {
        expect([result, verified([{ check: 'c', result }])]).toEqual([result, false]);
        expect(
          verified([
            { check: 'c', result: 'PASSED' },
            { check: 'd', result },
          ]),
        ).toBe(false);
      }
      expect(verified([])).toBe(false);
      expect(verified([{ check: 'c' }])).toBe(false);
      expect(verified([{ check: 'c', result: 'PASSED', passed: false }])).toBe(false);
    } finally {
      await server.close();
    }
  });
});

describe('installed scripts that run tests', () => {
  test.each([
    ['jest', 0, 'Tests:       1 skipped, 5 passed, 6 total', 'PASSED'],
    [
      'jest, colours',
      0,
      '\u001b[1mTests:\u001b[22m  \u001b[32m2 passed\u001b[39m, 2 total',
      'PASSED',
    ],
    ['jest, nothing', 0, 'No tests found, exiting with code 0', 'NO_TESTS_EXECUTED'],
    ['jest, nothing, failing', 1, 'No tests found, exiting with code 1', 'NO_TESTS_EXECUTED'],
    ['jest, all skipped', 0, 'Tests:       3 skipped, 3 total', 'SKIPPED'],
    ['jest, a failure', 1, 'Tests:       1 failed, 5 passed, 6 total', 'FAILED'],
    ['vitest', 0, '      Tests  3 passed (3)', 'PASSED'],
    ['vitest, nothing', 0, 'No test files found, exiting with code 0', 'NO_TESTS_EXECUTED'],
    ['mocha', 0, '  4 passing (5ms)\n  1 pending', 'PASSED'],
    ['mocha, nothing', 0, '  0 passing (1ms)', 'NO_TESTS_EXECUTED'],
    ['mocha, all pending', 0, '  0 passing (1ms)\n  2 pending', 'SKIPPED'],
    ['node:test', 0, '# tests 2\n# pass 2\n# fail 0\n# skipped 0', 'PASSED'],
    ['node:test, symbols', 0, 'ℹ tests 2\nℹ pass 2\nℹ skipped 0', 'PASSED'],
    ['node:test, nothing', 0, '# tests 0\n# pass 0\n# skipped 0', 'NO_TESTS_EXECUTED'],
    ['pytest', 0, '==== 7 passed, 1 warning in 0.12s ====', 'PASSED'],
    ['pytest, nothing', 5, '==== no tests ran in 0.01s ====', 'NO_TESTS_EXECUTED'],
    ['pytest, all skipped', 0, '==== 2 skipped in 0.01s ====', 'SKIPPED'],
    ['go', 0, '=== RUN   TestA\n--- PASS: TestA (0.00s)\nPASS\nok  \tx\t0.1s', 'PASSED'],
    ['go, nothing', 0, '?   \tx\t[no test files]', 'NO_TESTS_EXECUTED'],
    [
      'go, filter',
      0,
      'testing: warning: no tests to run\nPASS\nok  \tx\t0.1s [no tests to run]',
      'NO_TESTS_EXECUTED',
    ],
    ['an unknown program', 0, 'ok', 'UNSUPPORTED'],
    ['silence', 0, '', 'UNSUPPORTED'],
    ['an unknown program that fails', 2, 'bad', 'FAILED'],
    ['a stopped program', null, '5 passed', 'ERROR'],
    // Text that looks like a result, but is part of a test title or printed by a test
    ['pytest title', 0, 'a.py::t[3 failed] PASSED\n=== 1 passed in 0.01s ===', 'PASSED'],
    ['node title', 0, '✔ says 3 failed (1ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0', 'PASSED'],
    ['mocha title', 0, '  ✔ shows 3 failing\n\n  1 passing (3ms)', 'PASSED'],
    ['go title', 0, '    a.go:5: 3 failed\n--- PASS: TestA (0.00s)\nPASS\nok  \tx\t0.1s', 'PASSED'],
    [
      'node, all skipped',
      0,
      '﹣ prints 3 passed checks (1ms) # SKIP\nℹ tests 1\nℹ pass 0\nℹ skipped 1',
      'SKIPPED',
    ],
    [
      'go, all skipped',
      0,
      '=== RUN   TestA\n--- SKIP: TestA (0.00s)\nPASS\nok  \tx\t0.1s',
      'SKIPPED',
    ],
    [
      'jest, all skipped, with text',
      0,
      'Tests: 4 passed, 4 total\n4 passed\nTest Suites: 1 skipped, 0 of 1 total\nTests:       1 skipped, 1 total',
      'SKIPPED',
    ],
    // node --test reports a file without tests as one passed test with the file's name
    [
      'node, empty file',
      0,
      '✔ empty.test.js (59.5ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0',
      'NO_TESTS_EXECUTED',
    ],
    [
      'node, empty file in a folder',
      0,
      '✔ my dir\\e f.test.js (57.9ms)\nℹ tests 1\nℹ pass 1',
      'NO_TESTS_EXECUTED',
    ],
    [
      'node, empty file, tap',
      0,
      '# Subtest: empty.test.js\nok 1 - empty.test.js\n  ---\n  ...\n1..1\n# tests 1\n# pass 1',
      'NO_TESTS_EXECUTED',
    ],
    [
      'node, empty and skipped',
      0,
      '✔ empty.test.js (5ms)\n﹣ s (1ms) # SKIP\nℹ tests 2\nℹ pass 1\nℹ skipped 1',
      'SKIPPED',
    ],
    [
      'node, empty and real',
      0,
      '✔ empty.test.js (72.6ms)\n✔ real a.js (1.6ms)\nℹ tests 2\nℹ pass 2',
      'PASSED',
    ],
    [
      'node 18, a file with a test',
      0,
      '# Subtest: /p/a.test.js\n    # Subtest: real\n    ok 1 - real\n    1..1\nok 1 - /p/a.test.js\n1..1\n# tests 1\n# pass 1',
      'PASSED',
    ],
    [
      'jest, a file that cannot load',
      1,
      'Test Suites: 1 failed, 1 total\nTests:       0 total',
      'FAILED',
    ],
    ['vitest, whole summary', 0, ' Test Files  1 passed (1)\n      Tests  3 passed (3)', 'PASSED'],
    [
      'jest skipped, then mocha',
      0,
      'Test Suites: 1 skipped, 0 of 1 total\nTests:       1 skipped, 1 total\n\n  2 passing (5ms)',
      'PASSED',
    ],
    ['failures hidden by the script', 0, '  1 passing (3ms)\n  2 failing\n', 'FAILED'],
    ['pytest, expected failure', 0, '=== 1 xfailed in 0.02s ===', 'PASSED'],
    ['pytest, quiet', 0, '.\n1 passed in 0.01s', 'PASSED'],
    ['pytest, all left out', 5, '=== 3 deselected in 0.01s ===', 'NO_TESTS_EXECUTED'],
    ['unittest', 0, 'Ran 3 tests in 0.001s\n\nOK (skipped=1)', 'PASSED'],
    ['unittest, all skipped', 0, 'Ran 1 test in 0.001s\n\nOK (skipped=1)', 'SKIPPED'],
    ['unittest, nothing', 0, 'Ran 0 tests in 0.000s\n\nOK', 'NO_TESTS_EXECUTED'],
    [
      'cargo',
      0,
      'test result: ok. 2 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out',
      'PASSED',
    ],
    ['cargo, ignored', 0, 'test result: ok. 0 passed; 0 failed; 1 ignored; 0 measured', 'SKIPPED'],
    ['tape', 0, 'ok 1 works\n\n1..1\n# tests 1\n# pass  1\n\n# ok', 'PASSED'],
    ['node-tap', 0, 'Asserts:  1 pass  0 fail  1 of 1 complete', 'PASSED'],
    ['jasmine', 0, '3 specs, 0 failures, 1 pending spec', 'PASSED'],
    ['jasmine, all pending', 0, '1 spec, 0 failures, 1 pending spec', 'SKIPPED'],
    ['bun', 0, ' 3 pass\n 0 fail\nRan 3 tests across 1 file. [9.00ms]', 'PASSED'],
    ['bun, all skipped', 0, ' 0 pass\n 2 skip\n 0 fail', 'SKIPPED'],
    ['uvu', 0, '  Total:     2\n  Passed:    2\n  Skipped:   0', 'PASSED'],
    ['ava', 0, '  ─\n\n  3 tests passed', 'PASSED'],
    ['playwright', 0, '  1 skipped\n  4 passed (2.1s)', 'PASSED'],
    // Turbo and pnpm put the package name before each line, and mix the lines of packages
    [
      'jest, with a prefix',
      0,
      'web:test: Test Suites: 1 passed, 1 total\nweb:test: Tests:       1 passed, 1 total',
      'PASSED',
    ],
    [
      'two packages, mixed, one all skipped and one failing',
      0,
      'packages/a test: Test Suites: 1 skipped, 0 of 1 total\npackages/b test:   1 passing (3ms)\npackages/a test: Tests:       1 skipped, 1 total\npackages/b test:   2 failing',
      'FAILED',
    ],
    [
      'a prefix, all skipped',
      0,
      'web:test: Test Suites: 1 skipped, 0 of 1 total\nweb:test: Tests:       1 skipped, 1 total',
      'SKIPPED',
    ],
    ['pytest, subtests', 0, '=== 1 passed, 1 subtests passed in 0.04s ===', 'PASSED'],
    [
      'unittest, expected failure',
      0,
      'Ran 2 tests in 0.001s\n\nOK (expected failures=1)',
      'PASSED',
    ],
    [
      'unittest, unexpected success',
      1,
      'Ran 1 test in 0.001s\n\nFAILED (unexpected successes=1)',
      'FAILED',
    ],
    [
      'node, a title that ends in a file name',
      0,
      '✔ loads config/index.js (1ms)\nℹ tests 1\nℹ pass 1',
      'PASSED',
    ],
    [
      'node, a suite named after a file',
      0,
      '▶ src/parser.test.js\n  ✔ parses (0.4ms)\n✔ src/parser.test.js (1ms)\nℹ tests 1\nℹ suites 1\nℹ pass 1',
      'PASSED',
    ],
    ['node, empty jsx file', 0, '✔ a.test.jsx (57.9ms)\nℹ tests 1\nℹ pass 1', 'NO_TESTS_EXECUTED'],
    // Everything in a folder named test is a test file for node, also in a package of a monorepo
    [
      'node, empty file in test/',
      0,
      'ok 1 - test\\\\parser.js\n1..1\n# tests 1\n# pass 1',
      'NO_TESTS_EXECUTED',
    ],
    ['node, a title about test/', 0, '✔ reads test/parser.js (1ms)\nℹ tests 1\nℹ pass 1', 'PASSED'],
    [
      'a failing package next to output without a prefix',
      0,
      '  1 passing (3ms)\nweb:test:   1 passing (3ms)\nweb:test:   2 failing',
      'FAILED',
    ],
    [
      'other text before a package that passes',
      0,
      '3 files formatted in 1.2s\nweb:test: Test Suites: 1 passed, 1 total\nweb:test: Tests:       1 passed, 1 total',
      'PASSED',
    ],
    ['a sentence with a colon', 0, 'smoke test: 5 passed', 'UNSUPPORTED'],
    ['a sentence', 0, 'All 5 passed yesterday, honestly', 'UNSUPPORTED'],
  ])('%s: exit %s is understood', (_label, code, output, status) => {
    expect(classifyTestRun(code, output)).toBe(status);
    expect(classifyTestRun(code, output.replace(/\n/g, '\r\n'))).toBe(status);
  });

  test('an empty file is recognised by its place on disk, whatever its name', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk truth '));
    try {
      for (const name of ['check', 'plain.js']) fs.writeFileSync(path.join(dir, name), 'let x;');
      for (const reporter of ['spec', 'tap']) {
        for (const file of ['check', 'plain.js', path.join(dir, 'check')]) {
          const { status, stdout } = spawnSync(
            process.execPath,
            ['--test', `--test-reporter=${reporter}`, file],
            { cwd: dir, encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } },
          );
          expect([file, status, classifyTestRun(status, stdout, undefined, dir)]).toEqual([
            file,
            0,
            'NO_TESTS_EXECUTED',
          ]);
        }
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  test('test titles are never looked up outside the project', () => {
    const stat = jest.spyOn(fs, 'statSync');
    try {
      for (const title of [
        '//evil.example/x is not a local path',
        '\\\\evil.example\\share',
        '../outside',
        'a\0b',
        'x'.repeat(5000),
      ]) {
        const output = `✔ ${title} (1ms)\nℹ tests 1\nℹ pass 1`;
        expect([title, classifyTestRun(0, output, undefined, REPO)]).toEqual([title, 'PASSED']);
      }
      // Outside Windows, a backslash is an ordinary character in a file name.
      const outside = stat.mock.calls.filter(([file]) => {
        const relative = path.relative(REPO, String(file));
        return relative.split(path.sep)[0] === '..' || path.isAbsolute(relative);
      });
      expect(outside).toEqual([]);
    } finally {
      stat.mockRestore();
    }
  });

  test('a run stopped by its time limit is a TIMEOUT', () => {
    expect(classifyTestRun(null, '5 passed', { code: 'ETIMEDOUT' })).toBe('TIMEOUT');
    expect(classifyTestRun(null, '', { code: 'ENOENT' })).toBe('ERROR');
  });

  const busy = [];
  afterAll(async () => {
    for (const dir of busy) {
      await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
    }
  }, 60000);

  const run = (script, args, scripts, files = {}, isFaster = false) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-truth-'));
    try {
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'v', scripts }));
      for (const [name, text] of Object.entries(files))
        fs.writeFileSync(path.join(dir, name), text);
      const result = spawnSync(
        process.execPath,
        [
          ...(isFaster ? ['-r', path.join(dir, 'faster.js')] : []),
          path.join(SCRIPTS, script),
          ...args.map(a => (a === 'DIR' ? dir : a)),
        ],
        {
          cwd: dir,
          encoding: 'utf8',
          env: { ...process.env, NO_COLOR: '1' },
          timeout: 60000,
          maxBuffer: 64 * 1024 * 1024,
        },
      );
      return { status: result.status, text: result.stdout + result.stderr };
    } finally {
      // On Windows a stopped npm leaves its child running, which holds the folder until it ends.
      if (isFaster) busy.push(dir);
      else fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  };
  const ONLY_TESTS = ['--skip', 'secrets,typescript,lint,build,deps,rust'];
  const CHECKLIST = ['DIR', '--trusted', '--skip', 'security,lint,schema,ux,seo,e2e'];

  test.each([
    ['test_runner.js', ['DIR'], /Tests passed|all tests passed/],
    ['verify_all.js', ONLY_TESTS, /✅|All checks passed/],
    ['checklist.js', CHECKLIST, /✅|All checks passed/],
  ])(
    '%s passes with a real test and not without one',
    (script, args, claim) => {
      const good = run(script, args, { test: JEST }, { 'a.test.js': PASS });
      expect(good.text).toMatch(/passed|✅/i);
      expect(good.status).toBe(0);
      for (const [test, files] of [
        [JEST, {}],
        [`${JEST} --passWithNoTests`, {}],
        [JEST, { 'a.test.js': "test.skip('x', () => {})" }],
        ['node -e 0', {}],
      ]) {
        const empty = run(script, args, { test }, files);
        expect([test, empty.status, claim.test(empty.text)]).toEqual([test, 1, false]);
      }
    },
    90000,
  );

  test.each([
    ['test_runner.js', ['DIR']],
    ['verify_all.js', ONLY_TESTS],
    ['checklist.js', CHECKLIST],
  ])(
    '%s reports a test command that does not end as TIMEOUT',
    (script, args) => {
      // Shortens the time limit of the script under test. Everything else is real.
      const faster = `const cp = require('child_process'); const real = cp.spawnSync;
        cp.spawnSync = (c, a, o) => real(c, a, o && o.timeout > 60000 ? { ...o, timeout: 1500 } : o);`;
      const files = { 'faster.js': faster };
      const result = run(script, args, { test: 'node -e "setTimeout(()=>{},5000)"' }, files, true);
      expect(result.status).toBe(1);
      expect(result.text).toContain('TIMEOUT');
    },
    60000,
  );

  test('test_runner.js does not succeed when it finds no way to run tests', () => {
    const { status, text } = run('test_runner.js', ['DIR'], {});
    expect(status).toBe(1);
    expect(text).toContain('UNSUPPORTED');
  });

  test('test_runner.js reads the result of a project that prints a lot', () => {
    const noisy = "process.stdout.write('x'.repeat(2e6) + '\\n'); test('real', () => {});";
    const result = run('test_runner.js', ['DIR'], { test: JEST }, { 'a.test.js': noisy });
    expect(result.status).toBe(0);
  }, 60000);

  test('a run with skipped checks is not called complete', () => {
    for (const [script, args] of [
      ['verify_all.js', ['--skip', 'secrets,typescript,lint,tests,build,deps,rust']],
      ['checklist.js', ['DIR', '--trusted', '--skip', 'security,lint,schema,tests,ux,seo,e2e']],
    ]) {
      const { text } = run(script, args, {});
      expect(text).not.toMatch(/All checks passed|safe to deploy/);
      expect(text).toMatch(/not checked/);
    }
  });
});
