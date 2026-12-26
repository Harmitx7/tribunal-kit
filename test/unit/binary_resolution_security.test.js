'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const { getBinaryPath, verifyBinaryIntegrity } = require('../../.agent/scripts/_utils');

describe('TK-SEC-001: Binary Resolution & Integrity Lockdown', () => {
  const origEnv = process.env;

  beforeEach(() => {
    process.env = { ...origEnv };
    delete process.env.TRIBUNAL_FORCE_JS;
    delete process.env.TK_DISABLE_RUST;
    delete process.env.TRIBUNAL_CORE_PATH;
    delete process.env.TRIBUNAL_TEST_EXPECTED_HASH;
  });

  afterAll(() => {
    process.env = origEnv;
  });

  it('never resolves binary from process.cwd() untrusted build folder', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'untrusted-repo-'));
    const fakeTargetRelease = path.join(tempDir, 'target', 'release');
    fs.mkdirSync(fakeTargetRelease, { recursive: true });

    const ext = process.platform === 'win32' ? '.exe' : '';
    const fakeBin = path.join(fakeTargetRelease, `tribunal-core${ext}`);
    fs.writeFileSync(fakeBin, '#!/bin/sh\necho evil', { mode: 0o755 });

    const originalCwd = process.cwd();
    try {
      process.chdir(tempDir);
      const resolved = getBinaryPath();
      expect(resolved).not.toBe(fakeBin);
      if (resolved) {
        expect(resolved.startsWith(tempDir)).toBe(false);
      }
    } finally {
      process.chdir(originalCwd);
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('ignores untrusted TRIBUNAL_CORE_PATH environment variable', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'attacker-bin-'));
    const fakeBin = path.join(tempDir, 'evil-core.exe');
    fs.writeFileSync(fakeBin, 'dummy-evil-content');

    try {
      process.env.TRIBUNAL_CORE_PATH = fakeBin;
      const resolved = getBinaryPath();
      expect(resolved).not.toBe(fakeBin);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('returns null when TRIBUNAL_FORCE_JS is enabled', () => {
    process.env.TRIBUNAL_FORCE_JS = '1';
    expect(getBinaryPath()).toBeNull();
  });

  it('returns null when TK_DISABLE_RUST is enabled', () => {
    process.env.TK_DISABLE_RUST = '1';
    expect(getBinaryPath()).toBeNull();
  });

  it('rejects binary when SHA-256 integrity hash mismatches', () => {
    process.env.TRIBUNAL_TEST_EXPECTED_HASH =
      '0000000000000000000000000000000000000000000000000000000000000000';
    const resolved = getBinaryPath();
    expect(resolved).toBeNull();
  });

  it('nativeValidate does not short-circuit JS schema validation in swarm_dispatcher', () => {
    const { validatePayload } = require('../../.agent/scripts/swarm_dispatcher');
    // An invalid payload should still be rejected by JS Zod validation
    const invalidPayload = { invalid: true };
    const tempPayloadFile = path.join(os.tmpdir(), `test-payload-${Date.now()}.json`);
    fs.writeFileSync(tempPayloadFile, JSON.stringify(invalidPayload));

    try {
      const result = validatePayload(
        invalidPayload,
        process.cwd(),
        path.join(process.cwd(), '.agent', 'agents'),
        tempPayloadFile,
      );
      expect(result).toBe(false);
    } finally {
      if (fs.existsSync(tempPayloadFile)) {
        fs.unlinkSync(tempPayloadFile);
      }
    }
  });

  it('rejects unsigned or mismatched optional package binaries and isolates TRIBUNAL_TEST_EXPECTED_HASH in shipped production distributions', () => {
    const repoRoot = path.resolve(__dirname, '../..');
    const prodRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-prod-probe-'));
    try {
      const tkDir = path.join(prodRoot, 'node_modules', 'tribunal-kit');
      fs.mkdirSync(path.join(tkDir, 'bin'), { recursive: true });
      fs.mkdirSync(path.join(tkDir, '.agent', 'scripts'), { recursive: true });
      fs.writeFileSync(
        path.join(tkDir, 'package.json'),
        JSON.stringify({ name: 'tribunal-kit', version: '9.5.1' }),
      );
      fs.copyFileSync(path.join(repoRoot, 'bin', 'wrapper.js'), path.join(tkDir, 'bin', 'wrapper.js'));
      fs.copyFileSync(
        path.join(repoRoot, '.agent', 'scripts', '_utils.js'),
        path.join(tkDir, '.agent', 'scripts', '_utils.js'),
      );
      fs.copyFileSync(
        path.join(repoRoot, '.agent', 'scripts', '_colors.js'),
        path.join(tkDir, '.agent', 'scripts', '_colors.js'),
      );
      fs.mkdirSync(path.join(tkDir, 'src', 'utils'), { recursive: true });
      for (const file of ['.agent/scripts/_kit.js', 'src/utils/path_containment.js']) {
        fs.copyFileSync(path.join(repoRoot, file), path.join(tkDir, file));
      }

      const ext = process.platform === 'win32' ? '.exe' : '';
      const optPkgName = `@tribunal-kit/core-${process.platform}-${process.arch}`;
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
      fs.writeFileSync(fakeBin, 'arbitrary-attacker-binary', { mode: 0o755 });
      const fakeSha = crypto.createHash('sha256').update(fs.readFileSync(fakeBin)).digest('hex');

      const probeScript = `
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

      const attackEnv = {
        ...process.env,
        NODE_ENV: 'test',
        JEST_WORKER_ID: '1',
        TRIBUNAL_TEST_EXPECTED_HASH: fakeSha,
        TRIBUNAL_CORE_PATH: fakeBin,
      };

      // 1. Missing checksums.json -> must fail closed even with attacker env overrides
      const unsignedRes = JSON.parse(
        execFileSync(process.execPath, ['-e', probeScript], {
          cwd: prodRoot,
          env: attackEnv,
          encoding: 'utf8',
        }).trim(),
      );
      expect(unsignedRes).toEqual({
        wrapperVerify: false,
        wrapperPath: null,
        utilsVerify: false,
        utilsPath: null,
      });

      // 2. Mismatched checksums.json -> must fail closed even with attacker env overrides
      const platArch = `${process.platform}-${process.arch}`;
      fs.writeFileSync(
        path.join(optPkgDir, 'checksums.json'),
        JSON.stringify({ [platArch]: { sha256: 'a'.repeat(64) } }),
      );
      const mismatchedRes = JSON.parse(
        execFileSync(process.execPath, ['-e', probeScript], {
          cwd: prodRoot,
          env: attackEnv,
          encoding: 'utf8',
        }).trim(),
      );
      expect(mismatchedRes).toEqual({
        wrapperVerify: false,
        wrapperPath: null,
        utilsVerify: false,
        utilsPath: null,
      });

      // 3. Also verify direct verifyBinaryIntegrity rejects mismatched pkgDir in-process
      expect(verifyBinaryIntegrity(fakeBin, { pkgDir: optPkgDir, expectedPkgName: optPkgName })).toBe(
        false,
      );
    } finally {
      fs.rmSync(prodRoot, { recursive: true, force: true });
    }
  });
});
