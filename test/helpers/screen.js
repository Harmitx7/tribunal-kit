'use strict';

/**
 * A terminal that interprets what is written to it, so that tests can check what a person
 * would see instead of comparing escape codes. It knows only the codes that the kit uses, and
 * throws on any other.
 */
const { EventEmitter } = require('events');
const { visibleWidth } = require('../../src/tui/text');

// An emoji that is joined from others is one character, as in terminals that know them.
const SEQUENCE = /\x1b\[(\??)([\d;]*)([A-Za-z])|\x1b|\p{Emoji}(?:\u200d\p{Emoji})+|[\s\S]/gu;

class FakeTerminal extends EventEmitter {
  /**
   * @param {object} [options]
   * @param {number} [options.windowColumns] The real width, when `columns` is out of date: under
   *   Windows Terminal, Node does not notice that a window changed
   * @param {(character: string) => number} [options.widthOf] Terminals disagree about some emoji
   */
  constructor({ columns = 80, rows = 24, isTTY = true, windowColumns, widthOf } = {}) {
    super();
    Object.assign(this, { columns, rows, isTTY });
    this.windowColumns = windowColumns;
    this.widthOf = widthOf || visibleWidth;
    this.isWrapping = true;
    this.buffer = [[]];
    this.row = 0;
    this.column = 0;
    this.isCursorVisible = true;
    this.writes = [];
  }

  /** Everything that is visible or has scrolled away, without the empty lines at the end. */
  get lines() {
    const text = this.buffer.map(cells => Array.from(cells, cell => cell ?? ' ').join(''));
    return text
      .join('\n')
      .replace(/\s+$/, '')
      .split('\n')
      .map(line => line.trimEnd());
  }

  get output() {
    return this.writes.join('');
  }

  write(chunk) {
    const text = String(chunk);
    this.writes.push(text);
    for (const [all, mark, parameters, command] of text.matchAll(SEQUENCE)) {
      if (command) this.control(mark, parameters, command);
      else if (all === '\r') this.column = 0;
      else if (all === '\n') this.lineFeed();
      else if (all === '\x1b') throw new Error(`Unknown escape in ${JSON.stringify(text)}`);
      else this.print(all);
    }
    return true;
  }

  print(character) {
    const width = this.widthOf(character);
    const columns = this.windowColumns || this.columns;
    if (this.column + width > columns) {
      if (this.isWrapping) this.lineFeed();
      else this.column = Math.max(0, columns - width);
    }
    const cells = this.buffer[this.row];
    cells[this.column] = character;
    for (let extra = 1; extra < width; extra++) cells[this.column + extra] = '';
    this.column += width;
  }

  lineFeed() {
    this.column = 0;
    this.row++;
    if (this.row === this.buffer.length) this.buffer.push([]);
  }

  control(mark, parameters, command) {
    const count = Number(parameters || 0);
    if (mark && parameters === '25') this.isCursorVisible = command === 'h';
    else if (mark && parameters === '7') this.isWrapping = command === 'h';
    else if (mark) throw new Error(`Unknown mode ${parameters}`);
    else if (command === 'm') return;
    else if (command === 'A') {
      // A cursor cannot go above the window, so lines that scrolled away are out of reach.
      const top = Math.max(0, this.buffer.length - this.rows);
      this.row = Math.max(top, this.row - Math.max(1, count));
    } else if (command === 'G') this.column = Math.max(1, count) - 1;
    else if (command === 'K' && count === 0) this.buffer[this.row].length = this.column;
    else if (command === 'K' && count === 2) this.buffer[this.row] = [];
    else if (command === 'J' && count === 0) {
      this.buffer[this.row].length = Math.min(this.buffer[this.row].length, this.column);
      this.buffer.length = this.row + 1;
    } else throw new Error(`Unknown control ${parameters}${command}`);
  }

  resize(columns) {
    this.columns = columns;
    this.emit('resize');
  }
}

module.exports = { FakeTerminal };
