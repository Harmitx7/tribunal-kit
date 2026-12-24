'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildPackages, findBinary, PLATFORMS } = require('../../scripts/package-cores');

function snapshotDirectory(dir) {
  const result = {};
  if (!fs.existsSync(dir)) return result;
  function walk(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        const rel = path.relative(dir, full).replace(/\\/g, '/');
        const st = fs.statSync(full);
        const sha256 = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
        result[rel] = { size: st.size, mtimeMs: st.mtimeMs, sha256 };
      }
    }
  }
  walk(dir);
  return result;
}

function createFakeBinaryBuffer(platform, arch, versionString = '9.5.1') {
  const payload = Buffer.from(`\0tribunal-core\0${versionString}\0`, 'utf8');
  if (platform === 'win32') {
    const header = Buffer.alloc(128, 0);
    header.write('MZ', 0, 'ascii');
    header.writeUInt32LE(64, 0x3c); // PE header offset
    header.write('PE\0\0', 64, 'ascii');
    const machine = arch === 'arm64' ? 0xaa64 : 0x8664;
    header.writeUInt16LE(machine, 68);
    return Buffer.concat([header, payload]);
  }
  if (platform === 'linux') {
    const header = Buffer.alloc(64, 0);
    header[0] = 0x7f;
    header.write('ELF', 1, 'ascii');
    header[4] = 2; // ELFCLASS64
    header[5] = 1; // ELFDATA2LSB
    const machine = arch === 'arm64' ? 0x00b7 : 0x003e;
    header.writeUInt16LE(machine, 18);
    return Buffer.concat([header, payload]);
  }
  if (platform === 'darwin') {
    const header = Buffer.alloc(64, 0);
    header.writeUInt32LE(0xfeedfacf, 0); // MH_MAGIC_64 (LE)
    const cputype = arch === 'arm64' ? 0x0100000c : 0x01000007;
    header.writeUInt32LE(cputype, 4);
    return Buffer.concat([header, payload]);
  }
  throw new Error(`Unsupported test platform: ${platform}`);
}

describe('Supply-Chain & Release Packaging (package-cores.js)', () => {
  const rootDir = path.resolve(__dirname, '../..');
  const livePackagesDir = path.join(rootDir, 'npm', 'packages');
  const rootPkg = require(path.join(rootDir, 'package.json'));

  const tempDirs = [];
  let initialLiveSnapshot;

  function makeTempDir(prefix) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function createIsolatedFixtures(versionString = rootPkg.version) {
    const sourceDir = makeTempDir('tk-pkg-src-');
    const binarySources = {};
    for (const target of PLATFORMS) {
      const key = `${target.platform}-${target.arch}`;
      const binPath = path.join(sourceDir, `tribunal-core-${key}${target.ext}`);
      fs.writeFileSync(binPath, createFakeBinaryBuffer(target.platform, target.arch, versionString));
      binarySources[key] = binPath;
    }
    return { sourceDir, binarySources };
  }

  beforeAll(() => {
    initialLiveSnapshot = snapshotDirectory(livePackagesDir);
  });

  afterAll(() => {
    for (const dir of tempDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup
      }
    }
  });

  test('an explicit source directory cannot silently select a generic or checkout binary', () => {
    const isolatedRoot = makeTempDir('tk-pkg-lookup-root-');
    const isolatedSource = makeTempDir('tk-pkg-lookup-source-');
    const target = PLATFORMS.find(p => p.platform === 'win32' && p.arch === 'x64');
    const buildDir = path.join(isolatedRoot, 'target', target.rustTarget, 'release');
    fs.mkdirSync(buildDir, { recursive: true });
    const binary = createFakeBinaryBuffer('win32', 'x64', rootPkg.version);
    fs.writeFileSync(path.join(buildDir, 'tribunal-core.exe'), binary);
    fs.writeFileSync(path.join(isolatedSource, 'tribunal-core.exe'), binary);

    expect(findBinary('win32', '.exe', target.rustTarget, {
      rootDir: isolatedRoot,
      sourceDir: isolatedSource,
    })).toBeNull();

    const targetArtifact = path.join(isolatedSource, 'tribunal-core-win-x64.exe');
    fs.writeFileSync(targetArtifact, binary);
    expect(findBinary('win32', '.exe', target.rustTarget, {
      rootDir: isolatedRoot,
      sourceDir: isolatedSource,
    })).toBe(targetArtifact);
  });

  test('PLATFORMS matrix covers all 6 supported release targets', () => {
    expect(PLATFORMS).toHaveLength(6);
    const expectedTargets = [
      'darwin-arm64',
      'darwin-x64',
      'linux-arm64',
      'linux-x64',
      'win32-arm64',
      'win32-x64',
    ];

    const actualTargets = PLATFORMS.map(p => `${p.platform}-${p.arch}`);
    expect(actualTargets).toEqual(expect.arrayContaining(expectedTargets));
  });

  test('buildPackages stages and strictly packages inside isolated temp outputDir without writing to live npm/packages', () => {
    const outputDir = makeTempDir('tk-pkg-out-');
    const { binarySources } = createIsolatedFixtures(rootPkg.version);

    buildPackages(false, true, { outputDir, binarySources });

    for (const target of PLATFORMS) {
      const pkgName = `core-${target.platform}-${target.arch}`;
      const pkgDir = path.join(outputDir, pkgName);
      expect(fs.existsSync(pkgDir)).toBe(true);

      const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
      expect(pkgJson.name).toBe(`@tribunal-kit/${pkgName}`);
      expect(pkgJson.version).toBe(rootPkg.version);
      expect(pkgJson.os).toEqual([target.platform]);
      expect(pkgJson.cpu).toEqual([target.arch]);
      expect(pkgJson.license).toBe('MIT');
      expect(pkgJson.bin).toBeDefined();

      expect(fs.existsSync(path.join(pkgDir, 'README.md'))).toBe(true);
      const licenseContent = fs.readFileSync(path.join(pkgDir, 'LICENSE'), 'utf8');
      expect(licenseContent).toContain('MIT License');

      const destBin = path.join(pkgDir, 'bin', `tribunal-core${target.ext}`);
      expect(fs.existsSync(destBin)).toBe(true);
      expect(fs.readFileSync(destBin)).toEqual(
        fs.readFileSync(binarySources[`${target.platform}-${target.arch}`]),
      );
    }

    expect(snapshotDirectory(livePackagesDir)).toEqual(initialLiveSnapshot);
  });

  test('non-strict mode stages metadata into isolated temp outputDir when binaries are partial without mutating live npm/packages', () => {
    const outputDir = makeTempDir('tk-pkg-nonstrict-');
    const sourceDir = makeTempDir('tk-pkg-partial-');
    const partialBin = path.join(sourceDir, 'tribunal-core-linux-x64');
    fs.writeFileSync(partialBin, createFakeBinaryBuffer('linux', 'x64', rootPkg.version));

    buildPackages(false, false, {
      outputDir,
      binarySources: { 'linux-x64': partialBin },
    });

    for (const target of PLATFORMS) {
      const pkgDir = path.join(outputDir, `core-${target.platform}-${target.arch}`);
      expect(fs.existsSync(path.join(pkgDir, 'package.json'))).toBe(true);
      expect(fs.existsSync(path.join(pkgDir, 'README.md'))).toBe(true);
      expect(fs.existsSync(path.join(pkgDir, 'LICENSE'))).toBe(true);
    }
    expect(fs.existsSync(path.join(outputDir, 'core-linux-x64', 'bin', 'tribunal-core'))).toBe(
      true,
    );
    expect(
      fs.existsSync(path.join(outputDir, 'core-win32-arm64', 'bin', 'tribunal-core.exe')),
    ).toBe(false);
    expect(snapshotDirectory(livePackagesDir)).toEqual(initialLiveSnapshot);
  });

  test('findBinary eliminates destination self-reference fallback (never discovers npm/packages/core-*)', () => {
    const fakeTarget = findBinary('fakeos', '', 'fake-target-triple');
    expect(fakeTarget).toBeNull();

    // Even if live npm/packages/core-win32-arm64/bin/tribunal-core.exe exists on disk,
    // findBinary must NEVER fall back to live npm/packages as a source binary.
    const arm64Source = findBinary('win32', '.exe', 'aarch64-pc-windows-msvc');
    if (arm64Source !== null) {
      expect(path.resolve(arm64Source).startsWith(path.resolve(livePackagesDir))).toBe(false);
    }
  });

  test('strict mode validates all inputs pre-flight before writing any package files (zero partial writes on missing binary)', () => {
    const outputDir = makeTempDir('tk-pkg-preflight-');
    const { binarySources } = createIsolatedFixtures(rootPkg.version);
    delete binarySources['darwin-arm64'];

    expect(() => {
      buildPackages(false, true, { outputDir, binarySources });
    }).toThrow(/Packaging failed|Missing|preflight/i);

    // Zero partial package directories or files may be written to outputDir
    expect(fs.readdirSync(outputDir)).toEqual([]);
    expect(snapshotDirectory(livePackagesDir)).toEqual(initialLiveSnapshot);
  });

  test('strict mode rejects source/destination aliasing before writing any files', () => {
    const outputDir = makeTempDir('tk-pkg-alias-');
    const { binarySources } = createIsolatedFixtures(rootPkg.version);

    // 1. Reject sourceDir aliasing outputDir before any files are written
    const aliasedSrcDir = makeTempDir('tk-pkg-srcalias-');
    expect(() => {
      buildPackages(false, true, { outputDir: aliasedSrcDir, sourceDir: aliasedSrcDir });
    }).toThrow(/alias/i);
    expect(fs.readdirSync(aliasedSrcDir)).toEqual([]);

    // 2. Reject explicit binary source pointing inside target outputDir (dest aliasing)
    const aliasedDest = path.join(outputDir, 'core-win32-x64', 'bin', 'tribunal-core.exe');
    fs.mkdirSync(path.dirname(aliasedDest), { recursive: true });
    fs.copyFileSync(binarySources['win32-x64'], aliasedDest);
    binarySources['win32-x64'] = aliasedDest;

    expect(() => {
      buildPackages(false, true, { outputDir, binarySources });
    }).toThrow(/alias|destination/i);
    // Sibling packages must NOT have been generated after preflight failure
    expect(fs.existsSync(path.join(outputDir, 'core-darwin-x64'))).toBe(false);
    expect(snapshotDirectory(livePackagesDir)).toEqual(initialLiveSnapshot);
  });

  test('strict mode rejects architecture mismatch and stale/wrong version before writing any files', () => {
    const outputDirArch = makeTempDir('tk-pkg-badarch-');
    const { binarySources: badArchSources } = createIsolatedFixtures(rootPkg.version);
    // Inject x64 PE into win32-arm64 slot
    fs.writeFileSync(
      badArchSources['win32-arm64'],
      createFakeBinaryBuffer('win32', 'x64', rootPkg.version),
    );

    expect(() => {
      buildPackages(false, true, { outputDir: outputDirArch, binarySources: badArchSources });
    }).toThrow(/architecture|arch|mismatch/i);
    expect(fs.readdirSync(outputDirArch)).toEqual([]);

    const outputDirVer = makeTempDir('tk-pkg-badver-');
    const { binarySources: badVerSources } = createIsolatedFixtures(rootPkg.version);
    fs.writeFileSync(
      badVerSources['linux-arm64'],
      createFakeBinaryBuffer('linux', 'arm64', '9.3.0'),
    );

    expect(() => {
      buildPackages(false, true, { outputDir: outputDirVer, binarySources: badVerSources });
    }).toThrow(/version/i);
    expect(fs.readdirSync(outputDirVer)).toEqual([]);
    expect(snapshotDirectory(livePackagesDir)).toEqual(initialLiveSnapshot);
  });

  test('live stale win32-arm64 package binary is disqualified if passed as source and remains untouched', () => {
    const liveArm64Bin = path.join(livePackagesDir, 'core-win32-arm64', 'bin', 'tribunal-core.exe');
    if (!fs.existsSync(liveArm64Bin)) return;

    const outputDir = makeTempDir('tk-pkg-live-arm64-');
    const { binarySources } = createIsolatedFixtures(rootPkg.version);
    binarySources['win32-arm64'] = liveArm64Bin;

    expect(() => {
      buildPackages(false, true, { outputDir, binarySources });
    }).toThrow(/provenance|architecture|version|npm\/packages/i);
    expect(fs.readdirSync(outputDir)).toEqual([]);
    expect(snapshotDirectory(livePackagesDir)).toEqual(initialLiveSnapshot);
  });

  test('strict and cleanOutput clean pre-existing stale bin/ and .tgz files in isolated outputDir after preflight passes', () => {
    const outputDir = makeTempDir('tk-pkg-cleanout-');
    const { sourceDir } = createIsolatedFixtures(rootPkg.version);

    const staleBinDir = path.join(outputDir, 'core-win32-x64', 'bin');
    fs.mkdirSync(staleBinDir, { recursive: true });
    fs.writeFileSync(path.join(staleBinDir, 'stale-leftover.exe'), 'STALE');
    fs.writeFileSync(
      path.join(outputDir, 'core-win32-x64', 'tribunal-kit-core-win32-x64-9.0.0.tgz'),
      'OLD_TGZ',
    );

    buildPackages(false, true, { outputDir, sourceDir, cleanOutput: true });

    expect(fs.existsSync(path.join(staleBinDir, 'stale-leftover.exe'))).toBe(false);
    expect(fs.existsSync(path.join(staleBinDir, 'tribunal-core.exe'))).toBe(true);
    expect(
      fs.existsSync(path.join(outputDir, 'core-win32-x64', 'tribunal-kit-core-win32-x64-9.0.0.tgz')),
    ).toBe(false);
    expect(snapshotDirectory(livePackagesDir)).toEqual(initialLiveSnapshot);
  });

  test('buildPackages with shouldPack=true packs all 6 core .tgz tarballs cleanly inside isolated temp outputDir', () => {
    const outputDir = makeTempDir('tk-pkg-pack-');
    const npmCache = makeTempDir('tk-pkg-npmcache-');
    const { sourceDir } = createIsolatedFixtures(rootPkg.version);

    const prevNpmCache = process.env.NPM_CONFIG_CACHE;
    const prevLowerCache = process.env.npm_config_cache;
    process.env.NPM_CONFIG_CACHE = npmCache;
    process.env.npm_config_cache = npmCache;
    try {
      const result = buildPackages(true, true, { outputDir, sourceDir, cleanOutput: true, npmCache });
      expect(result.packages).toHaveLength(6);
      expect(result.tarballs).toHaveLength(6);
      for (const target of PLATFORMS) {
        const pkgDir = path.join(outputDir, `core-${target.platform}-${target.arch}`);
        const expectedTgz = path.join(
          pkgDir,
          `tribunal-kit-core-${target.platform}-${target.arch}-${rootPkg.version}.tgz`,
        );
        expect(fs.existsSync(expectedTgz)).toBe(true);
        expect(fs.statSync(expectedTgz).size).toBeGreaterThan(100);
      }
    } finally {
      if (prevNpmCache === undefined) delete process.env.NPM_CONFIG_CACHE;
      else process.env.NPM_CONFIG_CACHE = prevNpmCache;
      if (prevLowerCache === undefined) delete process.env.npm_config_cache;
      else process.env.npm_config_cache = prevLowerCache;
    }

    expect(snapshotDirectory(livePackagesDir)).toEqual(initialLiveSnapshot);
  });

  test('1:1 6-target matrix parity across build-binaries.yml, package-cores.js, and package.json#optionalDependencies (zero musl)', () => {
    const buildWorkflow = fs.readFileSync(
      path.join(rootDir, '.github', 'workflows', 'build-binaries.yml'),
      'utf8',
    );
    expect(buildWorkflow).not.toContain('x86_64-unknown-linux-musl');

    const optionalCoreKeys = Object.keys(rootPkg.optionalDependencies || {}).filter(k =>
      k.startsWith('@tribunal-kit/core-'),
    );
    expect(optionalCoreKeys).toHaveLength(6);

    for (const target of PLATFORMS) {
      expect(buildWorkflow).toContain(target.rustTarget);
      expect(optionalCoreKeys).toContain(`@tribunal-kit/core-${target.platform}-${target.arch}`);
    }
  });
});
