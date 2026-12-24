'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '../..');
const WRAPPER_PATH = path.join(REPO_ROOT, 'bin', 'wrapper.js');

describe('Wave 0 WS-A: bin/wrapper.js Quarantine & Immutable RUST_COMMANDS', () => {
  test('DEF-036.1: exported RUST_COMMANDS is immutable and main() never mutates it when Laya is enabled', () => {
    const wrapper = require('../../bin/wrapper');
    const initialSize = wrapper.RUST_COMMANDS.size;
    expect(wrapper.RUST_COMMANDS.has('impact-tier')).toBe(true);
    expect(() => wrapper.RUST_COMMANDS.delete('impact-tier')).toThrow();
    expect(() => wrapper.RUST_COMMANDS.add('injected-cmd')).toThrow();
    expect(() => wrapper.RUST_COMMANDS.clear()).toThrow();
    expect(wrapper.RUST_COMMANDS.has('impact-tier')).toBe(true);
    expect(wrapper.RUST_COMMANDS.size).toBe(initialSize);

    const src = fs.readFileSync(WRAPPER_PATH, 'utf8');
    expect(src).not.toMatch(/RUST_COMMANDS\.(delete|add|clear)\s*\(/);
  });

  test('DEF-025.2a & DEF-028.1: QUARANTINED_NATIVE_COMMANDS quarantines memory, hook, uninstall, init, sync, sdd', () => {
    const wrapper = require('../../bin/wrapper');
    expect(wrapper.QUARANTINED_NATIVE_COMMANDS).toBeDefined();
    for (const cmd of [
      'impact-tier',
      'optimize-step',
      'memory',
      'dag-schedule',
      'hook',
      'uninstall',
      'init',
      'sync',
      'sdd',
    ]) {
      expect(wrapper.QUARANTINED_NATIVE_COMMANDS.has(cmd)).toBe(true);
    }
  });

  test('DEF-028.1 & DEF-025.2a live routing: hook, uninstall, init, sync, sdd, memory bypass Rust stub binary even when present', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w0-quarantine-'));
    try {
      const hookRes = spawnSync(process.execPath, [WRAPPER_PATH, 'hook', 'unknown-subcommand', tmpDir], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: { ...process.env, TK_SKIP_UPDATE_CHECK: '1', TRIBUNAL_FORCE_JS: '' },
      });
      const hookOut = (hookRes.stdout || '') + (hookRes.stderr || '');
      expect(hookOut).not.toContain('Hook command is currently being updated in this branch');

      for (const cmd of ['uninstall', 'sdd', 'init', 'sync']) {
        const helpRes = spawnSync(process.execPath, [WRAPPER_PATH, cmd, '--help'], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          env: { ...process.env, TK_SKIP_UPDATE_CHECK: '1', TRIBUNAL_FORCE_JS: '' },
        });
        const out = (helpRes.stdout || '') + (helpRes.stderr || '');
        expect(out).not.toContain('Usage: tribunal-core');
      }

      const memRes = spawnSync(process.execPath, [WRAPPER_PATH, 'memory', 'stats', '--path', tmpDir], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: { ...process.env, TK_SKIP_UPDATE_CHECK: '1', TRIBUNAL_FORCE_JS: '' },
      });
      const memOut = (memRes.stdout || '') + (memRes.stderr || '');
      expect(memOut).not.toContain('Usage: tribunal-core');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('DEF-036.1 adversarial: impact-tier with Laya enabled in isolated HOME keeps RUST_COMMANDS intact', () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w0-laya-home-'));
    try {
      const layaDir = path.join(tmpHome, '.tribunal-kit', 'laya');
      fs.mkdirSync(layaDir, { recursive: true });
      fs.writeFileSync(path.join(layaDir, 'config.json'), JSON.stringify({ enabled: true }));
      const script = `
        const w = require(${JSON.stringify(WRAPPER_PATH)});
        const sizeBefore = w.RUST_COMMANDS.size;
        process.argv = [process.execPath, ${JSON.stringify(WRAPPER_PATH)}, 'impact-tier', '--files', 'a.css', '--lines', '2', '--quiet'];
        w.main();
        if (!w.RUST_COMMANDS.has('impact-tier') || w.RUST_COMMANDS.size !== sizeBefore) process.exit(99);
        setTimeout(() => process.exit(0), 50);
      `;
      const res = spawnSync(process.execPath, ['-e', script], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: { ...process.env, HOME: tmpHome, USERPROFILE: tmpHome, TK_SKIP_UPDATE_CHECK: '1' },
      });
      expect(res.status).toBe(0);
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});
