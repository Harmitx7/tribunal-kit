'use strict';

/**
 * Loads terminal modules as if they ran in a given terminal. They read the terminal when they
 * are loaded, so `run` must require them itself.
 */

const TERMINAL_VARIABLES = [
  'NO_COLOR',
  'FORCE_COLOR',
  'CI',
  'COLORTERM',
  'TERM',
  'TERM_PROGRAM',
  'WT_SESSION',
  'LANG',
  'REDUCED_MOTION',
];

const TRUECOLOR = { TERM: 'xterm-256color', COLORTERM: 'truecolor' };

function override(object, name, value) {
  const original = Object.getOwnPropertyDescriptor(object, name);
  Object.defineProperty(object, name, { value, configurable: true, writable: true });
  return () => {
    if (original) Object.defineProperty(object, name, original);
    else delete object[name];
  };
}

/** Runs `run` in a terminal that is described by its variables, size and platform. */
function inTerminal(terminal, run) {
  const { env = TRUECOLOR, isTTY = true, columns = 80, platform = 'linux' } = terminal;
  const savedEnv = TERMINAL_VARIABLES.map(name => [name, process.env[name]]);
  const restore = [
    override(process.stdout, 'isTTY', isTTY),
    override(process.stdout, 'columns', isTTY ? columns : undefined),
    override(process, 'platform', platform),
  ];
  for (const name of TERMINAL_VARIABLES) delete process.env[name];
  Object.assign(process.env, env);

  try {
    let result;
    jest.isolateModules(() => {
      result = run();
    });
    return result;
  } finally {
    restore.forEach(undo => undo());
    for (const [name, value] of savedEnv) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

/** Everything that `run` prints in that terminal, as lines. */
function linesPrintedIn(terminal, run) {
  const printed = [];
  const record = (...values) => printed.push(values.map(String).join(' '));
  const spies = ['log', 'error'].map(name => jest.spyOn(console, name).mockImplementation(record));
  try {
    inTerminal(terminal, run);
  } finally {
    spies.forEach(spy => spy.mockRestore());
  }
  return printed.join('\n').split('\n');
}

module.exports = { TRUECOLOR, inTerminal, linesPrintedIn };
