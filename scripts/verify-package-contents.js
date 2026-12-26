#!/usr/bin/env node
/**
 * verify-package-contents.js — Stops packaging when npm would include a file that is not in the
 * last commit, or that differs from it: local instructions, credentials, notes or test output.
 * The "files" list in package.json cannot tell these apart from real ones.
 */

'use strict';

const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function run(command, args, root) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: false,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || `${command} failed`);
  return result.stdout;
}

function listPackagedFiles(root) {
  const npmCli =
    process.env.npm_execpath?.endsWith('npm-cli.js') === true
      ? process.env.npm_execpath
      : path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const args = ['pack', '--dry-run', '--json', '--ignore-scripts'];
  const output =
    process.platform === 'win32' || process.env.npm_execpath?.endsWith('npm-cli.js')
      ? run(process.execPath, [npmCli, ...args], root)
      : run('npm', args, root);
  const report = JSON.parse(output);
  // npm 12 reports an object keyed by package name; earlier versions report a list.
  const [pack] = Array.isArray(report) ? report : Object.values(report);
  return pack.files.map(file => file.path);
}

/** @returns {string[]} packaged files that are new or changed since the last commit */
function findUncommittedPackagedFiles(root = ROOT) {
  const git = (...args) => run('git', args, root).split('\0');
  const committed = new Set(git('ls-tree', '-r', '-z', '--name-only', 'HEAD'));
  const changed = new Set(git('diff', '-z', '--name-only', '--relative', 'HEAD'));
  // "git diff" skips files that were marked to hide local edits: S, or a lowercase letter.
  const hidden = new Set(
    git('ls-files', '-v', '-z')
      .filter(entry => /^[Sa-z] /.test(entry))
      .map(entry => entry.slice(2)),
  );
  return listPackagedFiles(root).filter(
    file => !committed.has(file) || changed.has(file) || hidden.has(file),
  );
}

function main() {
  const insideGit = spawnSync('git', ['rev-parse', '--git-dir'], { cwd: ROOT, encoding: 'utf8' });
  if (insideGit.status !== 0) {
    console.warn('⚠ Package contents were NOT checked: this folder is not a Git repository.');
    return;
  }
  const uncommitted = findUncommittedPackagedFiles();
  if (uncommitted.length > 0) {
    console.error(
      '✖ These files would be packaged but are not in the last commit as they are now:',
    );
    for (const file of uncommitted) console.error(`  ${file}`);
    console.error('Commit them if they belong in the package. Otherwise move or delete them.');
    process.exit(1);
  }
  console.log('✔ Every packaged file matches the last commit.');
}

if (require.main === module) main();

module.exports = { findUncommittedPackagedFiles, listPackagedFiles };
