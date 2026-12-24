#!/usr/bin/env node
/**
 * clean-pycache.js — Removes Python bytecode and __pycache__ directories.
 * Ensures clean npm tarballs without platform-specific Python artifacts across
 * all pack-allowlisted directories (.agent/, src/, bin/, hooks/, plugins/, benchmarks/corpus/).
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_SCOPES = ['.agent', 'src', 'bin', 'hooks', 'plugins', 'benchmarks/corpus'];
const SKIP_DIRS = new Set(['.git', 'node_modules']);

function cleanRecursively(dir, stats) {
  if (!fs.existsSync(dir)) return;

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      if (entry.name === '__pycache__') {
        fs.rmSync(fullPath, { recursive: true, force: true });
        stats.removedCount++;
      } else {
        cleanRecursively(fullPath, stats);
      }
    } else if (/\.(?:pyc|pyo|pyd)$/i.test(entry.name)) {
      fs.unlinkSync(fullPath);
      stats.removedCount++;
    }
  }
}

function parseScopes(argv) {
  const targetIdx = argv.indexOf('--target');
  if (targetIdx !== -1 && argv[targetIdx + 1]) {
    return [argv[targetIdx + 1]];
  }
  const rootsFlag = argv.find(arg => arg.startsWith('--roots='));
  if (rootsFlag) {
    return rootsFlag
      .slice('--roots='.length)
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
  }
  return DEFAULT_SCOPES;
}

function cleanPycache(options = {}) {
  const rootDir = path.resolve(options.rootDir || ROOT);
  const scopes = Array.isArray(options.scopes) && options.scopes.length > 0 ? options.scopes : DEFAULT_SCOPES;
  const stats = { removedCount: 0, scopes };

  for (const scope of scopes) {
    const absScope = path.isAbsolute(scope) ? scope : path.join(rootDir, scope);
    cleanRecursively(absScope, stats);
  }

  return stats;
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  // --clean-pycache is accepted explicitly for CLI parity with scoped prepack invocations
  const scopes = parseScopes(argv);
  const { removedCount } = cleanPycache({ rootDir: ROOT, scopes });
  if (removedCount > 0) {
    console.log(`✓ Cleaned ${removedCount} Python cache files/directories from ${scopes.join(', ')}`);
  }
}

module.exports = {
  cleanPycache,
  DEFAULT_SCOPES,
};
