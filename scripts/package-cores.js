#!/usr/bin/env node
/**
 * package-cores.js — Automates bundling of @tribunal-kit/core-* platform npm packages.
 *
 * Reads npm/core-template/package.json and generates platform-specific packages
 * for Darwin, Linux, and Windows (x64 and arm64).
 *
 * Usage:
 *   node scripts/package-cores.js                        # Generate package directories
 *   node scripts/package-cores.js --pack --strict        # Validate binaries, copy, and npm pack
 *   node scripts/package-cores.js --clean-output         # Clean stale bin/ and .tgz files in outputDir
 *   node scripts/package-cores.js --output-dir <dir>     # Stage into an isolated output directory
 */

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const DEFAULT_ROOT = path.resolve(__dirname, '..');
const DEFAULT_PKG = require(path.join(DEFAULT_ROOT, 'package.json'));

const PLATFORMS = [
  { platform: 'darwin', arch: 'arm64', ext: '', rustTarget: 'aarch64-apple-darwin' },
  { platform: 'darwin', arch: 'x64', ext: '', rustTarget: 'x86_64-apple-darwin' },
  { platform: 'linux', arch: 'arm64', ext: '', rustTarget: 'aarch64-unknown-linux-gnu' },
  { platform: 'linux', arch: 'x64', ext: '', rustTarget: 'x86_64-unknown-linux-gnu' },
  { platform: 'win32', arch: 'arm64', ext: '.exe', rustTarget: 'aarch64-pc-windows-msvc' },
  { platform: 'win32', arch: 'x64', ext: '.exe', rustTarget: 'x86_64-pc-windows-msvc' },
];

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function isPathWithin(childPath, parentDir) {
  const rel = path.relative(path.resolve(parentDir), path.resolve(childPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function resolveRealOrAbs(targetPath) {
  const abs = path.resolve(targetPath);
  try {
    return fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

/**
 * Inspect executable container headers (PE, ELF64, Mach-O 64/Universal) and embedded version bytes.
 * Operates cross-platform in pure JS so ubuntu-latest CI can verify darwin/win32/linux artifacts.
 */
function inspectBinaryMetadata(binaryPath, expectedVersion) {
  const buf = fs.readFileSync(binaryPath);
  if (buf.length < 32) {
    return { valid: false, reason: `Binary file is truncated (${buf.length} bytes)` };
  }

  let format = null;
  let detectedPlatform = null;
  let detectedArches = [];

  // 1. Windows PE (MZ ... PE\0\0 + COFF Machine)
  if (buf[0] === 0x4d && buf[1] === 0x5a && buf.length >= 0x40) {
    const peOffset = buf.readUInt32LE(0x3c);
    if (peOffset + 8 <= buf.length && buf.toString('ascii', peOffset, peOffset + 4) === 'PE\0\0') {
      format = 'PE';
      detectedPlatform = 'win32';
      const machine = buf.readUInt16LE(peOffset + 4);
      if (machine === 0x8664) detectedArches = ['x64'];
      else if (machine === 0xaa64) detectedArches = ['arm64'];
      else detectedArches = [`unknown(0x${machine.toString(16)})`];
    }
  }
  // 2. Linux ELF (\x7FELF, ELFCLASS64)
  else if (
    buf[0] === 0x7f &&
    buf[1] === 0x45 &&
    buf[2] === 0x4c &&
    buf[3] === 0x46 &&
    buf[4] === 2
  ) {
    format = 'ELF';
    detectedPlatform = 'linux';
    const isLittleEndian = buf[5] === 1;
    const machine = isLittleEndian ? buf.readUInt16LE(18) : buf.readUInt16BE(18);
    if (machine === 0x003e) detectedArches = ['x64'];
    else if (machine === 0x00b7) detectedArches = ['arm64'];
    else detectedArches = [`unknown(0x${machine.toString(16)})`];
  }
  // 3. Darwin Mach-O 64-bit / Universal Fat binary
  else {
    const magicLE = buf.readUInt32LE(0);
    const magicBE = buf.readUInt32BE(0);
    const mapMachCpu = cpu => {
      if (cpu === 0x01000007) return 'x64';
      if (cpu === 0x0100000c) return 'arm64';
      return `unknown(0x${cpu.toString(16)})`;
    };
    if (magicLE === 0xfeedfacf || magicBE === 0xfeedfacf) {
      format = 'Mach-O';
      detectedPlatform = 'darwin';
      const cpu = magicLE === 0xfeedfacf ? buf.readUInt32LE(4) : buf.readUInt32BE(4);
      detectedArches = [mapMachCpu(cpu)];
    } else if (magicBE === 0xcafebabe) {
      const nfat = buf.readUInt32BE(4);
      if (nfat > 0 && nfat <= 8 && buf.length >= 8 + nfat * 20) {
        format = 'Mach-O-Fat';
        detectedPlatform = 'darwin';
        for (let i = 0; i < nfat; i++) {
          detectedArches.push(mapMachCpu(buf.readUInt32BE(8 + i * 20)));
        }
      }
    }
  }

  if (!format || !detectedPlatform) {
    return { valid: false, reason: 'Unrecognized executable binary header (expected PE, ELF64, or Mach-O)' };
  }

  let versionMatched = true;
  if (expectedVersion) {
    versionMatched =
      buf.includes(Buffer.from(expectedVersion, 'utf8')) ||
      buf.includes(Buffer.from(expectedVersion, 'utf16le'));
  }

  return {
    valid: true,
    format,
    platform: detectedPlatform,
    arches: detectedArches,
    versionMatched,
  };
}

function findBinary(platform, ext, rustTarget, options = {}) {
  const rootDir = path.resolve(options.rootDir || DEFAULT_ROOT);
  const arch = rustTarget.includes('arm64') || rustTarget.includes('aarch64') ? 'arm64' : 'x64';
  const key = `${platform}-${arch}`;
  const binaryName = `tribunal-core${ext}`;

  if (options.binarySources && typeof options.binarySources === 'object') {
    const explicit = options.binarySources[key] || options.binarySources[rustTarget];
    if (!explicit) return null;
    return fs.existsSync(explicit) ? path.resolve(explicit) : null;
  }

  const isHost = platform === process.platform && arch === process.arch;
  const candidates = [];

  if (options.sourceDir) {
    const srcRoot = path.resolve(options.sourceDir);
    candidates.push(
      path.join(srcRoot, rustTarget, 'release', binaryName),
      path.join(srcRoot, `tribunal-core-${platform}-${arch}${ext}`),
      path.join(
        srcRoot,
        `tribunal-core-${platform === 'win32' ? 'win' : platform}-${arch}${ext}`,
      ),
    );
  } else {
    candidates.push(
      path.join(rootDir, 'target', rustTarget, 'release', binaryName),
      path.join(rootDir, 'crates', 'core', 'target', rustTarget, 'release', binaryName),
      ...(isHost
      ? [
          path.join(rootDir, 'target', 'release', binaryName),
          path.join(rootDir, 'crates', 'core', 'target', 'release', binaryName),
        ]
      : []),
      path.join(rootDir, `tribunal-core-${platform}-${arch}${ext}`),
      path.join(rootDir, `tribunal-core-${platform === 'win32' ? 'win' : platform}-${arch}${ext}`),
    );
  }

  // Destination self-reference (npm/packages/core-*) is intentionally excluded.
  const livePackagesDir = path.join(rootDir, 'npm', 'packages');
  for (const cand of candidates) {
    if (isPathWithin(cand, livePackagesDir)) continue;
    if (options.outputDir && isPathWithin(cand, options.outputDir)) continue;
    if (!fs.existsSync(cand)) continue;
    if (
      options.sourceDir &&
      !isPathWithin(resolveRealOrAbs(cand), resolveRealOrAbs(path.resolve(options.sourceDir)))
    ) {
      continue;
    }
    return cand;
  }
  return null;
}

function validateBinaryCandidate(binarySource, target, context) {
  const { rootDir, outputDir, destBinary, version } = context;
  const pkgName = `core-${target.platform}-${target.arch}`;

  if (!binarySource || !fs.existsSync(binarySource)) {
    return { ok: false, reason: `Required binary for ${pkgName} not found in build tree.` };
  }

  const resolvedSrc = path.resolve(binarySource);
  const realSrc = resolveRealOrAbs(resolvedSrc);
  const resolvedDest = path.resolve(destBinary);
  const livePackagesDir = path.resolve(rootDir, 'npm', 'packages');

  if (
    resolvedSrc === resolvedDest ||
    realSrc === resolvedDest ||
    isPathWithin(resolvedSrc, outputDir) ||
    isPathWithin(realSrc, outputDir)
  ) {
    return {
      ok: false,
      reason: `Source/destination aliasing rejected for ${pkgName}: ${binarySource}`,
    };
  }

  if (isPathWithin(resolvedSrc, livePackagesDir) || isPathWithin(realSrc, livePackagesDir)) {
    return {
      ok: false,
      reason: `Invalid provenance for ${pkgName}: live npm/packages directory cannot be used as binary source (${binarySource})`,
    };
  }

  const st = fs.statSync(realSrc);
  if (!st.isFile() || st.size === 0) {
    return { ok: false, reason: `Invalid binary file for ${pkgName}: empty or non-file (${binarySource})` };
  }

  const meta = inspectBinaryMetadata(realSrc, version);
  if (!meta.valid) {
    return { ok: false, reason: `Invalid binary for ${pkgName}: ${meta.reason}` };
  }
  if (meta.platform !== target.platform || !meta.arches.includes(target.arch)) {
    return {
      ok: false,
      reason: `Target architecture mismatch for ${pkgName}: expected ${target.platform}/${target.arch}, got ${meta.platform}/[${meta.arches.join(', ')}]`,
    };
  }
  if (!meta.versionMatched) {
    return {
      ok: false,
      reason: `Binary version mismatch for ${pkgName}: declared version ${version} not found in ${binarySource}`,
    };
  }

  return { ok: true, sourcePath: realSrc, meta };
}

function buildPackages(shouldPack = false, strict = false, options = {}) {
  const rootDir = path.resolve(options.rootDir || DEFAULT_ROOT);
  const templatePkgPath = path.resolve(
    options.templatePkgPath || path.join(rootDir, 'npm', 'core-template', 'package.json'),
  );
  const outputDir = path.resolve(options.outputDir || path.join(rootDir, 'npm', 'packages'));
  const licensePath = path.resolve(options.licensePath || path.join(rootDir, 'LICENSE'));
  const livePackagesDir = path.resolve(rootDir, 'npm', 'packages');
  const version =
    options.version ||
    (rootDir === DEFAULT_ROOT
      ? DEFAULT_PKG.version
      : require(path.join(rootDir, 'package.json')).version);

  const preflightErrors = [];

  if (options.sourceDir) {
    const srcRoot = resolveRealOrAbs(options.sourceDir);
    const outRoot = resolveRealOrAbs(outputDir);
    if (
      isPathWithin(srcRoot, outRoot) ||
      isPathWithin(outRoot, srcRoot) ||
      isPathWithin(srcRoot, livePackagesDir)
    ) {
      preflightErrors.push(
        `Source/destination aliasing rejected: sourceDir (${options.sourceDir}) overlaps output or live npm/packages directory.`,
      );
    }
  }

  if (!version || typeof version !== 'string') {
    preflightErrors.push('Invalid or missing declared package version.');
  }
  if (!fs.existsSync(templatePkgPath)) {
    preflightErrors.push(`Missing template: ${templatePkgPath}`);
  }
  if (strict && !fs.existsSync(licensePath)) {
    preflightErrors.push(`Missing LICENSE file: ${licensePath}`);
  }

  let templateRaw = null;
  if (fs.existsSync(templatePkgPath)) {
    templateRaw = fs.readFileSync(templatePkgPath, 'utf8');
  }

  // Stage 1 pre-flight validation BEFORE touching outputDir or creating any files.
  const plan = [];
  if (templateRaw !== null) {
    for (const target of PLATFORMS) {
      const pkgName = `core-${target.platform}-${target.arch}`;
      const pkgDir = path.join(outputDir, pkgName);
      const binDir = path.join(pkgDir, 'bin');
      const destBinary = path.join(binDir, `tribunal-core${target.ext}`);

      const pkgContent = templateRaw
        .replace(/\$\{PLATFORM\}/g, target.platform)
        .replace(/\$\{ARCH\}/g, target.arch)
        .replace(/\$\{EXT\}/g, target.ext);
      const pkgJson = JSON.parse(pkgContent);
      pkgJson.version = version;

      const binarySource = findBinary(target.platform, target.ext, target.rustTarget, {
        ...options,
        rootDir,
        outputDir,
      });

      let validatedBinary = null;
      let validatedMeta = null;
      if (binarySource) {
        const check = validateBinaryCandidate(binarySource, target, {
          rootDir,
          outputDir,
          destBinary,
          version,
        });
        if (check.ok) {
          validatedBinary = check.sourcePath;
          validatedMeta = check.meta;
        } else {
          preflightErrors.push(check.reason);
        }
      } else if (strict) {
        preflightErrors.push(`Missing required binary for ${pkgName} in build tree.`);
      }

      plan.push({
        target,
        pkgName,
        pkgDir,
        binDir,
        destBinary,
        pkgJson,
        validatedBinary,
        validatedMeta,
      });
    }
  }

  if (strict && preflightErrors.length > 0) {
    for (const errMsg of preflightErrors) {
      console.error(`  ✖ Error: ${errMsg}`);
    }
    console.error(`\n  ✖ Packaging failed with errors.`);
    const msg = `Packaging failed with errors: ${preflightErrors.join('; ')}`;
    if (require.main === module) {
      process.exit(1);
    }
    throw new Error(msg);
  }

  const cleanOutput = Boolean(options.cleanOutput || strict);
  ensureDir(outputDir);
  console.log(`\n  🔱 Packaging Tribunal Core Platform Packages (v${version})\n`);
  let hasError = false;
  const packedTarballs = [];

  for (const item of plan) {
    if (cleanOutput) {
      if (fs.existsSync(item.binDir)) {
        fs.rmSync(item.binDir, { recursive: true, force: true });
      }
      const staleChecksums = path.join(item.pkgDir, 'checksums.json');
      if (fs.existsSync(staleChecksums)) {
        fs.rmSync(staleChecksums, { force: true });
      }
      if (fs.existsSync(item.pkgDir) && (shouldPack || options.cleanOutput)) {
        for (const existing of fs.readdirSync(item.pkgDir)) {
          if (existing.endsWith('.tgz')) {
            fs.rmSync(path.join(item.pkgDir, existing), { force: true });
          }
        }
      }
    }
    ensureDir(item.binDir);

    if (
      item.validatedBinary &&
      Array.isArray(item.pkgJson.files) &&
      !item.pkgJson.files.includes('checksums.json')
    ) {
      item.pkgJson.files.push('checksums.json');
    }

    fs.writeFileSync(
      path.join(item.pkgDir, 'package.json'),
      JSON.stringify(item.pkgJson, null, 2),
    );
    fs.writeFileSync(
      path.join(item.pkgDir, 'README.md'),
      `# @tribunal-kit/${item.pkgName}\n\nPrecompiled native Rust binary of Tribunal Core for ${item.target.platform} (${item.target.arch}).\n`,
    );

    if (fs.existsSync(licensePath)) {
      fs.copyFileSync(licensePath, path.join(item.pkgDir, 'LICENSE'));
    }

    if (item.validatedBinary) {
      fs.copyFileSync(item.validatedBinary, item.destBinary);
      if (item.target.platform !== 'win32') {
        fs.chmodSync(item.destBinary, 0o755);
      }
      const binBytes = fs.readFileSync(item.destBinary);
      const sha256 = crypto.createHash('sha256').update(binBytes).digest('hex').toLowerCase();
      const key = `${item.target.platform}-${item.target.arch}`;
      const checksumManifest = {
        [key]: {
          sha256,
          format: item.validatedMeta ? item.validatedMeta.format : undefined,
          platform: item.validatedMeta ? item.validatedMeta.platform : item.target.platform,
          arches: item.validatedMeta ? item.validatedMeta.arches : [item.target.arch],
          version,
          package: `@tribunal-kit/${item.pkgName}`,
        },
      };
      fs.writeFileSync(
        path.join(item.pkgDir, 'checksums.json'),
        JSON.stringify(checksumManifest, null, 2),
      );
      console.log(`  ✓ Built ${item.pkgName} (with binary)`);
    } else {
      console.log(`  ⚠ Built ${item.pkgName} (staged, valid binary not found in build tree)`);
    }

    if (shouldPack) {
      try {
        const isWin = process.platform === 'win32';
        const envNpmExec = process.env.npm_execpath;
        const siblingNpmCli = path.join(
          path.dirname(process.execPath),
          'node_modules',
          'npm',
          'bin',
          'npm-cli.js',
        );
        const packEnv = options.npmCache
          ? { ...process.env, NPM_CONFIG_CACHE: options.npmCache, npm_config_cache: options.npmCache }
          : process.env;
        const packOpts = {
          cwd: item.pkgDir,
          stdio: 'pipe',
          encoding: 'utf8',
          windowsHide: true,
          env: packEnv,
        };
        if (envNpmExec && envNpmExec.endsWith('.js') && fs.existsSync(envNpmExec)) {
          execFileSync(process.execPath, [envNpmExec, 'pack'], packOpts);
        } else if (fs.existsSync(siblingNpmCli)) {
          execFileSync(process.execPath, [siblingNpmCli, 'pack'], packOpts);
        } else if (isWin) {
          execFileSync('cmd.exe', ['/d', '/s', '/c', 'npm.cmd', 'pack'], packOpts);
        } else {
          execFileSync('npm', ['pack'], { cwd: item.pkgDir, stdio: 'pipe', encoding: 'utf8', env: packEnv });
        }
        const expectedTgz = `tribunal-kit-${item.pkgName}-${version}.tgz`;
        const tgzPath = path.join(item.pkgDir, expectedTgz);
        if (fs.existsSync(tgzPath)) {
          packedTarballs.push(tgzPath);
        }
        console.log(`    ↳ Packed .tgz`);
      } catch (e) {
        const detail = e.stderr ? ` (${String(e.stderr).trim()})` : '';
        console.error(`    ↳ Failed to pack ${item.pkgName}: ${e.message}${detail}`);
        hasError = true;
      }
    }
  }

  if (hasError) {
    console.error(`\n  ✖ Packaging failed with errors.`);
    if (require.main === module) {
      process.exit(1);
    }
    throw new Error('Packaging failed with errors');
  }

  console.log(`\n  ✓ Generated 6 platform packages in ${outputDir}\n`);
  return { outputDir, version, packages: plan.map(p => p.pkgName), tarballs: packedTarballs };
}

function parseCliFlagValue(argv, flagName) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === flagName && i + 1 < argv.length) return argv[i + 1];
    if (argv[i].startsWith(`${flagName}=`)) return argv[i].slice(flagName.length + 1);
  }
  return undefined;
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const isPack = argv.includes('--pack');
  const isStrict = argv.includes('--strict') || argv.includes('--require-binaries');
  const cleanOutput = argv.includes('--clean-output');
  const outputDir = parseCliFlagValue(argv, '--output-dir');
  const sourceDir = parseCliFlagValue(argv, '--source-dir');
  buildPackages(isPack, isStrict, {
    ...(cleanOutput ? { cleanOutput } : {}),
    ...(outputDir ? { outputDir } : {}),
    ...(sourceDir ? { sourceDir } : {}),
  });
}

module.exports = {
  buildPackages,
  findBinary,
  inspectBinaryMetadata,
  validateBinaryCandidate,
  PLATFORMS,
};
