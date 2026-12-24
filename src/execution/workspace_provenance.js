'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { assertWithinRoot } = require('../utils/path_containment');

// Covers Git-tracked and non-ignored untracked files, including working-tree edits.
// Ignored files and external resources are outside this snapshot's scope.
function fingerprintWorkspace(root) {
  const workspace = fs.realpathSync(path.resolve(root));
  const listed = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    {
      cwd: workspace,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  const entries = [...new Set(listed.split('\0').filter(Boolean))]
    .filter(name => {
      const norm = name.replace(/\\/g, '/');
      return (
        norm !== '.tribunal' &&
        !norm.startsWith('.tribunal/') &&
        !norm.startsWith('.agent/correction-runs/') &&
        !norm.startsWith('.agent/controlled-writes/') &&
        !norm.startsWith('.agent/transactions/') &&
        !norm.startsWith('.agent/.tribunal/')
      );
    })
    .sort();
  const hash = crypto.createHash('sha256');
  for (const name of entries) {
    const filename = path.resolve(workspace, name);
    const relative = path.relative(workspace, filename);
    if (relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
      throw new Error('Invalid Git path');
    hash.update(JSON.stringify(name));
    let stat;
    try {
      stat = fs.lstatSync(filename);
    } catch (error) {
      if (error.code === 'ENOENT') {
        hash.update('\0deleted\0');
        continue;
      }
      throw error;
    }
    if (stat.isSymbolicLink()) {
      hash.update('\0symlink\0').update(fs.readlinkSync(filename));
    } else if (stat.isFile()) {
      assertWithinRoot(workspace, filename);
      hash
        .update('\0file\0')
        .update(String(stat.mode & 0o111))
        .update('\0');
      hash.update(crypto.createHash('sha256').update(fs.readFileSync(filename)).digest());
    } else {
      throw new Error(`Unsupported workspace entry: ${name}`);
    }
  }
  return hash.digest('hex');
}

module.exports = { fingerprintWorkspace };
