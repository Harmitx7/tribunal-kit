'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '../..');
const WRAPPER_PATH = path.join(REPO_ROOT, 'bin', 'wrapper.js');
const RUST_BIN = path.join(
  REPO_ROOT,
  'target',
  'release',
  process.platform === 'win32' ? 'tribunal-core.exe' : 'tribunal-core',
);

const {
  resolveMonotonicImpactTier,
  evaluateDecision,
} = require('../../src/system1/decision_engine');
const {
  cmdImpactTier,
  cmdDagSchedule,
  validateSkillTarget,
  cmdOptimizeStep,
} = require('../../src/commands/native');
const { classifyImpact } = require('../../.agent/scripts/impact_classifier');
const { buildSemanticGraph } = require('../../src/mcp/semantic_graph');
const { assertContainedPath, PathSecurityError } = require('../../src/utils/path_containment');
const {
  _memoryStore,
  _memoryRecall,
  _memoryGc,
  _generateProjection,
} = require('../../src/commands/memory');

function runNode(args, cwd = REPO_ROOT, extraEnv = {}) {
  try {
    const stdout = execFileSync(process.execPath, args, {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: err.stdout ? String(err.stdout) : '',
      stderr: err.stderr ? String(err.stderr) : '',
    };
  }
}

describe('Phase 1.0 Stage 1 Critical Safety Remediation', () => {
  const tmpRoots = [];

  function makeTempDir(prefix) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tmpRoots.push(dir);
    return dir;
  }

  afterAll(() => {
    for (const dir of tmpRoots) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup
      }
    }
  });

  describe('1A. Governance Authority & M503 Fast-Pass Parity', () => {
    test('M503 pure 2-line CSS padding fix resolves to Tier 0 across decision_engine, native, and impact_classifier', async () => {
      const input = { files: ['styles.css'], lines: 2, task: 'fix padding' };

      expect(resolveMonotonicImpactTier(input)).toBe(0);
      expect(evaluateDecision(input).tier).toBe(0);
      expect(
        classifyImpact({
          files: input.files,
          lineCount: input.lines,
          task: input.task,
        }).tier,
      ).toBe(0);

      const wrapperRes = runNode([
        WRAPPER_PATH,
        'impact-tier',
        '--files',
        'styles.css',
        '--lines',
        '2',
        '--task',
        'fix padding',
        '--quiet',
      ]);
      expect(wrapperRes.status).toBe(0);
      const parsed = JSON.parse(wrapperRes.stdout.trim());
      expect(parsed.tier).toBe(0);
    });

    test('CSS fast-pass carve-out never suppresses adversarial risk signals or >10-line diffs', () => {
      expect(
        resolveMonotonicImpactTier({ files: ['src/auth.css'], lines: 2, task: 'fix padding' }),
      ).toBe(3);
      expect(
        resolveMonotonicImpactTier({ files: ['styles.css'], lines: 2, task: 'inject secret' }),
      ).toBe(3);
      expect(
        resolveMonotonicImpactTier({
          files: ['styles.css'],
          lines: 2,
          task: 'fix padding',
          diff: '+ const jwt = token;',
        }),
      ).toBe(3);
      expect(
        resolveMonotonicImpactTier({ files: ['styles.css'], lines: 25, task: 'fix padding' }),
      ).toBeGreaterThanOrEqual(1);
    });

    test('cmdImpactTier fails closed on empty CLI context and rejects malformed --lines', async () => {
      const prevExit = process.exitCode;
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        await expect(cmdImpactTier(['node', 'tk', 'impact-tier'], true)).resolves.toBe(true);
        const emptyPayload = JSON.parse(logSpy.mock.calls.at(-1)[0]);
        expect(emptyPayload.tier).toBe(3);
        expect(emptyPayload.fail_closed).toBe(true);

        await expect(
          cmdImpactTier(['node', 'tk', 'impact-tier', '--lines', 'not-a-number'], true),
        ).resolves.toBe(false);
        expect(process.exitCode).toBe(1);

        process.exitCode = undefined;
        await expect(
          cmdImpactTier(['node', 'tk', 'impact-tier', '--lines', '-5'], true),
        ).resolves.toBe(false);
        expect(process.exitCode).toBe(1);
      } finally {
        process.exitCode = prevExit;
        logSpy.mockRestore();
        errSpy.mockRestore();
      }
    });

    test('impact_classifier fails closed on empty input and blocks zero-width obfuscation', () => {
      const empty = classifyImpact({});
      expect(empty.tier).toBe(3);
      expect(empty.requireGate).toBe(true);

      const obf = classifyImpact({
        files: ['src/middleware.js'],
        lineCount: 5,
        task: 'Update a\u200Buth middleware',
      });
      expect(obf.tier).toBe(3);
    });
  });

  describe('1B. DAG Validation Consistency', () => {
    test('cmdDagSchedule and wrapper reject MISSING_DEPENDENCY and duplicate IDs cleanly', () => {
      const prevExit = process.exitCode;
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const missingDepTasks = JSON.stringify([
          { id: 'task-a', dependencies: ['nonexistent-prereq'] },
        ]);
        expect(
          cmdDagSchedule(['node', 'tk', 'dag-schedule', '--tasks', missingDepTasks], true),
        ).toBe(false);

        const dupTasks = JSON.stringify([
          { id: 'dup', dependencies: [] },
          { id: 'dup', dependencies: [] },
        ]);
        expect(cmdDagSchedule(['node', 'tk', 'dag-schedule', '--tasks', dupTasks], true)).toBe(
          false,
        );
      } finally {
        process.exitCode = prevExit;
        logSpy.mockRestore();
        errSpy.mockRestore();
      }

      const cliRes = runNode([
        WRAPPER_PATH,
        'dag-schedule',
        '--tasks',
        JSON.stringify([{ id: 'a', dependencies: ['missing-dep'] }]),
      ]);
      expect(cliRes.status).not.toBe(0);
    });
  });

  describe('1C. Semantic Graph Authority (JS Canonical Extraction)', () => {
    test('buildSemanticGraph uses canonical JS builder and covers ESM, CJS, .mjs, and .cjs', async () => {
      const ws = makeTempDir('tk-stage1-graph-');
      fs.writeFileSync(
        path.join(ws, 'esm_mod.mjs'),
        "import helper from './cjs_mod.cjs';\nexport function runEsm() { return helper(); }\n",
        'utf8',
      );
      fs.writeFileSync(
        path.join(ws, 'cjs_mod.cjs'),
        "const core = require('./util.js');\nfunction helperFn() { return core; }\nmodule.exports = { helperFn };\n",
        'utf8',
      );
      fs.writeFileSync(
        path.join(ws, 'util.js'),
        'export function utilCall() { return 1; }\n',
        'utf8',
      );

      const res = await buildSemanticGraph(ws);
      expect(res.success).toBe(true);
      expect(res.engine).toBe('js-fallback');
      expect(res.nodes).toBe(3);

      const graph = JSON.parse(fs.readFileSync(res.graph_path, 'utf8'));
      const mjsNode = graph.nodes.find(
        n => n.file_path === 'esm_mod.mjs' || n.file_path.endsWith('/esm_mod.mjs'),
      );
      const cjsNode = graph.nodes.find(
        n => n.file_path === 'cjs_mod.cjs' || n.file_path.endsWith('/cjs_mod.cjs'),
      );
      expect(mjsNode).toBeDefined();
      expect(mjsNode.imports).toContain('./cjs_mod.cjs');
      expect(mjsNode.functions).toContain('runEsm');
      expect(cjsNode).toBeDefined();
      expect(cjsNode.imports).toContain('./util.js');
      expect(cjsNode.exports).toContain('helperFn');
    });
  });

  describe('1D. Containment & Symlink/Ancestor Escape Prevention (S08/S09)', () => {
    test('validateSkillTarget fixes .\\.agent prefix and blocks .agent/rules escape', () => {
      const ws = makeTempDir('tk-stage1-skill-');
      fs.mkdirSync(path.join(ws, '.agent', 'skills', 'clean-skill'), { recursive: true });
      fs.mkdirSync(path.join(ws, '.agent', 'rules'), { recursive: true });

      const validWinSlash = validateSkillTarget('.\\.agent\\skills\\clean-skill\\SKILL.md', ws);
      expect(validWinSlash).toBe(
        path.resolve(ws, '.agent', 'skills', 'clean-skill', 'SKILL.md'),
      );

      expect(() => validateSkillTarget('.agent/rules/GEMINI.md', ws)).toThrow(
        /Path traversal detected/i,
      );

      const prevExit = process.exitCode;
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        expect(
          cmdOptimizeStep(
            [
              'node',
              'tk',
              'optimize-step',
              '--skill-path',
              '.agent/rules/GEMINI.md',
              '--edits-json',
              '[{"op":"append","content":"evil"}]',
            ],
            true,
          ),
        ).toBe(false);
        expect(process.exitCode).toBe(1);
      } finally {
        process.exitCode = prevExit;
        errSpy.mockRestore();
      }
    });

    test('assertContainedPath & validateSkillTarget reject existing and non-existent children under escaping/dangling symlinks', () => {
      const ws = makeTempDir('tk-stage1-sym-');
      const outside = makeTempDir('tk-stage1-outside-');
      const skillsRoot = path.join(ws, '.agent', 'skills');
      const escapingLink = path.join(skillsRoot, 'escape-dir');
      fs.mkdirSync(escapingLink, { recursive: true });

      // Deterministic ancestor symlink & dangling symlink containment verification
      const origLstat = fs.lstatSync;
      const origRealpath = fs.realpathSync;
      const origNative = fs.realpathSync.native;
      const normEsc = path.resolve(escapingLink).toLowerCase();

      const lstatSpy = jest.spyOn(fs, 'lstatSync').mockImplementation((p, ...rest) => {
        if (path.resolve(String(p)).toLowerCase() === normEsc) {
          return {
            isSymbolicLink: () => true,
            isDirectory: () => true,
          };
        }
        return origLstat.call(fs, p, ...rest);
      });

      const fakeRealpath = target => {
        if (path.resolve(String(target)).toLowerCase() === normEsc) {
          return outside;
        }
        return origRealpath.call(fs, target);
      };
      const realSpy = jest.spyOn(fs, 'realpathSync').mockImplementation(fakeRealpath);
      if (typeof origNative === 'function') {
        realSpy.native = fakeRealpath;
      }

      try {
        // S08/S09: Non-existent nested target inside escaping symlink ancestor
        expect(() =>
          assertContainedPath('escape-dir/nested-nonexistent/SKILL.md', skillsRoot, {
            operation: 'write',
          }),
        ).toThrow(PathSecurityError);

        expect(() =>
          validateSkillTarget('escape-dir/nested-nonexistent/SKILL.md', ws),
        ).toThrow(/Path traversal detected/i);

        // Non-ENOENT ancestor error (EACCES) must fail closed rather than swallowing
        const eaccesReal = target => {
          if (path.resolve(String(target)).toLowerCase() === normEsc) {
            const e = new Error('permission denied');
            e.code = 'EACCES';
            throw e;
          }
          return origRealpath.call(fs, target);
        };
        realSpy.mockImplementation(eaccesReal);
        if (typeof origNative === 'function') realSpy.native = eaccesReal;
        expect(() =>
          assertContainedPath('escape-dir/sub/SKILL.md', skillsRoot, { operation: 'write' }),
        ).toThrow(PathSecurityError);

        // Dangling symlink ancestor (isSymbolicLink() === true, realpathSync throws ENOENT)
        const enoentReal = target => {
          if (path.resolve(String(target)).toLowerCase() === normEsc) {
            const e = new Error('missing symlink target');
            e.code = 'ENOENT';
            throw e;
          }
          return origRealpath.call(fs, target);
        };
        realSpy.mockImplementation(enoentReal);
        if (typeof origNative === 'function') realSpy.native = enoentReal;
        expect(() =>
          assertContainedPath('escape-dir/sub/SKILL.md', skillsRoot, { operation: 'write' }),
        ).toThrow(PathSecurityError);
      } finally {
        lstatSpy.mockRestore();
        realSpy.mockRestore();
      }
    });

    test('optional real OS junction/symlink test when filesystem privilege permits', () => {
      const ws = makeTempDir('tk-stage1-ossym-');
      const outside = makeTempDir('tk-stage1-osout-');
      const skillsRoot = path.join(ws, '.agent', 'skills');
      fs.mkdirSync(skillsRoot, { recursive: true });
      const juncPath = path.join(skillsRoot, 'os-escape');
      try {
        fs.symlinkSync(outside, juncPath, process.platform === 'win32' ? 'junction' : 'dir');
      } catch (err) {
        if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
          return;
        }
        throw err;
      }
      expect(() =>
        assertContainedPath('os-escape/nested/SKILL.md', skillsRoot, { operation: 'write' }),
      ).toThrow(PathSecurityError);
      expect(() => validateSkillTarget('os-escape/nested/SKILL.md', ws)).toThrow(
        /Path traversal detected/i,
      );
    });

    test('cmdOptimizeSkill rejects --target traversal before touching outside files', () => {
      const ws = makeTempDir('tk-stage1-opt-');
      fs.mkdirSync(path.join(ws, '.agent', 'skills'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'SKILL.md'), 'outside target\n', 'utf8');

      const res = runNode(
        [
          '-e',
          `const { cmdOptimizeSkill } = require(${JSON.stringify(path.join(REPO_ROOT, 'src', 'commands', 'optimize.js'))});
           cmdOptimizeSkill({ path: ${JSON.stringify(ws)}, target: '../..' }, ['node','tk','optimize-skill','echo ok'], true);`,
        ],
        ws,
        { GEMINI_API_KEY: 'dummy-test-key' },
      );
      expect(res.status).not.toBe(0);
      expect(fs.readFileSync(path.join(ws, 'SKILL.md'), 'utf8')).toBe('outside target\n');
    });

    test('rebuilt Rust tribunal-core optimize-step enforces .agent/skills narrow root and rejects sibling/outside escape', () => {
      if (!fs.existsSync(RUST_BIN)) return;

      const ws = makeTempDir('tk-stage1-rust-');
      const outside = makeTempDir('tk-stage1-rust-out-');
      fs.mkdirSync(path.join(ws, '.git'), { recursive: true });
      fs.mkdirSync(path.join(ws, '.agent', 'skills'), { recursive: true });
      fs.mkdirSync(path.join(ws, '.agent', 'rules'), { recursive: true });
      fs.writeFileSync(path.join(ws, '.agent', 'rules', 'GEMINI.md'), '# keep\n', 'utf8');

      let failedRules = false;
      try {
        execFileSync(
          RUST_BIN,
          [
            'optimize-step',
            '--skill-path',
            '.agent/rules/GEMINI.md',
            '--edits-json',
            '[{"op":"append","content":"pwned"}]',
          ],
          { cwd: ws, encoding: 'utf8', stdio: 'pipe' },
        );
      } catch {
        failedRules = true;
      }
      expect(failedRules).toBe(true);
      expect(fs.readFileSync(path.join(ws, '.agent', 'rules', 'GEMINI.md'), 'utf8')).toBe(
        '# keep\n',
      );

      let failedOutsideNonexistent = false;
      try {
        execFileSync(
          RUST_BIN,
          [
            'optimize-step',
            '--skill-path',
            path.join(outside, 'nonexistent', 'SKILL.md'),
            '--edits-json',
            '[{"op":"append","content":"pwned"}]',
          ],
          { cwd: ws, encoding: 'utf8', stdio: 'pipe' },
        );
      } catch {
        failedOutsideNonexistent = true;
      }
      expect(failedOutsideNonexistent).toBe(true);
      expect(fs.existsSync(path.join(outside, 'nonexistent'))).toBe(false);
    });
  });

  describe('1E. Immediate Memory Integrity & Native Quarantine', () => {
    test('corrupt .memory.idx fails closed across all JS memory ops without destroying or altering corrupt bytes', () => {
      const ws = makeTempDir('tk-stage1-mem-');
      const agentDir = path.join(ws, '.agent');
      const memDir = path.join(agentDir, 'history', 'memory');
      fs.mkdirSync(memDir, { recursive: true });

      const idxPath = path.join(memDir, '.memory.idx');
      const corruptBytes = Buffer.from('{ "version": 1, "entries": [ BROKEN_JSON ', 'utf8');
      fs.writeFileSync(idxPath, corruptBytes);
      const beforeHash = crypto.createHash('sha256').update(corruptBytes).digest('hex');

      expect(() => _memoryStore(agentDir, 'semantic', 'new entry', ['test'], null)).toThrow(
        /Corrupted memory index/i,
      );
      expect(() => _memoryRecall(agentDir, 'test', 500)).toThrow(/Corrupted memory index/i);
      expect(() => _memoryGc(agentDir)).toThrow(/Corrupted memory index/i);
      expect(() => _generateProjection(agentDir)).toThrow(/Corrupted memory index/i);

      const afterHash = crypto.createHash('sha256').update(fs.readFileSync(idxPath)).digest('hex');
      expect(afterHash).toBe(beforeHash);

      // Malformed valid JSON (non-object or missing entries array) must also fail closed
      const malformedBytes = Buffer.from('{"version":1,"entries":"invalid"}', 'utf8');
      fs.writeFileSync(idxPath, malformedBytes);
      const malformedBefore = crypto.createHash('sha256').update(malformedBytes).digest('hex');
      expect(() => _memoryStore(agentDir, 'semantic', 'new entry', ['test'], null)).toThrow(
        /Invalid memory index schema/i,
      );
      expect(crypto.createHash('sha256').update(fs.readFileSync(idxPath)).digest('hex')).toBe(
        malformedBefore,
      );
    });

    test('wrapper routes memory away from Rust and direct native memory mutations are blocked in Stage 1', () => {
      const ws = makeTempDir('tk-stage1-mem-wrap-');
      const memDir = path.join(ws, '.agent', 'history', 'memory');
      fs.mkdirSync(memDir, { recursive: true });
      const idxPath = path.join(memDir, '.memory.idx');
      const corruptPayload = '{ CORRUPT_BYTES_DO_NOT_WIPE ';
      fs.writeFileSync(idxPath, corruptPayload, 'utf8');

      // CLI wrapper fails closed cleanly using JS engine and preserves corrupt file
      const wrapRes = runNode([WRAPPER_PATH, 'memory', 'stats', '--path', ws]);
      expect(wrapRes.status).not.toBe(0);
      expect(fs.readFileSync(idxPath, 'utf8')).toBe(corruptPayload);

      // Direct native Rust memory mutation is blocked cleanly in Stage 1
      if (fs.existsSync(RUST_BIN)) {
        let rustBlocked = false;
        try {
          execFileSync(
            RUST_BIN,
            ['memory', 'store', '--type', 'semantic', '--content', 'native race'],
            { cwd: ws, encoding: 'utf8', stdio: 'pipe' },
          );
        } catch (err) {
          const stderr = err.stderr ? String(err.stderr) : '';
          expect(stderr).toMatch(/Quarantine|lacks file-lock coordination/i);
          rustBlocked = true;
        }
        expect(rustBlocked).toBe(true);
        expect(fs.readFileSync(idxPath, 'utf8')).toBe(corruptPayload);
      }
    });
  });
});
