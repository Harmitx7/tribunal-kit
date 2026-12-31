'use strict';

/** The logger colours text only for a terminal that shows it, and then really shows it. */

const { inTerminal, linesPrintedIn, TRUECOLOR } = require('../helpers/terminal');

const logger = () => require('../../src/utils/logger');
const GREEN = '\x1b[92mdone\x1b[0m';

const OFF = [
  ['a pipe', { isTTY: false }],
  ['NO_COLOR', { env: { ...TRUECOLOR, NO_COLOR: '1' } }],
  ['FORCE_COLOR=0', { env: { ...TRUECOLOR, FORCE_COLOR: '0' } }],
  ['FORCE_COLOR=false', { env: { ...TRUECOLOR, FORCE_COLOR: 'false' } }],
  ['CI', { env: { ...TRUECOLOR, CI: 'true' } }],
];

test.each(OFF)('%s: helpers return plain text', (_name, terminal) => {
  inTerminal(terminal, () => {
    const { c, colorize, bold, hasColor } = logger();
    expect(hasColor()).toBe(false);
    expect(c('green', 'a') + colorize('red', 'b') + bold('d')).toBe('abd');
  });
});

test.each(OFF)('%s: messages have no escape codes and no remains of them', (_name, terminal) => {
  const lines = linesPrintedIn(terminal, () => {
    const { log, ok, warn, err, dim } = logger();
    for (const print of [log, ok, warn, err, dim]) print(GREEN);
  });
  expect(lines).toHaveLength(5);
  for (const line of lines) expect(line).toMatch(/^[^\x1b[]*done$/);
});

test('colours reach a terminal', () => {
  const [line] = linesPrintedIn({}, () => {
    const { log, c } = logger();
    log(`  ${c('green', 'done')} now`);
  });
  expect(line).toBe(`  ${GREEN} now`);
});

test('FORCE_COLOR=1 colours a pipe', () => {
  const [line] = linesPrintedIn({ isTTY: false, env: { FORCE_COLOR: '1' } }, () => {
    const { log, c } = logger();
    log(c('green', 'done'));
  });
  expect(line).toBe(GREEN);
});

test('messages cannot control the terminal', () => {
  const [line] = linesPrintedIn({}, () => logger().log('a\x1b[2J\x1b]0;title\x07b'));
  expect(line).toBe('ab');
});
