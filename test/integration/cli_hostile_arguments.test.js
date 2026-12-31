'use strict';

/** What a user or an agent passes to a command is printed again as text, never as a control. */

const { runCli, makeFolder, removeFolders } = require('../helpers/cli');

jest.setTimeout(60000);
afterAll(removeFolders);

const TITLE = '\x1b]0;taken over\x07';

test('an argument that is repeated in a message cannot control the terminal', async () => {
  const cwd = makeFolder();
  const options = { cwd, isTTY: false };
  expect((await runCli(['init', '--quiet'], options)).exitCode).toBe(0);

  const results = await Promise.all([
    runCli(['context', `src/one${TITLE}.js`], options),
    runCli(['memory', 'recall', `two${TITLE}`], options),
    runCli([`three${TITLE}`], options),
  ]);
  const output = results.map(({ stdout, stderr }) => stdout + stderr);
  expect(output[0]).toContain('Context Snapshot not found for: src/one.js\n');
  expect(output[1]).toContain('No memories match query: "two"\n');
  expect(output[2]).toContain('three');
  expect(output.filter(text => text.includes(TITLE))).toEqual([]);
});
