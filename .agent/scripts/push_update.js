#!/usr/bin/env node
'use strict';

/**
 * The learn step of the pre-push hook, for the project this file is installed in.
 * It runs from the project's own copy of Tribunal-kit, without npx, and works without a network.
 * Files outside .agent/ are never changed: a push must not touch the files of the user.
 * Instruction files such as CLAUDE.md that hold older rules are only named.
 * Learning sends nothing to a language model without the signed consent of the maintainer.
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
  const { outdatedBridges } = requireKit('src/utils/bridge_content');
  // Learning loads these later. Loaded here, a damaged one stops the program before any change.
  requireKit('src/commands/memory');
  require('./engineering_memory.js');
  let failed = false;
  let skipped = false;
  try {
    const result = await cmdLearn({ path: root, head: true });
    if (result && result.complete === false) throw new Error('see the messages above');
    if (result && result.skippedEvolution) skipped = true;
  } catch (error) {
    failed = true;
    console.log(`  ✖ Skill Evolution failed: ${error.message}`);
  }
  try {
    const outdated = outdatedBridges(root);
    if (outdated.length > 0) {
      console.log(`  Instruction files that may be out of date: ${outdated.join(', ')}`);
      console.log('  To check and update them: npx tribunal-kit sync');
    }
  } catch (error) {
    console.log(`  The instruction files could not be compared: ${error.message}`);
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
