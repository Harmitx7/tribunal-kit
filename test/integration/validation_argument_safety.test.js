'use strict';

/**
 * TK-004: tribunal_run_validation passes customArgs to the project's own test and
 * lint commands without any human approval, so an argument must never be able to
 * turn a check into a write or point it outside the workspace.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ValidationRunner, VALIDATION_REGISTRY } = require('../../src/execution/validation_runner');

const ENTRIES = ['args_jest', 'args_eslint'];

describe('validation arguments are limited to read-only selection (TK-004)', () => {
  let workspace;
  let runner;
  let started;

  beforeEach(() => {
    workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk004-')));
    // The runner only accepts workspaces inside the folder it was started from.
    jest.spyOn(process, 'cwd').mockReturnValue(workspace);
    started = path.join(workspace, 'started.json');
    // Records exactly what the project's command received, then emits a valid result.
    const probe = path.join(workspace, 'probe.js');
    fs.writeFileSync(
      probe,
      `const fs=require('fs');const a=process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(started)}, JSON.stringify(a));
const file=a.map(x=>x.startsWith('--outputFile=')?x.slice(13):null).find(Boolean)||a[a.indexOf('--output-file')+1];
fs.writeFileSync(file, a.includes('--json')
  ? JSON.stringify({success:true,numPassedTests:1,numFailedTests:0,numPendingTests:0,numTodoTests:0,numTotalTests:1,numTotalTestSuites:1,testResults:[]})
  : '[{"filePath":"a.js","errorCount":0,"messages":[]}]');`,
    );
    VALIDATION_REGISTRY.args_jest = {
      command: 'node',
      args: [probe],
      timeout: 20000,
      parser: 'jest',
    };
    VALIDATION_REGISTRY.args_eslint = {
      command: 'node',
      args: [probe],
      timeout: 20000,
      parser: 'eslint',
    };
    runner = new ValidationRunner({ workspaceRoot: workspace });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const id of ENTRIES) delete VALIDATION_REGISTRY[id];
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  const expectRefused = async (id, args) => {
    const result = await runner.run(id, args);
    expect({ args, status: result.status, ran: fs.existsSync(started) }).toEqual({
      args,
      status: 'UNSUPPORTED',
      ran: false,
    });
    expect(result.stderr).toMatch(/not allowed|must be|Too many/i);
  };

  test.each([
    ['snapshot update, short', ['-u']],
    ['snapshot update, long', ['--updateSnapshot']],
    ['snapshot update, abbreviated', ['--updateSnap']],
    ['snapshot creation', ['--ci=false']],
    ['coverage folder', ['--coverageDirectory=../elsewhere']],
    ['coverage folder in two parts', ['--coverageDirectory', 'elsewhere']],
    ['other configuration', ['--config=evil.config.js']],
    ['other configuration, short', ['-c', 'evil.config.js']],
    ['setup file that runs code', ['--setupFiles=./evil.js']],
    ['other project', ['--rootDir=..']],
    ['cache folder', ['--cacheDirectory=x']],
    ['success with no tests', ['--passWithNoTests']],
    ['result options', ['--json']],
    ['result file', ['--outputFile=x.json']],
    ['short flags together', ['-iu']],
    ['negated flag', ['--no-ci']],
    ['end of options', ['--', '-u']],
    ['unknown flag', ['--anything']],
    ['name filter whose value is a flag', ['-t', '--updateSnapshot']],
    ['name filter without a value', ['-t']],
    ['name filter with an empty value', ['--testNamePattern=']],
  ])('test command refuses %s', (_label, args) => expectRefused('args_jest', args));

  test.each([
    ['automatic fixing', ['--fix']],
    ['one kind of fixing', ['--fix-type=layout']],
    ['cache file', ['--cache', '--cache-location=notes.txt']],
    ['cache folder', ['--cache-file', 'notes.txt']],
    ['other configuration', ['--config', 'evil.js']],
    ['plugin code', ['--rulesdir=evil']],
    ['formatter code', ['--format=./evil.js']],
    ['formatter code, short', ['-f', './evil.js']],
    ['report file', ['-o', 'notes.txt']],
    ['report file joined to its flag', ['-onotes.txt']],
    ['suppression file', ['--suppress-all']],
    ['new configuration', ['--init']],
    ['test-only options', ['--runInBand']],
  ])('lint command refuses %s', (_label, args) => expectRefused('args_eslint', args));

  test.each([
    ['parent folder', '../other'],
    ['hidden parent folder', 'src/../../other'],
    ['backslash parent folder', 'src\\..\\..\\other'],
    ['absolute path', path.resolve(os.tmpdir(), 'x.js')],
    ['drive-relative path', 'C:other'],
    ['alternate data stream', 'a.js:stream'],
    ['shell expansion', '%PATH%'],
    ['shell command', 'a & calc'],
    ['shell substitution', '$(id)'],
    ['quote', 'a"b'],
    ['line break', 'a\nb'],
    ['null byte', 'a\0b'],
    ['empty text', ''],
    ['option after a space', ' --fix'],
  ])('both commands refuse a path with %s', async (_label, value) => {
    for (const id of ENTRIES) await expectRefused(id, [value]);
  });

  test('a link inside the workspace cannot lead the command outside it', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'tk004-outside-'));
    try {
      fs.symlinkSync(outside, path.join(workspace, 'linked'), 'junction');
      for (const id of ENTRIES) await expectRefused(id, ['linked/a.js']);
    } finally {
      fs.unlinkSync(path.join(workspace, 'linked'));
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  test.each([
    ['text instead of a list', '--fix'],
    ['harmless text instead of a list', 'src'],
    ['an object', { 0: '--fix', length: 1 }],
    ['a list containing a number', [1]],
    ['a list containing a list', [['--fix']]],
    ['too many values', Array.from({ length: 101 }, () => 'a')],
    ['a very long value', ['a'.repeat(1025)]],
  ])('refuses %s', async (_label, value) => {
    for (const id of ENTRIES) {
      const result = await runner.run(id, value);
      expect(result.status).toBe('UNSUPPORTED');
      expect(fs.existsSync(started)).toBe(false);
    }
  });

  test('ordinary selections still reach the command unchanged', async () => {
    fs.mkdirSync(path.join(workspace, 'src'));
    const cases = [
      ['args_jest', ['src/a.test.js', 'user-login']],
      ['args_jest', ['-t', 'adds two numbers']],
      ['args_jest', ['--testNamePattern=adds two numbers', '--runInBand']],
      ['args_jest', ['src\\a.test.js', '-i']],
      ['args_eslint', ['src', 'src/über.js', '.']],
    ];
    for (const [id, args] of cases) {
      const result = await runner.run(id, args);
      expect(result.status).toBe('PASSED');
      expect(JSON.parse(fs.readFileSync(started, 'utf8')).slice(0, args.length)).toEqual(args);
    }
    for (const nothing of [undefined, null, []]) {
      expect((await runner.run('args_jest', nothing)).status).toBe('PASSED');
    }
  });

  test('names inherited from Object are not validation commands', async () => {
    for (const id of ['constructor', '__proto__', 'toString', ['args_jest'], null]) {
      const result = await runner.run(id);
      expect(result.status).toBe('UNSUPPORTED');
      expect(result.stderr).toContain('Unknown validation ID');
    }
  });

  test('the tool description does not promise that project code is read-only', async () => {
    const { handleRequest } = require('../../bin/mcp-server');
    const { result } = await handleRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list' }).then(
      r => (r.result ? r : { result: r }),
    );
    const tool = result.tools.find(t => t.name === 'tribunal_run_validation');
    expect(tool.description).toMatch(/project's own/i);
    expect(tool.description).toMatch(/can still (change|write) files/i);
  });
});
