'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '../..');
const { cmdSync } = require('../../src/commands/sync');
const { cmdSdd, sddBrief, sddScratchpad } = require('../../src/commands/sdd');
const {
  _memoryRecall: memoryRecall,
  _memoryStore: memoryStore,
  _memoryDelete: memoryDelete,
  _memoryClearWorking: memoryClearWorking,
} = require('../../src/commands/memory');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function findNativeBinary() {
  const ext = process.platform === 'win32' ? '.exe' : '';
  const candidates = [
    process.env.TRIBUNAL_STAGE6_NATIVE_BIN,
    process.env.CARGO_TARGET_DIR
      ? path.join(process.env.CARGO_TARGET_DIR, 'debug', `tribunal-core${ext}`)
      : null,
    process.env.CARGO_TARGET_DIR
      ? path.join(process.env.CARGO_TARGET_DIR, 'release', `tribunal-core${ext}`)
      : null,
    path.join(
      'C:/Users/sunrise/.gemini/antigravity/brain/1cdff6b6-6686-4ee6-8e8d-d9cd79de9672/scratch/rust-target-mem',
      'debug',
      `tribunal-core${ext}`,
    ),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function runNative(binPath, args, options = {}) {
  const env = { ...process.env };
  if (options.allowUnsafeMemory) {
    env.TRIBUNAL_ALLOW_UNSAFE_NATIVE_MEMORY = '1';
  } else {
    delete env.TRIBUNAL_ALLOW_UNSAFE_NATIVE_MEMORY;
  }
  return spawnSync(binPath, args, {
    cwd: options.cwd || REPO_ROOT,
    env,
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  });
}

describe('Stage 6D JS Command Closures (optimize, sync, sdd)', () => {
  test('optimize.js removes dead getCoreBinaryPath native binary pre-check', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'src', 'commands', 'optimize.js'), 'utf8');
    expect(src).not.toContain('getCoreBinaryPath');
    expect(src).not.toContain('tribunal-core binary not found');
  });

  test('sync.js honors --path/--quiet, prefers kernel.md, and overwrites stale bridges', async () => {
    const tmpDir = makeTempDir('tk-sync-6d-');
    const rulesDir = path.join(tmpDir, '.agent', 'rules');
    fs.mkdirSync(rulesDir, { recursive: true });
    fs.writeFileSync(path.join(rulesDir, 'GEMINI.md'), 'Legacy Gemini Rule\n', 'utf8');
    fs.writeFileSync(path.join(rulesDir, 'kernel.md'), 'Canonical Kernel Governance\n', 'utf8');
    fs.writeFileSync(path.join(tmpDir, '.cursorrules'), '# Tribunal Kit — Cursor Bridge\n\nSTALE_CONTENT_SHOULD_BE_OVERWRITTEN', 'utf8');

    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await cmdSync({}, false, ['node', 'tk', 'sync', `--path=${tmpDir}`, '--quiet']);
      expect(logSpy).not.toHaveBeenCalled();
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }

    const cursor = fs.readFileSync(path.join(tmpDir, '.cursorrules'), 'utf8');
    expect(cursor).toContain('Canonical Kernel Governance');
    expect(cursor).toContain('.agent/rules/kernel.md');
    expect(cursor).not.toContain('STALE_CONTENT_SHOULD_BE_OVERWRITTEN');
    expect(fs.existsSync(path.join(tmpDir, '.windsurfrules'))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, 'AGENTS.md'))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, '.claude', 'CLAUDE.md'))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, '.github', 'copilot-instructions.md'))).toBe(true);

    const geminiSettings = JSON.parse(
      fs.readFileSync(path.join(tmpDir, '.gemini', 'settings.json'), 'utf8'),
    );
    expect(geminiSettings.rules[0].path).toBe('../.agent/rules/kernel.md');

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('sdd.js avoids Task 1 vs Task 10 prefix bug, supports scratchpad, and honors --quiet', async () => {
    const tmpSub = fs.mkdtempSync(path.join(REPO_ROOT, '.tmp-sdd-6d-'));
    try {
      const planFile = path.join(tmpSub, 'plan.md');
      fs.writeFileSync(
        planFile,
        [
          '# Plan',
          '',
          '### Task 10: Later Deployment Task',
          '- deploy prod',
          '',
          '### Task 1: Initial Setup',
          '- create config',
          '',
          '### Task 2: Next Step',
          '- verify',
          '',
        ].join('\n'),
        'utf8',
      );

      const out1 = path.join(tmpSub, 'task-1.md');
      sddBrief(planFile, 1, out1);
      const brief1 = fs.readFileSync(out1, 'utf8');
      expect(brief1).toContain('Task 1: Initial Setup');
      expect(brief1).not.toContain('Task 10: Later Deployment Task');

      const outSp = path.join(tmpSub, 'task-1-sp.md');
      sddScratchpad(planFile, 1, outSp);
      expect(fs.readFileSync(outSp, 'utf8')).toContain('# Scratchpad - Task 1');
      expect(() => sddScratchpad(planFile, 1, '../../outside-repo.md')).toThrow(/security|escapes|outside/i);

      const stdoutSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      try {
        await cmdSdd(
          { quiet: true, plan: planFile, task: '1', out: path.join(tmpSub, 'quiet-sp.md') },
          ['node', 'tk', 'sdd', 'scratchpad', '--quiet'],
          true,
        );
        expect(stdoutSpy).not.toHaveBeenCalled();
        expect(fs.existsSync(path.join(tmpSub, 'quiet-sp.md'))).toBe(true);
      } finally {
        stdoutSpy.mockRestore();
      }
    } finally {
      fs.rmSync(tmpSub, { recursive: true, force: true });
    }
  });
});

describe('Stage 6C & Stage 6D Native Binary Parity & Quarantine Certification', () => {
  const nativeBin = findNativeBinary();
  const maybeTest = nativeBin ? test : test.skip;

  maybeTest('Native memory enforces quarantine on mutations and allows read-only stats/get/no-access-stats', () => {
    const tmpDir = makeTempDir('tk-native-mem-quar-');
    const agentDir = path.join(tmpDir, '.agent');
    const memDir = path.join(agentDir, 'history', 'memory');
    fs.mkdirSync(memDir, { recursive: true });

    memoryStore(agentDir, 'semantic', 'Database pooling rule for postgres', ['db', 'pool']);
    const beforeBytes = fs.readFileSync(path.join(memDir, '.memory.idx'), 'utf8');

    // Mutating operations MUST fail closed even if legacy TRIBUNAL_ALLOW_UNSAFE_NATIVE_MEMORY=1 is set
    for (const subArgs of [
      ['memory', '--path', tmpDir, 'store', '--type', 'semantic', '--content', 'blocked'],
      ['memory', '--path', tmpDir, 'recall', '--query', 'postgres'],
      ['memory', '--path', tmpDir, 'gc'],
      ['memory', '--path', tmpDir, 'delete', '--id', '1'],
      ['memory', '--path', tmpDir, 'clear-working'],
      ['memory', '--path', tmpDir, 'export'],
    ]) {
      const resBlocked = runNative(nativeBin, subArgs, { allowUnsafeMemory: false });
      expect(resBlocked.status).not.toBe(0);

      const resEnvRejected = runNative(nativeBin, subArgs, { allowUnsafeMemory: true });
      expect(resEnvRejected.status).not.toBe(0);
    }
    expect(fs.readFileSync(path.join(memDir, '.memory.idx'), 'utf8')).toBe(beforeBytes);

    // Read-only stats, get, and recall --no-access-stats MUST succeed without mutating .memory.idx
    const statsRes = runNative(nativeBin, ['memory', '--path', tmpDir, 'stats']);
    expect(statsRes.status).toBe(0);
    expect(JSON.parse(statsRes.stdout).total).toBe(1);

    const getRes = runNative(nativeBin, ['memory', '--path', tmpDir, 'get', '--id', '1']);
    expect(getRes.status).toBe(0);
    expect(JSON.parse(getRes.stdout).entry.content).toContain('Database pooling rule');

    const roRecall = runNative(nativeBin, [
      'memory',
      '--path',
      tmpDir,
      'recall',
      '--query',
      'postgres',
      '--no-access-stats',
    ]);
    expect(roRecall.status).toBe(0);
    expect(JSON.parse(roRecall.stdout).count).toBe(1);
    expect(fs.readFileSync(path.join(memDir, '.memory.idx'), 'utf8')).toBe(beforeBytes);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  maybeTest('Native memory matches JS recall ordering, session isolation, additive schema, and tombstones', () => {
    const tmpDir = makeTempDir('tk-native-mem-par-');
    const agentDir = path.join(tmpDir, '.agent');
    const memDir = path.join(agentDir, 'history', 'memory');
    fs.mkdirSync(memDir, { recursive: true });

    // Seed JS-canonical entries with additive fields, omitted last_accessed, custom source, and numeric/string relations
    const idxPayload = {
      version: 1,
      next_id: 5,
      extra_root_meta: 'preserved',
      entries: [
        {
          id: 1,
          memory_type: 'semantic',
          content: 'Database pool configuration alpha',
          tags: ['guide'],
          created_at: '2026-01-01T00:00:00.000Z',
          source: 'audit_pipeline',
          priority: 1.5,
          trust_tier: 'UNVERIFIED_ADVISORY',
          authoritative: false,
          relations: [2, '4'],
          custom_ext: { kept: true },
        },
        {
          id: 2,
          memory_type: 'semantic',
          content: 'Database pool configuration alpha',
          tags: ['guide'],
          created_at: '2026-01-01T00:00:00.000Z',
          source: 'manual',
          priority: 1.5,
        },
        {
          id: 3,
          memory_type: 'working',
          content: 'Working session secret A',
          tags: ['guide'],
          created_at: '2026-01-01T00:00:00.000Z',
          source: 'session',
          session_id: 'sess-a',
        },
        {
          id: 4,
          memory_type: 'working',
          content: 'Working session secret B',
          tags: ['guide'],
          created_at: '2026-01-01T00:00:00.000Z',
          source: 'session',
          session_id: 'sess-b',
        },
      ],
    };
    fs.writeFileSync(path.join(memDir, '.memory.idx'), JSON.stringify(idxPayload, null, 2), 'utf8');

    const jsRes = memoryRecall(agentDir, 'guide', 2000, { sessionId: 'sess-a', updateAccessStats: false });
    const rustOut = runNative(nativeBin, [
      'memory',
      '--path',
      tmpDir,
      'recall',
      '--query',
      'guide',
      '--session-id',
      'sess-a',
      '--no-access-stats',
    ]);
    expect(rustOut.status).toBe(0);
    const rustParsed = JSON.parse(rustOut.stdout);
    expect(rustParsed.entries.map(e => e.id)).toEqual(jsRes.results.map(e => e.id));
    expect(rustParsed.entries.map(e => e.id)).not.toContain(4);

    // RC Rust binary rejects legacy TRIBUNAL_ALLOW_UNSAFE_NATIVE_MEMORY=1 fail-closed on writes
    const delOut = runNative(nativeBin, ['memory', '--path', tmpDir, 'delete', '--id', '2'], {
      allowUnsafeMemory: true,
    });
    expect(delOut.status).not.toBe(0);

    const cwOut = runNative(nativeBin, ['memory', '--path', tmpDir, 'clear-working'], {
      allowUnsafeMemory: true,
    });
    expect(cwOut.status).not.toBe(0);

    // JS authoritative memory.js owns writes, preserves additive schema & creates tombstones
    expect(memoryDelete(agentDir, 2)).toBe(true);
    const savedIdx = JSON.parse(fs.readFileSync(path.join(memDir, '.memory.idx'), 'utf8'));
    expect(savedIdx.extra_root_meta).toBe('preserved');
    expect(savedIdx.entries.find(e => e.id === 1).custom_ext).toEqual({ kept: true });
    expect(savedIdx.entries.find(e => e.id === 1).source).toBe('audit_pipeline');

    const cleared = memoryClearWorking(agentDir);
    expect(cleared).toBe(2);
    const tombs = JSON.parse(fs.readFileSync(path.join(memDir, '.memory.tombstones.json'), 'utf8'));
    expect(tombs.tombstones.map(t => t.id)).toEqual([2, 3, 4]);

    // Corrupt .memory.idx fails closed without mutating corrupt bytes
    fs.writeFileSync(path.join(memDir, '.memory.idx'), '{corrupt json!!!', 'utf8');
    const badRes = runNative(nativeBin, ['memory', '--path', tmpDir, 'stats']);
    expect(badRes.status).not.toBe(0);
    expect(fs.readFileSync(path.join(memDir, '.memory.idx'), 'utf8')).toBe('{corrupt json!!!');

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  maybeTest('Native Stage 6D governance fail-closed guards (impact-tier, dag, sdd, pollinate, purge, hook, uninstall, init)', () => {
    const tmpDir = makeTempDir('tk-native-6d-');

    // impact-tier: empty context fail-closed, zero-width evasion & diff secret escalation
    const itEmpty = runNative(nativeBin, ['impact-tier']);
    expect(itEmpty.status).toBe(0);
    expect(JSON.parse(itEmpty.stdout).tier).toBe(3);

    const itZw = runNative(nativeBin, [
      'impact-tier',
      '--files',
      'src/au\u200Bth/login.ts',
      '--lines',
      '4',
      '--task',
      'fix',
    ]);
    expect(itZw.status).toBe(0);
    expect(JSON.parse(itZw.stdout).tier).toBe(3);

    const itDiff = runNative(nativeBin, [
      'impact-tier',
      '--files',
      'docs/readme.md',
      '--diff',
      '+api_key = "super_secret_token_value"',
    ]);
    expect(itDiff.status).toBe(0);
    expect(JSON.parse(itDiff.stdout).tier).toBe(3);

    // dag-schedule rejects empty task ID
    const dagEmpty = runNative(nativeBin, ['dag-schedule', '--tasks', '[{"id":"","dependencies":[]}]']);
    expect(dagEmpty.status).not.toBe(0);

    // hook & uninstall fail closed non-zero
    expect(runNative(nativeBin, ['hook', tmpDir]).status).not.toBe(0);
    expect(runNative(nativeBin, ['uninstall', tmpDir]).status).not.toBe(0);

    // sdd rejects out-of-repo plan_dir fallback & honors --quiet on scratchpad
    const outsidePlan = path.join(tmpDir, 'outside-plan.md');
    const outsideBrief = path.join(tmpDir, 'outside-brief.md');
    fs.writeFileSync(outsidePlan, '# Plan\n### Task 1: Demo\nBody\n', 'utf8');
    const sddReject = runNative(nativeBin, [
      'sdd',
      'brief',
      '--plan',
      outsidePlan,
      '--task',
      '1',
      '--out',
      outsideBrief,
    ]);
    expect(sddReject.status).not.toBe(0);
    expect(fs.existsSync(outsideBrief)).toBe(false);

    // pollinate & purge reject outside .agent/skills paths
    expect(runNative(nativeBin, ['pollinate', '--skills-dir', tmpDir, '--dry-run']).status).not.toBe(0);
    expect(runNative(nativeBin, ['purge', '--skills-dir', tmpDir, '--dry-run']).status).not.toBe(0);

    // init excludes runtime/secret artifacts & preserves custom files under --force
    const srcAgent = path.join(tmpDir, 'src-agent');
    fs.mkdirSync(path.join(srcAgent, 'rules'), { recursive: true });
    fs.mkdirSync(path.join(srcAgent, 'agents'), { recursive: true });
    fs.mkdirSync(path.join(srcAgent, 'history'), { recursive: true });
    fs.mkdirSync(path.join(srcAgent, 'evidence'), { recursive: true });
    fs.writeFileSync(path.join(srcAgent, 'rules', 'kernel.md'), 'Kernel Rules\n', 'utf8');
    fs.writeFileSync(path.join(srcAgent, 'agents', 'core.md'), '# Core\n', 'utf8');
    fs.writeFileSync(path.join(srcAgent, 'history', 'leak.txt'), 'SECRET\n', 'utf8');
    fs.writeFileSync(path.join(srcAgent, 'evidence', 'secret.key'), 'KEY\n', 'utf8');
    fs.writeFileSync(path.join(srcAgent, '.custody_key.hex'), 'CUSTODY\n', 'utf8');

    const destProject = path.join(tmpDir, 'dest-project');
    fs.mkdirSync(destProject, { recursive: true });
    const init1 = runNative(nativeBin, ['init', destProject, '--source-dir', srcAgent, '--quiet']);
    expect(init1.status).toBe(0);
    expect(fs.existsSync(path.join(destProject, '.agent', 'history', 'leak.txt'))).toBe(false);
    expect(fs.existsSync(path.join(destProject, '.agent', 'evidence'))).toBe(false);
    expect(fs.existsSync(path.join(destProject, '.agent', '.custody_key.hex'))).toBe(false);

    // Custom user agent added inside .agent/agents/ survives init --force
    fs.writeFileSync(path.join(destProject, '.agent', 'agents', 'my-custom.md'), '# Custom\n', 'utf8');
    const initForce = runNative(nativeBin, [
      'init',
      destProject,
      '--force',
      '--source-dir',
      srcAgent,
      '--quiet',
    ]);
    expect(initForce.status).toBe(0);
    expect(fs.existsSync(path.join(destProject, '.agent', 'agents', 'my-custom.md'))).toBe(true);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
