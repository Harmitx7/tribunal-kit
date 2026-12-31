'use strict';
// node tokens.js file [...]: tokens, bytes and name of each file.
// Counted by the model itself: input tokens of a request with the file minus without it.
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const model = process.env.EVAL_MODEL || 'claude-haiku-5-5';
const run = file => {
  const args = [
    '-p',
    'Reply with OK.',
    '--model',
    model,
    '--setting-sources',
    'project',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--output-format',
    'json',
    '--tools',
    '',
  ];
  if (file) args.push('--append-system-prompt-file', path.resolve(file));
  const res = spawnSync('claude', args, {
    cwd: process.env.EVAL_TMP || os.tmpdir(),
    encoding: 'utf8',
    windowsHide: true,
  });
  const u = JSON.parse(res.stdout).usage;
  return u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens;
};
const base = run();
for (const file of process.argv.slice(2))
  console.log(`${run(file) - base}\t${fs.statSync(file).size}\t${file}`);
