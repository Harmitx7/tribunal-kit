'use strict';

/** The preview script, run as a person would run it. */

const { spawnSync } = require('child_process');
const path = require('path');
const { KERN_STATES } = require('../../src/tui/kern');
const { stripAnsi, visibleWidth } = require('../../src/tui/text');

const ROOT = path.join(__dirname, '../..');
const SCRIPT = path.join(ROOT, 'scripts/tui-preview.js');

function preview(args = [], env = {}) {
  const { NO_COLOR: _noColor, FORCE_COLOR: _forceColor, CI: _ci, ...rest } = process.env;
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { ...rest, ...env },
  });
  return { ...result, lines: result.stdout.split('\n') };
}

test.each([
  [40, 'compact'],
  [59, 'compact'],
  [80, 'standard'],
  [130, 'expanded'],
])('fits %i columns in colour, and says that its data is an example', (width, mode) => {
  const { status, stderr, stdout, lines } = preview([`--width=${width}`], { FORCE_COLOR: '3' });
  expect({ status, stderr }).toEqual({ status: 0, stderr: '' });
  expect(Math.max(...lines.map(visibleWidth))).toBeLessThanOrEqual(width);
  expect(stdout).toContain('\x1b[38;2;237;37;78');
  expect(stripAnsi(stdout)).toContain(`${width} columns`);
  expect(stripAnsi(stdout)).toContain(mode);
  expect(stripAnsi(stdout).replace(/\s+/g, ' ')).toContain('Nothing is running');
});

test('shows every component, state and status', () => {
  const { stdout } = preview(['--width', '100', '--unicode', '--no-color']);
  const { STATUSES } = require('../../src/activity/types');
  const wanted = [
    ...Object.values(KERN_STATES),
    ...Object.values(STATUSES).map(status => status.toUpperCase()),
    ...['PASS', 'WARN', 'FAIL', 'INFO', 'NOTE'],
    ...['SUCCESS ·', 'WARNING ·', 'ERROR ·', 'COMPLETED ·', 'CANCELLED ·'],
    ...['[✔ COMPLETED]', '[⊘ CANCELLED]', 'so far', 'total unknown', '██ ██ ░░', '(100%)'],
    ...['Step 2 of', 'compact', 'standard', 'expanded'],
  ];
  expect(wanted.filter(text => !stdout.includes(text))).toEqual([]);
});

test('can do without colour and without Unicode', () => {
  const { stdout } = preview(['--ascii', '--no-color'], { FORCE_COLOR: '3' });
  // The examples contain Japanese and an emoji, which stay as they are.
  const drawing = stdout.replace(/[\u3040-\u30ff\u4e00-\u9fff🚀]/gu, '');
  expect(drawing.match(/[^\x20-\x7e\n]/g)).toBeNull();
});

test.each([{ NO_COLOR: '1' }, { FORCE_COLOR: '0' }])('respects %j', env => {
  const { stdout } = preview(['--only', 'badges'], env);
  expect(stdout).toContain('PASS');
  expect(stdout).not.toContain('\x1b');
});

test('can show one part in a chosen mode', () => {
  const { stdout } = preview(['--only', 'badges,steps', '--mode', 'expanded', '--no-color']);
  expect(stdout).toMatch(/PASS[^]*completed/);
  expect(stdout).not.toContain('idle');
});

test('explains itself', () => {
  const { status, stdout } = preview(['--help']);
  expect(status).toBe(0);
  for (const option of ['--width', '--mode', '--ascii', '--unicode', '--no-color', '--only']) {
    expect(stdout).toContain(option);
  }
});

test.each([
  [['--colour'], '--colour'],
  [['--only', 'nothing'], 'nothing'],
  [['--width', 'wide'], 'wide'],
  [['--width'], '--width'],
  [['--mode', 'huge'], 'huge'],
])('%j is a mistake', (args, name) => {
  const { status, stdout, stderr } = preview(args);
  expect({ status, stdout }).toEqual({ status: 1, stdout: '' });
  expect(stderr).toContain(name);
  expect(stderr).not.toContain('    at ');
});

test('components leave a process as they found it', () => {
  const program = `
    const events = ['exit', 'beforeExit', 'SIGINT', 'SIGTERM', 'uncaughtException'];
    const state = () => JSON.stringify([
      events.map(name => process.listenerCount(name)),
      process.stdout.listenerCount('resize'),
      process.getActiveResourcesInfo().filter(name => /Timeout|Immediate/.test(name)),
    ]);
    const before = state();
    const load = () => require('./src/tui').components;
    const { componentSamples } = require('./test/helpers/component_samples');
    for (const { render } of componentSamples(load)) render({ width: 80 });
    const engine = ['scheduler.js', 'live-region.js', 'kern-view.js'];
    const loaded = Object.keys(require.cache).map(file => file.split(/[\\\\/]/).pop());
    process.stdout.write(JSON.stringify({
      isSame: state() === before,
      engine: engine.filter(name => loaded.includes(name)),
      hasComponents: loaded.includes('mascot.js'),
    }));
  `;
  const { stdout, stderr } = spawnSync(process.execPath, ['-e', program], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  expect(stderr).toBe('');
  expect(JSON.parse(stdout)).toEqual({ isSame: true, engine: [], hasComponents: true });
});
