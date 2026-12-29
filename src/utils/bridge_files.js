'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { writeFileSyncAtomic } = require('./fs');
const { assertContainedPath, assertWithinRoot } = require('./path_containment');

const BACKUP_DIR = '.agent/.backups/bridges';
// Also the prefix of the folder that uninstall leaves behind.
const PROJECT_BACKUP_DIR = '.tribunal-bridge-backups';

function assertNotSymlink(targetPath) {
  try {
    const stat = fs.lstatSync(targetPath);
    if (stat.isSymbolicLink()) {
      throw new Error(`Path security violation: Symlink rejected at ${targetPath}`);
    }
  } catch (err) {
    if (!err || err.code !== 'ENOENT') {
      throw err;
    }
  }
}

/**
 * Resolve a bridge path, refusing anything outside the project or behind a link.
 */
function resolveBridgePath(targetDir, relPath) {
  const verifiedPath = assertWithinRoot(targetDir, relPath);
  assertNotSymlink(verifiedPath);
  const parentDir = path.dirname(verifiedPath);
  assertWithinRoot(targetDir, parentDir);
  if (parentDir !== path.resolve(targetDir)) assertNotSymlink(parentDir);
  // Also covers folders that do not exist yet below a link that leaves the project.
  return assertContainedPath(path.relative(targetDir, verifiedPath), targetDir).resolvedPath;
}

/**
 * Keep a copy of a file that is about to be replaced. The name contains the content
 * hash, so repeated syncs do not pile up duplicates.
 */
function backUpBridge(targetDir, relPath, content) {
  const hash = crypto.createHash('sha256').update(content).digest('hex').slice(0, 16);
  // Creating .agent/ here would make the project look installed.
  const backupDir = fs.existsSync(path.join(targetDir, '.agent')) ? BACKUP_DIR : PROJECT_BACKUP_DIR;
  const backupRel = `${backupDir}/${relPath}.${hash}`;
  const backupPath = assertContainedPath(backupRel, targetDir).resolvedPath;
  assertNotSymlink(backupPath);
  if (!fs.existsSync(backupPath) || !fs.readFileSync(backupPath).equals(content)) {
    writeFileSyncAtomic(backupPath, content);
    if (!fs.readFileSync(backupPath).equals(content)) {
      throw new Error(`Backup verification failed for ${relPath}. The file was not replaced.`);
    }
  }
  return backupRel;
}

/**
 * Regenerate bridge files. Existing files may hold user edits even when they carry a
 * "generated" header, so every differing file is backed up first. All paths are checked
 * and all backups are written before the first file is replaced.
 *
 * @param {string} targetDir
 * @param {Array<string[] | [string, Buffer]>} bridges pairs of relative path and content
 * @returns {Array<{ relPath: string, backup: string | null }>}
 */
function overwriteBridges(targetDir, bridges) {
  const planned = bridges.map(([relPath, content]) => {
    const filePath = resolveBridgePath(targetDir, relPath);
    const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath) : null;
    return { relPath, filePath, content, existing, backup: null };
  });
  const changed = planned.filter(
    ({ existing, content }) => existing === null || !existing.equals(Buffer.from(content)),
  );
  for (const bridge of changed) {
    if (bridge.existing !== null) {
      bridge.backup = backUpBridge(targetDir, bridge.relPath, bridge.existing);
    }
  }
  for (const { filePath, content } of changed) {
    writeFileSyncAtomic(filePath, content, 'utf8');
  }
  return planned.map(({ relPath, backup }) => ({ relPath, backup }));
}

/**
 * Move saved bridge files out of .agent/ before that folder is removed. They can be the
 * only copy of instructions the user wrote.
 *
 * @returns {string | null} name of the new folder in the project, or null if none was needed
 */
function keepBridgeBackups(targetDir) {
  const source = path.join(targetDir, BACKUP_DIR);
  // Removing a link removes only the link, so its target needs no copy.
  const behindLink = ['.agent', '.agent/.backups', BACKUP_DIR].some(rel =>
    fs.lstatSync(path.join(targetDir, rel), { throwIfNoEntry: false })?.isSymbolicLink(),
  );
  if (behindLink || !fs.existsSync(source) || fs.readdirSync(source).length === 0) return null;

  const folder = `${PROJECT_BACKUP_DIR}-${Date.now()}`;
  const destination = path.join(targetDir, folder);
  // Not fs.cpSync: on Windows, Node 22 aborts the process when the path is not ASCII.
  const copy = (from, to) => {
    fs.mkdirSync(to);
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      const file = path.join(from, entry.name);
      const target = path.join(to, entry.name);
      if (entry.isDirectory()) copy(file, target);
      else if (entry.isFile()) {
        fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL);
        if (!fs.readFileSync(target).equals(fs.readFileSync(file))) {
          throw new Error(`Could not verify the copy of ${entry.name}`);
        }
      }
    }
  };
  try {
    copy(source, destination);
  } catch (error) {
    fs.rmSync(destination, { recursive: true, force: true });
    throw error;
  }
  return folder;
}

module.exports = { overwriteBridges, resolveBridgePath, keepBridgeBackups };
