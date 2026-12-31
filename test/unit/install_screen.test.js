'use strict';

/** What the screen of `init` and `update` says. */

const {
  PLANS,
  STEPS,
  commandName,
  count,
  describeChanges,
  describeFiles,
  describeScreen,
  nextCommands,
} = require('../../src/utils/install_screen');

test('every step belongs to a plan, and every plan has only known steps', () => {
  const planned = new Set(Object.values(PLANS).flat());
  expect([...planned].sort()).toEqual(Object.values(STEPS).sort());
});

test.each(Object.keys(PLANS))('the screen of %s has a title for every end', kind => {
  const { titles, steps, version } = describeScreen(kind, '9.5.1');
  expect(Object.keys(titles).sort()).toEqual([
    'cancelled',
    'completed',
    'failed',
    'running',
    'warning',
  ]);
  expect(new Set(Object.values(titles)).size).toBe(5);
  expect(steps).toBe(PLANS[kind]);
  expect(version).toBe('9.5.1');
});

test('the commands work the way the kit was started', () => {
  expect(commandName({})).toBe('tk');
  expect(commandName({ npm_command: 'run-script' })).toBe('tk');
  expect(commandName({ npm_command: 'exec' })).toBe('npx tribunal-kit');
  const { bin } = require('../../package.json');
  for (const { command } of [...nextCommands({}), ...nextCommands({ npm_command: 'exec' })]) {
    expect(bin).toHaveProperty(command.replace(/^npx /, '').split(' ')[0]);
  }
});

test('counts are words that people use', () => {
  expect([0, 1, 2].map(number => count(number, 'file'))).toEqual(['0 files', '1 file', '2 files']);
  expect(count(2, 'hash', 'hashes')).toBe('2 hashes');
  expect(describeFiles(8, 0)).toBe('8 files');
  expect(describeFiles(0, 8)).toBe('8 kept');
  expect(describeFiles(3, 5)).toBe('3 new, 5 kept');
  expect(describeFiles(0, 0)).toBe('0 files');
  expect(describeChanges({ added: [], changed: [], removed: [] })).toBe('None, it was up to date');
  expect(describeChanges({ added: ['a'], changed: [], removed: ['b', 'c'] })).toBe(
    '1 added, 0 changed, 2 removed',
  );
});
