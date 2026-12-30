'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { cleanPycache } = require('../../scripts/clean-pycache');
const {
  cmdInit,
  createPayloadFilter,
  isContaminantPayloadEntry,
} = require('../../src/commands/init');
const { generateManifest } = require('../../.agent/scripts/integrity_manifest');
const { runAudit } = require('../../scripts/ci_supply_chain_check');
const { handleRequest } = require('../../bin/mcp-server');

const REPO_ROOT = path.resolve(__dirname, '../..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function parsePackOutput(stdout) {
  const cleaned = (stdout || '').replace(/^\uFEFF/, '');
  const jsonMatch = cleaned.match(/^[\[{][\s\S]*$/m);
  const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : '{}');
  return Array.isArray(parsed)
    ? parsed[0]
    : parsed['tribunal-kit'] || Object.values(parsed)[0];
}

function writeRel(rootDir, relPath, content = 'DUMMY\n') {
  const fullPath = path.join(rootDir, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
  return fullPath;
}

describe('RC-B1/B2, RC-C init.js, and RC-E1/E3 Remediation Verification', () => {
  const tempDirs = [];

  afterEach(() => {
    jest.restoreAllMocks();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup
      }
    }
  });

  test('RC-E1: contaminated npm pack dry-run excludes all 10 contaminant categories while preserving .env.example and secret_redactor.js', () => {
    const isoPkg = makeTempDir('tk-rc-pack-');
    const npmCache = makeTempDir('tk-rc-npmcache-');
    tempDirs.push(isoPkg, npmCache);

    fs.copyFileSync(path.join(REPO_ROOT, 'package.json'), path.join(isoPkg, 'package.json'));
    writeRel(isoPkg, '.agent/.npmignore', fs.readFileSync(path.join(REPO_ROOT, '.agent', '.npmignore'), 'utf8'));
    writeRel(isoPkg, 'scripts/clean-pycache.js', fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'clean-pycache.js'), 'utf8'));
    writeRel(isoPkg, 'scripts/sync-skills.js', fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'sync-skills.js'), 'utf8'));

    // Minimal valid allowlisted payload + legitimate look-alike files
    writeRel(isoPkg, 'README.md', '# Test\n');
    writeRel(isoPkg, 'LICENSE', 'MIT\n');
    writeRel(isoPkg, 'SECURITY.md', '# Security\n');
    writeRel(isoPkg, 'CONTRIBUTING.md', '# Contributing\n');
    writeRel(isoPkg, 'CLAUDE.md', '# Claude\n');
    writeRel(isoPkg, 'AGENTS.md', '# Agents\n');
    writeRel(isoPkg, '.claude/CLAUDE.md', '# Claude\n');
    writeRel(isoPkg, 'mcp_config.json', '{}\n');
    writeRel(isoPkg, 'bin/wrapper.js', 'module.exports = {};\n');
    writeRel(isoPkg, 'src/cli.js', 'module.exports = {};\n');
    writeRel(isoPkg, 'hooks/session-start.js', 'module.exports = {};\n');
    writeRel(isoPkg, 'plugins/core-plugin.json', '{}\n');
    writeRel(isoPkg, 'benchmarks/corpus/sample.js', 'module.exports = 1;\n');
    writeRel(isoPkg, '.agent/scripts/secret_redactor.js', 'module.exports = {};\n');
    writeRel(isoPkg, '.agent/scripts/session_logger.js', 'module.exports = {};\n');
    writeRel(isoPkg, '.agent/scripts/token_budget_broker.js', 'module.exports = {};\n');
    writeRel(isoPkg, '.agent/templates/design-tokens.json', '{}\n');
    writeRel(isoPkg, '.agent/skills/huggingface-community-evals/examples/.env.example', 'HF_TOKEN=\n');
    writeRel(isoPkg, '.agent/skills/huggingface-community-evals/SKILL.md', '---\nname: huggingface-community-evals\ndescription: evals\n---\n');

    // Seed all 10 contaminant categories including all 13 empirical npm-packlist leaks
    const contaminants = [
      '.agent/scripts/.agent_session.json',
      '.agent/scripts/.env',
      '.agent/scripts/.env.local',
      '.agent/scripts/approval_token.json',
      '.agent/scripts/custody_state.json',
      '.agent/scripts/seg-e1-w-000001.jsonl',
      '.agent/scripts/session.jsonl',
      '.agent/scripts/telemetry.jsonl',
      '.agent/scripts/wal.json',
      '.agent/scripts/wal/tx.wal.json',
      '.agent/scripts/tx1.wal.json',
      '.agent/scripts/.custody_key.v2',
      '.agent/scripts/consumed_tokens.json',
      '.agent/scripts/consumed_approvals.json',
      '.agent/scripts/.memory.idx',
      '.agent/scripts/.memory.tombstones.json',
      '.agent/scripts/snapshots/snap.bak',
      '.agent/scripts/debug.log',
      '.agent/scripts/tx.lock',
      '.agent/scripts/cert.pem',
      '.agent/scripts/.tribunal/session.jsonl',
      '.agent/scripts/__pycache__/x.cpython-311.pyc',
      '.agent/scripts/tokens/t1.json',
      'src/.env',
      'src/.env.production',
      'src/cert.p12',
      'src/cert.pfx',
      'src/id_rsa',
      'src/id_rsa.pub',
      'src/secret.txt',
      'src/secrets.json',
      'src/api_secret.json',
      'src/__pycache__/leak.pyc',
      'benchmarks/corpus/__pycache__/bench.pyo',
      'benchmarks/corpus/native_ext.pyd',
      'bin/.env',
      'hooks/session.jsonl',
      'plugins/custody_state.json',
    ];
    for (const rel of contaminants) {
      writeRel(isoPkg, rel, 'CONTAMINANT');
    }

    const res = spawnSync(
      'npm',
      ['pack', '--dry-run', '--ignore-scripts', '--json'],
      {
        cwd: isoPkg,
        encoding: 'utf8',
        shell: process.platform === 'win32',
        env: { ...process.env, NPM_CONFIG_CACHE: npmCache, npm_config_cache: npmCache },
        maxBuffer: 20 * 1024 * 1024,
      },
    );
    expect(res.status).toBe(0);
    const info = parsePackOutput(res.stdout);
    const packedPaths = (info.files || []).map(f => f.path);

    for (const bad of contaminants) {
      expect(packedPaths).not.toContain(bad);
    }

    // Legitimate look-alikes and .env.example MUST be preserved
    expect(packedPaths).toContain('.agent/skills/huggingface-community-evals/examples/.env.example');
    expect(packedPaths).toContain('.agent/scripts/secret_redactor.js');
    expect(packedPaths).toContain('.agent/scripts/session_logger.js');
    expect(packedPaths).toContain('.agent/scripts/token_budget_broker.js');
    expect(packedPaths).toContain('.agent/templates/design-tokens.json');

    // Also verify clean-pycache removes python bytecode from src/, benchmarks/corpus/, and .agent/
    const cleanStats = cleanPycache({ rootDir: isoPkg });
    expect(cleanStats.removedCount).toBeGreaterThanOrEqual(4);
    expect(fs.existsSync(path.join(isoPkg, 'src', '__pycache__'))).toBe(false);
    expect(fs.existsSync(path.join(isoPkg, 'benchmarks', 'corpus', '__pycache__'))).toBe(false);
    expect(fs.existsSync(path.join(isoPkg, 'benchmarks', 'corpus', 'native_ext.pyd'))).toBe(false);
    expect(fs.existsSync(path.join(isoPkg, '.agent', 'scripts', '__pycache__'))).toBe(false);
  });

  test('RC-E1 & RC-C: init.js payloadFilter blocks all 21 contaminant gaps while preserving .env.example and secret_redactor.js', () => {
    const fakeAgentSrc = makeTempDir('tk-rc-init-filter-');
    tempDirs.push(fakeAgentSrc);
    const filter = createPayloadFilter(fakeAgentSrc, false);

    const blockedRelFiles = [
      '.custody_key.v2',
      'scripts/.env',
      'scripts/.env.local',
      'scripts/.memory.idx',
      'scripts/.memory.tombstones.json',
      'scripts/cert.pem',
      'scripts/cert.p12',
      'scripts/consumed_approvals.json',
      'scripts/consumed_tokens.json',
      'scripts/custody_state.json',
      'scripts/approval_token.json',
      'scripts/debug.log',
      'scripts/secrets.json',
      'scripts/secret.txt',
      'scripts/id_rsa',
      'scripts/seg-e1-w-000001.jsonl',
      'scripts/session.jsonl',
      'scripts/.agent_session.json',
      'scripts/telemetry.jsonl',
      'scripts/tx.lock',
      'scripts/tx1.wal.json',
      'scripts/wal.json',
      'skills/demo/scripts/x.pyc',
      'skills/demo/scripts/x.pyd',
      'skills/demo/scripts/x.pyo',
      'data/skill_certification_ledger.jsonl',
    ];
    for (const rel of blockedRelFiles) {
      const full = path.join(fakeAgentSrc, rel);
      expect(filter(path.basename(full), path.dirname(full), false)).toBe(false);
      expect(isContaminantPayloadEntry(path.basename(full), rel, false, false)).toBe(true);
    }

    const blockedNestedDirs = [
      'scripts/__pycache__',
      'skills/demo/scripts/__pycache__',
      'scripts/tokens',
      'scripts/wal',
      'scripts/snapshots',
      'scripts/.tribunal',
    ];
    for (const rel of blockedNestedDirs) {
      const full = path.join(fakeAgentSrc, rel);
      expect(filter(path.basename(full), path.dirname(full), true)).toBe(false);
    }

    const allowedFiles = [
      'skills/huggingface-community-evals/examples/.env.example',
      'scripts/secret_redactor.js',
      'scripts/session_logger.js',
      'scripts/token_budget_broker.js',
      'templates/design-tokens.json',
    ];
    for (const rel of allowedFiles) {
      const full = path.join(fakeAgentSrc, rel);
      expect(filter(path.basename(full), path.dirname(full), false)).toBe(true);
    }
  });

  test('RC-B1/B2: coordinated CI/CD release pipeline invariants (tag glob, 6-target workflow_call, Steps 1-11, 40-char SHA pinning)', () => {
    const releaseYml = fs.readFileSync(
      path.join(REPO_ROOT, '.github', 'workflows', 'release.yml'),
      'utf8',
    );
    const buildYml = fs.readFileSync(
      path.join(REPO_ROOT, '.github', 'workflows', 'build-binaries.yml'),
      'utf8',
    );
    const ciYml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');

    // Fix release.yml broken regex glob bug & prevent concurrent tag race on build-binaries.yml
    expect(releaseYml).toContain("'v[0-9]*.[0-9]*.[0-9]*'");
    expect(releaseYml).not.toContain("'v[0-9]+.[0-9]+.[0-9]+'");
    expect(buildYml).not.toMatch(/^\s*push:\s*\r?\n\s*tags:/m);
    expect(buildYml).toContain('workflow_call:');
    expect(buildYml).not.toContain('x86_64-unknown-linux-musl');

    // release.yml calls reusable build-binaries.yml and enforces Steps 1-11
    expect(releaseYml).toContain('uses: ./.github/workflows/build-binaries.yml');
    expect(releaseYml).toContain('npm run lint');
    expect(releaseYml).toContain('npm run typecheck');
    expect(releaseYml).toContain('node scripts/sync-skills.js --check');
    expect(releaseYml).toContain('node scripts/ci_supply_chain_check.js');
    expect(ciYml).toContain('node scripts/ci_supply_chain_check.js');

    expect(buildYml).toContain('cargo test --manifest-path crates/core/Cargo.toml --target');
    expect(buildYml).toContain('cargo build --release --manifest-path crates/core/Cargo.toml --target');
    expect(buildYml).toContain('inspectBinaryMetadata');

    expect(releaseYml).toContain('package-cores.js');
    expect(releaseYml).toContain('--pack');
    expect(releaseYml).toContain('--strict');
    expect(releaseYml).toContain('--clean-output');
    expect(releaseYml).toContain('--source-dir');
    expect(releaseYml).toContain('--output-dir');
    expect(releaseYml).toContain('--omit=optional');
    expect(releaseYml).toContain('stage_release_bundle');
    expect(releaseYml).toContain('environment: production-release');
    expect(releaseYml).toMatch(/dry_run:[\s\S]*default:\s*true/);
    expect(releaseYml).toContain('dist.integrity');
    expect(releaseYml).toContain('publish-npm-cores');
    expect(releaseYml).toContain('publish-npm-root');
    expect(releaseYml).toContain('needs: [preflight, stage-release-bundle, human-approval-gate, publish-npm-cores]');
    expect(releaseYml).toContain('softprops/action-gh-release@');

    // 40-char SHA pinning check passes cleanly
    const audit = runAudit(REPO_ROOT);
    expect(audit.valid).toBe(true);
    expect(audit.allViolations).toEqual([]);
  });

  // The mirrors are gitignored, so a fresh CI checkout has none until they are generated.
  test.each(['ci.yml', 'release.yml'])(
    '%s generates the skill and reference mirrors before checking them',
    file => {
      const workflow = fs.readFileSync(
        path.join(REPO_ROOT, '.github', 'workflows', file),
        'utf8',
      );
      const jobs = workflow.split(/^ {2}(?=[\w-]+:\s*$)/m);
      const checking = jobs.filter(job => job.includes('node scripts/sync-skills.js --check'));
      expect(checking.length).toBeGreaterThan(0);
      for (const job of checking) {
        const generated = job.indexOf('npm run skills:sync');
        expect(generated).toBeGreaterThan(-1);
        expect(generated).toBeLessThan(job.indexOf('node scripts/sync-skills.js --check'));
      }
    },
  );

  test('RC-F05: immutable release approval binding, evidence-report fields, and publish bundle re-verification invariants', () => {
    const releaseYml = fs.readFileSync(
      path.join(REPO_ROOT, '.github', 'workflows', 'release.yml'),
      'utf8',
    );
    const buildYml = fs.readFileSync(
      path.join(REPO_ROOT, '.github', 'workflows', 'build-binaries.yml'),
      'utf8',
    );

    // build-binaries.yml explicitly records cargoTestPassed in probe reports
    expect(buildYml).toContain('cargoTestPassed: true');

    // workflow_dispatch defaults dry_run: true and publish_approved: false
    expect(releaseYml).toMatch(/dry_run:[\s\S]*default:\s*true/);
    expect(releaseYml).toMatch(/publish_approved:[\s\S]*default:\s*false/);

    // stage-release-bundle records full evidence-report.json and immutable approval-binding.json
    expect(releaseYml).toContain('sourceFingerprint');
    expect(releaseYml).toContain('workflowRunId');
    expect(releaseYml).toContain('workflowRunAttempt');
    expect(releaseYml).toContain('targetEvidence');
    expect(releaseYml).toContain('operationPromotionMatrix');
    expect(releaseYml).toContain('registryIntegrity');
    expect(releaseYml).toContain('approval-binding.json');
    expect(releaseYml).toContain('checksumsSha256');
    expect(releaseYml).toContain('tarballIntegritySha256');
    expect(releaseYml).toContain('evidenceReportSha256');

    // human-approval-gate retains environment: production-release and exports binding outputs
    const gateSection = releaseYml.slice(
      releaseYml.indexOf('human-approval-gate:'),
      releaseYml.indexOf('publish-npm-cores:'),
    );
    expect(gateSection).toContain('environment: production-release');
    expect(gateSection).toContain('approved_binding_sha256:');
    expect(gateSection).toContain('approved_commit_sha:');
    expect(gateSection).toContain('approved_run_id:');
    expect(gateSection).toContain('approval-binding.json');

    // publish-npm-cores, publish-npm-root, and publish-github-release all depend on human-approval-gate
    // and re-verify approval-binding.json + bundle digests before publishing
    const coresSection = releaseYml.slice(
      releaseYml.indexOf('publish-npm-cores:'),
      releaseYml.indexOf('publish-npm-root:'),
    );
    const rootSection = releaseYml.slice(
      releaseYml.indexOf('publish-npm-root:'),
      releaseYml.indexOf('publish-github-release:'),
    );
    const ghReleaseSection = releaseYml.slice(releaseYml.indexOf('publish-github-release:'));

    for (const section of [coresSection, rootSection, ghReleaseSection]) {
      expect(section).toMatch(/needs:\s*\[[^\]]*human-approval-gate[^\]]*\]/);
      expect(section).toContain('needs.human-approval-gate.outputs.approved_binding_sha256');
      expect(section).toContain('needs.human-approval-gate.outputs.approved_commit_sha');
      expect(section).toContain('needs.human-approval-gate.outputs.approved_run_id');
      expect(section).toContain('approval-binding.json');
      expect(section).toContain('checksums.txt');
      expect(section).toContain('tarball-integrity.json');
      expect(section).toContain('evidence-report.json');
      expect(section).toContain('Recomputed tarball digest mismatch');
    }

    // Zero unpinned actions
    const audit = runAudit(REPO_ROOT);
    expect(audit.valid).toBe(true);
    expect(audit.allViolations).toEqual([]);
  });

  test('RC-E3: fresh tk init workspace and live repo both report 0 phantom references and 0 invalid claims via integrity_manifest and run_tribunal_audit', async () => {
    const ws = makeTempDir('tk-rc-audit-ws-');
    tempDirs.push(ws);

    await cmdInit({ path: ws }, true);

    // Verify single-walk .manifest.json exists and contains no runtime contaminants
    const installedManifest = JSON.parse(
      fs.readFileSync(path.join(ws, '.agent', '.manifest.json'), 'utf8'),
    );
    const manifestKeys = Object.keys(installedManifest);
    expect(manifestKeys.length).toBeGreaterThan(800);
    expect(manifestKeys.some(k => /\.manifest\.json$|custody_key|wal\.json|__pycache__/.test(k))).toBe(false);

    // Check fresh initialized workspace via integrity_manifest + MCP run_tribunal_audit
    const freshManifest = generateManifest(ws);
    expect(freshManifest.integrity.phantom_references).toBe(0);
    expect(freshManifest.integrity.invalid_claims).toBe(0);

    const prevCwd = process.cwd();
    const prevAutopilotRoot = process.env.TRIBUNAL_AUTOPILOT_ROOT;
    try {
      process.chdir(ws);
      process.env.TRIBUNAL_AUTOPILOT_ROOT = ws;
      const auditRes = await handleRequest({
        jsonrpc: '2.0',
        id: 77,
        method: 'tools/call',
        params: { name: 'run_tribunal_audit', arguments: {} },
      });
      const text = auditRes.content.map(c => c.text).join('\n');
      expect(text).toContain('phantom references: 0');
      expect(text).toContain('invalid claims: 0');
    } finally {
      process.chdir(prevCwd);
      if (prevAutopilotRoot === undefined) delete process.env.TRIBUNAL_AUTOPILOT_ROOT;
      else process.env.TRIBUNAL_AUTOPILOT_ROOT = prevAutopilotRoot;
    }

    // Check live repository too
    const repoManifest = generateManifest(REPO_ROOT);
    expect(repoManifest.integrity.phantom_references).toBe(0);
    expect(repoManifest.integrity.invalid_claims).toBe(0);
  }, 30000);

  test('RC-E3: MCP configs, metadata manifests, ADRs, and apply-version.js remain accurate and aligned', () => {
    const rootMcp = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'mcp_config.json'), 'utf8'));
    expect(rootMcp.mcpServers['tribunal-kit'].args).toEqual(['bin/mcp-server.js']);
    expect(fs.existsSync(path.join(REPO_ROOT, rootMcp.mcpServers['tribunal-kit'].args[0]))).toBe(true);

    const agentMcp = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, '.agent', 'mcp_config.json'), 'utf8'),
    );
    expect(agentMcp.mcpServers['tribunal-kit'].args).toEqual([
      './node_modules/tribunal-kit/bin/mcp-server.js',
    ]);
    expect(agentMcp.mcpServers['tribunal-kit'].env.TRIBUNAL_AUTOPILOT_ROOT).toBe('.');

    const applyVersionSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'scripts', 'apply-version.js'),
      'utf8',
    );
    expect(applyVersionSrc).not.toMatch(/['"]npm\/packages\//);

    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    const routingIndex = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, '.agent', 'routing_index.json'), 'utf8'),
    );
    expect(routingIndex.version).toBe(pkg.version);

    const skillsInv = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, '.agent', 'skills_inventory.json'), 'utf8'),
    );
    const canonicalSkillCount = fs
      .readdirSync(path.join(REPO_ROOT, '.agent', 'skills'), { withFileTypes: true })
      .filter(
        d =>
          d.isDirectory() &&
          fs.existsSync(path.join(REPO_ROOT, '.agent', 'skills', d.name, 'SKILL.md')),
      ).length;
    expect(canonicalSkillCount).toBeGreaterThanOrEqual(403);
    expect(skillsInv.stats.total).toBe(canonicalSkillCount);
    expect(Object.keys(skillsInv.skillMap)).toHaveLength(canonicalSkillCount);

    const decisionLog = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'DECISION_LOG.md'), 'utf8');
    expect(decisionLog).toContain('ADR-007');
    expect(decisionLog).toContain('x86_64-unknown-linux-musl');

    const apiRef = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'API_REFERENCE.md'), 'utf8');
    expect(apiRef).toContain(`**Package Version:** \`${pkg.version}\``);
    expect(apiRef).toContain('45 tools');

    const syncRes = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'sync-version.js')], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    expect(syncRes.status).toBe(0);
  });
});
