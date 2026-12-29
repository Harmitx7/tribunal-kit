'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { PassThrough } = require('stream');

const REPO_ROOT = path.resolve(__dirname, '../..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Stage 6A/6G/6I Remediation — Hardening, Performance, and Distribution', () => {
  const tempDirs = [];

  afterEach(() => {
    jest.restoreAllMocks();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (_) {}
    }
  });

  describe('Stage 6A — Quarantine Enforcement & Capability Parity', () => {
    test('bin/wrapper.js quarantines pollinate and purge with frozen Set enforcement', () => {
      const wrapper = require('../../bin/wrapper');
      expect(wrapper.QUARANTINED_NATIVE_COMMANDS.has('pollinate')).toBe(true);
      expect(wrapper.QUARANTINED_NATIVE_COMMANDS.has('purge')).toBe(true);
      expect(wrapper.isCommandQuarantined('pollinate')).toBe(true);
      expect(wrapper.isCommandQuarantined('purge')).toBe(true);
      expect(wrapper.getBinaryPath('pollinate')).toBeNull();
      expect(wrapper.getBinaryPath('purge')).toBeNull();
      expect(() => wrapper.QUARANTINED_NATIVE_COMMANDS.add('fake')).toThrow(TypeError);
    });

    test('autopilot dispatch_inventory and capabilities.json reflect quarantine availability and adapters', () => {
      const { collectDispatch } = require('../../src/autopilot/dispatch_inventory');
      const capabilities = require('../../src/autopilot/capabilities.json');

      const descriptors = collectDispatch(REPO_ROOT);
      const byId = new Map(descriptors.map(d => [d.id, d]));

      expect(byId.get('cli:pollinate').availability.kind).toBe('unavailable');
      expect(byId.get('cli:purge').availability.kind).toBe('unavailable');
      expect(byId.get('cli:init').availability.adapter).toBe('cli-js');
      expect(byId.get('cli:sync').availability.adapter).toBe('cli-js');
      expect(byId.get('cli:memory').availability.adapter).toBe('cli-js');

      const capById = new Map(capabilities.capabilities.map(c => [c.id, c]));
      expect(capById.get('cli:pollinate').availability.kind).toBe('unavailable');
      expect(capById.get('cli:purge').availability.kind).toBe('unavailable');
      expect(capById.get('cli:init').availability.adapter).toBe('cli-js');
    });

    test('swarm_dispatcher, context_broker, context_compiler, and guardrail_engine respect wrapper quarantine', () => {
      const ws = makeTempDir('tk-quarantine-');
      tempDirs.push(ws);
      const wrapperPath = path.resolve(REPO_ROOT, 'bin', 'wrapper.js');
      const utilsPath = path.resolve(REPO_ROOT, '.agent', 'scripts', '_utils.js');
      const mockGetBinaryPath = jest.fn(() => '/fake/tribunal-core');

      jest.isolateModules(() => {
        jest.doMock(wrapperPath, () => ({
          RUST_COMMANDS: new Set(['validate', 'context-broker', 'ast-extract']),
          QUARANTINED_NATIVE_COMMANDS: new Set(['validate', 'context-broker', 'ast-extract']),
          isCommandQuarantined: cmd => ['validate', 'context-broker', 'ast-extract'].includes(cmd),
          getBinaryPath: () => null,
        }));
        jest.doMock(utilsPath, () => ({
          getBinaryPath: mockGetBinaryPath,
          assertWithinRoot: (_r, p) => p,
          safeReadJson: () => ({}),
        }));

        const dispatcher = require('../../.agent/scripts/swarm_dispatcher');
        const payloadPath = path.join(ws, 'payload.json');
        fs.writeFileSync(payloadPath, JSON.stringify({ dispatch_micro_workers: [] }), 'utf8');
        expect(dispatcher.validatePayload({ dispatch_micro_workers: [] }, ws, path.join(ws, '.agent'), payloadPath)).toBe(true);

        const broker = require('../../.agent/scripts/context_broker');
        expect(broker.tryNativeContextBroker(REPO_ROOT, 'src/cli.js')).toBeNull();

        expect(mockGetBinaryPath).not.toHaveBeenCalled();
      });

      const compilerSrc = fs.readFileSync(
        path.join(REPO_ROOT, '.agent', 'scripts', 'context_compiler.js'),
        'utf8',
      );
      const guardrailSrc = fs.readFileSync(
        path.join(REPO_ROOT, '.agent', 'scripts', 'guardrail_engine.js'),
        'utf8',
      );
      expect(compilerSrc).toContain("isCommandQuarantined('ast-extract')");
      expect(guardrailSrc).toContain("isCommandQuarantined('ast-extract')");
    });
  });

  describe('Stage 6G — Performance Recovery & Stability', () => {
    test('evalopt --status --quiet defers heavy Zod/evidence and worktree modules', async () => {
      const ws = makeTempDir('tk-evalopt-');
      tempDirs.push(ws);
      fs.mkdirSync(path.join(ws, '.agent'), { recursive: true });

      let loadedModulesDuringStatus = [];
      await jest.isolateModulesAsync(async () => {
        const { cmdEvalOpt } = require('../../src/commands/evalopt');
        const res = await cmdEvalOpt({ status: true, path: ws }, [], true);
        expect(res).toEqual({ status: true, total: 0 });
        loadedModulesDuringStatus = Object.keys(require.cache);
      });

      const evidenceIndex = path.join(REPO_ROOT, 'src', 'evidence', 'index.js');
      const worktreeFile = path.join(REPO_ROOT, 'src', 'evaluation', 'worktree_sandbox.js');
      expect(loadedModulesDuringStatus).not.toContain(evidenceIndex);
      expect(loadedModulesDuringStatus).not.toContain(worktreeFile);
    });

    test('GraphProjection.querySubgraph uses fast stat freshness by default and supports forceFreshness', () => {
      const { GraphProjection } = require('../../src/graph/projection');
      const ws = makeTempDir('tk-proj-');
      tempDirs.push(ws);
      fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
      fs.mkdirSync(path.join(ws, '.agent', 'agents'), { recursive: true });
      fs.mkdirSync(path.join(ws, '.agent', 'skills', 'demo'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'src', 'a.js'), 'const b = require("./b"); module.exports = b;\n');
      fs.writeFileSync(path.join(ws, 'src', 'b.js'), 'module.exports = { ok: true };\n');
      fs.writeFileSync(path.join(ws, '.agent', 'skills', 'demo', 'SKILL.md'), '# Demo\n');

      const gp = new GraphProjection({ workspaceRoot: ws });
      gp.rebuildProjection();

      const spyFull = jest.spyOn(gp, 'evaluateFreshness');
      const fastRes = gp.querySubgraph({ targetFile: 'src/a.js' });
      expect(spyFull).not.toHaveBeenCalled();
      expect(fastRes.freshness.freshnessMode).toBe('ADVISORY_FAST_STAT');
      expect(fastRes.freshness.advisory).toBe(true);
      expect(fastRes.freshness.unverified).toBe(true);
      expect(fastRes.freshness.stale).toBe(false);

      // Modify targetFile -> fast path detects SOURCE_MODIFIED for targetFile
      fs.writeFileSync(path.join(ws, 'src', 'a.js'), 'const b = require("./b"); module.exports = { changed: 1 };\n');
      const staleFast = gp.querySubgraph({ targetFile: 'src/a.js' });
      expect(staleFast.freshness.stale).toBe(true);
      expect(staleFast.freshness.reasons).toContain('SOURCE_MODIFIED');

      // Opt-in forceFreshness calls full evaluateFreshness
      const fullRes = gp.querySubgraph({ targetFile: 'src/a.js', forceFreshness: true });
      expect(spyFull).toHaveBeenCalledTimes(1);
      expect(fullRes.freshness.freshnessMode).toBe('FULL_VERIFIED');
      expect(fullRes.freshness.advisory).toBe(false);
      expect(fullRes.freshness.unverified).toBe(false);
      expect(fullRes.freshness.stale).toBe(true);
    });

    test('ArchitectureExtractor resolves local imports in O(1) and aborts cooperatively on timeoutMs/signal', () => {
      const { ArchitectureExtractor, walkRepository } = require('../../.agent/scripts/architecture_extractor');
      const ws = makeTempDir('tk-arch-');
      tempDirs.push(ws);
      fs.mkdirSync(path.join(ws, 'src', 'sub'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'src', 'entry.js'), "const { x } = require('./sub');\nmodule.exports = x;\n");
      fs.writeFileSync(path.join(ws, 'src', 'sub', 'index.js'), 'exports.x = 42;\n');

      const extractor = new ArchitectureExtractor(ws);
      const model = extractor.scan();
      const importRels = (model.relationships || []).filter(r => r.relationType === 'imports');
      expect(importRels.length).toBeGreaterThanOrEqual(1);
      expect(importRels[0].targetId).toContain('src_sub_index.js');

      const controller = new AbortController();
      controller.abort();
      expect(() => walkRepository(ws, ws, [], 0, { signal: controller.signal })).toThrow(
        /aborted/i,
      );

      const t0 = Date.now();
      expect(() => walkRepository(REPO_ROOT, REPO_ROOT, [], 0, { timeoutMs: 1, _deadlineMs: t0 - 1 })).toThrow(
        /timed out/i,
      );
    });

    test('CodebaseIntelligence.deadCode detects unreferenced .mjs and .cjs exports', () => {
      const { CodebaseIntelligence } = require('../../.agent/scripts/codebase_intelligence');
      const ws = makeTempDir('tk-deadcode-');
      tempDirs.push(ws);
      fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
      fs.writeFileSync(
        path.join(ws, 'src', 'mod.mjs'),
        "import { usedHelper } from './helper.cjs';\nexport function unusedEsmExport() { return usedHelper(); }\n",
      );
      fs.writeFileSync(
        path.join(ws, 'src', 'helper.cjs'),
        'function usedHelper() { return 1; }\nfunction unusedCjsExport() { return 2; }\nmodule.exports = { usedHelper, unusedCjsExport };\n',
      );

      const ci = new CodebaseIntelligence(ws, { noCache: true });
      const res = ci.deadCode();
      const names = (res.unreferencedExports || []).map(e => `${e.file}:${e.name}`);
      expect(names).toContain('src/mod.mjs:unusedEsmExport');
      expect(names).toContain('src/helper.cjs:unusedCjsExport');
    });

    test('countDir respects filters and init --force heals modified/missing templates while preserving custom user files', async () => {
      const { countDir } = require('../../src/utils/fs');
      const { cmdInit } = require('../../src/commands/init');

      const filteredCount = await countDir(path.join(REPO_ROOT, '.agent'), name => name !== 'skills');
      const fullCount = await countDir(path.join(REPO_ROOT, '.agent'));
      expect(filteredCount).toBeLessThan(fullCount);

      const ws = makeTempDir('tk-init-heal-');
      tempDirs.push(ws);
      const exitSpy = jest.spyOn(process, 'exit').mockImplementation(code => {
        throw new Error(`EXIT:${code}`);
      });

      await cmdInit({ path: ws, minimal: true }, true);

      // 1. Corrupt a template file on disk
      const templatePath = path.join(ws, '.agent', 'agents', 'debugger.md');
      const originalTemplate = fs.readFileSync(templatePath, 'utf8');
      fs.writeFileSync(templatePath, '# CORRUPTED\n', 'utf8');

      // 2. Delete another template file
      const deletedTemplatePath = path.join(ws, '.agent', 'agents', 'test-engineer.md');
      fs.unlinkSync(deletedTemplatePath);

      // 3. Add a custom user file inside .agent/
      const customUserFile = path.join(ws, '.agent', 'agents', 'my-custom-agent.md');
      fs.writeFileSync(customUserFile, '# Custom User Agent\n', 'utf8');

      // Run force update with manifest present
      await cmdInit({ path: ws, minimal: true, force: true }, true);
      expect(fs.readFileSync(templatePath, 'utf8')).toBe(originalTemplate);
      expect(fs.existsSync(deletedTemplatePath)).toBe(true);
      expect(fs.readFileSync(customUserFile, 'utf8')).toBe('# Custom User Agent\n');
      expect(fs.existsSync(path.join(ws, '.agent', '.backups'))).toBe(true);

      // Remove .manifest.json and corrupt again -> still heals without deleting custom file
      fs.unlinkSync(path.join(ws, '.agent', '.manifest.json'));
      fs.writeFileSync(templatePath, '# CORRUPTED AGAIN\n', 'utf8');
      await cmdInit({ path: ws, minimal: true, force: true }, true);
      expect(fs.readFileSync(templatePath, 'utf8')).toBe(originalTemplate);
      expect(fs.readFileSync(customUserFile, 'utf8')).toBe('# Custom User Agent\n');
      expect(exitSpy).not.toHaveBeenCalled();
    });
  });

  describe('Stage 6I — Packaging, MCP Server, and Core Packer', () => {
    test('package.json files contains zero unanchored root negation globs', () => {
      const pkg = require('../../package.json');
      const negations = (pkg.files || []).filter(p => typeof p === 'string' && p.startsWith('!'));
      expect(negations.length).toBeGreaterThan(0);
      for (const pat of negations) {
        expect(pat.startsWith('!**/')).toBe(false);
      }
    });

    test('scripts/package-cores.js avoids shell: true / shell: isWin', () => {
      const src = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'package-cores.js'), 'utf8');
      expect(src).not.toMatch(/shell\s*:\s*(isWin|true)/);
    });

    test('mcp-server sync_ide_bridges forces bridge regeneration, get_sparse_context blocks flags, and McpServer handles legacy syscalls via processSingleRequest', async () => {
      const { handleRequest, McpServer } = require('../../bin/mcp-server');

      // 1. sync_ide_bridges overwrites stale generated bridge files
      const ws = makeTempDir('tk-mcp-sync-');
      tempDirs.push(ws);
      fs.mkdirSync(path.join(ws, '.agent', 'rules'), { recursive: true });
      fs.writeFileSync(path.join(ws, '.agent', 'rules', 'GEMINI.md'), '# Fresh Rules\n');
      fs.writeFileSync(path.join(ws, '.agent', 'rules', 'kernel.md'), '# Fresh Kernel\n');
      fs.writeFileSync(path.join(ws, '.cursorrules'), '# Tribunal Kit — Cursor Bridge\n\n# Stale Cursor Rules\n');

      const origCwd = process.cwd();
      try {
        process.chdir(ws);
        const syncRes = await handleRequest({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'sync_ide_bridges', arguments: {} },
        });
        expect(syncRes.content[0].text).toContain('Sync complete');
        expect(fs.readFileSync(path.join(ws, '.cursorrules'), 'utf8')).toContain('# Fresh Kernel');

        // 2. get_sparse_context blocks flag injection in files[0]
        const sparseRes = await handleRequest({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'get_sparse_context', arguments: { task: 'test', files: ['--help'] } },
        });
        expect(sparseRes.isError).toBe(true);
        expect(sparseRes.content[0].text).toMatch(/Security Violation/i);
      } finally {
        process.chdir(origCwd);
      }

      // 3. McpServer routes tribunal_dispatch_dag through processSingleRequest (notifications yield no reply)
      const input = new PassThrough();
      const output = new PassThrough();
      const written = [];
      output.on('data', chunk => written.push(chunk.toString('utf8')));
      const server = new McpServer({ input, output });
      try {
        // Notification (no id) must NOT emit a response even for tribunal_dispatch_dag
        server.handleMessage({
          jsonrpc: '2.0',
          method: 'tools/call',
          params: { name: 'tribunal_dispatch_dag', arguments: {} },
        });
        await new Promise(r => setTimeout(r, 30));
        expect(written.join('')).toBe('');
      } finally {
        server.close();
        input.destroy();
        output.destroy();
      }
    });
  });
});
