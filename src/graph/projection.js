'use strict';

/**
 * src/graph/projection.js — Unified Typed Graph Projection Materializer (Track 1C / ADR-06)
 * ============================================================================================
 * Consolidates existing AST, supply-chain dependency, specialist capability, and ledger
 * evidence extractors into ONE deterministic rebuildable 6-domain graph projection cached at
 * `.tribunal/ledger/checkpoints/graph-projection.json` ("Zero Second Source of Truth").
 */

const fs = require('fs');
const path = require('path');
const {
  walkGraphFiles,
  parseFile,
  resolveImportSpecifier,
  loadTsConfigForDir,
  loadGoModModule,
  ALL_GRAPH_EXT_SET,
} = require('../../.agent/scripts/graph_builder');
const { DependencyGraph, buildPurl } = require('../supply_chain/dependency_graph_engine');
const { TribunalLedger } = require('../evidence/ledger');
const { canonicalStringify, sha256Hex, resolveWorkspaceId } = require('../evidence/schema');
const { assertContainedPath } = require('../utils/path_containment');
const { writeFileAtomic, assertNoSymlinkPath } = require('../utils/ownership_lock');

const GRAPH_PROJECTION_SCHEMA_VERSION = '1.0.0';

const GRAPH_DOMAINS = Object.freeze([
  'CODEBASE',
  'KNOWLEDGE',
  'EXECUTION',
  'CAPABILITY',
  'EVIDENCE',
  'EXPERIMENT',
]);

const GRAPH_EXTENSIONS = new Set(ALL_GRAPH_EXT_SET);

const SUBGRAPH_LIMITS = Object.freeze({
  MAX_DEPTH: 4,
  MAX_NODES: 250,
  MAX_EDGES: 1000,
  MAX_DEADLINE_MS: 200,
});

const MAX_CHECKPOINT_CACHE_ENTRIES = 8;
const _PROJECTION_CHECKPOINT_CACHE = new Map();

function rememberCheckpointCache(checkpointPath, entry) {
  if (!checkpointPath || !entry) return;
  if (_PROJECTION_CHECKPOINT_CACHE.has(checkpointPath)) {
    _PROJECTION_CHECKPOINT_CACHE.delete(checkpointPath);
  } else if (_PROJECTION_CHECKPOINT_CACHE.size >= MAX_CHECKPOINT_CACHE_ENTRIES) {
    const oldestKey = _PROJECTION_CHECKPOINT_CACHE.keys().next().value;
    if (oldestKey !== undefined) {
      _PROJECTION_CHECKPOINT_CACHE.delete(oldestKey);
    }
  }
  _PROJECTION_CHECKPOINT_CACHE.set(checkpointPath, entry);
}

function canonicalNodeId(domain, kind, workspaceId, canonicalKey) {
  const ws12 = String(workspaceId || '').slice(0, 12);
  return `${domain}:${kind}:${ws12}:${String(canonicalKey).replace(/\\/g, '/')}`;
}

function canonicalEdgeId(fromNodeId, edgeType, toNodeId, provenanceEventId = 'static') {
  return `edge_${sha256Hex(`${fromNodeId}|${edgeType}|${toNodeId}|${provenanceEventId}`).slice(0, 16)}`;
}

function normalizeRelPosix(rootDir, absPath) {
  return path.relative(rootDir, absPath).replace(/\\/g, '/');
}

const SKIP_GOVERNANCE_WALK_DIRS = new Set([
  'node_modules',
  '.git',
  '.tribunal',
  '.backups',
  'target',
  'scratch',
]);

const SKIP_SCAN_WALK_DIRS = new Set([
  'node_modules',
  '.git',
  '.tribunal',
  '.backups',
  'target',
  'scratch',
  'dist',
  'build',
  'coverage',
]);

function compareNames(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function inspectSymlinkContainment(rootDir, absPath) {
  const target = fs.readlinkSync(absPath);
  const resolved = path.resolve(path.dirname(absPath), target);
  let symlinkEscape = false;
  try {
    assertContainedPath(resolved, rootDir, { allowRoot: true });
    if (fs.existsSync(absPath)) {
      const real = fs.realpathSync(absPath);
      assertContainedPath(real, rootDir, { allowRoot: true });
    }
  } catch (_) {
    symlinkEscape = true;
  }
  return { target, symlinkEscape };
}

function listFilesUnder(dirPath, rootDir, extensions = null, maxFiles = 100000) {
  const out = [];
  if (!fs.existsSync(dirPath)) return out;
  try {
    if (fs.lstatSync(dirPath).isSymbolicLink()) return out;
  } catch (_) {
    return out;
  }
  const walk = cur => {
    if (out.length >= maxFiles) return;
    let ents;
    try {
      ents = fs.readdirSync(cur, { withFileTypes: true });
    } catch (_) {
      return;
    }
    ents.sort((a, b) => compareNames(a.name, b.name));
    for (const ent of ents) {
      if (out.length >= maxFiles) break;
      const full = path.join(cur, ent.name);
      if (ent.isSymbolicLink()) {
        if (!extensions || extensions.has(path.extname(ent.name).toLowerCase())) {
          out.push({ fullPath: full, relPath: normalizeRelPosix(rootDir, full) });
        }
      } else if (ent.isDirectory()) {
        if (SKIP_GOVERNANCE_WALK_DIRS.has(ent.name)) {
          continue;
        }
        walk(full);
      } else if (ent.isFile()) {
        if (!extensions || extensions.has(path.extname(ent.name).toLowerCase())) {
          out.push({ fullPath: full, relPath: normalizeRelPosix(rootDir, full) });
        }
      }
    }
  };
  walk(dirPath);
  return out;
}

function discoverConfigJsonFiles(rootDir) {
  const found = [];
  const walk = cur => {
    let ents;
    try {
      ents = fs.readdirSync(cur, { withFileTypes: true });
    } catch (_) {
      return;
    }
    ents.sort((a, b) => compareNames(a.name, b.name));
    for (const ent of ents) {
      if (ent.isSymbolicLink()) continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        if (SKIP_SCAN_WALK_DIRS.has(ent.name)) continue;
        walk(full);
      } else if (ent.isFile()) {
        const lower = ent.name.toLowerCase();
        if (
          (lower.startsWith('tsconfig') || lower.startsWith('jsconfig')) &&
          lower.endsWith('.json')
        ) {
          found.push(normalizeRelPosix(rootDir, full));
        }
      }
    }
  };
  walk(rootDir);
  return found;
}

function scanWorkspaceSymlinks(rootDir) {
  const symlinks = [];
  const walk = cur => {
    let ents;
    try {
      ents = fs.readdirSync(cur, { withFileTypes: true });
    } catch (_) {
      return;
    }
    ents.sort((a, b) => compareNames(a.name, b.name));
    for (const ent of ents) {
      const full = path.join(cur, ent.name);
      if (ent.isSymbolicLink()) {
        const rel = normalizeRelPosix(rootDir, full);
        try {
          const { target, symlinkEscape } = inspectSymlinkContainment(rootDir, full);
          symlinks.push({ rel, target, escaped: symlinkEscape });
        } catch (_) {}
      } else if (ent.isDirectory()) {
        if (SKIP_SCAN_WALK_DIRS.has(ent.name)) continue;
        walk(full);
      }
    }
  };
  walk(rootDir);
  return symlinks;
}

function hashFileList(rootDir, relPaths) {
  const sorted = [...relPaths].sort();
  const entries = [];
  for (const rel of sorted) {
    const abs = path.join(rootDir, rel);
    try {
      const lst = fs.lstatSync(abs);
      if (lst.isSymbolicLink()) {
        const { target, symlinkEscape } = inspectSymlinkContainment(rootDir, abs);
        entries.push({ rel, kind: 'symlink', target, escaped: symlinkEscape });
      } else if (lst.isFile()) {
        const data = fs.readFileSync(abs);
        entries.push({
          rel,
          kind: 'file',
          mode: lst.mode & 0o111,
          sha256: sha256Hex(data),
        });
      }
    } catch (err) {
      if (!err || err.code !== 'ENOENT') {
        entries.push({ rel, kind: 'error', code: err?.code || 'ERR' });
      }
    }
  }
  return sha256Hex(canonicalStringify(entries));
}

function isRegularNonSymlink(absPath) {
  try {
    const lst = fs.lstatSync(absPath);
    return !lst.isSymbolicLink() && lst.isFile();
  } catch (_) {
    return false;
  }
}

function lookupPackedRef(packedRefsPath, refRel) {
  if (!isRegularNonSymlink(packedRefsPath)) return null;
  try {
    const content = fs.readFileSync(packedRefsPath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith('^')) continue;
      const spaceIdx = line.indexOf(' ');
      if (spaceIdx <= 0) continue;
      const sha = line.slice(0, spaceIdx).trim();
      const refName = line.slice(spaceIdx + 1).trim();
      if (refName === refRel && sha) {
        return sha;
      }
    }
  } catch (_) {}
  return null;
}

function resolveGitDirectories(rootDir) {
  const dotGit = path.join(rootDir, '.git');
  let lst;
  try {
    lst = fs.lstatSync(dotGit);
  } catch (_) {
    return null;
  }
  if (lst.isSymbolicLink()) return null;

  let gitDir = null;
  if (lst.isDirectory()) {
    gitDir = dotGit;
  } else if (lst.isFile()) {
    try {
      const raw = fs.readFileSync(dotGit, 'utf8');
      const m = raw.match(/^gitdir:\s*(.+)$/m);
      if (!m) return null;
      const candidate = path.resolve(rootDir, m[1].trim());
      const cLst = fs.lstatSync(candidate);
      if (cLst.isSymbolicLink() || !cLst.isDirectory()) return null;
      gitDir = candidate;
    } catch (_) {
      return null;
    }
  } else {
    return null;
  }

  let commonGitDir = gitDir;
  const commondirPath = path.join(gitDir, 'commondir');
  if (isRegularNonSymlink(commondirPath)) {
    try {
      const commonRaw = fs.readFileSync(commondirPath, 'utf8').trim();
      if (commonRaw) {
        const candidateCommon = path.resolve(gitDir, commonRaw);
        const cmLst = fs.lstatSync(candidateCommon);
        if (!cmLst.isSymbolicLink() && cmLst.isDirectory()) {
          commonGitDir = candidateCommon;
        }
      }
    } catch (_) {}
  }

  return { gitDir, commonGitDir };
}

function readGitHeadState(rootDir) {
  const gitDirs = resolveGitDirectories(rootDir);
  if (!gitDirs) return null;
  const { gitDir, commonGitDir } = gitDirs;
  const headPath = path.join(gitDir, 'HEAD');
  if (!isRegularNonSymlink(headPath)) return null;
  try {
    assertContainedPath(headPath, gitDir, { allowRoot: false });
    const headContent = fs.readFileSync(headPath, 'utf8').trim();
    if (!headContent) return null;
    if (!headContent.startsWith('ref:')) {
      return headContent;
    }
    const refRel = headContent.slice(4).trim();
    if (!refRel || refRel.includes('..') || path.isAbsolute(refRel)) {
      return null;
    }
    const candidateDirs = commonGitDir === gitDir ? [gitDir] : [gitDir, commonGitDir];
    for (const dir of candidateDirs) {
      const refAbs = path.resolve(dir, refRel);
      try {
        assertContainedPath(refAbs, dir, { allowRoot: false });
      } catch (_) {
        continue;
      }
      if (isRegularNonSymlink(refAbs)) {
        return `${refRel}:${fs.readFileSync(refAbs, 'utf8').trim()}`;
      }
    }
    for (const dir of candidateDirs) {
      const packedPath = path.join(dir, 'packed-refs');
      try {
        assertContainedPath(packedPath, dir, { allowRoot: false });
      } catch (_) {
        continue;
      }
      const packedSha = lookupPackedRef(packedPath, refRel);
      if (packedSha) {
        return `${refRel}:${packedSha}`;
      }
    }
    return `${refRel}:unborn`;
  } catch (_) {
    return null;
  }
}

const DEPENDENCY_MANIFEST_RELS = [
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'Cargo.toml',
  'Cargo.lock',
  'go.mod',
];

const STATIC_POLICY_RELS = [
  'AGENTS.md',
  'src/execution/resolution_policy.js',
  'src/execution/write_policy_engine.js',
];

const ROOT_CONFIG_RELS = ['tsconfig.json', 'tsconfig.base.json', 'jsconfig.json'];

const WATCHED_TREE_SPECS = [
  ['POLICY_CHANGED', '.agent/rules'],
  ['AGENT_OR_SKILL_CHANGED', '.agent/agents'],
  ['AGENT_OR_SKILL_CHANGED', '.agent/skills'],
  ['ORACLE_CHANGED', 'benchmarks/corpus'],
  ['ORACLE_CHANGED', 'src/evaluation'],
];

function collectGovernanceFileSets(root) {
  const depRel = DEPENDENCY_MANIFEST_RELS.filter(r => fs.existsSync(path.join(root, r)));
  const discoveredConfigs = discoverConfigJsonFiles(root);
  const policyRelSet = new Set([
    ...STATIC_POLICY_RELS.filter(r => fs.existsSync(path.join(root, r))),
    ...discoveredConfigs,
    ...listFilesUnder(path.join(root, '.agent', 'rules'), root).map(f => f.relPath),
  ]);
  const policyRel = Array.from(policyRelSet).sort();

  const benchRel = [
    ...listFilesUnder(path.join(root, 'benchmarks', 'corpus'), root).map(f => f.relPath),
    ...listFilesUnder(path.join(root, 'src', 'evaluation'), root).map(f => f.relPath),
  ];

  const agentSkillRelSet = new Set([
    ...(['.agent/config/specialist-registry.json'].filter(r => fs.existsSync(path.join(root, r)))),
    ...listFilesUnder(path.join(root, '.agent', 'agents'), root).map(f => f.relPath),
    ...listFilesUnder(path.join(root, '.agent', 'skills'), root).map(f => f.relPath),
  ]);
  const agentSkillRel = Array.from(agentSkillRelSet).sort();
  const submodRel = ['.gitmodules'].filter(r => fs.existsSync(path.join(root, r)));

  return { depRel, discoveredConfigs, policyRel, benchRel, agentSkillRel, submodRel };
}

function collectWatchedTreeMeta(root) {
  const watchedTreeDirs = {};
  const watchedTreeFiles = {};

  for (const [reason, baseRel] of WATCHED_TREE_SPECS) {
    const baseAbs = path.join(root, baseRel);
    let baseLst;
    try {
      baseLst = fs.lstatSync(baseAbs);
    } catch (_) {
      watchedTreeDirs[baseRel] = {
        reason,
        exists: false,
        isSymlink: false,
        mtimeMs: 0,
        ctimeMs: 0,
        ino: 0,
      };
      continue;
    }

    if (baseLst.isSymbolicLink()) {
      const { target, symlinkEscape } = inspectSymlinkContainment(root, baseAbs);
      watchedTreeDirs[baseRel] = {
        reason: symlinkEscape ? 'SECURITY_VIOLATION' : 'SYMLINK_OR_SUBMODULE_CHANGED',
        exists: true,
        isSymlink: true,
        symlinkTarget: target,
        symlinkEscape,
        mtimeMs: baseLst.mtimeMs,
        ctimeMs: baseLst.ctimeMs,
        ino: baseLst.ino,
      };
      continue;
    }

    if (!baseLst.isDirectory()) {
      watchedTreeDirs[baseRel] = {
        reason,
        exists: true,
        isSymlink: false,
        mtimeMs: baseLst.mtimeMs,
        ctimeMs: baseLst.ctimeMs,
        ino: baseLst.ino,
      };
      continue;
    }

    const walk = curAbs => {
      const relDir = normalizeRelPosix(root, curAbs);
      try {
        const dirLst = fs.lstatSync(curAbs);
        watchedTreeDirs[relDir] = {
          reason,
          exists: true,
          isSymlink: false,
          mtimeMs: dirLst.mtimeMs,
          ctimeMs: dirLst.ctimeMs,
          ino: dirLst.ino,
        };
      } catch (_) {
        return;
      }

      let ents;
      try {
        ents = fs.readdirSync(curAbs, { withFileTypes: true });
      } catch (_) {
        return;
      }
      ents.sort((a, b) => compareNames(a.name, b.name));
      for (const ent of ents) {
        const full = path.join(curAbs, ent.name);
        const rel = normalizeRelPosix(root, full);
        if (ent.isSymbolicLink()) {
          try {
            const lst = fs.lstatSync(full);
            const { target, symlinkEscape } = inspectSymlinkContainment(root, full);
            watchedTreeFiles[rel] = {
              reason,
              exists: true,
              isSymlink: true,
              symlinkTarget: target,
              symlinkEscape,
              mtimeMs: lst.mtimeMs,
              ctimeMs: lst.ctimeMs,
              ino: lst.ino,
              size: lst.size,
              mode: 0,
            };
          } catch (_) {}
        } else if (ent.isDirectory()) {
          if (SKIP_GOVERNANCE_WALK_DIRS.has(ent.name)) continue;
          walk(full);
        } else if (ent.isFile()) {
          try {
            const lst = fs.lstatSync(full);
            watchedTreeFiles[rel] = {
              reason,
              exists: true,
              isSymlink: false,
              symlinkTarget: null,
              symlinkEscape: false,
              mtimeMs: lst.mtimeMs,
              ctimeMs: lst.ctimeMs,
              ino: lst.ino,
              size: lst.size,
              mode: lst.mode & 0o111,
            };
          } catch (_) {}
        }
      }
    };

    walk(baseAbs);
  }

  return { watchedTreeDirs, watchedTreeFiles };
}

function captureWatchedFileStat(root, rel, reason) {
  const abs = path.join(root, rel);
  try {
    const lst = fs.lstatSync(abs);
    if (lst.isSymbolicLink()) {
      const { target, symlinkEscape } = inspectSymlinkContainment(root, abs);
      return {
        reason,
        exists: true,
        isSymlink: true,
        symlinkTarget: target,
        symlinkEscape,
        mtimeMs: lst.mtimeMs,
        ctimeMs: lst.ctimeMs,
        ino: lst.ino,
        size: lst.size,
        mode: 0,
      };
    }
    return {
      reason,
      exists: true,
      isSymlink: false,
      symlinkTarget: null,
      symlinkEscape: false,
      mtimeMs: lst.mtimeMs,
      ctimeMs: lst.ctimeMs,
      ino: lst.ino,
      size: lst.size,
      mode: lst.mode & 0o111,
    };
  } catch (_) {
    return {
      reason,
      exists: false,
      isSymlink: false,
      symlinkTarget: null,
      symlinkEscape: false,
      mtimeMs: 0,
      ctimeMs: 0,
      ino: 0,
      size: 0,
      mode: 0,
    };
  }
}

function captureWorkspaceFreshnessBaseline(workspaceRoot, scannedFiles = [], options = {}) {
  const root = path.resolve(workspaceRoot);
  const precomputedFiles = options.precomputedFiles || null;
  const precomputedStats = options.precomputedStats || null;
  const filesMap = {};
  const fileStatsMap = {};
  for (const rel of [...new Set(scannedFiles.map(f => f.replace(/\\/g, '/')))].sort()) {
    if (precomputedFiles && Object.prototype.hasOwnProperty.call(precomputedFiles, rel)) {
      filesMap[rel] = precomputedFiles[rel];
      if (precomputedStats && Object.prototype.hasOwnProperty.call(precomputedStats, rel)) {
        fileStatsMap[rel] = precomputedStats[rel];
      }
      continue;
    }
    const abs = path.join(root, rel);
    try {
      const lst = fs.lstatSync(abs);
      if (lst.isSymbolicLink()) {
        const { target, symlinkEscape } = inspectSymlinkContainment(root, abs);
        filesMap[rel] = {
          isSymlink: true,
          symlinkTarget: target,
          symlinkEscape,
          sha256: null,
          mode: 0,
        };
      } else if (lst.isFile()) {
        filesMap[rel] = {
          isSymlink: false,
          symlinkTarget: null,
          symlinkEscape: false,
          sha256: sha256Hex(fs.readFileSync(abs)),
          mode: lst.mode & 0o111,
        };
        fileStatsMap[rel] = {
          mtimeMs: lst.mtimeMs,
          ctimeMs: lst.ctimeMs,
          ino: lst.ino,
          size: lst.size,
          mode: lst.mode & 0o111,
        };
      }
    } catch (_) {}
  }

  const {
    depRel,
    discoveredConfigs,
    policyRel,
    benchRel,
    agentSkillRel,
    submodRel,
  } = collectGovernanceFileSets(root);

  // Detect any symlinks recursively across the workspace for scenario #10 security checks
  for (const sym of scanWorkspaceSymlinks(root)) {
    if (!filesMap[sym.rel]) {
      filesMap[sym.rel] = {
        isSymlink: true,
        symlinkTarget: sym.target,
        symlinkEscape: sym.escaped,
        sha256: null,
        mode: 0,
      };
    }
  }

  const watchedFiles = {};
  const policyWatchedRels = Array.from(
    new Set([...STATIC_POLICY_RELS, ...ROOT_CONFIG_RELS, ...discoveredConfigs]),
  );
  for (const [reason, rels] of [
    ['DEPENDENCY_MANIFEST_CHANGED', DEPENDENCY_MANIFEST_RELS],
    ['POLICY_CHANGED', policyWatchedRels],
    ['AGENT_OR_SKILL_CHANGED', ['.agent/config/specialist-registry.json']],
    ['SYMLINK_OR_SUBMODULE_CHANGED', ['.gitmodules']],
  ]) {
    for (const rel of rels) {
      watchedFiles[rel] = captureWatchedFileStat(root, rel, reason);
    }
  }

  const { watchedTreeDirs, watchedTreeFiles } = collectWatchedTreeMeta(root);
  const watchedDirs = {};
  for (const [reason, rel] of WATCHED_TREE_SPECS) {
    watchedDirs[rel] = watchedTreeDirs[rel] || {
      reason,
      exists: false,
      mtimeMs: 0,
      ctimeMs: 0,
      ino: 0,
    };
  }

  return {
    gitHead: readGitHeadState(root),
    dependencyManifestsDigest: hashFileList(root, depRel),
    policyDigest: hashFileList(root, policyRel),
    benchmarkDigest: hashFileList(root, benchRel),
    agentSkillDigest: hashFileList(root, agentSkillRel),
    submodulesDigest: hashFileList(root, submodRel),
    scopedDirsDigest: sha256Hex(canonicalStringify(Object.keys(filesMap).sort())),
    files: filesMap,
    fastMeta: {
      files: fileStatsMap,
      watchedFiles,
      watchedDirs,
      watchedTreeDirs,
      watchedTreeFiles,
    },
  };
}

/**
 * Evaluates all 10 ADR-05 freshness & invalidation conditions against a recorded baseline.
 */
function evaluateFreshnessAgainstBaseline(workspaceRoot, baseline = {}) {
  const root = path.resolve(workspaceRoot);
  const reasons = new Set();
  const staleFiles = {};
  const recordedFiles = baseline.files || {};

  // Scenarios 1, 2, 3, 10: file modifications, deletions, renames, symlinks & root-escapes
  for (const [rel, meta] of Object.entries(recordedFiles)) {
    const abs = path.join(root, rel);
    let lst;
    try {
      lst = fs.lstatSync(abs);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        staleFiles[rel] = 'SOURCE_DELETED';
        reasons.add('SOURCE_DELETED');
        continue;
      }
      staleFiles[rel] = 'SOURCE_UNREADABLE';
      reasons.add('SOURCE_MODIFIED');
      continue;
    }

    if (lst.isSymbolicLink()) {
      const { target, symlinkEscape } = inspectSymlinkContainment(root, abs);
      if (symlinkEscape) {
        staleFiles[rel] = 'SECURITY_VIOLATION';
        reasons.add('SECURITY_VIOLATION');
        reasons.add('SYMLINK_OR_SUBMODULE_CHANGED');
      } else if (!meta.isSymlink || meta.symlinkTarget !== target) {
        staleFiles[rel] = 'SYMLINK_OR_SUBMODULE_CHANGED';
        reasons.add('SYMLINK_OR_SUBMODULE_CHANGED');
      }
      continue;
    }

    if (meta.isSymlink) {
      staleFiles[rel] = 'SYMLINK_OR_SUBMODULE_CHANGED';
      reasons.add('SYMLINK_OR_SUBMODULE_CHANGED');
      continue;
    }

    const curSha = sha256Hex(fs.readFileSync(abs));
    const curMode = lst.mode & 0o111;
    if (curSha !== meta.sha256 || curMode !== meta.mode) {
      staleFiles[rel] = 'SOURCE_MODIFIED';
      reasons.add('SOURCE_MODIFIED');
    }
  }

  // Detect newly added / untracked files using exact GRAPH_EXTENSIONS + .gitignore parity
  const currentSourceFiles = walkGraphFiles(root, { extensions: GRAPH_EXTENSIONS }).map(
    f => f.relPath,
  );
  const currentSet = new Set(currentSourceFiles);
  const addedFiles = currentSourceFiles.filter(
    r => !Object.prototype.hasOwnProperty.call(recordedFiles, r),
  );
  if (addedFiles.length > 0) {
    const addedShas = new Set();
    for (const added of addedFiles) {
      try {
        addedShas.add(sha256Hex(fs.readFileSync(path.join(root, added))));
      } catch (_) {}
      staleFiles[added] = 'UNTRACKED_SOURCE_ADDED';
    }
    reasons.add('UNTRACKED_SOURCE_ADDED');

    if (reasons.has('SOURCE_DELETED')) {
      let remainingDeleted = 0;
      for (const delRel of Object.keys(staleFiles)) {
        if (staleFiles[delRel] === 'SOURCE_DELETED') {
          const delSha = recordedFiles[delRel] && recordedFiles[delRel].sha256;
          if (delSha && addedShas.has(delSha)) {
            staleFiles[delRel] = 'RENAMED_SOURCE';
            reasons.add('RENAMED_SOURCE');
          } else {
            remainingDeleted += 1;
          }
        }
      }
      if (remainingDeleted === 0) {
        reasons.delete('SOURCE_DELETED');
      }
    }
  }

  // Scenarios 5, 6, 7, 8, 9, 10 (workspace-wide boundary checks)
  const { depRel, policyRel, benchRel, agentSkillRel, submodRel } =
    collectGovernanceFileSets(root);

  if (
    baseline.dependencyManifestsDigest &&
    hashFileList(root, depRel) !== baseline.dependencyManifestsDigest
  ) {
    reasons.add('DEPENDENCY_MANIFEST_CHANGED');
  }

  if (baseline.policyDigest && hashFileList(root, policyRel) !== baseline.policyDigest) {
    reasons.add('POLICY_CHANGED');
  }

  if (baseline.benchmarkDigest && hashFileList(root, benchRel) !== baseline.benchmarkDigest) {
    reasons.add('ORACLE_CHANGED');
  }

  if (baseline.agentSkillDigest && hashFileList(root, agentSkillRel) !== baseline.agentSkillDigest) {
    reasons.add('AGENT_OR_SKILL_CHANGED');
  }

  const curGitHead = readGitHeadState(root);
  if ((baseline.gitHead || null) !== (curGitHead || null)) {
    reasons.add('HEAD_TRANSITION');
  }

  if (baseline.submodulesDigest && hashFileList(root, submodRel) !== baseline.submodulesDigest) {
    reasons.add('SYMLINK_OR_SUBMODULE_CHANGED');
  }

  // Recursive symlink check across the entire workspace
  for (const sym of scanWorkspaceSymlinks(root)) {
    if (sym.escaped) {
      staleFiles[sym.rel] = 'SECURITY_VIOLATION';
      reasons.add('SECURITY_VIOLATION');
      reasons.add('SYMLINK_OR_SUBMODULE_CHANGED');
    } else if (!recordedFiles[sym.rel] || recordedFiles[sym.rel].symlinkTarget !== sym.target) {
      staleFiles[sym.rel] = 'SYMLINK_OR_SUBMODULE_CHANGED';
      reasons.add('SYMLINK_OR_SUBMODULE_CHANGED');
    }
  }

  const reasonList = Array.from(reasons).sort();
  return {
    stale: reasonList.length > 0,
    reasons: reasonList,
    staleFiles,
    currentFileCount: currentSet.size,
  };
}

class GraphProjection {
  constructor(options = {}) {
    this.workspaceRoot = path.resolve(options.workspaceRoot || process.cwd());
    try {
      if (fs.existsSync(this.workspaceRoot)) {
        this.workspaceRoot = fs.realpathSync(this.workspaceRoot);
      }
    } catch (_) {}
    this.workspaceId = resolveWorkspaceId(options.workspaceId || this.workspaceRoot);
    this.ledger =
      options.ledger ||
      new TribunalLedger({
        workspaceRoot: this.workspaceRoot,
        workspaceId: this.workspaceId,
        ledgerDir: options.ledgerDir,
      });
    this.checkpointPath = path.join(this.ledger.checkpointsDir, 'graph-projection.json');
    this._astStatCache = new Map();
    this._cachedCheckpointRawSha = null;
    this._cachedProjection = null;
    this._cachedGraphIndex = null;
  }

  _collectCodebaseGraph(nodesMap, edgesMap) {
    const walked = walkGraphFiles(this.workspaceRoot, { extensions: GRAPH_EXTENSIONS });
    const knownRelPaths = new Set(walked.map(e => e.relPath));
    const parsedFiles = [];
    const precomputedFiles = Object.create(null);
    const precomputedStats = Object.create(null);
    const tsConfigCache = new Map();
    const goModule = loadGoModModule(this.workspaceRoot);

    for (const entry of walked) {
      let st;
      let buf;
      try {
        st = fs.lstatSync(entry.fullPath);
        if (st.isSymbolicLink() || !st.isFile()) continue;
        buf = fs.readFileSync(entry.fullPath);
      } catch (_) {
        continue;
      }

      const sha = sha256Hex(buf);
      const mode = st.mode & 0o111;
      precomputedFiles[entry.relPath] = {
        isSymlink: false,
        symlinkTarget: null,
        symlinkEscape: false,
        sha256: sha,
        mode,
      };
      precomputedStats[entry.relPath] = {
        mtimeMs: st.mtimeMs,
        ctimeMs: st.ctimeMs,
        ino: st.ino,
        size: st.size,
        mode,
      };

      const cached = this._astStatCache.get(entry.relPath);
      let parsed;
      if (cached && cached.sha256 === sha) {
        parsed = cached.parsed;
      } else {
        parsed = parseFile(buf.toString('utf8'), entry.fullPath);
        this._astStatCache.set(entry.relPath, { sha256: sha, parsed });
      }

      const fileNodeId = canonicalNodeId('CODEBASE', 'File', this.workspaceId, entry.relPath);
      nodesMap.set(fileNodeId, {
        id: fileNodeId,
        domain: 'CODEBASE',
        kind: 'File',
        key: entry.relPath,
        label: entry.relPath,
        freshnessStatus: 'FRESH',
        invalidatedReason: null,
      });

      for (const expName of parsed.exports || []) {
        if (expName === '*') continue;
        const symKey = `${entry.relPath}#${expName}@Symbol`;
        const symNodeId = canonicalNodeId('CODEBASE', 'Symbol', this.workspaceId, symKey);
        if (!nodesMap.has(symNodeId)) {
          nodesMap.set(symNodeId, {
            id: symNodeId,
            domain: 'CODEBASE',
            kind: 'Symbol',
            key: symKey,
            label: expName,
            freshnessStatus: 'FRESH',
            invalidatedReason: null,
          });
        }
        const edgeId = canonicalEdgeId(fileNodeId, 'EXPORTS', symNodeId, 'ast');
        edgesMap.set(edgeId, {
          id: edgeId,
          type: 'EXPORTS',
          from: fileNodeId,
          to: symNodeId,
          domain: 'CODEBASE',
          provenanceEventId: 'ast',
        });
      }

      parsedFiles.push({ relPath: entry.relPath, fileNodeId, parsed });
    }

    for (const item of parsedFiles) {
      const ext = path.extname(item.relPath).toLowerCase();
      const tsConfig =
        ext === '.py' || ext === '.rs' || ext === '.go'
          ? null
          : loadTsConfigForDir(this.workspaceRoot, item.relPath, tsConfigCache);
      for (const imp of item.parsed.imports || []) {
        const resolved = resolveImportSpecifier(item.relPath, imp, knownRelPaths, {
          tsConfig,
          goModule,
        });
        if (resolved && resolved.status === 'resolved' && resolved.target) {
          const targetId = canonicalNodeId('CODEBASE', 'File', this.workspaceId, resolved.target);
          const edgeId = canonicalEdgeId(item.fileNodeId, 'IMPORTS', targetId, 'ast');
          edgesMap.set(edgeId, {
            id: edgeId,
            type: 'IMPORTS',
            from: item.fileNodeId,
            to: targetId,
            domain: 'CODEBASE',
            provenanceEventId: 'ast',
          });
        }
      }
    }

    // Reuse DependencyGraph for package.json supply-chain nodes when present
    const pkgPath = path.join(this.workspaceRoot, 'package.json');
    if (isRegularNonSymlink(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        const depGraph = new DependencyGraph();
        const rootVersion = typeof pkg.version === 'string' ? pkg.version : '0.0.0';
        const rootName = typeof pkg.name === 'string' ? pkg.name : 'workspace';
        depGraph.addComponent({
          name: rootName,
          version: rootVersion,
          ecosystem: 'npm',
          purl: buildPurl('npm', rootName, rootVersion),
          direct: true,
        });
        const rootPkgNodeId = canonicalNodeId('CODEBASE', 'Package', this.workspaceId, `${rootName}@${rootVersion}`);
        nodesMap.set(rootPkgNodeId, {
          id: rootPkgNodeId,
          domain: 'CODEBASE',
          kind: 'Package',
          key: `${rootName}@${rootVersion}`,
          label: rootName,
          freshnessStatus: 'FRESH',
          invalidatedReason: null,
        });
        for (const [depName, depVer] of Object.entries(pkg.dependencies || {})) {
          const verStr = String(depVer || '*');
          const purl = buildPurl('npm', depName, verStr);
          depGraph.addComponent({ name: depName, version: verStr, ecosystem: 'npm', purl, direct: true });
          depGraph.addDependencyEdge(`${rootName}@${rootVersion}`, `${depName}@${verStr}`);
          const depNodeId = canonicalNodeId('CODEBASE', 'Package', this.workspaceId, `${depName}@${verStr}`);
          nodesMap.set(depNodeId, {
            id: depNodeId,
            domain: 'CODEBASE',
            kind: 'Package',
            key: `${depName}@${verStr}`,
            label: depName,
            purl,
            freshnessStatus: 'FRESH',
            invalidatedReason: null,
          });
          const edgeId = canonicalEdgeId(rootPkgNodeId, 'DEPENDS_ON_PKG', depNodeId, 'manifest');
          edgesMap.set(edgeId, {
            id: edgeId,
            type: 'DEPENDS_ON_PKG',
            from: rootPkgNodeId,
            to: depNodeId,
            domain: 'CODEBASE',
            provenanceEventId: 'manifest',
          });
        }
      } catch (_) {}
    }

    return {
      scannedFiles: walked.map(w => w.relPath),
      precomputedFiles,
      precomputedStats,
    };
  }

  _collectCapabilities(nodesMap) {
    const regPath = path.join(this.workspaceRoot, '.agent', 'config', 'specialist-registry.json');
    if (!fs.existsSync(regPath)) return;
    try {
      const reg = JSON.parse(fs.readFileSync(regPath, 'utf8'));
      const specialists = Array.isArray(reg.specialists) ? reg.specialists : [];
      for (const spec of specialists) {
        if (!spec || !spec.id) continue;
        const id = canonicalNodeId('CAPABILITY', 'Agent', this.workspaceId, spec.id);
        nodesMap.set(id, {
          id,
          domain: 'CAPABILITY',
          kind: 'Agent',
          key: spec.id,
          label: spec.name || spec.id,
          freshnessStatus: 'FRESH',
          invalidatedReason: null,
        });
      }
    } catch (_) {}
  }

  _collectLedgerEvents(replay, nodesMap, edgesMap, baseline) {
    const supersededSet = new Set();
    for (const ev of replay.events) {
      for (const sup of ev.supersession?.supersedesEventIds || []) {
        supersededSet.add(sup);
      }
    }

    const nodesByKey = new Map();
    for (const n of nodesMap.values()) {
      if (n.key !== undefined) {
        nodesByKey.set(n.key, n);
      }
    }

    const pendingSupersessions = [];
    for (const ev of replay.events) {
      let domain = 'EVIDENCE';
      let kind = 'EvidenceEvent';
      const evTypeStr = String(ev.evidenceType || '');
      if (ev.domain === 'MEMORY') {
        domain = 'KNOWLEDGE';
        kind = evTypeStr === 'CONTRADICTED' ? 'Constraint' : 'EngineeringLesson';
      } else if (ev.context?.proposalId || /PROPOSAL|EXPERIMENT|EVOLUTION/i.test(evTypeStr)) {
        domain = 'EXPERIMENT';
        kind = evTypeStr.includes('PROPOSAL') ? 'Proposal' : 'ExperimentRun';
      } else if (ev.domain === 'EXECUTION' || ev.domain === 'WRITE_TX') {
        domain = 'EXECUTION';
        kind = ev.context?.txId ? 'WriteTransaction' : 'TaskStep';
      } else if (ev.domain === 'VERDICT' || ev.domain === 'RESOLUTION') {
        domain = 'EVIDENCE';
        kind = 'Verdict';
      } else if (ev.domain === 'APPROVAL') {
        domain = 'EVIDENCE';
        kind = 'Approval';
      }

      const evNodeId = canonicalNodeId(domain, kind, this.workspaceId, ev.eventId);
      const targetPath = ev.authorization?.targetPath || ev.payload?.targetPath || ev.payload?.file || null;
      const recordedWDigest = ev.workspace?.workspaceDigest || null;
      const freshnessStatus = supersededSet.has(ev.eventId) ? 'SUPERSEDED' : 'FRESH';
      const invalidatedReason = supersededSet.has(ev.eventId) ? 'SUPERSEDED' : null;
      if (recordedWDigest && baseline && ev.freshness?.workspaceDigest && ev.freshness.workspaceDigest !== baseline.scopedDirsDigest) {
        // Tracked via baseline evaluation cleanly when scoped
      }

      const evNode = {
        id: evNodeId,
        domain,
        kind,
        key: ev.eventId,
        label: ev.evidenceType,
        evidenceClass: ev.evidenceClass,
        verificationStatus: ev.verification?.verificationStatus,
        authoritative: Boolean(ev.execution?.authoritative),
        targetPath: targetPath ? String(targetPath).replace(/\\/g, '/') : null,
        freshnessStatus,
        invalidatedReason,
      };
      nodesMap.set(evNodeId, evNode);
      nodesByKey.set(ev.eventId, evNode);

      if (targetPath) {
        const cleanRel = String(targetPath).replace(/\\/g, '/');
        const fileNodeId = canonicalNodeId('CODEBASE', 'File', this.workspaceId, cleanRel);
        if (nodesMap.has(fileNodeId)) {
          const edgeType = domain === 'EXECUTION' ? 'MUTATED_FILE' : 'VERIFIES';
          const edgeId = canonicalEdgeId(evNodeId, edgeType, fileNodeId, ev.eventId);
          edgesMap.set(edgeId, {
            id: edgeId,
            type: edgeType,
            from: evNodeId,
            to: fileNodeId,
            domain,
            provenanceEventId: ev.eventId,
          });
        }
      }

      const sups = ev.supersession?.supersedesEventIds;
      if (Array.isArray(sups) && sups.length > 0) {
        pendingSupersessions.push({ evNodeId, eventId: ev.eventId, sups });
      }
    }

    for (const item of pendingSupersessions) {
      for (const supId of item.sups) {
        const targetEvNode = nodesByKey.get(supId);
        if (targetEvNode) {
          const edgeId = canonicalEdgeId(item.evNodeId, 'SUPERSEDES', targetEvNode.id, item.eventId);
          edgesMap.set(edgeId, {
            id: edgeId,
            type: 'SUPERSEDES',
            from: item.evNodeId,
            to: targetEvNode.id,
            domain: 'EVIDENCE',
            provenanceEventId: item.eventId,
          });
        }
      }
    }
  }

  /**
   * Deterministically rebuilds the complete typed 6-domain projection from `.tribunal/ledger/`
   * plus current workspace code/capability extractors, writing `.tribunal/ledger/checkpoints/graph-projection.json`.
   */
  rebuildProjection(options = {}) {
    const replay = this.ledger.replayLedger({
      bypassSegmentCache: options.bypassSegmentCache !== false,
    });

    const nodesMap = new Map();
    const edgesMap = new Map();
    const { scannedFiles, precomputedFiles, precomputedStats } = this._collectCodebaseGraph(
      nodesMap,
      edgesMap,
    );
    const baseline = captureWorkspaceFreshnessBaseline(this.workspaceRoot, scannedFiles, {
      precomputedFiles,
      precomputedStats,
    });
    this._collectCapabilities(nodesMap);
    this._collectLedgerEvents(replay, nodesMap, edgesMap, baseline);

    const nodes = Array.from(nodesMap.values()).sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    );
    const edges = Array.from(edgesMap.values()).sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    );

    const canonicalGraphDigest = sha256Hex(canonicalStringify({ nodes, edges }));
    const projectionWithoutDigest = {
      schemaVersion: GRAPH_PROJECTION_SCHEMA_VERSION,
      workspaceId: this.workspaceId,
      epoch: replay.epoch,
      replayDigest: replay.replayDigest,
      canonicalGraphDigest,
      baseline,
      nodes,
      edges,
    };
    const projection = {
      ...projectionWithoutDigest,
      projectionDigest: sha256Hex(canonicalStringify(projectionWithoutDigest)),
    };

    if (options.writeCheckpoint !== false) {
      fs.mkdirSync(this.ledger.checkpointsDir, { recursive: true });
      assertNoSymlinkPath(this.checkpointPath, this.ledger.ledgerDir);
      const serialized = canonicalStringify(projection);
      writeFileAtomic(this.checkpointPath, serialized, {
        containmentRoot: this.ledger.ledgerDir,
        fsync: false,
        mode: 0o644,
      });
      const rawSha = sha256Hex(Buffer.from(serialized, 'utf8'));
      this._cachedCheckpointRawSha = rawSha;
      this._cachedProjection = projection;
      this._cachedGraphIndex = null;
      rememberCheckpointCache(this.checkpointPath, {
        rawSha,
        replayDigest: projection.replayDigest,
        workspaceId: projection.workspaceId,
        projection,
      });
    }

    return projection;
  }

  /**
   * Loads cached `.tribunal/ledger/checkpoints/graph-projection.json`, failing closed into a full
   * rebuild on tamper/checksum mismatch, missing checkpoint, or ledger replay divergence (`T13`).
   */
  loadOrRebuildProjection(options = {}) {
    const replay = this.ledger.replayLedger({ bypassSegmentCache: Boolean(options.bypassSegmentCache) });
    if (fs.existsSync(this.checkpointPath) && !options.forceRebuild) {
      try {
        assertNoSymlinkPath(this.checkpointPath, this.ledger.ledgerDir);
        const rawBuf = fs.readFileSync(this.checkpointPath);
        const rawSha = sha256Hex(rawBuf);
        if (
          this._cachedProjection &&
          this._cachedCheckpointRawSha === rawSha &&
          this._cachedProjection.workspaceId === this.workspaceId &&
          this._cachedProjection.replayDigest === replay.replayDigest
        ) {
          return this._cachedProjection;
        }
        const moduleCached = _PROJECTION_CHECKPOINT_CACHE.get(this.checkpointPath);
        if (
          moduleCached &&
          moduleCached.rawSha === rawSha &&
          moduleCached.workspaceId === this.workspaceId &&
          moduleCached.replayDigest === replay.replayDigest
        ) {
          this._cachedCheckpointRawSha = rawSha;
          this._cachedProjection = moduleCached.projection;
          return moduleCached.projection;
        }

        const parsed = JSON.parse(rawBuf.toString('utf8'));
        const { projectionDigest, ...rest } = parsed;
        const expected = sha256Hex(canonicalStringify(rest));
        if (
          projectionDigest === expected &&
          parsed.workspaceId === this.workspaceId &&
          parsed.replayDigest === replay.replayDigest &&
          Array.isArray(parsed.nodes) &&
          Array.isArray(parsed.edges)
        ) {
          this._cachedCheckpointRawSha = rawSha;
          this._cachedProjection = parsed;
          this._cachedGraphIndex = null;
          rememberCheckpointCache(this.checkpointPath, {
            rawSha,
            replayDigest: parsed.replayDigest,
            workspaceId: parsed.workspaceId,
            projection: parsed,
          });
          return parsed;
        }
      } catch (_) {
        // Tampered or corrupt checkpoint — rebuild cleanly from ledger (Zero Second Source of Truth)
      }
    }
    return this.rebuildProjection(options);
  }

  /**
   * Fast stat/metadata freshness short-circuit for ADR-09 read queries (`<= 15ms` p95 cached).
   * Avoids full repository walks and 398-skill SHA-256 re-hashing unless explicitly requested
   * via `forceFreshness: true`.
   */
  _collectTransitiveImportFiles(proj, targetRel) {
    const cleanTarget = String(targetRel).replace(/\\/g, '/');
    const out = new Set([cleanTarget]);
    const idx = this._getGraphIndex(proj);
    const startId = canonicalNodeId('CODEBASE', 'File', this.workspaceId, cleanTarget);
    if (!idx.nodesByIdAll.has(startId)) {
      return Array.from(out);
    }
    const visitedIds = new Set([startId]);
    const queue = [startId];
    let qPos = 0;
    while (qPos < queue.length) {
      const curId = queue[qPos++];
      for (const edge of idx.adjAll.get(curId) || []) {
        if (edge.type !== 'IMPORTS') continue;
        if (!visitedIds.has(edge.to)) {
          visitedIds.add(edge.to);
          const toNode = idx.nodesByIdAll.get(edge.to);
          if (toNode && toNode.domain === 'CODEBASE' && toNode.kind === 'File' && toNode.key) {
            out.add(toNode.key);
          }
          queue.push(edge.to);
        }
      }
    }
    return Array.from(out);
  }

  _collectStaleNodes(proj, reasonsSet, staleFiles) {
    if (reasonsSet.size === 0) return [];
    const reasonList = Array.from(reasonsSet).sort();
    const staleNodes = [];
    for (const node of proj.nodes) {
      let reason = null;
      if (node.domain === 'CODEBASE' && node.key && staleFiles[node.key]) {
        reason = staleFiles[node.key];
      } else if (
        (node.domain === 'EVIDENCE' || node.domain === 'EXPERIMENT') &&
        ((node.targetPath && staleFiles[node.targetPath]) || reasonList.length > 0)
      ) {
        reason = (node.targetPath && staleFiles[node.targetPath]) || reasonList[0];
      }
      if (reason) {
        staleNodes.push({ id: node.id, reason });
      }
    }
    return staleNodes;
  }

  evaluateFreshnessFast(projection, options = {}) {
    const proj = projection || this.loadOrRebuildProjection(options);
    const baseline = proj.baseline || {};
    const recordedFiles = baseline.files || {};
    const fastMeta = baseline.fastMeta || null;
    const reasons = new Set();
    const staleFiles = {};

    const curGitHead = readGitHeadState(this.workspaceRoot);
    if ((baseline.gitHead || null) !== (curGitHead || null)) {
      reasons.add('HEAD_TRANSITION');
    }

    if (options.targetFile) {
      const coneFiles = this._collectTransitiveImportFiles(proj, options.targetFile);
      for (const clean of coneFiles) {
        const abs = path.join(this.workspaceRoot, clean);
        const meta = recordedFiles[clean];
        try {
          const lst = fs.lstatSync(abs);
          if (!meta) {
            if (lst.isSymbolicLink()) {
              const { symlinkEscape } = inspectSymlinkContainment(this.workspaceRoot, abs);
              staleFiles[clean] = symlinkEscape ? 'SECURITY_VIOLATION' : 'SYMLINK_OR_SUBMODULE_CHANGED';
              if (symlinkEscape) reasons.add('SECURITY_VIOLATION');
              reasons.add('SYMLINK_OR_SUBMODULE_CHANGED');
            } else if (lst.isFile()) {
              staleFiles[clean] = 'UNTRACKED_SOURCE_ADDED';
              reasons.add('UNTRACKED_SOURCE_ADDED');
            }
          } else if (lst.isSymbolicLink()) {
            const { target, symlinkEscape } = inspectSymlinkContainment(this.workspaceRoot, abs);
            if (symlinkEscape) {
              staleFiles[clean] = 'SECURITY_VIOLATION';
              reasons.add('SECURITY_VIOLATION');
              reasons.add('SYMLINK_OR_SUBMODULE_CHANGED');
            } else if (!meta.isSymlink || meta.symlinkTarget !== target) {
              staleFiles[clean] = 'SYMLINK_OR_SUBMODULE_CHANGED';
              reasons.add('SYMLINK_OR_SUBMODULE_CHANGED');
            }
          } else if (meta.isSymlink) {
            staleFiles[clean] = 'SYMLINK_OR_SUBMODULE_CHANGED';
            reasons.add('SYMLINK_OR_SUBMODULE_CHANGED');
          } else if (lst.isFile()) {
            const statMeta = fastMeta?.files?.[clean];
            const curMode = lst.mode & 0o111;
            const statChanged =
              !statMeta ||
              statMeta.mtimeMs !== lst.mtimeMs ||
              (statMeta.ctimeMs !== undefined && statMeta.ctimeMs !== lst.ctimeMs) ||
              (statMeta.ino !== undefined && statMeta.ino !== lst.ino) ||
              statMeta.size !== lst.size ||
              (statMeta.mode !== undefined && statMeta.mode !== curMode);
            if (statChanged) {
              const curSha = sha256Hex(fs.readFileSync(abs));
              if (curSha !== meta.sha256 || curMode !== meta.mode) {
                staleFiles[clean] = 'SOURCE_MODIFIED';
                reasons.add('SOURCE_MODIFIED');
              }
            }
          }
        } catch (err) {
          if (meta && err && err.code === 'ENOENT') {
            staleFiles[clean] = 'SOURCE_DELETED';
            reasons.add('SOURCE_DELETED');
          }
        }
      }
    }

    if (fastMeta && fastMeta.watchedFiles) {
      for (const [rel, expectMeta] of Object.entries(fastMeta.watchedFiles)) {
        const abs = path.join(this.workspaceRoot, rel);
        try {
          const lst = fs.lstatSync(abs);
          if (lst.isSymbolicLink()) {
            const { target, symlinkEscape } = inspectSymlinkContainment(this.workspaceRoot, abs);
            if (symlinkEscape) {
              staleFiles[rel] = 'SECURITY_VIOLATION';
              reasons.add('SECURITY_VIOLATION');
              reasons.add('SYMLINK_OR_SUBMODULE_CHANGED');
            } else if (!expectMeta.isSymlink || expectMeta.symlinkTarget !== target) {
              reasons.add(expectMeta.reason);
              reasons.add('SYMLINK_OR_SUBMODULE_CHANGED');
            }
          } else if (
            !expectMeta.exists ||
            expectMeta.isSymlink ||
            lst.mtimeMs !== expectMeta.mtimeMs ||
            (expectMeta.ctimeMs !== undefined && lst.ctimeMs !== expectMeta.ctimeMs) ||
            (expectMeta.ino !== undefined && lst.ino !== expectMeta.ino) ||
            lst.size !== expectMeta.size ||
            (expectMeta.mode !== undefined && (lst.mode & 0o111) !== expectMeta.mode)
          ) {
            reasons.add(expectMeta.reason);
          }
        } catch (_) {
          if (expectMeta.exists) {
            reasons.add(expectMeta.reason);
          }
        }
      }
    }

    const treeDirs = fastMeta?.watchedTreeDirs || fastMeta?.watchedDirs;
    if (treeDirs) {
      for (const [rel, expectMeta] of Object.entries(treeDirs)) {
        const abs = path.join(this.workspaceRoot, rel);
        try {
          const lst = fs.lstatSync(abs);
          if (lst.isSymbolicLink()) {
            const { target, symlinkEscape } = inspectSymlinkContainment(this.workspaceRoot, abs);
            if (symlinkEscape) {
              staleFiles[rel] = 'SECURITY_VIOLATION';
              reasons.add('SECURITY_VIOLATION');
              reasons.add('SYMLINK_OR_SUBMODULE_CHANGED');
            } else if (!expectMeta.isSymlink || expectMeta.symlinkTarget !== target) {
              reasons.add(expectMeta.reason);
              reasons.add('SYMLINK_OR_SUBMODULE_CHANGED');
            }
          } else if (
            !expectMeta.exists ||
            expectMeta.isSymlink ||
            lst.mtimeMs !== expectMeta.mtimeMs ||
            (expectMeta.ctimeMs !== undefined && lst.ctimeMs !== expectMeta.ctimeMs) ||
            (expectMeta.ino !== undefined && lst.ino !== expectMeta.ino)
          ) {
            reasons.add(expectMeta.reason);
          }
        } catch (_) {
          if (expectMeta.exists) {
            reasons.add(expectMeta.reason);
          }
        }
      }
    }

    if (fastMeta && fastMeta.watchedTreeFiles) {
      for (const [rel, expectMeta] of Object.entries(fastMeta.watchedTreeFiles)) {
        const abs = path.join(this.workspaceRoot, rel);
        try {
          const lst = fs.lstatSync(abs);
          if (lst.isSymbolicLink()) {
            const { target, symlinkEscape } = inspectSymlinkContainment(this.workspaceRoot, abs);
            if (symlinkEscape) {
              staleFiles[rel] = 'SECURITY_VIOLATION';
              reasons.add('SECURITY_VIOLATION');
              reasons.add('SYMLINK_OR_SUBMODULE_CHANGED');
            } else if (!expectMeta.isSymlink || expectMeta.symlinkTarget !== target) {
              reasons.add(expectMeta.reason);
              reasons.add('SYMLINK_OR_SUBMODULE_CHANGED');
            }
          } else if (
            !expectMeta.exists ||
            expectMeta.isSymlink ||
            lst.mtimeMs !== expectMeta.mtimeMs ||
            (expectMeta.ctimeMs !== undefined && lst.ctimeMs !== expectMeta.ctimeMs) ||
            (expectMeta.ino !== undefined && lst.ino !== expectMeta.ino) ||
            lst.size !== expectMeta.size ||
            (expectMeta.mode !== undefined && (lst.mode & 0o111) !== expectMeta.mode)
          ) {
            reasons.add(expectMeta.reason);
          }
        } catch (_) {
          if (expectMeta.exists) {
            reasons.add(expectMeta.reason);
          }
        }
      }
    }

    const reasonList = Array.from(reasons).sort();
    const staleNodes = this._collectStaleNodes(proj, reasons, staleFiles);

    return {
      stale: reasonList.length > 0,
      reasons: reasonList,
      staleFiles,
      currentFileCount: Object.keys(recordedFiles).length,
      staleNodes,
      freshnessMode: 'ADVISORY_FAST_STAT',
      advisory: true,
      unverified: true,
    };
  }

  _getGraphIndex(proj) {
    if (this._cachedGraphIndex && this._cachedGraphIndex.projectionDigest === proj.projectionDigest) {
      return this._cachedGraphIndex;
    }
    const nodesByIdAll = new Map();
    for (const n of proj.nodes) {
      nodesByIdAll.set(n.id, n);
    }
    const adjAll = new Map();
    for (const e of proj.edges) {
      if (!nodesByIdAll.has(e.from) || !nodesByIdAll.has(e.to)) continue;
      let list = adjAll.get(e.from);
      if (!list) {
        list = [];
        adjAll.set(e.from, list);
      }
      list.push(e);
    }
    const orderedAll = Array.from(nodesByIdAll.keys());
    const rootsAll = orderedAll.filter(id => (adjAll.get(id) || []).length > 0);
    this._cachedGraphIndex = {
      projectionDigest: proj.projectionDigest,
      nodesByIdAll,
      adjAll,
      orderedAll,
      rootsAll,
    };
    return this._cachedGraphIndex;
  }

  evaluateFreshness(projection = null) {
    const proj = projection || this.loadOrRebuildProjection();
    const freshness = evaluateFreshnessAgainstBaseline(this.workspaceRoot, proj.baseline || {});
    if (!freshness.stale) {
      return {
        ...freshness,
        staleNodes: [],
        freshnessMode: 'FULL_VERIFIED',
        advisory: false,
        unverified: false,
      };
    }

    const staleNodes = this._collectStaleNodes(
      proj,
      new Set(freshness.reasons),
      freshness.staleFiles,
    );

    return {
      ...freshness,
      staleNodes,
      freshnessMode: 'FULL_VERIFIED',
      advisory: false,
      unverified: false,
    };
  }

  /**
   * Bounded BFS subgraph query (`maxDepth <= 4`, `maxNodes <= 250`, `maxEdges <= 1000`, `deadlineMs <= 200`).
   */
  querySubgraph(options = {}) {
    const maxDepth = Math.min(
      Math.max(Number.isInteger(options.maxDepth) ? options.maxDepth : 2, 0),
      SUBGRAPH_LIMITS.MAX_DEPTH,
    );
    const maxNodes = Math.min(
      Math.max(Number.isInteger(options.maxNodes) ? options.maxNodes : SUBGRAPH_LIMITS.MAX_NODES, 1),
      SUBGRAPH_LIMITS.MAX_NODES,
    );
    const maxEdges = Math.min(
      Math.max(Number.isInteger(options.maxEdges) ? options.maxEdges : SUBGRAPH_LIMITS.MAX_EDGES, 1),
      SUBGRAPH_LIMITS.MAX_EDGES,
    );
    const deadlineMs = Math.min(
      Math.max(Number.isFinite(options.deadlineMs) ? options.deadlineMs : SUBGRAPH_LIMITS.MAX_DEADLINE_MS, 0),
      SUBGRAPH_LIMITS.MAX_DEADLINE_MS,
    );

    const proj = options.projection || this.loadOrRebuildProjection(options);
    const freshness =
      options.forceFreshness === true
        ? this.evaluateFreshness(proj)
        : this.evaluateFreshnessFast(proj, options);

    const domainFilter = Array.isArray(options.domains) && options.domains.length > 0
      ? new Set(options.domains.map(d => String(d).toUpperCase()))
      : null;

    let nodesById;
    let adj;
    let cachedRoots = null;
    let cachedOrdered = null;
    if (!domainFilter) {
      const idx = this._getGraphIndex(proj);
      nodesById = idx.nodesByIdAll;
      adj = idx.adjAll;
      cachedRoots = idx.rootsAll;
      cachedOrdered = idx.orderedAll;
    } else {
      nodesById = new Map();
      for (const n of proj.nodes) {
        if (domainFilter.has(n.domain)) {
          nodesById.set(n.id, n);
        }
      }

      adj = new Map();
      for (const e of proj.edges) {
        if (!nodesById.has(e.from) || !nodesById.has(e.to)) continue;
        let list = adj.get(e.from);
        if (!list) {
          list = [];
          adj.set(e.from, list);
        }
        list.push(e);
      }
    }

    const queue = [];
    const discovered = new Set();
    const visitedNodes = new Map();
    const collectedEdges = new Map();
    let truncated = false;
    let budgetExceeded = null;

    if (options.seedNodeId && nodesById.has(options.seedNodeId)) {
      queue.push({ id: options.seedNodeId, depth: 0 });
      discovered.add(options.seedNodeId);
    } else if (options.targetFile) {
      const clean = String(options.targetFile).replace(/\\/g, '/');
      const id = canonicalNodeId('CODEBASE', 'File', this.workspaceId, clean);
      if (nodesById.has(id)) {
        queue.push({ id, depth: 0 });
        discovered.add(id);
      }
    } else {
      const hasOutbound = id => (adj.get(id) || []).length > 0;
      const orderedIds = cachedOrdered || Array.from(nodesById.keys());
      const roots = cachedRoots || orderedIds.filter(hasOutbound);
      const seedIds = roots.length > 0 ? roots : orderedIds;
      for (const id of seedIds) {
        if (discovered.size >= maxNodes) {
          truncated = true;
          budgetExceeded = 'NODE_LIMIT';
          break;
        }
        queue.push({ id, depth: 0 });
        discovered.add(id);
        // Reserve room for neighborhood traversal when seeding unrooted graphs
        if (roots.length > 0 && discovered.size >= Math.max(1, Math.min(8, Math.floor(maxNodes / 4)))) {
          break;
        }
      }
    }

    const startNs = process.hrtime.bigint();
    let qIdx = 0;
    while (qIdx < queue.length) {
      if (deadlineMs === 0 || Number(process.hrtime.bigint() - startNs) / 1e6 > deadlineMs) {
        truncated = true;
        budgetExceeded = 'DEADLINE_LIMIT';
        break;
      }
      const { id, depth } = queue[qIdx++];
      if (visitedNodes.has(id)) continue;
      if (visitedNodes.size >= maxNodes) {
        truncated = true;
        budgetExceeded = 'NODE_LIMIT';
        break;
      }
      const node = nodesById.get(id);
      if (!node) continue;
      visitedNodes.set(id, node);

      if (depth >= maxDepth) {
        if ((adj.get(id) || []).length > 0) {
          truncated = true;
          if (!budgetExceeded) budgetExceeded = 'DEPTH_LIMIT';
        }
        continue;
      }

      for (const edge of adj.get(id) || []) {
        if (collectedEdges.size >= maxEdges) {
          truncated = true;
          budgetExceeded = 'EDGE_LIMIT';
          break;
        }
        if (!discovered.has(edge.to)) {
          if (discovered.size >= maxNodes) {
            truncated = true;
            budgetExceeded = 'NODE_LIMIT';
            continue;
          }
          discovered.add(edge.to);
          queue.push({ id: edge.to, depth: depth + 1 });
        }
        collectedEdges.set(edge.id, edge);
      }
      if (budgetExceeded === 'EDGE_LIMIT') {
        break;
      }
    }

    if (!truncated && nodesById.size > visitedNodes.size && visitedNodes.size >= maxNodes) {
      truncated = true;
      budgetExceeded = 'NODE_LIMIT';
    }

    const staleReasonById = new Map();
    if (freshness && freshness.stale && Array.isArray(freshness.staleNodes)) {
      for (const item of freshness.staleNodes) {
        if (item && item.id) staleReasonById.set(item.id, item.reason);
      }
    }
    const returnedNodes = Array.from(visitedNodes.values()).map(node => {
      const staleReason = staleReasonById.get(node.id);
      if (!staleReason) return node;
      return {
        ...node,
        freshnessStatus: 'STALE',
        invalidatedReason: staleReason,
      };
    });

    return {
      schemaVersion: GRAPH_PROJECTION_SCHEMA_VERSION,
      workspaceId: this.workspaceId,
      replayDigest: proj.replayDigest,
      canonicalGraphDigest: proj.canonicalGraphDigest,
      projectionDigest: proj.projectionDigest,
      freshness,
      nodes: returnedNodes,
      edges: Array.from(collectedEdges.values()),
      totalGraphNodes: proj.nodes.length,
      totalGraphEdges: proj.edges.length,
      truncated,
      budgetExceeded,
      limits: { maxDepth, maxNodes, maxEdges, deadlineMs },
    };
  }
}

module.exports = {
  GRAPH_PROJECTION_SCHEMA_VERSION,
  GRAPH_DOMAINS,
  GRAPH_EXTENSIONS,
  SUBGRAPH_LIMITS,
  GraphProjection,
  canonicalNodeId,
  canonicalEdgeId,
  readGitHeadState,
  captureWorkspaceFreshnessBaseline,
  evaluateFreshnessAgainstBaseline,
};
