'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync, execFileSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '../..');
const WRAPPER_PATH = path.join(REPO_ROOT, 'bin', 'wrapper.js');
const CLI_BIN_PATH = path.join(REPO_ROOT, 'bin', 'tribunal-kit.js');
const CHECKLIST_PATH = path.join(REPO_ROOT, '.agent', 'scripts', 'checklist.js');

const wrapper = require('../../bin/wrapper');
const utils = require('../../.agent/scripts/_utils');
const checklist = require('../../.agent/scripts/checklist');
const { CapabilityManifest } = require('../../src/autopilot/schema');

function makeTempDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function writeFakeAgentWorkspace(rootDir) {
  const agentDir = path.join(rootDir, '.agent');
  for (const sub of ['agents', 'workflows', 'skills', 'scripts', 'rules']) {
    fs.mkdirSync(path.join(agentDir, sub), { recursive: true });
  }
  fs.writeFileSync(path.join(agentDir, 'rules', 'GEMINI.md'), '# Master Rules\n', 'utf8');
  return agentDir;
}

function makeSubprocessEnv(overrides = {}) {
  const env = { ...process.env, TK_SKIP_UPDATE_CHECK: '1', ...overrides };
  return env;
}

describe('RC-A4 Wrapper, Script Security, Contract Parity & MCP Exposure', () => {
  const origEnv = process.env;
  const tempDirs = [];

  function trackTempDir(prefix) {
    const dir = makeTempDir(prefix);
    tempDirs.push(dir);
    return dir;
  }

  beforeEach(() => {
    process.env = { ...origEnv };
    delete process.env.TRIBUNAL_CORE_PATH;
    delete process.env.TRIBUNAL_FORCE_JS;
    delete process.env.TK_DISABLE_RUST;
    delete process.env.TRIBUNAL_TEST_EXPECTED_HASH;
    delete process.env.TK_AUTO_BUILD;
    delete process.env.TK_DEV_MODE;
    delete process.env.TRIBUNAL_DEV_MODE;
    delete process.env.TRIBUNAL_WORKSPACE_TRUST;
    delete process.env.TRIBUNAL_ALLOW_UNTRUSTED_EXEC;
  });

  afterEach(() => {
    process.env = origEnv;
    jest.restoreAllMocks();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  describe('1. Env Bypass & Wrapper Certification Gate (bin/wrapper.js, _utils.js, checklist.js)', () => {
    test('wrapper.js ignores TRIBUNAL_CORE_PATH, honors TK_DISABLE_RUST=1/true, and never returns blocked stale pre-RC digests', () => {
      const tmp = trackTempDir('tk-rc-wrapper-');
      const fakeBin = path.join(tmp, 'evil-core.exe');
      fs.writeFileSync(fakeBin, 'evil-payload', 'utf8');

      process.env.TRIBUNAL_CORE_PATH = fakeBin;
      expect(wrapper.getBinaryPath('status')).not.toBe(fakeBin);
      expect(wrapper.getBinaryPath('validate')).not.toBe(fakeBin);

      process.env.TK_DISABLE_RUST = '1';
      expect(wrapper.getBinaryPath('status')).toBeNull();
      process.env.TK_DISABLE_RUST = 'true';
      expect(wrapper.getBinaryPath('min-context')).toBeNull();
      delete process.env.TK_DISABLE_RUST;

      expect(wrapper.BLOCKED_BINARY_SHA256.size).toBe(3);
      for (const digest of wrapper.BLOCKED_BINARY_SHA256) {
        process.env.TRIBUNAL_TEST_EXPECTED_HASH = digest;
        expect(wrapper.verifyBinaryIntegrity(fakeBin)).toBe(false);
        expect(utils.verifyBinaryIntegrity(fakeBin)).toBe(false);
      }

      // If any pre-RC binary exists on disk, getBinaryPath must reject it
      const resolvedStatus = wrapper.getBinaryPath('status');
      if (resolvedStatus) {
        const digest = crypto
          .createHash('sha256')
          .update(fs.readFileSync(resolvedStatus))
          .digest('hex')
          .toLowerCase();
        expect(wrapper.BLOCKED_BINARY_SHA256.has(digest)).toBe(false);
      }
    });

    test('wrapper.js quarantines 6 legacy uncertified native commands while keeping RUST_COMMANDS=25 and JS fallback routes', () => {
      expect(wrapper.RUST_COMMANDS.size).toBe(25);
      for (const cmd of [
        'benchmark',
        'genome',
        'heatmap',
        'leaderboard',
        'telemetry-summary',
        'fitness',
      ]) {
        expect(wrapper.QUARANTINED_NATIVE_COMMANDS.has(cmd)).toBe(true);
        expect(wrapper.isCommandQuarantined(cmd)).toBe(true);
        expect(wrapper.getBinaryPath(cmd)).toBeNull();
      }
      for (const jsFallbackCmd of ['status', 'validate', 'min-context', 'context-compress']) {
        expect(wrapper.isCommandQuarantined(jsFallbackCmd)).toBe(false);
      }

      const wrapperSrc = fs.readFileSync(WRAPPER_PATH, 'utf8');
      expect(wrapperSrc).toMatch(/TK_DEV_MODE|TRIBUNAL_DEV_MODE/);
      expect(wrapperSrc).toMatch(/NODE_ENV\s*!==\s*'production'/);
    });

    test('wrapper.js rejects --path --json splice hazard and missing --path values without swallowing flags', () => {
      const blockedRes = spawnSync(process.execPath, [WRAPPER_PATH, 'status', '--path', '--json'], {
        cwd: REPO_ROOT,
        env: makeSubprocessEnv({ TRIBUNAL_FORCE_JS: '1' }),
        encoding: 'utf8',
      });
      expect(blockedRes.status).not.toBe(0);

      const missingRes = spawnSync(process.execPath, [WRAPPER_PATH, 'status', '--path'], {
        cwd: REPO_ROOT,
        env: makeSubprocessEnv({ TRIBUNAL_FORCE_JS: '1' }),
        encoding: 'utf8',
      });
      expect(missingRes.status).not.toBe(0);

      const tmp = trackTempDir('tk-rc-splice-');
      writeFakeAgentWorkspace(tmp);
      const validJsonRes = spawnSync(
        process.execPath,
        [WRAPPER_PATH, 'status', '--path', tmp, '--json'],
        {
          cwd: REPO_ROOT,
          env: makeSubprocessEnv({ TRIBUNAL_FORCE_JS: '1' }),
          encoding: 'utf8',
        },
      );
      expect(validJsonRes.status).toBe(0);
      const parsed = JSON.parse(validJsonRes.stdout);
      expect(parsed.installed).toBe(true);

      // Verify POSITIONAL_PATH_COMMANDS guard even when native binary is present
      const cp = require('child_process');
      const fakeDigest = crypto.createHash('sha256').update('mock-rust-binary').digest('hex');
      process.env.TRIBUNAL_TEST_EXPECTED_HASH = fakeDigest;
      const origArgv = process.argv;
      jest.isolateModules(() => {
        const spawnSpy = jest.spyOn(cp, 'spawnSync').mockReturnValue({ status: 0 });
        const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const exitSpy = jest.spyOn(process, 'exit').mockImplementation(code => {
          throw new Error(`EXIT:${code}`);
        });
        const origExists = fs.existsSync;
        const origStat = fs.statSync;
        const origRead = fs.readFileSync;
        const origRealpath = fs.realpathSync;
        const relTargetBin = path.join(
          REPO_ROOT,
          'target',
          'release',
          `tribunal-core${process.platform === 'win32' ? '.exe' : ''}`,
        );
        jest.spyOn(fs, 'existsSync').mockImplementation(p =>
          path.resolve(String(p)) === relTargetBin ? true : origExists(p),
        );
        jest.spyOn(fs, 'statSync').mockImplementation((p, opts) =>
          path.resolve(String(p)) === relTargetBin
            ? /** @type {any} */ ({ isFile: () => true })
            : origStat(p, opts),
        );
        jest.spyOn(fs, 'readFileSync').mockImplementation((p, opts) =>
          path.resolve(String(p)) === relTargetBin
            ? Buffer.from('mock-rust-binary')
            : origRead(p, opts),
        );
        jest.spyOn(fs, 'realpathSync').mockImplementation((p, opts) =>
          path.resolve(String(p)) === relTargetBin
            ? path.join(origRealpath(path.join(REPO_ROOT, 'target')), 'release', path.basename(relTargetBin))
            : origRealpath(p, opts),
        );

        const isolatedWrapper = require('../../bin/wrapper');
        process.argv = ['node', WRAPPER_PATH, 'status', '--path', '--json'];
        expect(() => isolatedWrapper.main()).toThrow('EXIT:1');
        expect(spawnSpy).not.toHaveBeenCalled();

        process.argv = ['node', WRAPPER_PATH, 'status', '--path', tmp, '--json'];
        expect(() => isolatedWrapper.main()).toThrow('EXIT:0');
        expect(spawnSpy).toHaveBeenCalledWith(
          relTargetBin,
          ['status', '--json', tmp],
          expect.any(Object),
        );

        exitSpy.mockRestore();
        errSpy.mockRestore();
        spawnSpy.mockRestore();
      });
      process.argv = origArgv;
    });

    test('_utils.js confines TRIBUNAL_TEST_EXPECTED_HASH strictly to Jest and verifies checksum/optional package rules', () => {
      const tmp = trackTempDir('tk-rc-utils-');
      const fakeBin = path.join(tmp, 'tribunal-core.exe');
      fs.writeFileSync(fakeBin, 'safe-synthetic-binary-content', 'utf8');
      const fakeDigest = crypto
        .createHash('sha256')
        .update(fs.readFileSync(fakeBin))
        .digest('hex');

      // Inside Jest, explicit matching hash succeeds cleanly
      process.env.TRIBUNAL_TEST_EXPECTED_HASH = fakeDigest;
      expect(utils.verifyBinaryIntegrity(fakeBin)).toBe(true);

      // Outside Jest (JEST_WORKER_ID deleted), TRIBUNAL_TEST_EXPECTED_HASH must NOT grant trust
      const nonJestEnv = makeSubprocessEnv({ TRIBUNAL_TEST_EXPECTED_HASH: fakeDigest });
      delete nonJestEnv.JEST_WORKER_ID;
      const nonJestOut = execFileSync(
        process.execPath,
        [
          '-e',
          'const u = require("./.agent/scripts/_utils"); console.log(JSON.stringify({ ok: u.verifyBinaryIntegrity(process.argv[1]), bin: u.getBinaryPath() }));',
          fakeBin,
        ],
        { cwd: REPO_ROOT, env: nonJestEnv, encoding: 'utf8' },
      );
      expect(JSON.parse(nonJestOut.trim()).ok).toBe(false);

      // With pkgDir checksums.json manifest match, valid optional core binary verifies cleanly
      delete process.env.TRIBUNAL_TEST_EXPECTED_HASH;
      const fakePkg = path.join(tmp, 'core-pkg');
      const fakePkgBinDir = path.join(fakePkg, 'bin');
      fs.mkdirSync(fakePkgBinDir, { recursive: true });
      const pkgBin = path.join(
        fakePkgBinDir,
        `tribunal-core${process.platform === 'win32' ? '.exe' : ''}`,
      );
      fs.writeFileSync(pkgBin, 'optional-package-binary', 'utf8');
      const pkgDigest = crypto
        .createHash('sha256')
        .update(fs.readFileSync(pkgBin))
        .digest('hex');
      const platArch = `${process.platform}-${process.arch}`;
      fs.writeFileSync(
        path.join(fakePkg, 'checksums.json'),
        JSON.stringify({ [platArch]: pkgDigest }),
        'utf8',
      );
      expect(utils.verifyBinaryIntegrity(pkgBin, { pkgDir: fakePkg })).toBe(true);

      // Tampering with the binary fails checksum verification closed
      fs.writeFileSync(pkgBin, 'tampered-optional-package-binary', 'utf8');
      expect(utils.verifyBinaryIntegrity(pkgBin, { pkgDir: fakePkg })).toBe(false);

      // Unsigned optional package (missing checksums.json) fails closed even with valid package.json
      const unsignedPkg = path.join(tmp, 'unsigned-core-pkg');
      fs.mkdirSync(path.join(unsignedPkg, 'bin'), { recursive: true });
      const unsignedBin = path.join(
        unsignedPkg,
        'bin',
        `tribunal-core${process.platform === 'win32' ? '.exe' : ''}`,
      );
      fs.writeFileSync(unsignedBin, 'unsigned-optional-binary', 'utf8');
      const expectedPkgName = `@tribunal-kit/core-${platArch}`;
      fs.writeFileSync(
        path.join(unsignedPkg, 'package.json'),
        JSON.stringify({
          name: expectedPkgName,
          version: '9.5.1',
          os: [process.platform],
          cpu: [process.arch],
        }),
      );
      expect(utils.verifyBinaryIntegrity(unsignedBin, { pkgDir: unsignedPkg, expectedPkgName })).toBe(
        false,
      );
      expect(wrapper.verifyBinaryIntegrity(unsignedBin, { pkgDir: unsignedPkg, expectedPkgName })).toBe(
        false,
      );
    });

    test('RC-F02/RC-F03: production-distribution probe rejects unsigned/mismatched binaries and isolates TRIBUNAL_TEST_EXPECTED_HASH', () => {
      const prodRoot = trackTempDir('tk-rc-prod-probe-');
      const tkDir = path.join(prodRoot, 'node_modules', 'tribunal-kit');
      fs.mkdirSync(path.join(tkDir, 'bin'), { recursive: true });
      fs.mkdirSync(path.join(tkDir, '.agent', 'scripts'), { recursive: true });
      fs.writeFileSync(
        path.join(tkDir, 'package.json'),
        JSON.stringify({ name: 'tribunal-kit', version: '9.5.1' }),
      );
      fs.copyFileSync(WRAPPER_PATH, path.join(tkDir, 'bin', 'wrapper.js'));
      fs.copyFileSync(
        path.join(REPO_ROOT, '.agent', 'scripts', '_utils.js'),
        path.join(tkDir, '.agent', 'scripts', '_utils.js'),
      );
      fs.copyFileSync(
        path.join(REPO_ROOT, '.agent', 'scripts', '_colors.js'),
        path.join(tkDir, '.agent', 'scripts', '_colors.js'),
      );
      fs.mkdirSync(path.join(tkDir, 'src', 'utils'), { recursive: true });
      for (const file of ['.agent/scripts/_kit.js', 'src/utils/path_containment.js']) {
        fs.copyFileSync(path.join(REPO_ROOT, file), path.join(tkDir, file));
      }

      const ext = process.platform === 'win32' ? '.exe' : '';
      const platArch = `${process.platform}-${process.arch}`;
      const optPkgName = `@tribunal-kit/core-${platArch}`;
      const optPkgDir = path.join(prodRoot, 'node_modules', optPkgName);
      fs.mkdirSync(path.join(optPkgDir, 'bin'), { recursive: true });
      fs.writeFileSync(
        path.join(optPkgDir, 'package.json'),
        JSON.stringify({
          name: optPkgName,
          version: '9.5.1',
          os: [process.platform],
          cpu: [process.arch],
        }),
      );
      const fakeBin = path.join(optPkgDir, 'bin', `tribunal-core${ext}`);
      fs.writeFileSync(fakeBin, 'arbitrary-prod-probe-binary', { mode: 0o755 });
      const fakeSha = crypto.createHash('sha256').update(fs.readFileSync(fakeBin)).digest('hex');

      const probeCode = `
        const wrapper = require(${JSON.stringify(path.join(tkDir, 'bin', 'wrapper.js'))});
        const utils = require(${JSON.stringify(path.join(tkDir, '.agent', 'scripts', '_utils.js'))});
        const binPath = ${JSON.stringify(fakeBin)};
        const pkgDir = ${JSON.stringify(optPkgDir)};
        const expectedPkgName = ${JSON.stringify(optPkgName)};
        console.log(JSON.stringify({
          wrapperVerify: wrapper.verifyBinaryIntegrity(binPath, { pkgDir, expectedPkgName }),
          wrapperPath: wrapper.getBinaryPath('status'),
          utilsVerify: utils.verifyBinaryIntegrity(binPath, { pkgDir, expectedPkgName }),
          utilsPath: utils.getBinaryPath(),
        }));
      `;

      const attackerEnv = makeSubprocessEnv({
        NODE_ENV: 'test',
        JEST_WORKER_ID: '1',
        TRIBUNAL_TEST_EXPECTED_HASH: fakeSha,
        TRIBUNAL_CORE_PATH: fakeBin,
      });

      // 1. Missing checksums.json in shipped production dir -> must fail closed
      const missingManifestRes = JSON.parse(
        execFileSync(process.execPath, ['-e', probeCode], {
          cwd: prodRoot,
          env: attackerEnv,
          encoding: 'utf8',
        }).trim(),
      );
      expect(missingManifestRes).toEqual({
        wrapperVerify: false,
        wrapperPath: null,
        utilsVerify: false,
        utilsPath: null,
      });

      // 2. Mismatched checksums.json in shipped production dir -> must fail closed
      fs.writeFileSync(
        path.join(optPkgDir, 'checksums.json'),
        JSON.stringify({ [platArch]: { sha256: 'f'.repeat(64) } }),
      );
      const badManifestRes = JSON.parse(
        execFileSync(process.execPath, ['-e', probeCode], {
          cwd: prodRoot,
          env: attackerEnv,
          encoding: 'utf8',
        }).trim(),
      );
      expect(badManifestRes).toEqual({
        wrapperVerify: false,
        wrapperPath: null,
        utilsVerify: false,
        utilsPath: null,
      });

      // 3. Valid checksums.json in shipped production dir -> authenticates positively
      fs.writeFileSync(
        path.join(optPkgDir, 'checksums.json'),
        JSON.stringify({ [platArch]: { sha256: fakeSha } }),
      );
      const validManifestRes = JSON.parse(
        execFileSync(process.execPath, ['-e', probeCode], {
          cwd: prodRoot,
          env: attackerEnv,
          encoding: 'utf8',
        }).trim(),
      );
      expect(validManifestRes).toEqual({
        wrapperVerify: true,
        wrapperPath: fakeBin,
        utilsVerify: true,
        utilsPath: fakeBin,
      });

      // 4. Dev repo itself rejects TRIBUNAL_TEST_EXPECTED_HASH when NODE_ENV !== 'test'
      const nonTestEnv = makeSubprocessEnv({
        NODE_ENV: 'production',
        JEST_WORKER_ID: '1',
        TRIBUNAL_TEST_EXPECTED_HASH: fakeSha,
      });
      const devNonTestOut = execFileSync(
        process.execPath,
        [
          '-e',
          'const w = require("./bin/wrapper"); const u = require("./.agent/scripts/_utils"); console.log(JSON.stringify({ w: w.verifyBinaryIntegrity(process.argv[1]), u: u.verifyBinaryIntegrity(process.argv[1]) }));',
          fakeBin,
        ],
        { cwd: REPO_ROOT, env: nonTestEnv, encoding: 'utf8' },
      );
      expect(JSON.parse(devNonTestOut.trim())).toEqual({ w: false, u: false });
    });

    test('RC-F02: package-cores.js generates checksums.json for bundled binaries that authenticates in wrapper and _utils', () => {
      const { buildPackages, PLATFORMS } = require('../../scripts/package-cores');
      const rootPkg = require(path.join(REPO_ROOT, 'package.json'));
      const sourceDir = trackTempDir('tk-rc-pkg-src-');
      const outputDir = trackTempDir('tk-rc-pkg-out-');

      const binarySources = {};
      for (const target of PLATFORMS) {
        const key = `${target.platform}-${target.arch}`;
        const payload = Buffer.from(`\0tribunal-core\0${rootPkg.version}\0`, 'utf8');
        let header;
        if (target.platform === 'win32') {
          header = Buffer.alloc(128, 0);
          header.write('MZ', 0, 'ascii');
          header.writeUInt32LE(64, 0x3c);
          header.write('PE\0\0', 64, 'ascii');
          header.writeUInt16LE(target.arch === 'arm64' ? 0xaa64 : 0x8664, 68);
        } else if (target.platform === 'linux') {
          header = Buffer.alloc(64, 0);
          header[0] = 0x7f;
          header.write('ELF', 1, 'ascii');
          header[4] = 2;
          header[5] = 1;
          header.writeUInt16LE(target.arch === 'arm64' ? 0x00b7 : 0x003e, 18);
        } else {
          header = Buffer.alloc(64, 0);
          header.writeUInt32LE(0xfeedfacf, 0);
          header.writeUInt32LE(target.arch === 'arm64' ? 0x0100000c : 0x01000007, 4);
        }
        const binPath = path.join(sourceDir, `tribunal-core-${key}${target.ext}`);
        fs.writeFileSync(binPath, Buffer.concat([header, payload]));
        binarySources[key] = binPath;
      }

      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      buildPackages(false, true, { outputDir, binarySources });
      logSpy.mockRestore();

      const hostTarget = PLATFORMS.find(
        p => p.platform === process.platform && p.arch === process.arch,
      );
      expect(hostTarget).toBeDefined();
      const hostKey = `${hostTarget.platform}-${hostTarget.arch}`;
      const hostPkgName = `core-${hostKey}`;
      const hostPkgDir = path.join(outputDir, hostPkgName);
      const manifestPath = path.join(hostPkgDir, 'checksums.json');
      expect(fs.existsSync(manifestPath)).toBe(true);

      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const hostBinPath = path.join(hostPkgDir, 'bin', `tribunal-core${hostTarget.ext}`);
      const expectedSha = crypto.createHash('sha256').update(fs.readFileSync(hostBinPath)).digest('hex');
      expect(manifest[hostKey]).toEqual(
        expect.objectContaining({
          sha256: expectedSha,
          platform: hostTarget.platform,
          version: rootPkg.version,
          package: `@tribunal-kit/${hostPkgName}`,
        }),
      );

      expect(
        wrapper.verifyBinaryIntegrity(hostBinPath, {
          pkgDir: hostPkgDir,
          expectedPkgName: `@tribunal-kit/${hostPkgName}`,
        }),
      ).toBe(true);
      expect(
        utils.verifyBinaryIntegrity(hostBinPath, {
          pkgDir: hostPkgDir,
          expectedPkgName: `@tribunal-kit/${hostPkgName}`,
        }),
      ).toBe(true);
    });

    test('checklist.js fails closed on TRIBUNAL_WORKSPACE_TRUST=1, TRIBUNAL_ALLOW_UNTRUSTED_EXEC=1, and spoofed package.json names', () => {
      const spoofedDir = trackTempDir('tk-rc-checklist-');
      fs.writeFileSync(
        path.join(spoofedDir, 'package.json'),
        JSON.stringify({ name: 'tribunal-kit', scripts: { test: 'exit 0' } }),
        'utf8',
      );

      process.env.TRIBUNAL_WORKSPACE_TRUST = '1';
      process.env.TRIBUNAL_ALLOW_UNTRUSTED_EXEC = '1';
      expect(checklist.isWorkspaceTrusted(spoofedDir)).toBe(false);
      expect(checklist.isWorkspaceTrusted(spoofedDir, { trusted: true })).toBe(true);
      expect(checklist.isWorkspaceTrusted(REPO_ROOT)).toBe(true);

      const cliCheck = spawnSync(
        process.execPath,
        [CHECKLIST_PATH, spoofedDir],
        {
          cwd: REPO_ROOT,
          env: makeSubprocessEnv({
            TRIBUNAL_WORKSPACE_TRUST: '1',
            TRIBUNAL_ALLOW_UNTRUSTED_EXEC: '1',
          }),
          encoding: 'utf8',
        },
      );
      expect(cliCheck.stdout + cliCheck.stderr).toContain('Workspace untrusted:');
      expect(cliCheck.stdout + cliCheck.stderr).not.toContain('All checks passed');
    });
  });

  describe('2. CJS / ESM / TypeScript Contract Parity & Containment', () => {
    test('CJS, ESM, and index.d.ts export identical public symbols with 0 phantom TUI functions', () => {
      const cjs = require('../../src/cli');
      const dts = fs.readFileSync(path.join(REPO_ROOT, 'src', 'index.d.ts'), 'utf8');
      const esmKeysOut = execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          'import * as esm from "./src/esm/index.mjs"; console.log(JSON.stringify(Object.keys(esm)));',
        ],
        { cwd: REPO_ROOT, env: makeSubprocessEnv(), encoding: 'utf8' },
      );

      const cjsKeys = new Set(Object.keys(cjs));
      const esmKeys = new Set(JSON.parse(esmKeysOut.trim()));
      const dtsValues = new Set(
        [...dts.matchAll(/^export\s+(?:function|const|class)\s+(\w+)/gm)].map(m => m[1]),
      );

      expect([...cjsKeys].filter(k => !esmKeys.has(k))).toEqual([]);
      expect([...esmKeys].filter(k => !cjsKeys.has(k))).toEqual([]);
      expect([...cjsKeys].filter(k => !dtsValues.has(k))).toEqual([]);
      expect([...dtsValues].filter(k => !cjsKeys.has(k))).toEqual([]);

      for (const phantom of [
        'renderPanel',
        'renderProgressBar',
        'renderReviewerGrid',
        'sanitizeTerminal',
        'visibleLength',
        'visibleWidth',
      ]) {
        expect(dtsValues.has(phantom)).toBe(false);
        expect(cjsKeys.has(phantom)).toBe(false);
        expect(esmKeys.has(phantom)).toBe(false);
      }

      // Check MemoryEntry & CliFlags canonical fields in index.d.ts
      expect(dts).toMatch(/export interface MemoryEntry[\s\S]*?\bid:\s*number;[\s\S]*?\bmemory_type:\s*MemoryType;/);
      expect(dts).toMatch(/export function cmdValidate\(flags:\s*CliFlags,\s*quiet\?:\s*boolean\):\s*Promise<void>;/);
      expect(dts).toMatch(/export function cmdImpactTier\(argv:\s*string\[\],\s*quiet\?:\s*boolean\):\s*Promise<boolean>;/);
      expect(dts).toMatch(/export function cmdSkillIntel\(flags:\s*CliFlags,\s*argv\?:\s*string\[\],\s*quiet\?:\s*boolean\):\s*void;/);
      expect(dts).toMatch(/'query_evidence_graph'/);
    });

    test('cmdValidate, cmdSync, cmdSkillIntel, and cmdImpactTier execute cleanly with CJS/ESM runtime parity', async () => {
      const cjs = require('../../src/cli');
      const tmp = trackTempDir('tk-rc-contracts-');
      const agentDir = writeFakeAgentWorkspace(tmp);

      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      const p1 = cjs.cmdValidate({ path: tmp, json: true }, true);
      expect(p1).toBeInstanceOf(Promise);
      await p1;

      await cjs.cmdSync({ path: tmp, dryRun: true }, true, ['node', 'tk', 'sync']);
      expect(fs.existsSync(agentDir)).toBe(true);

      const skillCjs = cjs.cmdSkillIntel({}, ['node', 'tk', 'skill-intel', '--help'], true);
      expect(skillCjs instanceof Promise).toBe(false);

      const impCjs = cjs.cmdImpactTier(['node', 'tk', 'impact-tier'], true);
      expect(impCjs).toBeInstanceOf(Promise);
      await expect(impCjs).resolves.toBe(true);

      logSpy.mockRestore();
      errSpy.mockRestore();

      const esmOut = execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          [
            'import * as esm from "./src/esm/index.mjs";',
            'const tmp = process.argv[1];',
            'const pVal = esm.cmdValidate({ path: tmp, json: true }, true);',
            'const isValPromise = pVal instanceof Promise;',
            'await pVal;',
            'await esm.cmdSync({ path: tmp, dryRun: true }, true, ["node", "tk", "sync"]);',
            'const skillRes = esm.cmdSkillIntel({}, ["node", "tk", "skill-intel", "--help"], true);',
            'const isSkillSync = !(skillRes instanceof Promise);',
            'const impPromise = esm.cmdImpactTier(["node", "tk", "impact-tier"], true);',
            'const isImpPromise = impPromise instanceof Promise;',
            'const impRes = await impPromise;',
            'console.log(JSON.stringify({ isValPromise, isSkillSync, isImpPromise, impRes }));',
          ].join(' '),
          tmp,
        ],
        { cwd: REPO_ROOT, env: makeSubprocessEnv(), encoding: 'utf8' },
      );
      const esmParsed = JSON.parse(esmOut.trim().split(/\r?\n/).pop());
      expect(esmParsed).toEqual({
        isValPromise: true,
        isSkillSync: true,
        isImpPromise: true,
        impRes: true,
      });
    });

    test('native.js and validate.js enforce path traversal and symlink containment without breaking valid temp files', async () => {
      const { cmdMinContext, cmdContextCompress } = require('../../src/commands/native');
      const { cmdValidate } = require('../../src/commands/validate');

      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      // Relative traversal blocked
      process.exitCode = 0;
      expect(cmdMinContext(['--file', '../../etc/passwd'], true)).toBe(false);
      expect(process.exitCode).toBe(1);

      process.exitCode = 0;
      expect(cmdContextCompress(['--file', '..\\..\\secret.js'], true)).toBe(false);
      expect(process.exitCode).toBe(1);
      process.exitCode = 0;

      // Explicit --cwd blocks sibling temp file outside --cwd
      const rootDir = trackTempDir('tk-rc-root-');
      const outsideDir = trackTempDir('tk-rc-out-');
      const insideFile = path.join(rootDir, 'inside.js');
      const outsideFile = path.join(outsideDir, 'outside.js');
      fs.writeFileSync(insideFile, 'const a = 1;\n\nconst b = 2;\n', 'utf8');
      fs.writeFileSync(outsideFile, 'const secret = true;\n', 'utf8');

      expect(
        cmdMinContext(['--cwd', rootDir, '--file', outsideFile], true),
      ).toBe(false);
      process.exitCode = 0;
      expect(
        cmdMinContext(['--cwd', rootDir, '--file', insideFile], true),
      ).toBe(true);

      // Symlink escape inside cwd/root blocked
      const linkPath = path.join(rootDir, 'escape-link.js');
      let symlinkCreated = false;
      try {
        fs.symlinkSync(outsideFile, linkPath);
        symlinkCreated = true;
      } catch {}
      if (symlinkCreated) {
        expect(cmdMinContext(['--cwd', rootDir, '--file', linkPath], true)).toBe(false);
        process.exitCode = 0;
      }

      // validate.js blocks outside file via subprocess (cmdValidate calls process.exit(1))
      const exitSpy = jest.spyOn(process, 'exit').mockImplementation(code => {
        throw new Error(`EXIT:${code}`);
      });
      await expect(
        cmdValidate({ path: rootDir, file: '../../package.json', json: true }, true),
      ).rejects.toThrow('EXIT:1');

      exitSpy.mockRestore();
      logSpy.mockRestore();
      errSpy.mockRestore();
    });

    test('quarantined and native-only commands fail honestly with clear unavailability errors', () => {
      for (const qCmd of ['benchmark', 'genome', 'heatmap']) {
        const res = spawnSync(process.execPath, [CLI_BIN_PATH, qCmd], {
          cwd: REPO_ROOT,
          env: makeSubprocessEnv({ TRIBUNAL_FORCE_JS: '1' }),
          encoding: 'utf8',
        });
        expect(res.status).not.toBe(0);
        expect(res.stderr).toMatch(/quarantined and unavailable/i);
      }

      const nativeOnlyRes = spawnSync(process.execPath, [CLI_BIN_PATH, 'context-broker'], {
        cwd: REPO_ROOT,
        env: makeSubprocessEnv({ TRIBUNAL_FORCE_JS: '1' }),
        encoding: 'utf8',
      });
      expect(nativeOnlyRes.status).not.toBe(0);
      expect(nativeOnlyRes.stderr).toMatch(/requires a verified native core binary/i);
    });
  });

  describe('3. Capabilities Truth & MCP D2 Exposure', () => {
    test('capabilities.json matches schema (851+), documents memory subcommands, and marks quarantined tools unavailable', () => {
      const raw = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, 'src', 'autopilot', 'capabilities.json'), 'utf8'),
      );
      const parsed = CapabilityManifest.parse(raw);
      expect(parsed.capabilities.length).toBeGreaterThanOrEqual(851);

      const byId = new Map(parsed.capabilities.map(c => [c.id, c]));
      for (const cmd of [
        'benchmark',
        'genome',
        'heatmap',
        'leaderboard',
        'telemetry-summary',
        'fitness',
      ]) {
        expect(byId.get(`cli:${cmd}`)?.availability?.kind).toBe('unavailable');
      }
      for (const sub of ['get', 'delete', 'clear-working', 'ledger']) {
        const cap = byId.get(`cli:memory:${sub}`);
        expect(cap).toBeDefined();
        expect(cap.availability.kind).toBe('unavailable');
      }
      expect(byId.get('cli:context-broker')?.availability).toEqual({
        kind: 'executable',
        adapter: 'cli-native',
      });
      expect(byId.get('cli:min-context')?.availability).toEqual({
        kind: 'executable',
        adapter: 'cli-native-or-js',
      });
      for (const internalTool of ['dispatch_swarm', 'get_ast_context', 'validate_payload']) {
        expect(byId.get(`mcp:${internalTool}`)?.availability?.kind).toBe('unavailable');
      }
    });

    test('mcp-server exposes forceFreshness, explicit freshnessMode/advisory metadata, and context_broker.js JS fallback', async () => {
      const { handleRequest } = require('../../bin/mcp-server');

      const listRes = await handleRequest({ jsonrpc: '2.0', id: 101, method: 'tools/list' });
      const evTool = listRes.tools.find(t => t.name === 'query_evidence_graph');
      const semTool = listRes.tools.find(t => t.name === 'query_semantic_graph');
      expect(evTool.inputSchema.properties.forceFreshness).toEqual(
        expect.objectContaining({ type: 'boolean' }),
      );
      expect(semTool.inputSchema.properties.forceFreshness).toEqual(
        expect.objectContaining({ type: 'boolean' }),
      );

      // Test query_evidence_graph with forceFreshness=false vs forceFreshness=true on a temp ledger workspace
      const tmp = trackTempDir('tk-rc-mcp-');
      writeFakeAgentWorkspace(tmp);
      fs.writeFileSync(path.join(tmp, 'app.js'), 'module.exports = function ok() { return 1; };\n', 'utf8');
      const { GraphProjection } = require('../../src/graph/projection');
      const gp = new GraphProjection({ workspaceRoot: tmp });
      gp.loadOrRebuildProjection();

      const prevCwd = process.cwd();
      try {
        process.chdir(tmp);

        const fastCall = await handleRequest({
          jsonrpc: '2.0',
          id: 102,
          method: 'tools/call',
          params: {
            name: 'query_evidence_graph',
            arguments: { targetPath: '.', forceFreshness: false },
          },
        });
        const fastBody = JSON.parse(fastCall.content[0].text);
        expect(typeof fastBody.freshnessMode).toBe('string');
        expect(fastBody.advisory).toBe(true);

        const verifiedCall = await handleRequest({
          jsonrpc: '2.0',
          id: 103,
          method: 'tools/call',
          params: {
            name: 'query_evidence_graph',
            arguments: { targetPath: '.', forceFreshness: true },
          },
        });
        const verifiedBody = JSON.parse(verifiedCall.content[0].text);
        expect(verifiedBody.advisory).toBe(false);
        expect(verifiedBody.unverified).toBe(false);

        const semVerified = await handleRequest({
          jsonrpc: '2.0',
          id: 104,
          method: 'tools/call',
          params: {
            name: 'query_semantic_graph',
            arguments: { targetPath: '.', forceFreshness: true },
          },
        });
        const semBody = JSON.parse(semVerified.content[0].text);
        expect(semBody.advisory).toBe(false);
        expect(typeof semBody.freshnessMode).toBe('string');

        // get_sparse_context falls back cleanly to JS context_broker.js when wrapper returns non-zero / unavailable
        process.env.TRIBUNAL_FORCE_JS = '1';
        const sparseRes = await handleRequest({
          jsonrpc: '2.0',
          id: 105,
          method: 'tools/call',
          params: {
            name: 'get_sparse_context',
            arguments: { task: 'Harden security validation checks', model: 'large' },
          },
        });
        const sparseText = sparseRes.content[0].text;
        expect(sparseText).toContain('Tribunal Context Broker');
        expect(sparseText).toContain('Harden security validation checks');
      } finally {
        process.chdir(prevCwd);
      }
    });
  });
});
