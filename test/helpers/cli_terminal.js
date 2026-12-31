'use strict';

/**
 * Loaded into a command of the kit before it starts (see cli.js). Marks its output as a
 * terminal, and optionally sends stderr into stdout, so that a test gets both in their order.
 * Processes that the command starts inherit it.
 */

const { FAKE_TTY, FAKE_COLUMNS, FAKE_ROWS, FAKE_SIGNAL } = process.env;

if (FAKE_TTY) {
  for (const stream of [process.stdout, process.stderr]) {
    Object.defineProperty(stream, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(stream, 'columns', { value: Number(FAKE_COLUMNS), configurable: true });
    Object.defineProperty(stream, 'rows', { value: Number(FAKE_ROWS), configurable: true });
  }
  if (FAKE_TTY === 'joined') {
    // One terminal is behind both. The console looks its streams up at the first use.
    Object.defineProperty(process, 'stderr', { value: process.stdout, configurable: true });
  }
}

// Windows has no signals that one process can send to another: kill() ends it at once. There
// the event stands in for Ctrl+C, which Node delivers in the same way.
if (FAKE_SIGNAL) {
  const [signal, delay] = FAKE_SIGNAL.split(':');
  const send = () => {
    if (process.platform === 'win32') process.emit(signal, signal);
    else process.kill(process.pid, signal);
  };
  setTimeout(send, Number(delay)).unref();
}
