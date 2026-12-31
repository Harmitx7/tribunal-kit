'use strict';

/** `tk system1` at a terminal and without one, in real processes. The network is fake. */

const fs = require('fs');
const path = require('path');
const { CURSOR_CODES, runCli, removeFolders, endedBy } = require('../helpers/cli');

const FAKE = path.join(__dirname, '../helpers/fake_system1.js');

const setup = (options = {}) =>
  runCli(['system1', 'setup', ...(options.args || [])], {
    ...options,
    preload: [FAKE],
    env: { FAKE_SYSTEM1: 'nothing', ...options.env },
  });

const layaDir = home => path.join(home, '.tribunal-kit', 'laya');
const MESSAGES = [
  '[1/5] Installing isolated runtime',
  '✓ Dependencies verified',
  '[2/5] Acquiring model',
  '✓ Model acquired',
  '[3/5] Verifying model',
  '✓ SHA-256 verified',
  '[4/5] Initializing ONNX Runtime',
  '✓ Runtime initialized',
  '[5/5] Running health check',
  '✓ Health check passed',
];

/** Every message is there, once and in order. */
function expectMessages(text, messages) {
  const found = messages.map(message => text.split(message).length - 1);
  expect(Object.fromEntries(messages.map((message, index) => [message, found[index]]))).toEqual(
    Object.fromEntries(messages.map(message => [message, 1])),
  );
  const positions = messages.map(message => text.indexOf(message));
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
}

jest.setTimeout(40000);
afterAll(removeFolders);

describe('at a terminal', () => {
  test.concurrent('KERN moves, the messages stay, and a panel says what is ready', async () => {
    const result = await setup({ env: { FAKE_WAIT: '300' } });
    expect(result.exitCode).toBe(0);
    expectMessages(result.screen, MESSAGES);
    expect(result.stdout).toContain('\x1b[?25l');
    expect(result.stdout).toMatch(/Working[^]*Working/);
    expect(result.terminal.isCursorVisible).toBe(true);
    expect(result.screen).not.toContain('Working');
    // The dots of the old spinner had a timer of their own.
    expect(result.stdout).not.toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/);

    const panel = result.screen.slice(result.screen.indexOf('✓ Health check passed'));
    expect(panel).toMatch(/COMPLETED/);
    expect(panel).toMatch(/Provider +Laya/);
    expect(panel).toMatch(/Runtime +ONNX Runtime/);
    expect(panel).toMatch(/Integrity +VERIFIED/);
    expect(panel).toMatch(/Status +READY/);
    // The panel takes the place of the plain result.
    expect(panel).not.toContain('SYSTEM-1 READY');
    const config = path.join(layaDir(result.home), 'config.json');
    expect(JSON.parse(fs.readFileSync(config, 'utf8'))).toMatchObject({ enabled: true });
  });

  test.concurrent.each([
    ['npm', '[1/5]', /Command failed: npm ci/, null],
    ['download', '[2/5]', /getaddrinfo ENOTFOUND huggingface\.co/, null],
    ['checksum', '[3/5]', /Hash mismatch for laya\.onnx/, '✖ SHA-256 mismatch'],
    ['tokenizer', '[3/5]', /Missing tokenizer\/tokenizer\.json/, '✖ Missing tokenizer'],
    ['load', '[4/5]', /onnxruntime could not be loaded/, null],
  ])('a failure: %s', async (fault, lastStep, reason, message) => {
    const result = await setup({ env: { FAKE_SYSTEM1: fault } });
    // The timer of the old spinner kept the process going after most errors.
    expect(result.signal).toBeNull();
    expect(result.exitCode).toBe(1);
    expect(result.terminal.isCursorVisible).toBe(true);
    expect(result.screen).toContain(lastStep);
    if (message) expectMessages(result.screen, [message]);

    const panel = result.screen.slice(result.screen.indexOf('ERROR'));
    expect(panel).toMatch(reason);
    expect(panel).toMatch(/\n\nTribunal Kit remains fully usable[^]*\n {2}tk system1 setup/);
    expect(result.screen).not.toMatch(/COMPLETED|Working|installation failed/);
  });

  test.concurrent.each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ])('%s gives the terminal back', async (signal, exitCode) => {
    const result = await setup({ signal: `${signal}:1500`, env: { FAKE_WAIT: '5000' } });
    expect(result).toMatchObject(endedBy(signal, exitCode));
    expect(result.stdout).toContain('\x1b[?25l');
    expect(result.terminal.isCursorVisible).toBe(true);
    expect(result.screen).toMatch(/\[2\/5\] Acquiring model$/);
  });

  test.concurrent.each([
    ['NO_COLOR', { NO_COLOR: '1' }],
    ['FORCE_COLOR=0', { FORCE_COLOR: '0' }],
    ['REDUCED_MOTION', { REDUCED_MOTION: '1' }],
  ])('%s: the same messages without motion, then the panel', async (_name, env) => {
    const result = await setup({ env });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toMatch(CURSOR_CODES);
    expectMessages(result.screen, MESSAGES);
    expectMessages(result.screen, ['... Downloading...', '... Verifying SHA-256...']);
    expect(result.screen).toMatch(/COMPLETED/);
    expect(result.screen).not.toContain('Working');
  });

  test.concurrent('stdout gets the messages, and stderr what moves', async () => {
    const { stdout, stderr } = await setup({ isTTY: 'split' });
    expectMessages(stdout, MESSAGES);
    expect(stdout).not.toMatch(CURSOR_CODES);
    expect(stdout).not.toMatch(/COMPLETED|Working/);
    expect(stderr).toContain('COMPLETED');
  });

  test.concurrent('the status is a panel that does not move', async () => {
    const result = await runCli(['system1', 'status']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toMatch(CURSOR_CODES);
    expect(result.screen).toMatch(/Installation +NOT_INSTALLED/);
    expect(result.screen).toMatch(/Enabled +No/);
    expect(result.screen).toMatch(/Fallback +AVAILABLE/);
  });
});

describe('without a terminal', () => {
  const PLAIN = {
    'a pipe': { isTTY: false },
    CI: { isTTY: true, env: { CI: 'true' } },
    'TERM=dumb': { isTTY: true, env: { TERM: 'dumb' } },
  };

  test.concurrent.each(Object.entries(PLAIN))('%s: only plain text', async (_name, options) => {
    const result = await setup(options);
    expect(result.exitCode).toBe(0);
    expect(result.stdout + result.stderr).not.toMatch(/\x1b|\r/);
    expectMessages(result.screen, [...MESSAGES, 'SYSTEM-1 READY', 'Status       READY']);
    expect(result.screen).toContain(`Cache        ${layaDir(result.home)}`.slice(0, 80));
    expect(result.screen).not.toContain('COMPLETED');
  });

  test.concurrent('a failure', async () => {
    const result = await setup({ isTTY: false, env: { FAKE_SYSTEM1: 'checksum' } });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('  ✖       ✖ SHA-256 mismatch\n');
    expectMessages(result.stdout, [
      '... Verifying SHA-256...',
      'System-1 installation failed.',
      'Hash mismatch for laya.onnx',
      '  tk system1 setup',
    ]);
  });

  test.concurrent.each([true, false])('--quiet prints nothing, terminal: %s', async isTTY => {
    const { exitCode, stdout, stderr } = await setup({ isTTY, args: ['--quiet'] });
    expect(exitCode).toBe(0);
    expect(stdout + stderr).toBe('');
  });
});
