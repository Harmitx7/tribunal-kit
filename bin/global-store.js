const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const GLOBAL_STORE_PATH = path.join(os.homedir(), '.tribunal-kit');
const LOCAL_AGENT_PATH = path.join(__dirname, '..', '.agent');

function getPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    return String(pkg.version || '0.0.0');
  } catch {
    return '0.0.0';
  }
}

function getStoreRoot(options = {}) {
  if (options.storeRoot) return path.resolve(options.storeRoot);
  if (process.env.TRIBUNAL_GLOBAL_STORE_DIR) {
    return path.resolve(process.env.TRIBUNAL_GLOBAL_STORE_DIR);
  }
  return GLOBAL_STORE_PATH;
}

function writeFileAtomicSimple(filePath, content) {
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function initializeGlobalStore(options = {}) {
  const storeRoot = getStoreRoot(options);
  const sourceAgentPath = options.sourceAgentPath
    ? path.resolve(options.sourceAgentPath)
    : LOCAL_AGENT_PATH;
  const currentVersion = String(options.version || getPackageVersion());

  if (!fs.existsSync(storeRoot)) {
    console.log(`[Tribunal Kit] Initializing global knowledge base at ${storeRoot}...`);
    fs.mkdirSync(storeRoot, { recursive: true });
  }

  const globalAgentPath = path.join(storeRoot, '.agent');
  const versionStampPath = path.join(storeRoot, '.version');
  let cachedVersion = null;
  if (fs.existsSync(versionStampPath)) {
    try {
      cachedVersion = fs.readFileSync(versionStampPath, 'utf8').trim();
    } catch {
      cachedVersion = null;
    }
  }

  const needsRefresh = !fs.existsSync(globalAgentPath) || cachedVersion !== currentVersion;
  if (needsRefresh) {
    console.log(
      `[Tribunal Kit] Syncing specialists and skills (v${currentVersion}) to global store...`,
    );
    const stagingPath = path.join(
      storeRoot,
      `.agent.staging.${process.pid}.${crypto.randomBytes(6).toString('hex')}`,
    );
    try {
      copyDirectoryRecursiveSync(sourceAgentPath, stagingPath);
      if (fs.existsSync(globalAgentPath)) {
        fs.rmSync(globalAgentPath, { recursive: true, force: true });
      }
      fs.renameSync(stagingPath, globalAgentPath);
      writeFileAtomicSimple(versionStampPath, `${currentVersion}\n`);
    } catch (err) {
      try {
        if (fs.existsSync(stagingPath)) {
          fs.rmSync(stagingPath, { recursive: true, force: true });
        }
      } catch {}
      throw err;
    }
  }
  return {
    storeRoot,
    globalAgentPath,
    version: currentVersion,
    refreshed: needsRefresh,
  };
}

function copyDirectoryRecursiveSync(source, target) {
  if (!fs.existsSync(target)) {
    fs.mkdirSync(target, { recursive: true });
  }

  const files = fs.readdirSync(source);
  for (const file of files) {
    const sourcePath = path.join(source, file);
    const targetPath = path.join(target, file);

    if (fs.lstatSync(sourcePath).isDirectory()) {
      copyDirectoryRecursiveSync(sourcePath, targetPath);
    } else {
      fs.copyFileSync(sourcePath, targetPath);
    }
  }
}

function getGlobalAgentPath(options = {}) {
  return path.join(getStoreRoot(options), '.agent');
}

module.exports = {
  initializeGlobalStore,
  getGlobalAgentPath,
  getPackageVersion,
  GLOBAL_STORE_PATH,
};
