'use strict';

/**
 * The terminal after a program ends in the middle of an animation, in a real process. Its
 * stderr is a pipe that calls itself a terminal, and what arrives is shown on a fake one.
 */

const path = require('path');
const { spawn } = require('child_process');
const { endedBy } = require('../helpers/cli');
const { FakeTerminal } = require('../helpers/screen');
const { stripAnsi } = require('../../src/tui/text');

const ROOT = path.resolve(__dirname, '../..').replace(/\\/g, '/');

const WORKING = `
  Object.defineProperty(process.stdout, 'isTTY', { value: true });
  Object.defineProperty(process.stderr, 'isTTY', { value: true });
  const { followOperation, ShimmerSpinner, ActivityTracker } = require('${ROOT}/src/tui');
  const tracker = new ActivityTracker({ title: 'Build' });
  followOperation(tracker);
  tracker.start('Build');
`;
const LATER = 'setTimeout(() => { %s }, 400);';

function run(code) {
  const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', WT_SESSION: 'x' };
  for (const name of ['CI', 'NO_COLOR', 'FORCE_COLOR', 'REDUCED_MOTION']) delete env[name];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', code], { env });
    const terminal = new FakeTerminal({ columns: 200 });
    const chunks = [];
    child.stderr.on('data', chunk => chunks.push(chunk));
    child.on('error', reject);
    child.on('close', (exitCode, signal) => {
      const output = Buffer.concat(chunks).toString('utf8');
      terminal.write(output);
      resolve({ exitCode, signal, output, terminal, screen: terminal.lines.join('\n') });
    });
  });
}

/** The animation was really there, and nothing of it is left. */
function expectRestored({ output, terminal, screen }) {
  expect(output).toContain('\x1b[?25l');
  expect(stripAnsi(output)).toContain('Working');
  expect(terminal.isCursorVisible).toBe(true);
  expect(screen).not.toContain('Working');
}

const ENDINGS = {
  'an uncaught error': [LATER.replace('%s', "throw new Error('it broke')"), 1, /it broke/],
  'an unhandled rejection': [
    LATER.replace('%s', "Promise.reject(new Error('it was rejected'))"),
    1,
    /it was rejected/,
  ],
  'process.exit': [LATER.replace('%s', 'process.exit(3)'), 3, /^$/],
  'nothing left to do': [LATER.replace('%s', ''), 0, /^$/],
  'an error that the program handles itself': [
    `process.on('uncaughtException', error => { console.error('handled: ' + error.message); process.exit(7); });` +
      LATER.replace('%s', "throw new Error('it broke')"),
    7,
    /^handled: it broke$/,
  ],
};

test.concurrent.each(Object.entries(ENDINGS))('%s', async (_name, [code, exitCode, screen]) => {
  const result = await run(WORKING + code);
  expectRestored(result);
  expect(result.exitCode).toBe(exitCode);
  expect(result.screen).toMatch(screen);
});

// Windows has no signals that one process can send to another: kill() ends it at once. There
// the event stands in for Ctrl+C, which Node delivers in the same way.
const SEND =
  process.platform === 'win32'
    ? signal => `process.emit('${signal}', '${signal}');`
    : signal => `process.kill(process.pid, '${signal}');`;

test.concurrent.each([
  ['SIGINT', 130],
  ['SIGTERM', 143],
])('%s', async (signal, exitCode) => {
  const code = `${LATER.replace('%s', SEND(signal))} setTimeout(() => {}, 10000);`;
  const result = await run(WORKING + code);
  expectRestored(result);
  expect(result).toMatchObject(endedBy(signal, exitCode));
});

test.concurrent('SIGINT with a handler of the program, which reports the end', async () => {
  const code = `
    process.on('SIGINT', () => { tracker.cancel('Ctrl+C'); setTimeout(() => process.exit(5), 50); });
    ${LATER.replace('%s', SEND('SIGINT'))}
    setTimeout(() => {}, 10000); // Without work left, Node 20 and later end before the signal arrives
  `;
  const result = await run(WORKING + code);
  expectRestored(result);
  expect(result.exitCode).toBe(5);
  expect(result.screen).toMatch(/Cancelled[^]*Ctrl\+C/);
});

test.concurrent('a spinner restores the terminal as well', async () => {
  const code = `new ShimmerSpinner('Working', 'x').start(); setTimeout(() => process.exit(0), 400);`;
  const result = await run(WORKING.replace("tracker.start('Build');", '') + code);
  expectRestored(result);
});

test.concurrent('loading the modules leaves nothing behind', async () => {
  const code = `
    const names = ['SIGINT', 'SIGTERM', 'exit', 'uncaughtException', 'unhandledRejection'];
    const count = () => names.map(name => process.listenerCount(name)).join();
    const before = count();
    const timers = [];
    for (const name of ['setTimeout', 'setInterval']) {
      const original = global[name];
      global[name] = (...args) => { timers.push(name); return original(...args); };
    }
    const write = process.stdout.write;
    const tui = require('${ROOT}/src/tui');
    const loaded = () => Object.keys(require.cache).filter(file => /kern|live-region|scheduler/.test(file)).length;
    const atFirst = loaded();
    const { KERN_STATES, renderKern, KernView, followOperation, LiveRegion, getScheduler } = tui;
    const kern = [KERN_STATES, renderKern, KernView, followOperation, LiveRegion, getScheduler];
    getScheduler();
    console.error(JSON.stringify({
      handlers: before === count(),
      timers,
      write: write === process.stdout.write,
      atFirst,
      later: loaded(),
      isComplete: kern.every(Boolean),
    }));
  `;
  const { output } = await run(code);
  // Most commands show no animation, so they do not wait for its modules either.
  expect(JSON.parse(output)).toEqual({
    handlers: true,
    timers: [],
    write: true,
    atFirst: 0,
    later: 4,
    isComplete: true,
  });
});
