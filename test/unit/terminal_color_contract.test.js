'use strict';

/** Colour goes through the theme or the logger, which respect NO_COLOR, FORCE_COLOR and pipes. */

const fs = require('fs');
const path = require('path');
const { getHostCapabilities, HOSTS } = require('../../src/activity/environment');

const ROOT = path.resolve(__dirname, '../..');
const COLOUR_CODE = /\\(?:x1b|u001b|033|e)\[[\d;]*m/i;
const isComment = line => /^\s*(?:\/\/|\*|\/\*)/.test(line);

function javascriptFiles(dir) {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(entry => {
    const file = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return javascriptFiles(file);
    return entry.name.endsWith('.js') ? [file] : [];
  });
}

test('only the theme and the logger write colour codes', () => {
  const offenders = [...javascriptFiles('src'), ...javascriptFiles('bin')]
    .filter(file => !file.startsWith('src/tui/') && file !== 'src/utils/logger.js')
    .filter(file =>
      fs
        .readFileSync(path.join(ROOT, file), 'utf8')
        .split('\n')
        .some(line => COLOUR_CODE.test(line) && !isComment(line)),
    );
  expect(offenders).toEqual([]);
});

test.each([
  [{ FORCE_COLOR: '1' }, true],
  [{ FORCE_COLOR: '0' }, false],
  [{ FORCE_COLOR: 'false' }, false],
  [{ FORCE_COLOR: '' }, false],
  [{ NO_COLOR: '1', FORCE_COLOR: '1' }, false],
])('host capabilities follow the same colour rules: %j in a pipe', (env, expected) => {
  expect(getHostCapabilities(HOSTS.CLI_PIPED, {}, env).supportsColor).toBe(expected);
});
