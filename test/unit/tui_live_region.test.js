'use strict';

/** Redrawing in place: what is on the screen, the cursor, and the output of others. */

const { FakeTerminal } = require('../helpers/screen');
const { LiveRegion } = require('../../src/tui/live-region');
const { visibleWidth } = require('../../src/tui/text');

const open = [];
const setUp = (size, options) => {
  const terminal = new FakeTerminal(size);
  terminal.write('$ tk something\n');
  const region = new LiveRegion({ stream: terminal, ...options });
  open.push(region);
  terminal.writes.length = 0;
  return { terminal, region };
};
afterEach(() => open.splice(0).forEach(region => region.dispose()));

const SIGNALS = ['SIGINT', 'SIGTERM', 'exit', 'uncaughtException', 'unhandledRejection'];
const listeners = () => SIGNALS.map(name => process.listenerCount(name));

describe('drawing', () => {
  test('the first picture comes after what was there', () => {
    const { terminal, region } = setUp();
    region.render(['one', 'two']);
    expect(terminal.lines).toEqual(['$ tk something', 'one', 'two']);
    expect(terminal.isCursorVisible).toBe(false);
  });

  test('a new picture replaces the old one', () => {
    const { terminal, region } = setUp();
    region.render(['one', 'two', 'three']);
    region.render(['1', 'two', '3']);
    expect(terminal.lines).toEqual(['$ tk something', '1', 'two', '3']);
  });

  test.each([
    ['shorter', ['a', 'b', 'c'], ['x']],
    ['longer', ['a'], ['x', 'y', 'z']],
    ['empty', ['a', 'b'], []],
  ])('a %s picture leaves nothing of the old one', (_name, before, after) => {
    const { terminal, region } = setUp();
    region.render(before);
    region.render(after);
    expect(terminal.lines).toEqual(['$ tk something', ...after]);
    region.render(before);
    expect(terminal.lines).toEqual(['$ tk something', ...before]);
  });

  test('a thousand pictures take the room of one', () => {
    const { terminal, region } = setUp({ rows: 6 });
    for (let i = 0; i < 1000; i++) region.render([`frame ${i}`, 'still', `${i % 7}`]);
    expect(terminal.lines).toEqual(['$ tk something', 'frame 999', 'still', '5']);
  });

  test('the same picture is not written again', () => {
    const { terminal, region } = setUp();
    region.render(['one', 'two']);
    const writes = terminal.writes.length;
    region.render(['one', 'two']);
    expect(terminal.writes.length).toBe(writes);
  });

  test('only the lines that changed are written, in one piece', () => {
    const { terminal, region } = setUp();
    region.render(['top', 'visor 1', 'bottom']);
    terminal.writes.length = 0;
    region.render(['top', 'visor 2', 'bottom']);
    expect(terminal.writes.length).toBe(1);
    expect(terminal.output).toContain('visor 2');
    expect(terminal.output).not.toMatch(/top|bottom/);
  });
});

describe('a background', () => {
  const FILL = /\x1b\[[^m]*m/;

  test('fills the lines of the picture, and no others', () => {
    const { terminal, region } = setUp({}, { background: [12, 12, 12] });
    region.render(['one', 'two']);
    expect(terminal.output.match(/\x1b\[K/g)).toHaveLength(2);
    terminal.write('a line of somebody else\n');
    const own = terminal.writes.find(write => write.includes('somebody'));
    expect(own).not.toMatch(FILL);
    region.close(['the end']);
    expect(terminal.lines).toEqual(['$ tk something', 'a line of somebody else', 'the end']);
  });

  test('a line that did not change is not filled again', () => {
    const { terminal, region } = setUp({}, { background: [12, 12, 12] });
    region.render(['top', '1', 'bottom']);
    terminal.writes.length = 0;
    region.render(['top', '2', 'bottom']);
    expect(terminal.output.match(/\x1b\[K/g)).toHaveLength(1);
    expect(terminal.output).not.toMatch(/top|bottom/);
  });
});

describe('a picture that grows', () => {
  test('gets its new lines below, and nothing above them is written again', () => {
    const { terminal, region } = setUp();
    region.render(['one', 'two']);
    terminal.writes.length = 0;
    region.render(['one', 'two', '', 'four']);
    expect(terminal.output).not.toMatch(/one|two|\x1b\[J/);
    expect(terminal.lines).toEqual(['$ tk something', 'one', 'two', '', 'four']);
    region.render(['1', 'two', 'three', 'four']);
    expect(terminal.lines).toEqual(['$ tk something', '1', 'two', 'three', 'four']);
  });

  test('also when an old line changes with it, and at the end of the window', () => {
    const { terminal, region } = setUp({ rows: 5 });
    region.render(['one']);
    region.render(['ONE', 'two', 'three', '']);
    region.render(['one', 'two', 'three', 'four']);
    expect(terminal.lines).toEqual(['$ tk something', 'one', 'two', 'three', 'four']);
  });
});

describe('finished lines', () => {
  test('go above the picture for good, also when they are more than the window has', () => {
    const { terminal, region } = setUp({ rows: 5 });
    region.render(['old']);
    const finished = Array.from({ length: 12 }, (_, i) => `line ${i}`);
    region.render(['a'], { finished });
    region.render(['b', 'c']);
    expect(terminal.lines).toEqual(['$ tk something', ...finished, 'b', 'c']);
    region.close();
    expect(terminal.lines).toEqual(['$ tk something', ...finished]);
  });
});

describe('an ending', () => {
  const ENDING = ['all', 'of', 'it'];

  test('stays when the region closes without another one', () => {
    const { terminal, region } = setUp();
    region.render(['moving'], { ending: ENDING });
    region.close();
    region.close();
    expect(terminal.lines).toEqual(['$ tk something', ...ENDING]);
    expect(terminal.isCursorVisible).toBe(true);
  });

  test('belongs to its picture: the next one without an ending just goes', () => {
    const { terminal, region } = setUp();
    region.render(['moving'], { ending: ENDING });
    region.render(['moving on']);
    region.close();
    expect(terminal.lines).toEqual(['$ tk something']);
  });

  test('stays once when the program ends', () => {
    const { terminal, region } = setUp();
    region.render(['moving'], { ending: ENDING });
    const [restore] = process.listeners('exit').slice(-1);
    /** @type {any} */ (restore)(0);
    region.dispose();
    expect(terminal.lines).toEqual(['$ tk something', ...ENDING]);
  });
});

describe('size', () => {
  test.each([5, 12, 20, 40])('no line reaches the edge of %i columns', columns => {
    const { terminal, region } = setUp({ columns });
    const line = 'A line with \x1b[92mcolour\x1b[0m, 日本語 and 🚀 in it, longer than that';
    const rowsBefore = terminal.lines.length;
    region.render([line, line]);
    region.render([`!${line}`, line]);
    // Two lines are two rows, so nothing wrapped.
    expect(terminal.lines.length).toBe(rowsBefore + 2);
    expect(terminal.lines.slice(-2).filter(text => visibleWidth(text) >= columns)).toEqual([]);
  });

  test('a picture is never higher than the window', () => {
    const { terminal, region } = setUp({ rows: 4 });
    for (let i = 0; i < 20; i++) region.render(Array.from({ length: 9 }, (_, n) => `${n}:${i}`));
    expect(terminal.lines).toEqual(['$ tk something', '0:19', '1:19', '2:19']);
  });

  test('a new width is used for the next picture, and others keep their lines', () => {
    const { terminal, region } = setUp({ columns: 40 });
    region.render(['a line of thirty characters....', 'two']);
    terminal.resize(20);
    region.render(['a line of thirty characters....', 'two']);
    expect(terminal.lines).toEqual(['$ tk something', 'a line of thirty...', 'two']);
  });

  test.each([
    [
      'characters that the terminal shows wider than expected',
      { columns: 30, widthOf: character => (character.includes('\u200d') ? 8 : 1) },
      '👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦',
    ],
    [
      'a window that got narrower without telling',
      { columns: 60, windowColumns: 25 },
      'a line of thirty-five characters...',
    ],
  ])('%s leave no old pictures behind', (_name, size, line) => {
    const { terminal, region } = setUp(size);
    for (let i = 0; i < 20; i++) region.render([`${i} ${line}`, `second ${i}`]);
    expect(terminal.lines.length).toBe(3);
    expect(terminal.lines[2]).toBe('second 19');
    region.close();
    expect(terminal.lines).toEqual(['$ tk something']);
  });

  test('only the picture is cut at the edge, everything that stays can wrap', () => {
    const { terminal, region } = setUp({ columns: 60, windowColumns: 25 });
    region.render(['kern']);
    expect(terminal.isWrapping).toBe(true);
    terminal.write('a message of more than twenty-five\n');
    region.render(['kern']);
    region.close(['an ending of more than twenty-five']);
    expect(terminal.isWrapping).toBe(true);
    expect(terminal.lines).toEqual([
      '$ tk something',
      'a message of more than tw',
      'enty-five',
      'an ending of more than tw',
      'enty-five',
    ]);
  });

  test('tells when the window changes, and stops listening afterwards', () => {
    const onRedraw = jest.fn();
    const { terminal, region } = setUp({}, { onRedraw });
    region.render(['one']);
    terminal.resize(30);
    expect(onRedraw).toHaveBeenCalledTimes(1);
    region.close();
    terminal.resize(50);
    expect(onRedraw).toHaveBeenCalledTimes(1);
    expect(terminal.listenerCount('resize')).toBe(0);
  });
});

describe('output of others', () => {
  test('stays, above the picture', () => {
    const onRedraw = jest.fn();
    const { terminal, region } = setUp({}, { onRedraw });
    region.render(['kern', 'working']);
    terminal.write('a log line\n');
    expect(terminal.lines).toEqual(['$ tk something', 'a log line']);
    expect(onRedraw).toHaveBeenCalledTimes(1);
    region.render(['kern', 'working']);
    expect(terminal.lines).toEqual(['$ tk something', 'a log line', 'kern', 'working']);
  });

  test('keeps an unfinished line, such as a question, to itself', () => {
    const { terminal, region } = setUp();
    region.render(['kern']);
    terminal.write('Continue? (y/n) ');
    expect(terminal.isCursorVisible).toBe(true);
    region.render(['kern']);
    expect(terminal.lines).toEqual(['$ tk something', 'Continue? (y/n)']);
    terminal.write('y\n');
    region.render(['kern']);
    expect(terminal.lines).toEqual(['$ tk something', 'Continue? (y/n) y', 'kern']);
    expect(terminal.isCursorVisible).toBe(false);
  });

  test('a colour reset after the line end does not make it unfinished', () => {
    const { terminal, region } = setUp();
    region.render(['kern']);
    terminal.write('\x1b[92mgreen\n\x1b[0m');
    region.render(['kern']);
    expect(terminal.lines).toEqual(['$ tk something', 'green', 'kern']);
  });

  test('bytes and callbacks work as before', () => {
    const { terminal, region } = setUp();
    const write = jest.spyOn(terminal, 'write');
    region.render(['kern']);
    write.mockClear();
    const callback = () => {};
    terminal.write(Buffer.from('bytes\n'), 'utf8', callback);
    const passed = write.mock.calls.find(([chunk]) => Buffer.isBuffer(chunk));
    expect(passed).toEqual([Buffer.from('bytes\n'), 'utf8', callback]);
    region.render(['kern']);
    expect(terminal.lines).toEqual(['$ tk something', 'bytes', 'kern']);
  });

  test('arrives when the picture cannot be taken away', () => {
    const { terminal, region } = setUp();
    const arrived = [];
    let isBroken = false;
    terminal.write = function (chunk) {
      if (isBroken && String(chunk).startsWith('\x1b')) throw new Error('EIO');
      arrived.push(chunk);
      return true;
    };
    region.render(['kern', 'working']);
    isBroken = true;
    expect(terminal.write('important\n')).toBe(true);
    expect(terminal.write('more\n')).toBe(true);
    expect(arrived.slice(-2)).toEqual(['important\n', 'more\n']);
    expect(region.isOpen).toBe(false);
  });

  test('arrives when the picture cannot be drawn again', () => {
    const onRedraw = () => {
      throw new Error('renderer broke');
    };
    const { terminal, region } = setUp({}, { onRedraw });
    region.render(['kern']);
    expect(terminal.write('important\n')).toBe(true);
    expect(terminal.write('more\n')).toBe(true);
    expect(terminal.lines).toEqual(['$ tk something', 'important', 'more']);
    expect(terminal.isCursorVisible).toBe(true);
    expect(region.isOpen).toBe(false);
  });

  test('an error of their own write reaches the one who writes', () => {
    const { terminal, region } = setUp();
    region.render(['kern']);
    const write = FakeTerminal.prototype.write;
    const spy = jest.spyOn(FakeTerminal.prototype, 'write').mockImplementation(function (chunk) {
      if (chunk === 'theirs\n') throw new Error('ENOSPC');
      return write.call(this, chunk);
    });
    region.close();
    region.render(['kern']);
    try {
      expect(() => terminal.write('theirs\n')).toThrow('ENOSPC');
    } finally {
      spy.mockRestore();
    }
  });

  test('the stream gets its own write back', () => {
    const { terminal, region } = setUp();
    region.render(['kern']);
    expect(Object.keys(terminal)).toContain('write');
    region.close();
    expect(Object.keys(terminal)).not.toContain('write');
    expect(terminal.write).toBe(FakeTerminal.prototype.write);
  });

  test('a wrapper that somebody added later stays, and output still arrives', () => {
    const { terminal, region } = setUp();
    region.render(['kern']);
    const ours = terminal.write;
    const theirs = function (chunk) {
      return ours.call(this, `> ${chunk}`);
    };
    terminal.write = theirs;
    region.close();
    expect(terminal.write).toBe(theirs);
    terminal.write('later\n');
    expect(terminal.lines).toEqual(['$ tk something', '> later']);

    // The old wrapper is still in between, and must not take our own picture for foreign text.
    region.render(['kern 1', 'working']);
    region.render(['kern 2', 'working']);
    expect(terminal.writes[terminal.writes.length - 1]).not.toContain('working');
  });
});

describe('closing', () => {
  test('removes a moving picture and shows the cursor', () => {
    const { terminal, region } = setUp();
    region.render(['kern', 'working']);
    region.close();
    expect(terminal.lines).toEqual(['$ tk something']);
    expect(terminal.isCursorVisible).toBe(true);
  });

  test('can leave a last picture, and the next output comes below it', () => {
    const { terminal, region } = setUp();
    region.render(['kern', 'working', 'on it']);
    region.close(['kern', 'done']);
    terminal.write('$ ');
    expect(terminal.lines).toEqual(['$ tk something', 'kern', 'done', '$']);
    expect(terminal.isCursorVisible).toBe(true);
  });

  test('starts a new line when an unfinished one is there', () => {
    const { terminal, region } = setUp();
    region.render(['kern']);
    terminal.write('50 percent');
    region.close(['done']);
    expect(terminal.lines).toEqual(['$ tk something', '50 percent', 'done']);
  });

  test('a picture at rest stays, with the cursor visible', () => {
    const { terminal, region } = setUp();
    region.render(['kern', 'working']);
    region.render(['kern', 'approval needed'], { isMoving: false });
    expect(terminal.isCursorVisible).toBe(true);
    region.close();
    terminal.write('$ ');
    expect(terminal.lines).toEqual(['$ tk something', 'kern', 'approval needed', '$']);
  });

  test('again and again does nothing more', () => {
    const { terminal, region } = setUp();
    region.render(['kern']);
    region.close();
    const writes = terminal.writes.length;
    region.close();
    region.dispose();
    region.close();
    expect(terminal.writes.length).toBe(writes);
  });

  test('without a picture writes nothing', () => {
    const { terminal, region } = setUp();
    region.close();
    expect(terminal.output).toBe('');
  });

  test('a closed region can be used again, a disposed one cannot', () => {
    const { terminal, region } = setUp();
    region.render(['one']);
    region.close();
    region.render(['two']);
    expect(terminal.lines).toEqual(['$ tk something', 'two']);
    region.dispose();
    region.render(['three']);
    expect(terminal.lines).toEqual(['$ tk something']);
    expect(terminal.isCursorVisible).toBe(true);
  });

  test('only one region draws at a time', () => {
    const { terminal, region } = setUp();
    const other = new LiveRegion({ stream: terminal });
    open.push(other);
    region.render(['first']);
    other.render(['second']);
    expect(terminal.lines).toEqual(['$ tk something', 'first']);
    region.close();
    other.render(['second']);
    expect(terminal.lines).toEqual(['$ tk something', 'second']);
  });
});

describe('the process', () => {
  const PLATFORM = Object.getOwnPropertyDescriptor(process, 'platform');
  const setPlatform = value => Object.defineProperty(process, 'platform', { ...PLATFORM, value });
  let exit;
  let kill;
  beforeEach(() => {
    exit = jest.spyOn(process, 'exit').mockImplementation(() => undefined);
    kill = jest.spyOn(process, 'kill').mockImplementation(() => true);
  });
  afterEach(() => {
    exit.mockRestore();
    kill.mockRestore();
    Object.defineProperty(process, 'platform', PLATFORM);
  });

  test('has handlers only while a picture is there', () => {
    const before = listeners();
    const { region } = setUp();
    expect(listeners()).toEqual(before);
    region.render(['kern']);
    const [sigint, sigterm, exiting, uncaught, unhandled] = before;
    // Errors keep the handling that the program has.
    expect(listeners()).toEqual([sigint + 1, sigterm + 1, exiting + 1, uncaught, unhandled]);
    region.render(['kern 2']);
    region.close();
    expect(listeners()).toEqual(before);
  });

  // Windows cannot send a signal, so only the exit code tells what happened. Elsewhere the
  // signal has to end the process: after an exit code, bash goes on with the next command.
  test.each([
    ['win32', 'SIGINT', 130, []],
    ['win32', 'SIGTERM', 143, []],
    ['linux', 'SIGINT', 130, [[process.pid, 'SIGINT']]],
    ['darwin', 'SIGTERM', 143, [[process.pid, 'SIGTERM']]],
  ])('on %s, %s restores the terminal and ends with %i', (platform, signal, code, sent) => {
    setPlatform(platform);
    const saved = process.listeners(signal);
    process.removeAllListeners(signal);
    try {
      const { terminal, region } = setUp();
      region.render(['kern']);
      process.emit(signal, signal);
      expect(terminal.isCursorVisible).toBe(true);
      expect(terminal.lines).toEqual(['$ tk something']);
      expect(kill.mock.calls).toEqual(sent);
      expect(exit.mock.calls).toEqual([[code]]);
      region.render(['kern']);
      expect(terminal.lines).toEqual(['$ tk something']);
      expect(process.listenerCount(signal)).toBe(0);
    } finally {
      saved.forEach(listener => process.on(signal, listener));
    }
  });

  test('a terminal that is gone does not change how the process ends', () => {
    const saved = process.listeners('SIGINT');
    process.removeAllListeners('SIGINT');
    try {
      const { terminal, region } = setUp();
      let isGone = false;
      terminal.write = function (chunk) {
        if (isGone) throw new Error('EPIPE');
        return FakeTerminal.prototype.write.call(this, chunk);
      };
      region.render(['kern']);
      isGone = true;
      expect(() => process.emit('SIGINT', 'SIGINT')).not.toThrow();
      expect(exit.mock.calls).toEqual([[130]]);
      expect(region.isOpen).toBe(false);
    } finally {
      saved.forEach(listener => process.on('SIGINT', listener));
    }
  });

  test('a program with its own handler decides itself when to end', () => {
    const { terminal, region } = setUp();
    const seen = [];
    const handler = () => seen.push(terminal.isCursorVisible);
    process.once('SIGINT', handler);
    try {
      region.render(['kern']);
      process.emit('SIGINT', 'SIGINT');
    } finally {
      process.removeListener('SIGINT', handler);
    }
    expect(seen).toEqual([true]);
    expect(kill).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
  });

  test('Ctrl+Z gives the terminal to the shell, and the picture comes back afterwards', () => {
    setPlatform('linux');
    const onRedraw = jest.fn();
    const { terminal, region } = setUp({}, { onRedraw });
    const seen = [];
    kill.mockImplementation((pid, signal) => {
      const isDefault = process.listenerCount('SIGTSTP') === 0;
      seen.push([pid, signal, isDefault, terminal.isCursorVisible, terminal.lines]);
      return true;
    });
    region.render(['kern', 'working']);
    for (let round = 1; round <= 2; round++) {
      process.emit('SIGTSTP', 'SIGTSTP');
      expect(onRedraw).toHaveBeenCalledTimes(round);
      region.render(['kern', 'working']);
    }
    const stopped = [process.pid, 'SIGTSTP', true, true, ['$ tk something']];
    expect(seen).toEqual([stopped, stopped]);
    expect(terminal.lines).toEqual(['$ tk something', 'kern', 'working']);
    region.close();
    expect(process.listenerCount('SIGTSTP')).toBe(0);
    expect(exit).not.toHaveBeenCalled();
  });

  test('Ctrl+Z with a handler of the program is for the program', () => {
    setPlatform('linux');
    const { terminal, region } = setUp();
    const handler = jest.fn();
    process.on('SIGTSTP', handler);
    try {
      region.render(['kern']);
      process.emit('SIGTSTP', 'SIGTSTP');
      expect(handler).toHaveBeenCalledTimes(1);
      expect(kill).not.toHaveBeenCalled();
      expect(terminal.isCursorVisible).toBe(true);
    } finally {
      process.removeListener('SIGTSTP', handler);
    }
  });

  test('the end of the process restores the terminal', () => {
    const before = process.listeners('exit');
    const { terminal, region } = setUp();
    region.render(['kern']);
    const added = process.listeners('exit').filter(listener => !before.includes(listener));
    expect(added.length).toBe(1);
    added[0]();
    expect(terminal.isCursorVisible).toBe(true);
    expect(terminal.lines).toEqual(['$ tk something']);
  });
});
