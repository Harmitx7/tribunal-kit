#!/usr/bin/env node
/**
 * Tribunal-Kit Core Wrapper
 *
 * This script routes commands to the ultra-fast Rust binary if available and supported.
 * For legacy commands (or if the binary isn't available/compiled yet), it gracefully
 * falls back to the original JavaScript implementation.
 */

const fs = require('fs');
const path = require('path');

let _spawnSync = null;
function spawnSyncLazy(...args) {
  if (!_spawnSync) _spawnSync = require('child_process').spawnSync;
  return _spawnSync(...args);
}
let _os = null;
function getOs() {
  if (!_os) _os = require('os');
  return _os;
}
let _crypto = null;
function getCrypto() {
  if (!_crypto) _crypto = require('crypto');
  return _crypto;
}
// Loaded only when there is a message to colour, to keep the start fast.
function tint(color, text) {
  return require('../src/utils/logger').c(color, text);
}

// Commands that have been fully ported to Rust so far
const RUST_COMMANDS = new Set([
  'init',
  'validate',
  'status',
  'sync',
  'memory',
  'min-context',
  'dag-schedule',
  'context-compress',
  'context-broker',
  'optimize-step',
  'impact-tier',
  'sdd',
  'fitness',
  'telemetry-record',
  'telemetry-summary',
  'resolve-skills',
  'heatmap',
  'pollinate',
  'leaderboard',
  'benchmark',
  'genome',
  'purge',
  'ast-extract',
  'hook',
  'uninstall',
]);

/**
 * Freeze a Set against accidental or external mutation while preserving
 * `instanceof Set` and read-only iteration semantics.
 */
function freezeSet(set) {
  const immutableError = method => () => {
    throw new TypeError(`Cannot call .${method}() on immutable wrapper command registry`);
  };
  Object.defineProperties(set, {
    add: { value: immutableError('add'), enumerable: false },
    delete: { value: immutableError('delete'), enumerable: false },
    clear: { value: immutableError('clear'), enumerable: false },
  });
  return Object.freeze(set);
}

freezeSet(RUST_COMMANDS);

// Stage 1 / 1.2, Wave 0 & RC-A4 Containment: force authoritative JS engines (or fail closed
// for unimplemented native-only legacy tools) when native handlers bypass governance, containment,
// memory locking, or CLI parity, or are uncertified legacy commands.
const QUARANTINED_NATIVE_COMMANDS = freezeSet(
  new Set([
    'impact-tier',
    'optimize-step',
    'memory',
    'dag-schedule',
    'hook',
    'uninstall',
    'init',
    'sync',
    'sdd',
    'pollinate',
    'purge',
    'benchmark',
    'genome',
    'heatmap',
    'leaderboard',
    'telemetry-summary',
    'fitness',
  ]),
);

// Known stale/defective pre-RC frozen binary SHA-256 digests that must never execute unsafely.
const BLOCKED_BINARY_SHA256 = new Set([
  'e4a3f9237ac6c207408f2b8c287d99454c466dea2ff7dbb4a68724b54639e956',
  'f7d4ea1966f0a1e2638842d2d5e88b121de1905908297b08c4b1805f5e094853',
  '555ea608a66641ccd942d6b994ff982d36ff06316dc2028b780f5f060effe919',
]);

function isCommandQuarantined(command) {
  return typeof command === 'string' && QUARANTINED_NATIVE_COMMANDS.has(command);
}

function isPathContainedWithin(rootDir, targetPath) {
  try {
    const realRoot = fs.realpathSync(rootDir);
    const realTarget = fs.realpathSync(targetPath);
    const rel = path.relative(realRoot, realTarget);
    if (!rel) return true;
    return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

function isGenuineDevRepoRoot(rootDir) {
  try {
    if (!fs.existsSync(path.join(rootDir, 'Cargo.toml'))) return false;
    if (!fs.existsSync(path.join(rootDir, 'crates', 'core', 'Cargo.toml'))) return false;
    const pkgPath = path.join(rootDir, 'package.json');
    if (!fs.existsSync(pkgPath)) return false;
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return Boolean(pkg && pkg.name === 'tribunal-kit');
  } catch {
    return false;
  }
}

function resolveChecksumExpected(checksumsObj, platform, arch, binPath) {
  if (!checksumsObj || typeof checksumsObj !== 'object') return null;
  const key = `${platform}-${arch}`;
  const raw = checksumsObj[key] || checksumsObj[path.basename(binPath)];
  if (typeof raw === 'string' && /^[a-f0-9]{64}$/i.test(raw.trim())) {
    return raw.trim().toLowerCase();
  }
  if (
    raw &&
    typeof raw === 'object' &&
    typeof raw.sha256 === 'string' &&
    /^[a-f0-9]{64}$/i.test(raw.sha256.trim())
  ) {
    return raw.sha256.trim().toLowerCase();
  }
  return null;
}

function verifyBinaryIntegrity(binPath, options = {}) {
  if (!binPath || typeof binPath !== 'string') {
    return false;
  }
  const resolvedBin = path.resolve(binPath);
  try {
    if (!fs.existsSync(resolvedBin) || !fs.statSync(resolvedBin).isFile()) {
      return false;
    }

    const fileBuf = fs.readFileSync(resolvedBin);
    const actualHash = getCrypto().createHash('sha256').update(fileBuf).digest('hex').toLowerCase();

    // Always block stale/defective pre-RC binary digests, even inside tests.
    if (BLOCKED_BINARY_SHA256.has(actualHash)) {
      return false;
    }

    const platform = getOs().platform();
    const arch = getOs().arch();
    const kitRoot = path.resolve(__dirname, '..');

    // Confine synthetic test hash override strictly to genuine dev repo Jest test runner context.
    const isJestRunner =
      process.env.NODE_ENV === 'test' &&
      typeof process.env.JEST_WORKER_ID === 'string' &&
      process.env.JEST_WORKER_ID.trim().length > 0;
    const isDevTestContext =
      isJestRunner &&
      isGenuineDevRepoRoot(kitRoot) &&
      fs.existsSync(path.join(kitRoot, 'test'));
    if (isDevTestContext && process.env.TRIBUNAL_TEST_EXPECTED_HASH) {
      return actualHash === process.env.TRIBUNAL_TEST_EXPECTED_HASH.trim().toLowerCase();
    }

    if (options && options.pkgDir) {
      if (!isPathContainedWithin(options.pkgDir, resolvedBin)) {
        return false;
      }
      if (options.expectedPkgName) {
        const pkgJsonPath = path.join(options.pkgDir, 'package.json');
        if (!fs.existsSync(pkgJsonPath)) return false;
        const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
        if (!pkg || pkg.name !== options.expectedPkgName) return false;
        if (Array.isArray(pkg.os) && !pkg.os.includes(platform)) return false;
        if (Array.isArray(pkg.cpu) && !pkg.cpu.includes(arch)) return false;
      }

      const pkgManifests = [
        path.join(options.pkgDir, 'checksums.json'),
        path.join(options.pkgDir, 'bin', 'checksums.json'),
      ];
      for (const manifestPath of pkgManifests) {
        if (fs.existsSync(manifestPath)) {
          const checksums = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
          const expected = resolveChecksumExpected(checksums, platform, arch, resolvedBin);
          if (!expected) {
            return false;
          }
          return actualHash === expected;
        }
      }
      // Production optional packages must be positively authenticated via checksums.json.
      return false;
    }

    const kitManifestPath = path.join(kitRoot, 'bin', 'checksums.json');
    if (fs.existsSync(kitManifestPath)) {
      const checksums = JSON.parse(fs.readFileSync(kitManifestPath, 'utf8'));
      const expected = resolveChecksumExpected(checksums, platform, arch, resolvedBin);
      if (!expected) {
        return false;
      }
      return actualHash === expected;
    }

    if (isGenuineDevRepoRoot(kitRoot)) {
      const targetRoots = [
        path.join(kitRoot, 'target'),
        path.join(kitRoot, 'crates', 'core', 'target'),
      ];
      return targetRoots.some(
        rootDir => fs.existsSync(rootDir) && isPathContainedWithin(rootDir, resolvedBin),
      );
    }

    return false;
  } catch {
    return false;
  }
}

function getBinaryPath(command = null) {
  if (isCommandQuarantined(command)) {
    return null;
  }

  if (
    process.env.TRIBUNAL_FORCE_JS === '1' ||
    process.env.TRIBUNAL_FORCE_JS === 'true' ||
    process.env.TK_DISABLE_RUST === '1' ||
    process.env.TK_DISABLE_RUST === 'true'
  ) {
    return null;
  }

  const isWindows = getOs().platform() === 'win32';
  const ext = isWindows ? '.exe' : '';
  const platform = getOs().platform();
  const arch = getOs().arch();
  const kitRoot = path.resolve(__dirname, '..');

  // If running in verified development repository, check local workspace target first.
  const isDevRepo = isGenuineDevRepoRoot(kitRoot);
  if (isDevRepo) {
    const devCandidates = [
      path.join(kitRoot, 'target', 'release', `tribunal-core${ext}`),
      path.join(kitRoot, 'target', 'debug', `tribunal-core${ext}`),
      path.join(kitRoot, 'crates', 'core', 'target', 'release', `tribunal-core${ext}`),
      path.join(kitRoot, 'crates', 'core', 'target', 'debug', `tribunal-core${ext}`),
    ];
    for (const candidate of devCandidates) {
      if (fs.existsSync(candidate) && verifyBinaryIntegrity(candidate)) {
        return candidate;
      }
    }
  }

  // Try production resolution (from optionalDependencies)
  const pkgName = `@tribunal-kit/core-${platform}-${arch}`;
  try {
    const pkgPath = require.resolve(`${pkgName}/package.json`);
    const pkgDir = path.dirname(pkgPath);
    const binPath = path.resolve(pkgDir, `bin/tribunal-core${ext}`);
    if (
      fs.existsSync(binPath) &&
      verifyBinaryIntegrity(binPath, { pkgDir, expectedPkgName: pkgName })
    ) {
      return binPath;
    }
    const rootBinPath = path.resolve(pkgDir, `tribunal-core${ext}`);
    if (
      fs.existsSync(rootBinPath) &&
      verifyBinaryIntegrity(rootBinPath, { pkgDir, expectedPkgName: pkgName })
    ) {
      return rootBinPath;
    }
  } catch (err) {
    if (err && err.code === 'MODULE_NOT_FOUND') {
      if (process.env.TK_VERBOSE === '1' || process.env.VERBOSE === '1') {
        console.debug(tint('gray', `[wrapper] Optional native package ${pkgName} not found.`));
      }
    } else {
      console.warn(
        tint(
          'yellow',
          `⚠ Unexpected error resolving native package ${pkgName}: ${err ? err.message : err}`,
        ),
      );
    }
  }

  // On-demand compilation only when explicitly opted into dev mode inside a verified dev repo.
  const isExplicitDevMode =
    (process.env.TK_DEV_MODE === '1' || process.env.TRIBUNAL_DEV_MODE === '1') &&
    process.env.NODE_ENV !== 'production';
  if (process.env.TK_AUTO_BUILD === '1' && isExplicitDevMode && isDevRepo) {
    try {
      console.log(tint('gray', '⚡ Building Rust core engine (TK_AUTO_BUILD=1, dev mode)...'));
      const buildResult = spawnSyncLazy('cargo', ['build', '--release'], {
        cwd: kitRoot,
        stdio: 'inherit',
        timeout: 60000,
      });
      if (buildResult.status === 0) {
        const builtCandidates = [
          path.join(kitRoot, 'target', 'release', `tribunal-core${ext}`),
          path.join(kitRoot, 'crates', 'core', 'target', 'release', `tribunal-core${ext}`),
        ];
        for (const candidate of builtCandidates) {
          if (fs.existsSync(candidate) && verifyBinaryIntegrity(candidate)) {
            return candidate;
          }
        }
      } else {
        const exitMsg = buildResult.signal
          ? `killed by signal ${buildResult.signal}`
          : `exit code ${buildResult.status}`;
        console.warn(
          tint('yellow', `⚠ Native build failed (${exitMsg}). Falling back to JS engine.`),
        );
      }
    } catch (err) {
      console.warn(
        tint(
          'yellow',
          `⚠ Native build execution error (${err.message}). Falling back to JS engine.`,
        ),
      );
    }
  }

  return null;
}

function runRustBinary(binPath, args) {
  // On Unix-like platforms, ensure the binary has execute permissions
  if (getOs().platform() !== 'win32') {
    try {
      fs.chmodSync(binPath, 0o755);
    } catch (err) {
      console.warn(
        tint('yellow', `⚠ Failed to chmod 0755 ${binPath} (${err.code || err.message}).`),
      );
    }
  }

  const stdio = ['inherit', 'inherit', 'inherit'];
  const result = spawnSyncLazy(binPath, args, {
    stdio: stdio,
    env: process.env,
  });

  if (result.error) {
    // Graceful degradation: fall back to JS engine instead of hard-crashing.
    // Spawn errors include missing binaries, permission denied, corrupted
    // executables, missing shared libraries, and OS-level exec failures.
    console.warn(
      tint(
        'yellow',
        `⚠ Rust engine failed (${result.error.code || result.error.message}). Falling back to JS engine.`,
      ),
    );
    return false; // Signal caller to fall back
  }

  if (result.signal) {
    const signalCode = getOs().constants?.signals?.[result.signal] || 1;
    process.exit(128 + signalCode);
  }

  process.exit(result.status !== null && result.status !== undefined ? result.status : 1);
}

function runLegacyFallback() {
  // Use the modular src/ CLI with lazy-loaded commands for faster cold-start.
  // Each command module is require()'d only when invoked (~70% fewer files loaded).
  const { main } = require('../src/cli.js');
  main().catch(err => {
    console.error(`${tint('red', '✖ Fatal Error:')} ${err.message || err}`);
    process.exit(1);
  });
}

function main() {
  // Skip 'node' and 'wrapper.js'
  const args = process.argv.slice(2);

  // Immediate version handling if --version or -v is passed
  if (!args.some(a => !a.startsWith('-')) && (args.includes('--version') || args.includes('-v'))) {
    const PKG = require('../package.json');
    console.log(PKG.version);
    return;
  }

  // Extract the command. Must match src/cli.js, which skips the values of options.
  const command = args[require('../src/utils/cli_contract').findCommandIndex(args)];

  // Backward-compatible explicit JS UI routing & context-delivery mode:
  // `tribunal-kit context-broker --js --task "..." [--file ...] [--output prompt|json|names|report]`
  // Preserves the native Rust `cli:context-broker` contract and dispatch inventory unchanged.
  if (command === 'context-broker' && args.includes('--js')) {
    const brokerScript = path.resolve(__dirname, '..', '.agent', 'scripts', 'context_broker.js');
    if (fs.existsSync(brokerScript)) {
      const fwdArgs = args.filter(a => a !== 'context-broker' && a !== '--js');
      const brokerRes = spawnSyncLazy(process.execPath, [brokerScript, ...fwdArgs], {
        stdio: 'inherit',
        env: process.env,
      });
      if (brokerRes.error) {
        console.error(
          `${tint('red', '✖ Failed to launch JS context broker:')} ${brokerRes.error.message}`,
        );
        process.exit(1);
      }
      process.exit(brokerRes.status !== null && brokerRes.status !== undefined ? brokerRes.status : 1);
    }
  }

  // Compute a per-invocation copy so module-global RUST_COMMANDS is never mutated.
  const activeRustCommands = new Set(RUST_COMMANDS);

  // SYSTEM-1 LAYA INTERCEPTION
  // If Laya is explicitly enabled globally, route impact-tier to JS fallback
  if (command === 'impact-tier') {
    try {
      const layaConfigPath = path.join(getOs().homedir(), '.tribunal-kit', 'laya', 'config.json');
      if (fs.existsSync(layaConfigPath)) {
        const layaConfig = JSON.parse(fs.readFileSync(layaConfigPath, 'utf8'));
        if (layaConfig.enabled) {
          activeRustCommands.delete('impact-tier');
        }
      }
    } catch {
      // Safely ignore corrupted config; defaults to Rust path
    }
  }

  if (command && activeRustCommands.has(command) && !isCommandQuarantined(command)) {
    const binPath = getBinaryPath(command);

    if (binPath) {
      // Normalize --path <val> or --path=<val> to positional argument ONLY for commands that expect a positional path
      const POSITIONAL_PATH_COMMANDS = new Set([
        'init',
        'status',
        'sync',
        'hook',
        'uninstall',
        'graph',
      ]);
      if (POSITIONAL_PATH_COMMANDS.has(command)) {
        const pathIdx = args.findIndex(a => a === '--path' || a.startsWith('--path='));
        if (pathIdx !== -1) {
          let pathVal;
          if (args[pathIdx].startsWith('--path=')) {
            pathVal = args[pathIdx].slice('--path='.length);
            if (!pathVal || pathVal.startsWith('-')) {
              console.error(tint('red', '✖ Invalid or missing --path value.'));
              process.exit(1);
            }
            args.splice(pathIdx, 1);
          } else {
            const candidate = args[pathIdx + 1];
            if (!candidate || candidate.startsWith('-')) {
              console.error(tint('red', '✖ Missing value for --path flag.'));
              process.exit(1);
            }
            pathVal = candidate;
            args.splice(pathIdx, 2);
          }
          args.push(pathVal);
        }
      }

      // For the init command, Rust needs to know where the .agent template folder is.
      if (command === 'init') {
        const sourceDir = path.resolve(__dirname, '..', '.agent');
        args.push('--source-dir', sourceDir);
      }

      // Route to Rust engine
      // console.log('\x1b[90m⚡ Executing via Rust Core Engine\x1b[0m');
      const rustResult = runRustBinary(binPath, args);
      if (rustResult !== false) {
        return; // Rust engine handled it (process.exit was called)
      }
      // rustResult === false means spawn error; fall through to JS fallback
    } else {
      // Warn if Rust command was requested but binary is missing (in verbose mode)
      if (process.env.TK_VERBOSE || process.env.VERBOSE) {
        console.warn(
          tint('yellow', '⚠ Rust binary not found in target/. Falling back to JS engine.'),
        );
      }
    }
  }

  // Fall back to JS logic for un-ported commands (e.g. `learn`, `case`, `marathon`)
  runLegacyFallback();
}

if (require.main === module) {
  main();
}

module.exports = {
  getBinaryPath,
  verifyBinaryIntegrity,
  BLOCKED_BINARY_SHA256,
  isCommandQuarantined,
  runRustBinary,
  RUST_COMMANDS,
  QUARANTINED_NATIVE_COMMANDS,
  main,
};
