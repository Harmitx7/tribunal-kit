'use strict';

/**
 * TK-034: a reviewer counts as passed only when there is a record that it ran and passed.
 * Being registered is not such a record.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '../..');
const CLI = path.join(REPO, 'bin/wrapper.js');
const { summarizeReviewers } = require('../../src/utils/reviewer_status');
const { renderReviewerGrid, ALL_REVIEWERS } = require('../../src/tui');

const CLAIMS_SUCCESS = /[1-9]\d*\/28|(?<!\b0\/28 )reviewers? (?:have )?(?:passed|verified)/i;
const env = { ...process.env, NO_COLOR: '1', TRIBUNAL_FORCE_JS: '1', TK_SKIP_UPDATE_CHECK: '1' };
const tk = (cwd, ...args) => {
  const run = spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: 'utf8' });
  if (run.error) throw run.error;
  return run;
};

describe('summary of reviewer records', () => {
  const names = ['a', 'b', 'c'];
  const summary = (...records) => summarizeReviewers(names, records);
  const ran = (name, status) => ({ name, status });

  test('without records nothing ran and nothing passed', () => {
    for (const records of [undefined, null, [], 28, 'PASSED']) {
      expect(summarizeReviewers(names, records)).toEqual({
        available: 3,
        executed: 0,
        passed: 0,
        status: 'NOT_RUN',
        reviewers: names.map(name => ({ name, status: 'NOT_RUN' })),
        others: [],
      });
    }
  });

  test('no reviewers at all is not a pass', () => {
    expect(summarizeReviewers([], [])).toMatchObject({ available: 0, status: 'NOT_RUN' });
  });

  test.each([
    ['one passed, the others are missing', [['a', 'PASSED']], 1, 1, 'INCONCLUSIVE'],
    ['all passed', names.map(n => [n, 'PASSED']), 3, 3, 'PASSED'],
    [
      'one failed',
      [
        ['a', 'PASSED'],
        ['b', 'FAILED'],
        ['c', 'PASSED'],
      ],
      3,
      2,
      'FAILED',
    ],
    ['all skipped', names.map(n => [n, 'SKIPPED']), 0, 0, 'SKIPPED'],
    [
      'some skipped',
      [
        ['a', 'PASSED'],
        ['b', 'PASSED'],
        ['c', 'SKIPPED'],
      ],
      2,
      2,
      'INCONCLUSIVE',
    ],
    [
      'an error',
      [
        ['a', 'PASSED'],
        ['b', 'ERROR'],
        ['c', 'PASSED'],
      ],
      3,
      2,
      'ERROR',
    ],
    [
      'a timeout',
      [
        ['a', 'PASSED'],
        ['b', 'TIMEOUT'],
        ['c', 'PASSED'],
      ],
      3,
      2,
      'TIMEOUT',
    ],
    [
      'unsupported',
      [
        ['a', 'PASSED'],
        ['b', 'UNSUPPORTED'],
        ['c', 'PASSED'],
      ],
      2,
      2,
      'UNSUPPORTED',
    ],
    ['a reviewer that is not registered', [['x', 'PASSED']], 0, 0, 'NOT_RUN'],
    [
      'one reviewer recorded three times',
      [
        ['a', 'PASSED'],
        ['a', 'PASSED'],
        ['a', 'PASSED'],
      ],
      1,
      1,
      'INCONCLUSIVE',
    ],
    [
      'a pass that was followed by a failure',
      [
        ['a', 'PASSED'],
        ['a', 'FAILED'],
      ],
      1,
      0,
      'FAILED',
    ],
  ])('%s', (_label, records, executed, passed, status) => {
    expect(summary(...records.map(([name, s]) => ran(name, s)))).toMatchObject({
      available: 3,
      executed,
      passed,
      status,
    });
  });

  test('words used by the telemetry are understood', () => {
    const status = word => summarizeReviewers(['a'], [ran('a', word)]).status;
    for (const word of ['SUCCESS', 'succeeded', 'Approved']) expect(status(word)).toBe('PASSED');
    for (const word of ['failure', 'REJECTED']) expect(status(word)).toBe('FAILED');
    expect(status('timed_out')).toBe('TIMEOUT');
    for (const word of ['PENDING', 'RUNNING']) expect(status(word)).toBe('NOT_RUN');
    expect(status('NO_TESTS_EXECUTED')).toBe('SKIPPED');
    // It ended, but nobody recorded what it found.
    expect(summarizeReviewers(['a'], [ran('a', 'COMPLETE')])).toMatchObject({
      executed: 1,
      passed: 0,
      status: 'INCONCLUSIVE',
    });
  });

  test('a result that cannot be read is an error, never a pass', () => {
    for (const status of [undefined, null, '', true, 1, {}, ['PASSED'], 'PASSED?', 'constructor']) {
      const result = summarizeReviewers(['a'], [{ name: 'a', status }]);
      expect(result).toMatchObject({ executed: 1, passed: 0, status: 'ERROR' });
    }
  });

  test('records that fit no known reviewer rule out a clean result', () => {
    const passed = ran('a', 'PASSED');
    for (const record of [null, 'a', 5, {}, ran('x', 'FAILED'), ran('x', 'TIMEOUT'), ran('x')]) {
      expect(summarizeReviewers(['a'], [record])).toMatchObject({
        executed: 0,
        passed: 0,
        status: 'INCONCLUSIVE',
      });
      expect(summarizeReviewers(['a'], [passed, record])).toMatchObject({
        passed: 1,
        status: 'INCONCLUSIVE',
      });
      expect(summarizeReviewers(['a'], [ran('a', 'FAILED'), record]).status).toBe('FAILED');
    }
    expect(summarizeReviewers(['a'], [ran('x', 'FAILED'), ran('x', 'PASSED')]).status).toBe(
      'NOT_RUN',
    );
  });
});

describe('commands that speak about reviewers', () => {
  let base;
  let project;
  const telemetry = () => path.join(project, '.tribunal/telemetry/dispatch.jsonl');
  const record = (...rows) => {
    fs.mkdirSync(path.dirname(telemetry()), { recursive: true });
    const lines = rows.map(([agent_name, outcome]) => JSON.stringify({ agent_name, outcome }));
    fs.writeFileSync(telemetry(), `${lines.join('\n')}\n`);
  };

  beforeAll(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'tk reviewers '));
    project = path.join(base, 'project');
    fs.mkdirSync(project);
    const run = tk(project, 'init', '--quiet');
    if (run.status !== 0) throw new Error(run.stdout + run.stderr);
  }, 60000);
  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(path.join(project, '.tribunal'), { recursive: true, force: true });
  });
  afterAll(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

  test('validate reports its own check, and that no reviewer ran', () => {
    const run = tk(project, 'validate');
    expect(run.status).toBe(0);
    expect(run.stdout).not.toMatch(CLAIMS_SUCCESS);
    expect(run.stdout).toMatch(/Structure check: PASSED/);
    expect(run.stdout).toMatch(/Reviewers: 28 available, 0 run \(NOT_RUN\)/);
  });

  test('validate --json tells available and executed reviewers apart', () => {
    const run = tk(project, 'validate', '--json');
    expect(run.status).toBe(0);
    const report = JSON.parse(run.stdout);
    expect(report).toMatchObject({
      valid: true,
      rules: 'GEMINI.md',
      subdirectories: ['agents', 'workflows', 'skills', 'scripts', 'rules'],
      reviewers: 28,
      reviewersExecuted: 0,
      reviewerVerification: 'NOT_RUN',
    });
  });

  test('records of earlier runs do not turn a structure check into a review', () => {
    record(...ALL_REVIEWERS.map(([name]) => [name, 'PASSED']));
    expect(JSON.parse(tk(project, 'validate', '--json').stdout)).toMatchObject({
      reviewersExecuted: 0,
      reviewerVerification: 'NOT_RUN',
    });
  });

  test('available reviewers are counted, not assumed', () => {
    const file = path.join(project, '.agent/agents/logic-reviewer.md');
    const content = fs.readFileSync(file);
    fs.rmSync(file);
    try {
      const report = JSON.parse(tk(project, 'validate', '--json').stdout);
      expect(report.reviewers).toBe(27);
    } finally {
      fs.writeFileSync(file, content);
    }
  });

  test('a structure that fails is invalid and claims nothing about reviewers', () => {
    const rules = path.join(project, '.agent/rules');
    fs.renameSync(rules, `${rules}-away`);
    try {
      const run = tk(project, 'validate');
      expect(run.status).toBe(1);
      expect(run.stdout + run.stderr).not.toMatch(CLAIMS_SUCCESS);
      expect(JSON.parse(tk(project, 'validate', '--json').stdout).valid).toBe(false);
    } finally {
      fs.renameSync(`${rules}-away`, rules);
    }
  });

  test('the dashboard counts recorded results only', () => {
    const cockpit = () => JSON.parse(tk(project, 'cockpit', '--json').stdout).reviewers;
    expect(cockpit()).toMatchObject({ total: 28, executed: 0, passed: 0, verdict: 'NOT_RUN' });
    record(
      ['complexity-reviewer', 'PASSED'],
      ['schema-reviewer', 'TIMEOUT'],
      ['rate-limit-reviewer', 'nonsense'],
      ['someone-else', 'PASSED'],
    );
    const report = cockpit();
    expect(report).toMatchObject({ total: 28, executed: 3, passed: 1, verdict: 'ERROR' });
    const status = name => report.reviewers.find(r => r.name === name).status;
    expect(status('complexity-reviewer')).toBe('PASSED');
    expect(status('schema-reviewer')).toBe('TIMEOUT');
    expect(status('rate-limit-reviewer')).toBe('ERROR');
    expect(status('logic-auditor')).toBe('NOT_RUN');
    const screen = tk(project, 'cockpit', '--once');
    expect(screen.stdout).toMatch(/1\/28 reviewers passed, 3 run/);
  });

  test('the dashboard names a rejection by a reviewer that is not in its list', () => {
    record(...ALL_REVIEWERS.map(([name]) => [name, 'PASSED']), ['sql-reviewer', 'REJECTED']);
    const report = JSON.parse(tk(project, 'cockpit', '--json').stdout).reviewers;
    expect(report).toMatchObject({ passed: 28, verdict: 'INCONCLUSIVE' });
    expect(report.others).toEqual([{ name: 'sql-reviewer', status: 'FAILED' }]);
    expect(tk(project, 'cockpit', '--once').stdout).toMatch(
      /Not in this list: sql-reviewer FAILED/,
    );
  });

  test('the dashboard names problems only, and each in one line', () => {
    record(
      ['planner', 'COMPLETE'],
      ['helper', 'RUNNING'],
      ...Array.from({ length: 12 }, (_, i) => [`x\n28/28 reviewers passed ${i}`, 'REJECTED']),
    );
    const { others } = JSON.parse(tk(project, 'cockpit', '--json').stdout).reviewers;
    expect(others).toHaveLength(12);
    const lines = tk(project, 'cockpit', '--once').stdout.split('\n');
    expect(lines.filter(line => /planner|helper|^28\/28/.test(line))).toEqual([]);
    expect(lines.find(line => line.includes('Not in this list'))).toMatch(/FAILED and 2 more$/);
  });

  test('all figures of the dashboard read a result in the same way', () => {
    record(['logic-auditor', ' passed '], ['schema-reviewer', ' PASSED'], ['x', ['PASSED']]);
    const { gatherOperationalTelemetry } = require('../../src/commands/cockpit');
    expect(gatherOperationalTelemetry(project)).toMatchObject({
      dispatchPassed: 2,
      completedReviewers: 2,
      zeroHallucinationIndex: '67%',
    });
  });

  test('a line that cannot be read keeps the dashboard from showing a pass', () => {
    record(...ALL_REVIEWERS.map(([name]) => [name, 'PASSED']));
    const report = () => JSON.parse(tk(project, 'cockpit', '--json').stdout).reviewers;
    expect(report()).toMatchObject({ passed: 28, verdict: 'PASSED' });
    fs.appendFileSync(telemetry(), '{"agent_name":"logic-rev\n');
    expect(report()).toMatchObject({ passed: 28, verdict: 'INCONCLUSIVE' });
    expect(tk(project, 'cockpit', '--once').stdout).toMatch(/28 run \(INCONCLUSIVE\)/);
  });

  describe('tk review --execute', () => {
    const review = (extraEnv, ...args) => {
      const clean = { ...env };
      for (const name of Object.keys(clean)) {
        if (/_API_KEY$|AUTH_TOKEN$|LLM|OLLAMA|PROVIDER|MOCK/i.test(name)) delete clean[name];
      }
      const run = spawnSync(
        process.execPath,
        [
          CLI,
          'review',
          '--execute',
          '--fixture',
          'mfa-implementation',
          '--reviewers',
          'security-auditor,logic-reviewer',
          ...args,
        ],
        { cwd: project, env: { ...clean, ...extraEnv }, encoding: 'utf8' },
      );
      if (run.error) throw run.error;
      return run;
    };

    test('marks no reviewer as passed when no provider is set up', () => {
      const run = review({});
      expect(run.status).toBe(1);
      expect(run.stdout).not.toMatch(/✓|✔/);
      expect(run.stdout).toMatch(/security-auditor \(NOT_RUN\)/);
      expect(run.stdout).toMatch(/ 0 of \d reviewer\(s\) gave a verdict/);
      const report = JSON.parse(review({}, '--json').stdout);
      expect(report.aggregated.reviewersExecuted).toEqual([]);
      expect(report.aggregated.verdict).toBe('REJECTED');
    });

    test('a reviewer that does not exist is refused, not replaced by a general one', () => {
      for (const name of ['securty-auditor', 'constructor']) {
        const run = review({}, '--mock', '--reviewers', `logic-reviewer,${name}`);
        expect(run.status).toBe(1);
        expect(run.stdout + run.stderr).toContain(`Unknown reviewer: ${name}`);
        expect(run.stdout).not.toMatch(/APPROVED/);
      }
    });

    test('a call that failed is not counted as a verdict', () => {
      const run = review({ LOCAL_LLM_URL: 'http://127.0.0.1:9' });
      expect(run.stdout).toMatch(/security-auditor \(ERROR\)/);
      expect(run.stdout).toMatch(/ 0 of \d reviewer\(s\) gave a verdict/);
      expect(run.status).toBe(1);
    });

    test('names simulated results as such, with the result of each reviewer', () => {
      const run = review({}, '--mock');
      expect(run.status).toBe(1);
      expect(run.stdout).not.toMatch(/✓ (security-auditor|logic-reviewer)\s*$/m);
      expect(run.stdout).toMatch(/security-auditor \((APPROVED|WARNING|REJECTED), simulated\)/);
    });
  });

  test('the rejection of a reviewer that was called by its earlier name is not lost', async () => {
    const { executeWithEvidenceRequests } = require('../../src/system1/evidence_resolver');
    const asked = [];
    const executor = {
      maxConcurrency: 1,
      executeReview: async ({ reviewers }) => {
        asked.push(...reviewers);
        // The executor answers under the present name.
        const results = reviewers.map(name => ({
          reviewerId: name === 'ui-ux-auditor' ? 'frontend-reviewer' : name,
          verdict: name === 'logic-reviewer' ? 'APPROVED' : 'REJECTED',
        }));
        return { reviewRunId: 'r', results, durationMs: 1 };
      },
    };
    const { results } = await executeWithEvidenceRequests({
      executor,
      decisionPlan: { files: [] },
      selectedReviewers: ['ui-ux-auditor', 'logic-reviewer', 'ui-visual-auditor'],
      initialContextExpansion: { context: [], contextMap: {} },
      repoRoot: REPO,
    });
    expect(results.map(({ reviewerId, verdict }) => [reviewerId, verdict])).toEqual([
      ['frontend-reviewer', 'REJECTED'],
      ['logic-reviewer', 'APPROVED'],
    ]);
    // Two names of one reviewer are one question.
    expect(asked).toEqual(['frontend-reviewer', 'logic-reviewer']);
  });

  test('skill certificates are not presented as reviewed code', () => {
    const { gatherOperationalTelemetry } = require('../../src/commands/cockpit');
    const folder = fs.mkdtempSync(path.join(base, 'certs '));
    fs.mkdirSync(path.join(folder, '.agent/data'), { recursive: true });
    const ledger = path.join(folder, '.agent/data/skill_certification_ledger.jsonl');
    fs.writeFileSync(ledger, '{"event":"CERTIFIED","skill":"x"}\n');
    expect(gatherOperationalTelemetry(folder)).toMatchObject({
      certPassed: 1,
      zeroHallucinationIndex: 'UNAVAILABLE',
    });
  });

  test('the MCP audit says that it runs no reviewers', async () => {
    const child = spawn(process.execPath, [path.join(REPO, 'bin/mcp-server.js')], {
      cwd: project,
      env: { ...env, TRIBUNAL_PROJECT_ROOT: project },
    });
    const send = message =>
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    let said = '';
    const answer = new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', () => reject(new Error(`no answer: ${said}`)));
      child.stdout.on('data', text => {
        said += text;
        const line = said.split('\n').find(l => l.includes('"id":3') && l.endsWith('}'));
        if (line) resolve(line);
      });
    });
    try {
      send({
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 't', version: '1' },
        },
      });
      send({ method: 'notifications/initialized' });
      send({ id: 3, method: 'tools/call', params: { name: 'run_tribunal_audit', arguments: {} } });
      expect(await answer).toMatch(/Reviewers run: 0/);
    } finally {
      child.kill();
    }
  });

  test('the coloured grid shows a tick only next to the reviewers that passed', () => {
    const lines = [];
    let render;
    jest.isolateModules(() => {
      const theme = '../../src/tui/theme';
      jest.doMock(theme, () => ({ ...jest.requireActual(theme), isTTY: true, hasColor: false }));
      ({ renderReviewerGrid: render } = require('../../src/tui/reviewer-grid'));
    });
    jest.dontMock('../../src/tui/theme');
    jest.spyOn(console, 'log').mockImplementation(text => lines.push(String(text ?? '')));
    const names = ALL_REVIEWERS.map(([name]) => name);
    render([
      { name: names[0], status: 'PASSED' },
      { name: names[1], status: 'FAILED' },
      { name: names[2], status: 'SKIPPED' },
    ]);
    const { GLYPHS } = jest.requireActual('../../src/tui/theme');
    const screen = lines.join('\n');
    expect(screen.split(`${GLYPHS.success} `)).toHaveLength(2);
    expect(screen).toContain(`${GLYPHS.success} ${names[0]}`);
    expect(screen).toContain(`${GLYPHS.failure} ${names[1]}`);
    expect(screen).toContain(`${GLYPHS.bullet} ${names[2]}`);
    expect(screen).toContain(`${GLYPHS.bullet} ${names[3]}`);
  });

  test('help and documents do not say that validate runs reviewers', () => {
    const help = tk(project, 'help').stdout + tk(project, '--help').stdout;
    expect(help).not.toMatch(/28-reviewer grid/);
    for (const file of ['README.md', 'docs/API_REFERENCE.md', 'docs/CAPABILITY_REGISTRY.md']) {
      const text = fs.readFileSync(path.join(REPO, file), 'utf8');
      expect(text).not.toMatch(/C2 --> Swarm|Trigger the 28-reviewer audit/);
      const claims = text
        .split('\n')
        .filter(line => /\bvalidate\b/.test(line) && /28[- ](specialized )?.*reviewer/i.test(line))
        .filter(line => !/runs? no|0 run/.test(line));
      expect({ file, claims }).toEqual({ file, claims: [] });
    }
  });

  test('the live dashboard shows recorded results too', async () => {
    const stdin = process.stdin;
    const lines = [];
    jest.spyOn(console, 'log').mockImplementation(text => lines.push(String(text ?? '')));
    jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    jest.spyOn(global, 'setInterval').mockImplementation(() => 0);
    jest.spyOn(process, 'once').mockImplementation(() => process);
    let cmdCockpit;
    jest.isolateModules(() => {
      jest.doMock('../../src/tui', () => ({ ...jest.requireActual('../../src/tui'), isTTY: true }));
      ({ cmdCockpit } = require('../../src/commands/cockpit'));
    });
    const resume = jest.spyOn(stdin, 'resume').mockImplementation(() => stdin);
    try {
      await cmdCockpit({ path: project }, [], false);
    } finally {
      jest.dontMock('../../src/tui');
      stdin.pause();
      resume.mockRestore();
    }
    const screen = lines.join('\n');
    expect(screen).not.toMatch(/28\/28|28 REVIEWERS/);
    expect(screen).toMatch(/0\/28 reviewers passed, 0 run/);
  });

  test('the grid marks the reviewers that passed, and ignores a bare number', () => {
    const lines = [];
    jest.spyOn(console, 'log').mockImplementation(text => lines.push(String(text ?? '')));
    renderReviewerGrid(28);
    renderReviewerGrid();
    expect(lines.join('\n')).not.toMatch(CLAIMS_SUCCESS);
    lines.length = 0;
    renderReviewerGrid(ALL_REVIEWERS.map(([name]) => ({ name, status: 'PASSED' })));
    expect(lines.join('\n')).toMatch(/28\/28 reviewers passed, 28 run/);
  });

  test('the workflow that starts all reviewers does not let inactive ones pass', () => {
    const text = fs.readFileSync(path.join(REPO, '.agent/workflows/tribunal-full.md'), 'utf8');
    expect(text).not.toMatch(/auto-pass/i);
    const verdicts = text.slice(text.indexOf('## Verdict Aggregation'));
    expect(verdicts.slice(0, verdicts.indexOf('## Retry'))).toMatch(/SKIPPED/);
    expect(verdicts).not.toMatch(/All 28 (verdicts are collected|reviewers approve)/);
  });
});
