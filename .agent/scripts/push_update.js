#!/usr/bin/env node
'use strict';

/**
 * The learn and sync steps of the pre-push hook, for the project this file is installed in.
 * They run from the project's own copy of Tribunal-kit, without npx, and work without a network.
 * If the environment has an API key for a language model, learning sends it the pushed changes.
 *
 * The last line is the result: "   Update: DONE", "   Update: INCOMPLETE" (Skill Evolution was
 * skipped, nothing failed) or "   Update: FAILED". Without such a line this program did not run
 * to its end, whatever its exit code says.
 */

const fs = require('fs');
const path = require('path');
const { requireKit } = require('./_kit');

/**
 * Git starts hooks in the folder of the project. The location of this file is no replacement:
 * a linked .agent/ belongs to another project, which must not be changed.
 */
function getProjectRoot() {
  const root = process.cwd();
  const own = path.join(root, '.agent', 'scripts');
  if (!fs.existsSync(own) || fs.realpathSync(own) !== fs.realpathSync(__dirname)) {
    throw new Error('Run this in the project folder: node .agent/scripts/push_update.js');
  }
  return root;
}

async function main() {
  const root = getProjectRoot();
  const { cmdLearn } = requireKit('src/commands/learn');
  const { cmdSync } = requireKit('src/commands/sync');
  // Learning loads these later. Loaded here, a damaged one stops the program before any change.
  requireKit('src/commands/memory');
  require('./engineering_memory.js');
  const steps = [
    ['Skill Evolution', () => cmdLearn({ path: root, head: true })],
    ['IDE Sync', () => cmdSync({ path: root }, false, [])],
  ];
  let failed = false;
  let skipped = false;
  for (const [name, run] of steps) {
    try {
      const result = await run();
      if (result && result.complete === false) throw new Error('see the messages above');
      if (result && result.skippedEvolution) skipped = true;
    } catch (error) {
      failed = true;
      console.log(`  ✖ ${name} failed: ${error.message}`);
    }
  }
  console.log(`   Update: ${failed ? 'FAILED' : skipped ? 'INCOMPLETE' : 'DONE'}`);
  process.exitCode = failed ? 1 : 0;
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 2;
  });
}

module.exports = { main };
