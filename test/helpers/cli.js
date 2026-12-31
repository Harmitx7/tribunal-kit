'use strict';

/**
 * Runs a command of the kit in a real process, at a terminal or without one, and shows what
 * arrives on a fake terminal.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { FakeTerminal } = require('./screen');

const ROOT = path.resolve(__dirname, '../..');
const WRAPPER = path.join(ROOT, 'bin/wrapper.js');
const PRELOAD = path.join(__dirname, 'cli_terminal.js');

/** What the terminal and the tests set. The command must not see where the tests run. */
const LEFT_OUT = [
  'CI',
  'NO_COLOR',
  'FORCE_COLOR',
  'REDUCED_MOTION',
  'NODE_ENV',
  'JEST_WORKER_ID',
  'NODE_OPTIONS',
  'TERM_PROGRAM',
  'TRIBUNAL_LAYA_DIR',
  'TK_MOCK_LAYA_DOWNLOAD',
];

/** A command that does not end by itself is stopped, and has no exit code then. */
const TIME_LIMIT = 20000;

const folders = [];

/** An empty folder, which `removeFolders` takes away. */
function makeFolder(name = 'project') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-cli-')));
  folders.push(root);
  const folder = path.join(root, name);
  fs.mkdirSync(folder);
  return folder;
}

function removeFolders() {
  for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true });
}

const quote = file => `"${file.replace(/\\/g, '/')}"`;

/**
 * @param {string[]} args Of `tk`
 * @param {object} [options]
 * @param {boolean | 'split'} [options.isTTY] 'split' keeps stdout and stderr apart
 * @param {string} [options.cwd]
 * @param {string} [options.home] The home folder that the command sees
 * @param {string[]} [options.preload] More files to load before the command
 * @param {string} [options.signal] Such as SIGINT:300, which arrives after 300 ms
 * @param {string} [options.input] What is typed. Without it the input is closed
 */
function runCli(args, options = {}) {
  const { isTTY = true, columns = 80, rows = 24, cwd = makeFolder(), preload = [] } = options;
  const home = options.home || makeFolder('home');
  const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', WT_SESSION: 'x' };
  for (const name of LEFT_OUT) delete env[name];
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    TK_SKIP_UPDATE_CHECK: '1',
    NODE_OPTIONS: [PRELOAD, ...preload].map(file => `--require ${quote(file)}`).join(' '),
    FAKE_TTY: isTTY === 'split' ? 'split' : isTTY ? 'joined' : '',
    FAKE_COLUMNS: String(columns),
    FAKE_ROWS: String(rows),
    FAKE_SIGNAL: options.signal || '',
    ...options.env,
  });

  return new Promise((resolve, reject) => {
    const script = options.script || WRAPPER;
    const child = spawn(process.execPath, [script, ...args], {
      cwd,
      env,
      stdio: [options.input ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    if (options.input) child.stdin.end(options.input);
    const chunks = { stdout: [], stderr: [] };
    child.stdout.on('data', chunk => chunks.stdout.push(chunk));
    child.stderr.on('data', chunk => chunks.stderr.push(chunk));
    const limit = setTimeout(() => child.kill('SIGKILL'), TIME_LIMIT);
    child.on('error', reject);
    child.on('close', (exitCode, signal) => {
      clearTimeout(limit);
      const stdout = Buffer.concat(chunks.stdout).toString('utf8');
      const stderr = Buffer.concat(chunks.stderr).toString('utf8');
      const terminal = new FakeTerminal({ columns, rows });
      try {
        terminal.write(stdout + stderr);
      } catch (error) {
        reject(error);
      }
      const screen = terminal.lines.join('\n');
      resolve({ exitCode, signal, stdout, stderr, terminal, screen, cwd, home });
    });
  });
}

/** Writes code that is loaded before a command, and returns the file for `preload`. */
function preload(code) {
  const file = path.join(makeFolder('preload'), 'index.js');
  fs.writeFileSync(file, code);
  return file;
}

/**
 * How a process ends that nobody else wants to keep alive. Windows only has the exit code.
 * Elsewhere the signal itself has to end the process, or bash would go on with a script.
 */
const endedBy = (signal, exitCode) =>
  process.platform === 'win32' ? { exitCode, signal: null } : { exitCode: null, signal };

/** Escape codes other than colours, and what else moves the cursor. */
const CURSOR_CODES = /\x1b\[(?!\d*(?:;\d+)*m)|\r(?!\n)/;

module.exports = { ROOT, CURSOR_CODES, runCli, makeFolder, removeFolders, preload, endedBy };
