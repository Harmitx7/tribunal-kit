#!/usr/bin/env node
/**
 * sync-version.js — Release metadata consistency check for Tribunal Kit.
 *
 * Verifies the package version, native package metadata, lockfile metadata,
 * and public asset-count claims before a release. It intentionally performs
 * no implicit writes: a failed check makes stale release metadata visible.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PKG_PATH = path.join(ROOT, 'package.json');
const PKG = JSON.parse(fs.readFileSync(PKG_PATH, 'utf8'));
const VERSION = PKG.version;
const { PLATFORMS } = require('./package-cores');

function readText(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

function readJson(relativePath) {
  return JSON.parse(readText(relativePath));
}

function countDirectory(relativePath, predicate) {
  const directory = path.join(ROOT, relativePath);
  if (!fs.existsSync(directory)) return 0;
  return fs.readdirSync(directory, { withFileTypes: true }).filter(predicate).length;
}

function countReviewers() {
  try {
    const { ALL_REVIEWERS } = require('../src/tui/reviewer-grid');
    if (ALL_REVIEWERS && ALL_REVIEWERS.length) return ALL_REVIEWERS.length;
  } catch (_) {}
  return 28;
}

const COUNTS = {
  agents: countDirectory('.agent/agents', entry => entry.isFile() && entry.name.endsWith('.md')),
  reviewers: countReviewers(),
  skills: countDirectory(
    '.agent/skills',
    entry =>
      entry.isDirectory() &&
      fs.existsSync(path.join(ROOT, '.agent', 'skills', entry.name, 'SKILL.md')),
  ),
  workflows: countDirectory(
    '.agent/workflows',
    entry => entry.isFile() && entry.name.endsWith('.md'),
  ),
  scripts: countDirectory(
    '.agent/scripts',
    entry => entry.isFile() && /\.(?:js|py)$/.test(entry.name),
  ),
  references: (() => {
    const refsDir = path.join(ROOT, '.agent', 'references');
    if (!fs.existsSync(refsDir)) return 0;
    let total = 0;
    const walk = dir => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.md')) total++;
      }
    };
    walk(refsDir);
    return total;
  })(),
};

const failures = [];

function fail(message) {
  failures.push(message);
}

function checkVersionMetadata() {
  // Note: optionalDependencies intentionally retain `^${VERSION}` to match package-lock.json and
  // test/unit/production_readiness_evidence.test.js; release.yml Steps 8-10 prevent version skew
  // by publishing and verifying all 6 @tribunal-kit/core-* packages before root tribunal-kit.
  const expectedOptionalVersion = `^${VERSION}`;
  const expectedCorePackages = PLATFORMS.map(p => `@tribunal-kit/core-${p.platform}-${p.arch}`);
  const coreDependencies = Object.entries(PKG.optionalDependencies || {}).filter(([name]) =>
    name.startsWith('@tribunal-kit/core-'),
  );
  if (coreDependencies.length !== expectedCorePackages.length) {
    fail(
      `package.json declares ${coreDependencies.length} @tribunal-kit/core-* packages, expected ${expectedCorePackages.length}`,
    );
  }
  for (const expectedName of expectedCorePackages) {
    if (!Object.prototype.hasOwnProperty.call(PKG.optionalDependencies || {}, expectedName)) {
      fail(`package.json optionalDependencies is missing mapped target ${expectedName}`);
    }
  }
  for (const [name, declaredVersion] of coreDependencies) {
    if (!expectedCorePackages.includes(name)) {
      fail(`package.json optionalDependencies contains unmapped core package ${name}`);
    }
    if (declaredVersion !== expectedOptionalVersion) {
      fail(
        `package.json optional dependency ${name} is ${declaredVersion}, expected ${expectedOptionalVersion}`,
      );
    }
  }

  const lock = readJson('package-lock.json');
  if (lock.version !== VERSION || lock.packages?.['']?.version !== VERSION) {
    fail(`package-lock.json root version does not match package.json (${VERSION})`);
  }
  for (const [name, declaredVersion] of Object.entries(
    lock.packages?.['']?.optionalDependencies || {},
  )) {
    if (name.startsWith('@tribunal-kit/core-') && declaredVersion !== expectedOptionalVersion) {
      fail(
        `package-lock.json optional dependency ${name} is ${declaredVersion}, expected ${expectedOptionalVersion}`,
      );
    }
  }

  const cargoToml = readText('crates/core/Cargo.toml');
  const cargoTomlVersion = cargoToml.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
  if (cargoTomlVersion !== VERSION) {
    fail(`crates/core/Cargo.toml version is ${cargoTomlVersion || 'missing'}, expected ${VERSION}`);
  }

  const cargoLock = readText('Cargo.lock');
  const cargoLockVersion = cargoLock.match(
    /name\s*=\s*"tribunal-core"[\s\S]*?version\s*=\s*"([^"]+)"/,
  )?.[1];
  if (cargoLockVersion !== VERSION) {
    fail(
      `Cargo.lock tribunal-core version is ${cargoLockVersion || 'missing'}, expected ${VERSION}`,
    );
  }

  const readmeRelease = readText('README.md').match(/Release-v([0-9]+\.[0-9]+\.[0-9]+)/)?.[1];
  if (readmeRelease !== VERSION) {
    fail(`README release badge is ${readmeRelease || 'missing'}, expected ${VERSION}`);
  }
  const readme = readText('README.md');
  if (!readme.includes(`tribunal-kit@${VERSION}`)) {
    fail(`README install examples do not reference tribunal-kit@${VERSION}`);
  }
  if (!readme.includes(`native core version (${VERSION})`)) {
    fail(`README CLI version output does not reference ${VERSION}`);
  }
  const systemPrompt = readText('.agent/config/system-prompt.md');
  if (!systemPrompt.includes(`Tribunal Kit v${VERSION}`)) {
    fail(`.agent/config/system-prompt.md does not reference version ${VERSION}`);
  }
  const currentCodeDefaults = [
    [
      'src/runtime_reliability/checkpoint_recovery_engine.js',
      `currentCodeRevision = options.codeRevision || '${VERSION}'`,
    ],
    [
      'src/runtime_reliability/execution_state_schemas.js',
      `codeRevision: z.string().default('${VERSION}')`,
    ],
    ['src/supply_chain/sbom_engine.js', `this.toolVersion = options.toolVersion || '${VERSION}'`],
  ];
  for (const [target, expected] of currentCodeDefaults) {
    if (!readText(target).includes(expected))
      fail(`${target} default version does not match ${VERSION}`);
  }

  const versionTargets = [
    ['plugins/core-plugin.json', readJson('plugins/core-plugin.json').version],
    ['plugins/claude/plugin.json', readJson('plugins/claude/plugin.json').version],
    ['plugins/codex/plugin.json', readJson('plugins/codex/plugin.json').version],
    ['plugins/cursor/plugin.json', readJson('plugins/cursor/plugin.json').version],
    ['plugins/devin/plugin.json', readJson('plugins/devin/plugin.json').version],
    ['plugins/kimi/plugin.json', readJson('plugins/kimi/plugin.json').version],
    ['plugins/gemini/extension.json', readJson('plugins/gemini/extension.json').version],
    ['.agent/config/plugin.json', readJson('.agent/config/plugin.json').version],
    ['.agent/config/claude.json', readJson('.agent/config/claude.json').version],
    ['npm/core-template/package.json', readJson('npm/core-template/package.json').version],
  ];
  for (const [target, actual] of versionTargets) {
    if (actual !== VERSION)
      fail(`${target} version is ${actual || 'missing'}, expected ${VERSION}`);
  }
  const hermesYaml = readText('plugins/hermes/plugin.yaml');
  const hermesVersion = hermesYaml.match(/^version:\s*([^\s]+)/m)?.[1];
  if (hermesVersion !== VERSION) {
    fail(`plugins/hermes/plugin.yaml version is ${hermesVersion || 'missing'}, expected ${VERSION}`);
  }
  const adapter = readText('bin/adapter-install.js');
  if (!adapter.includes(`v${VERSION}`) && !adapter.includes(`'${VERSION}'`)) {
    fail(`bin/adapter-install.js does not contain version ${VERSION}`);
  }
  if (!readText('src/tui/banner.js').includes(`version = '${VERSION}'`)) {
    fail(`src/tui/banner.js default version does not match ${VERSION}`);
  }

  const routingIndex = readJson('.agent/routing_index.json');
  if (routingIndex.version !== VERSION) {
    fail(`.agent/routing_index.json version is ${routingIndex.version || 'missing'}, expected ${VERSION}`);
  }

  const skillsInventory = readJson('.agent/skills_inventory.json');
  if (skillsInventory.stats?.total !== COUNTS.skills) {
    fail(
      `.agent/skills_inventory.json stats.total is ${skillsInventory.stats?.total}, expected ${COUNTS.skills}`,
    );
  }

  const docVersionChecks = [
    ['docs/API_REFERENCE.md', `**Package Version:** \`${VERSION}\``],
    ['docs/DECISION_LOG.md', `**Version:** \`${VERSION}\``],
    ['docs/KNOWN_LIMITATIONS.md', `**Version:** \`${VERSION}\``],
  ];
  for (const [docPath, expectedMarker] of docVersionChecks) {
    if (!readText(docPath).includes(expectedMarker)) {
      fail(`${docPath} version header does not match ${VERSION}`);
    }
  }

  const buildWorkflow = readText('.github/workflows/build-binaries.yml');
  if (buildWorkflow.includes('x86_64-unknown-linux-musl')) {
    fail('.github/workflows/build-binaries.yml still references unmapped x86_64-unknown-linux-musl');
  }
  for (const target of PLATFORMS) {
    if (!buildWorkflow.includes(target.rustTarget)) {
      fail(`.github/workflows/build-binaries.yml is missing mapped Rust target ${target.rustTarget}`);
    }
  }

  const actualDeps = Object.keys(PKG.dependencies || {}).sort();
  if (actualDeps.join(',') !== 'ws,zod') {
    fail(`package.json runtime dependencies changed unexpectedly: [${actualDeps.join(', ')}]`);
  }
  if (!readme.includes('Exactly 2 vetted production runtime dependencies')) {
    fail('README.md does not document the 2 vetted production runtime dependencies (zod, ws)');
  }
  if (!readText('SECURITY.md').includes('Exactly 2 production runtime dependencies')) {
    fail('SECURITY.md does not document the 2 production runtime dependencies (zod, ws)');
  }
  if (!readText('docs/GETTING_STARTED.md').includes('exactly 2 production dependencies (`zod` and `ws`)')) {
    fail('docs/GETTING_STARTED.md does not document the 2 production dependencies (zod, ws)');
  }
}

const DOCUMENTS = [
  'README.md',
  '.agent/ARCHITECTURE.md',
  '.agent/rules/GEMINI.md',
  '.agent/rules/kernel.md',
  '.agent/config/system-prompt.md',
  'CONTRIBUTING.md',
  'docs/GETTING_STARTED.md',
];

const CLAIM_PATTERNS = [
  { entity: 'agents', regex: /(\d+)\s*(?:specialist\s+)?agents?\b/gi },
  {
    entity: 'reviewers',
    regex: /(\d+)\s*(?:-\s*)?(?:(?:parallel|domain(?:-specific)?|tribunal|code)\s+)*reviewers?\b/gi,
  },
  {
    entity: 'skills',
    regex: /(\d+)\s*(?:valid\s+|modular\s+)?skills?(?:\s+(?:packages?|modules?))?\b/gi,
  },
  { entity: 'workflows', regex: /(\d+)\s*(?:slash\s+)?workflows?\b/gi },
  { entity: 'scripts', regex: /(\d+)\s*(?:JS\s+)?(?:automation\s+)?scripts?\b/gi },
  {
    entity: 'references',
    regex: /(\d+)\s*(?:Technical\s+Domain\s+References|compact,\s+zero-hallucination\s+reference\s+specifications|zero-hallucination\s+domain\s+specifications)\b/gi,
  },
];

function checkDocumentCounts() {
  for (const relativePath of DOCUMENTS) {
    const content = readText(relativePath);
    for (const { entity, regex } of CLAIM_PATTERNS) {
      regex.lastIndex = 0;
      let match;
      while ((match = regex.exec(content)) !== null) {
        const claimed = Number.parseInt(match[1], 10);
        if (claimed < 5 || claimed > 500) continue;
        if (claimed !== COUNTS[entity]) {
          const line = content.slice(0, match.index).split(/\r?\n/).length;
          fail(`${relativePath}:${line} says ${claimed} ${entity}, actual is ${COUNTS[entity]}`);
        }
      }
    }
  }
}

console.log(`\n  Tribunal Kit v${VERSION} — Release Metadata Check`);
console.log('  ────────────────────────────────────────────────');
console.log(`  Agents:    ${COUNTS.agents} (${COUNTS.reviewers} reviewers)`);
console.log(`  Skills:    ${COUNTS.skills}`);
console.log(`  Workflows: ${COUNTS.workflows}`);
console.log(`  Scripts:   ${COUNTS.scripts}`);
console.log(`  Refs:      ${COUNTS.references}`);

checkVersionMetadata();
checkDocumentCounts();

if (failures.length > 0) {
  console.log();
  for (const message of failures) console.log(`  ✗ ${message}`);
  console.log(
    `\n  Found ${failures.length} release metadata inconsistency${failures.length === 1 ? '' : 'ies'}.`,
  );
  process.exitCode = 1;
} else {
  console.log(
    `\n  ✓ Version metadata and public count claims are in sync across ${DOCUMENTS.length} documents.\n`,
  );
}
