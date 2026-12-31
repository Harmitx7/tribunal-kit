'use strict';

/**
 * The part of the terminal that is redrawn in place.
 *
 * While a picture is there, the region watches what others write to the same terminal, takes
 * the picture away before their text, and puts it back below. It hides the cursor while the
 * picture moves, and gives it back however the program ends, as far as Node is told about it:
 * nothing can clean up after `kill -9`, or `taskkill /F` on Windows.
 *
 * Terminals do not agree on the width of every character, and not all of them say when their
 * window changes. A line that wraps would take a row more than expected, and each new picture
 * would leave one behind. So the picture is drawn with wrapping off, and cut at the edge.
 */

const { streamColumns } = require('./capabilities');
const { truncateText } = require('./text');
const { fillLine } = require('./theme');

const DEFAULT_ROWS = 24;
const HIDE_CURSOR = '\x1b[?25l';
const SHOW_CURSOR = '\x1b[?25h';
const WRAP_OFF = '\x1b[?7l';
const WRAP_ON = '\x1b[?7h';
const CLEAR_LINE_END = '\x1b[K';
const CLEAR_BELOW = '\x1b[J';
const NEW_LINE = '\r\n';

const ENDS_LINE = /\n(?:\x1b\[[\d;]*m)*$/;

/** The usual exit codes, 128 and the number of the signal. */
const EXIT_CODES = { SIGINT: 130, SIGTERM: 143 };
/** Ctrl+Z. Windows has no such signal, and no way to send the others to oneself. */
const SUSPEND = 'SIGTSTP';
const hasSignals = () => process.platform !== 'win32';

/**
 * Two pictures cannot share one terminal, so there is one open region at most.
 * @type {LiveRegion | null}
 */
let openRegion = null;

function restoreTerminal() {
  if (openRegion) openRegion.dispose();
}

/**
 * Node ends the process on a signal only while nobody listens for it. So with this handler
 * alone the process has to end here, and with others it is theirs to end.
 *
 * It ends by the signal itself where that is possible, as it would without this handler: when a
 * command exits with 130 instead, bash takes the signal as handled and goes on with the script.
 */
function onSignal(signal) {
  const isAlone = process.listenerCount(signal) === 1;
  restoreTerminal();
  if (!isAlone) return;
  if (hasSignals()) process.kill(process.pid, signal);
  process.exit(EXIT_CODES[signal]);
}

/** The shell gets a clean terminal while the process stands still, and `fg` brings KERN back. */
function onSuspend() {
  const region = openRegion;
  const isAlone = process.listenerCount(SUSPEND) === 1;
  if (region) region.attempt(() => region.takeAway());
  if (!isAlone) return;
  process.removeListener(SUSPEND, onSuspend);
  process.kill(process.pid, SUSPEND);
  if (!region || !region.isOpen) return;
  process.on(SUSPEND, onSuspend);
  region.attempt(() => region.onRedraw());
}

/**
 * Handlers exist only while a region is open. They come first, so that a handler which prints
 * finds a clean terminal. An uncaught error needs none: Node emits `exit` for it as well, and
 * the program keeps its own handling of errors.
 */
function guardProcess() {
  process.on('exit', restoreTerminal);
  for (const signal of Object.keys(EXIT_CODES)) process.prependListener(signal, onSignal);
  if (hasSignals()) process.prependListener(SUSPEND, onSuspend);
}

function unguardProcess() {
  process.removeListener('exit', restoreTerminal);
  for (const signal of Object.keys(EXIT_CODES)) process.removeListener(signal, onSignal);
  process.removeListener(SUSPEND, onSuspend);
}

/** Calls `before` and `after`, which must not throw, around every write until it is released. */
function watchWrites(stream, before, after) {
  const saved = Object.getOwnPropertyDescriptor(stream, 'write');
  const original = stream.write;
  let isActive = true;

  function watchedWrite(...args) {
    if (!isActive) return original.apply(this, args);
    before(args[0]);
    const result = original.apply(this, args);
    after();
    return result;
  }
  stream.write = watchedWrite;

  return {
    stream,
    write: text => original.call(stream, text),
    release() {
      isActive = false;
      // Somebody may have wrapped it since. Then it stays, and only passes writes on.
      if (stream.write !== watchedWrite) return;
      if (saved) Object.defineProperty(stream, 'write', saved);
      else delete stream.write;
    },
  };
}

/** Every stream that ends up on the same terminal. */
function streamsOfTerminal(stream) {
  const standard = [process.stdout, process.stderr];
  if (!standard.includes(stream)) return [stream];
  return standard.filter(each => each === stream || each.isTTY);
}

function endsLine(chunk) {
  const end = typeof chunk === 'string' ? chunk.slice(-64) : Buffer.from(chunk.subarray(-64));
  return ENDS_LINE.test(String(end));
}

class LiveRegion {
  /**
   * @param {object} [options]
   * @param {any} [options.stream] A terminal. stderr keeps the output of a command clean
   * @param {() => void} [options.onRedraw] The picture is gone or no longer fits: render again
   * @param {number[] | null} [options.background] Fills the lines of the picture, and nothing else
   */
  constructor({ stream = process.stderr, onRedraw, background = null } = {}) {
    this.stream = stream;
    this._background = background;
    this.onRedraw = onRedraw || (() => {});
    /** @type {string[]} What is on the screen now */
    this._lines = [];
    /** @type {readonly string[] | null} See render */
    this._ending = null;
    this._width = 0;
    this._isMoving = true;
    this._isMidLine = false;
    this._isCursorHidden = false;
    this._isDisposed = false;
    /** @type {ReturnType<typeof watchWrites>[]} */
    this._watched = [];
    this._onResize = () => this.onRedraw();
  }

  get isOpen() {
    return openRegion === this;
  }

  /** After a signal as well, while the program ends in its own time. */
  get isDisposed() {
    return this._isDisposed;
  }

  /**
   * Replaces the picture. Writes only the lines that changed, and nothing when none did.
   *
   * @param {readonly string[]} lines
   * @param {object} [options]
   * @param {boolean} [options.isMoving] A picture at rest leaves the cursor visible, and stays on
   *   the screen when the region closes
   * @param {readonly string[]} [options.finished] Lines that go above the picture for good
   * @param {readonly string[] | null} [options.ending] What stays instead of a moving picture when
   *   the region closes, also when a signal or an error ends the program
   */
  render(lines, { isMoving = true, finished = [], ending = null } = {}) {
    if (this._isDisposed || (openRegion && !this.isOpen)) return;
    if (!this.isOpen) this._open();
    this._isMoving = isMoving;
    this._ending = ending;
    if (finished.length) this._finish(finished);
    if (this._isMidLine) return;

    const width = this._usableWidth();
    const next = this._fit(lines);
    // New lines at the end are added, so what is above them does not flicker.
    const canChange =
      width === this._width && this._lines.length > 0 && next.length >= this._lines.length;
    const picture = canChange
      ? this._changes(next)
      : this._erasure() + next.map(line => this._fill(line)).join(NEW_LINE);
    this._lines = next;
    this._width = width;
    const drawing = picture && WRAP_OFF + picture + WRAP_ON;
    this._write(this._cursor(!isMoving || next.length === 0) + drawing);
  }

  /**
   * Gives the terminal back. The last picture stays when it is given here, or when it was at
   * rest. A picture that was moving goes, because nothing moves any more. The lines that are
   * given here are not redrawn, so they can be more than the window has.
   *
   * @param {readonly string[]} [finalLines]
   */
  close(finalLines = this._ending || undefined) {
    const last = finalLines ? this._fit(finalLines, Infinity) : [];
    const ending = last.map(line => this._fill(line) + NEW_LINE).join('');
    if (!this.isOpen) return this._write(ending);

    const isKept = !finalLines && !this._isMoving && this._lines.length > 0;
    let text = isKept ? NEW_LINE : this._erasure();
    if (this._isMidLine && ending) text = NEW_LINE;
    try {
      this._write(text + ending + this._cursor(true));
    } catch {
      // The terminal is gone. An error here would change how the process ends.
    }
    this._shut();
  }

  /** Closes for good. */
  dispose() {
    this._isDisposed = true;
    if (this.isOpen) this.close();
  }

  /** Takes the picture away until the next one, because somebody else needs the terminal. */
  takeAway() {
    this._write(this._erasure() + this._cursor(true));
    this._lines = [];
  }

  /** An error of the picture costs only the picture, never the output or the work of others. */
  attempt(work) {
    try {
      work();
    } catch {
      this.dispose();
    }
  }

  _open() {
    openRegion = this;
    this._lines = [];
    this._isMidLine = false;
    this._watched = streamsOfTerminal(this.stream).map(stream =>
      watchWrites(
        stream,
        chunk => this.attempt(() => this._makeRoom(chunk)),
        () => this.attempt(() => !this._isMidLine && this.onRedraw()),
      ),
    );
    this.stream.on('resize', this._onResize);
    guardProcess();
  }

  _shut() {
    openRegion = null;
    this._lines = [];
    this._ending = null;
    this._watched.forEach(watched => watched.release());
    this._watched = [];
    this.stream.removeListener('resize', this._onResize);
    unguardProcess();
  }

  /** In one piece with the picture that follows, because it takes the place of the old one. */
  _finish(lines) {
    const above = this._fit(lines, Infinity).map(line => this._fill(line) + NEW_LINE);
    this._write((this._isMidLine ? NEW_LINE : this._erasure()) + above.join(''));
    this._isMidLine = false;
    this._lines = [];
  }

  _fill(line) {
    return this._background ? fillLine(this._background, line) : line;
  }

  _makeRoom(chunk) {
    if (!chunk || chunk.length === 0) return;
    this.takeAway();
    // Drawing after half a line, such as a question, would destroy it.
    this._isMidLine = !endsLine(chunk);
  }

  _write(text) {
    if (!text) return;
    const watched = this._watched.find(({ stream }) => stream === this.stream);
    if (watched) watched.write(text);
    else this.stream.write(text);
  }

  /** The last column stays free, because text that reaches it can wrap. */
  _usableWidth() {
    return Math.max(1, streamColumns(this.stream) - 1);
  }

  /** A picture higher than the window could not be redrawn, its top would be out of reach. */
  _fit(lines, height = Math.max(1, (this.stream.rows || DEFAULT_ROWS) - 1)) {
    const width = this._usableWidth();
    return lines.slice(0, height).map(line => truncateText(line.replace(/[\r\n]+/g, ' '), width));
  }

  /** The cursor waits at the end of the last line, so erasing starts from there. */
  _erasure() {
    if (this._lines.length === 0) return '';
    const up = this._lines.length > 1 ? `\x1b[${this._lines.length - 1}A` : '';
    return `${up}\r${CLEAR_BELOW}`;
  }

  _changes(next) {
    const last = next.length - 1;
    let row = this._lines.length - 1;
    let out = '';
    next.forEach((line, index) => {
      if (line === this._lines[index]) return;
      out += index < row ? `\x1b[${row - index}A` : NEW_LINE.repeat(index - row);
      out += `\r${this._fill(line)}${this._background ? '' : CLEAR_LINE_END}`;
      row = index;
    });
    return out + NEW_LINE.repeat(last - row);
  }

  /** The code for a visible or hidden cursor, or nothing when it is like that already. */
  _cursor(isVisible) {
    if (isVisible !== this._isCursorHidden) return '';
    this._isCursorHidden = !isVisible;
    return isVisible ? SHOW_CURSOR : HIDE_CURSOR;
  }
}

module.exports = { LiveRegion };
