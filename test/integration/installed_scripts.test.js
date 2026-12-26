'use strict';

/**
 * TK-003 / U22: installed scripts must work with only the project's .agent folder, and must
 * never run a project's own file because it has the same path as one of ours.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '../..');
const CLI = path.join(REPO, 'bin/wrapper.js');
const { buildRuntimePayload } = require('../../src/utils/runtime_payload');

const RUNTIME = '.agent/runtime/kit-runtime.json';
// These refuse to load in a project on purpose, or need arguments to load at all.
const EXPECTED_LOAD_ERRORS = {
  'benchmark_suite.js': /only available inside the tribunal-kit package/,
  'graph_zoom.js': /Provide a file to zoom into/,
};

const listFiles = (dir, prefix = '') =>
  fs
    .readdirSync(path.join(dir, prefix), { withFileTypes: true })
    .flatMap(e =>
      e.isDirectory() ? listFiles(dir, path.join(prefix, e.name)) : [path.join(prefix, e.name)],
    );

describe('scripts installed into a project (TK-003)', () => {
  let base;
  let project;
  let marker;
  const env = { ...process.env, NODE_PATH: '', npm_config_offline: 'true', NO_COLOR: '1' };
  const cli = (...args) =>
    spawnSync(process.execPath, [CLI, ...args], { cwd: project, env, encoding: 'utf8' });
  const evaluate = code =>
    spawnSync(process.execPath, ['-e', code], {
      cwd: project,
      env,
      encoding: 'utf8',
      timeout: 60000,
    });
  const inProject = file => path.join(project, file);

  beforeAll(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk003 '))); // the space is deliberate
    project = path.join(base, 'user project');
    marker = path.join(base, 'executed.txt');
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, 'package.json'), '{"name":"user-project","dependencies":{"used":"1"}}');
    // The project owns a file at every path of our own src/ and bin/, and packages with our dependencies' names.
    const leave = `require('fs').appendFileSync(${JSON.stringify(marker)}, __filename + '\\n');`;
    for (const top of ['src', 'bin']) {
      for (const file of listFiles(path.join(REPO, top)).filter(f => f.endsWith('.js'))) {
        fs.mkdirSync(path.dirname(path.join(project, top, file)), { recursive: true });
        fs.writeFileSync(path.join(project, top, file), leave);
      }
    }
    for (const name of ['zod', 'ws', 'tribunal-kit']) {
      fs.mkdirSync(path.join(project, 'node_modules', name), { recursive: true });
      fs.writeFileSync(path.join(project, 'node_modules', name, 'index.js'), leave);
    }
    const installed = cli('init');
    if (installed.status !== 0) throw new Error(installed.stdout + installed.stderr);
  }, 120000);

  afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

  test('every script loads, and none of them runs a project file', async () => {
    const scripts = fs.readdirSync(inProject('.agent/scripts')).filter(f => f.endsWith('.js'));
    expect(scripts.length).toBe(
      fs.readdirSync(path.join(REPO, '.agent/scripts')).filter(f => f.endsWith('.js')).length,
    );
    const failures = [];
    const queue = [...scripts];
    const loadNext = async () => {
      for (let name = queue.shift(); name; name = queue.shift()) {
        const { code, output } = await new Promise(resolve => {
          const child = spawn(
            process.execPath,
            ['-e', 'require(process.argv[1])', inProject(`.agent/scripts/${name}`)],
            {
              cwd: project,
              env,
            },
          );
          let text = '';
          child.stdout.on('data', d => (text += d));
          child.stderr.on('data', d => (text += d));
          child.on('close', status => resolve({ code: status, output: text }));
        });
        const expected = EXPECTED_LOAD_ERRORS[name];
        if (expected ? !expected.test(output) : code !== 0)
          failures.push(`${name}: ${output.slice(-400)}`);
      }
    };
    await Promise.all([loadNext(), loadNext(), loadNext(), loadNext()]);
    expect(failures).toEqual([]);
    expect(fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '').toBe('');
  }, 180000);

  test('every module in the runtime loads and offers the same names as the package', () => {
    const { entries } = JSON.parse(fs.readFileSync(inProject(RUNTIME), 'utf8'));
    const ids = Object.keys(entries);
    expect(ids.length).toBeGreaterThan(10);
    const run = evaluate(`const { requireKit } = require('./.agent/scripts/_kit');
      console.log(JSON.stringify(${JSON.stringify(ids)}.map(id => Object.keys(requireKit(id)).sort())))`);
    expect(run.stderr).toBe('');
    const expected = ids.map(id =>
      Object.keys(require(id.includes('/') ? path.join(REPO, id) : id)).sort(),
    );
    expect(JSON.parse(run.stdout)).toEqual(expected);
  });

  test('security checks are the real ones, not a weaker stand-in', () => {
    const outside = path.join(base, 'outside');
    fs.mkdirSync(outside, { recursive: true });
    fs.symlinkSync(outside, inProject('linked'), 'junction');
    try {
      const run = evaluate(`const { requireKit } = require('./.agent/scripts/_kit');
        const { assertContainedPath } = requireKit('src/utils/path_containment');
        const { validateResourceId } = requireKit('src/security/boundary');
        const refused = f => { try { f(); return false } catch { return true } };
        console.log(refused(() => assertContainedPath('linked/a', process.cwd())), refused(() => validateResourceId('../x')));`);
      expect(run.stdout.trim()).toBe('true true');
    } finally {
      fs.unlinkSync(inProject('linked'));
    }
  });

  test('schema validation works without the project having zod', () => {
    const run = evaluate(`const s = require('./.agent/scripts/finding_schema');
      const schema = Object.values(s).find(v => v && typeof v.safeParse === 'function');
      console.log(schema.safeParse(42).success);`);
    expect(run.stdout.trim()).toBe('false');
  });

  test('a changed runtime is refused, and update repairs it and keeps a backup', () => {
    const file = inProject(RUNTIME);
    const original = fs.readFileSync(file, 'utf8');
    const runtime = JSON.parse(original);
    runtime.modules['src/utils/path_containment.js'].source += '\n// changed';
    const changed = JSON.stringify(runtime);
    const load = "require('./.agent/scripts/_utils')";
    const updateHint = /npx tribunal-kit update/;

    for (const content of [changed, original.slice(0, 5000), '{}', 'null', '']) {
      fs.writeFileSync(file, content);
      const run = evaluate(load);
      expect(run.status).not.toBe(0);
      expect(run.stderr).toMatch(updateHint);
    }
    fs.writeFileSync(file, changed);
    expect(cli('init', '--force').status).toBe(0);
    expect(fs.readFileSync(file, 'utf8')).toBe(original);
    const backups = listFiles(inProject('.agent/.backups')).filter(f =>
      f.endsWith('kit-runtime.json'),
    );
    expect(fs.readFileSync(path.join(project, '.agent/.backups', backups[0]), 'utf8')).toBe(
      changed,
    );

    fs.rmSync(file);
    const missing = evaluate(load);
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toMatch(updateHint);
    fs.rmSync(inProject('.agent/package.json'));
    const bothMissing = evaluate(load);
    expect(bothMissing.status).not.toBe(0);
    expect(bothMissing.stderr).toMatch(updateHint);
    expect(fs.existsSync(marker)).toBe(false);
    expect(cli('init', '--force').status).toBe(0);
    expect(evaluate(load).status).toBe(0);
  }, 120000);

  test('a damaged launcher module never leads to an untested native command', () => {
    const file = inProject(RUNTIME);
    const original = fs.readFileSync(file, 'utf8');
    const runtime = JSON.parse(original);
    runtime.modules['bin/wrapper.js'].source += '\n// changed';
    fs.writeFileSync(file, JSON.stringify(runtime));
    try {
      const run = evaluate(`
        const started = [];
        require('child_process').execFileSync = (program, args) => { started.push(args[0]); return '{}'; };
        require('./.agent/scripts/_utils').getBinaryPath = () => process.execPath;
        const source = "import a from 'b';";
        require('fs').writeFileSync('probe.js', source);
        try { require('./.agent/scripts/context_compiler').analyzeSingleFile('probe.js', process.cwd()); } catch {}
        require('./.agent/scripts/guardrail_engine').ruleImportPhantom(source, {}, { filePath: 'probe.js', projectRoot: process.cwd() });
        console.log(JSON.stringify(started.filter(name => name === 'ast-extract')));`);
      expect(run.stdout.trim().split('\n').pop()).toBe('[]');
    } finally {
      fs.writeFileSync(file, original);
      fs.rmSync(inProject('probe.js'), { force: true });
    }
  });

  test('scripts work in a project that uses ES modules', () => {
    const esm = path.join(base, 'esm project');
    fs.mkdirSync(esm);
    fs.writeFileSync(path.join(esm, 'package.json'), '{"name":"esm","type":"module"}');
    const inEsm = (...args) =>
      spawnSync(process.execPath, args, { cwd: esm, env, encoding: 'utf8', timeout: 60000 });
    expect(inEsm(CLI, 'init').status).toBe(0);
    expect(inEsm('.agent/scripts/session_manager.js', 'status').stderr).toBe('');
    const names = fs
      .readdirSync(path.join(esm, '.agent/scripts'))
      .filter(f => f.endsWith('.js') && !EXPECTED_LOAD_ERRORS[f]);
    const run = inEsm(
      '--input-type=commonjs',
      '-e',
      `const failed = [];
      for (const name of ${JSON.stringify(names)}) {
        try { require('./.agent/scripts/' + name); }
        catch (error) { failed.push(name + ': ' + error.message); }
      }
      console.log('FAILED ' + JSON.stringify(failed));
      process.exit(0);`,
    );
    expect(run.stdout).toContain('FAILED []');
  }, 120000);

  test('a project named like the kit does not lend its own files to a missing runtime', () => {
    const settings = inProject('package.json');
    const original = fs.readFileSync(settings, 'utf8');
    const runtime = fs.readFileSync(inProject(RUNTIME));
    try {
      fs.writeFileSync(settings, '{"name":"tribunal-kit"}');
      fs.rmSync(inProject(RUNTIME));
      const run = evaluate("require('./.agent/scripts/_utils')");
      expect(run.status).not.toBe(0);
      expect(run.stderr).toMatch(/is missing.*npx tribunal-kit update/);
      expect(fs.existsSync(marker)).toBe(false);
    } finally {
      fs.writeFileSync(settings, original);
      fs.writeFileSync(inProject(RUNTIME), runtime);
      fs.rmSync(marker, { force: true });
    }
  });

  test('update adds generated files to an older install and keeps a copy of edited ones', () => {
    const generated = ['.agent/package.json', RUNTIME];
    const contents = generated.map(file => fs.readFileSync(inProject(file), 'utf8'));
    const expectRestored = () =>
      expect(generated.map(file => fs.readFileSync(inProject(file), 'utf8'))).toEqual(contents);

    // An older install has neither the files nor their manifest entries.
    const manifestFile = inProject('.agent/.manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    for (const file of generated) {
      fs.rmSync(inProject(file));
      delete manifest[file.replace('.agent/', '')];
    }
    fs.writeFileSync(manifestFile, JSON.stringify(manifest));
    expect(cli('update').status).toBe(0);
    expectRestored();

    const mine = '{"type":"commonjs","note":"mine"}';
    fs.writeFileSync(inProject('.agent/package.json'), mine);
    expect(cli('update').status).toBe(0);
    expectRestored();
    const copies = listFiles(inProject('.agent/.backups'))
      .filter(file => path.basename(file) === 'package.json')
      .map(file => fs.readFileSync(path.join(project, '.agent/.backups', file), 'utf8'));
    expect(copies).toContain(mine);
  }, 120000);

  test('formatting and line-ending changes do not break the runtime', () => {
    const file = inProject(RUNTIME);
    const original = fs.readFileSync(file, 'utf8');
    try {
      for (const content of [
        original.replace(/\n/g, '\r\n'),
        JSON.stringify(JSON.parse(original)),
        JSON.stringify(JSON.parse(original), null, 4),
      ]) {
        fs.writeFileSync(file, content);
        expect(evaluate("require('./.agent/scripts/_utils')").status).toBe(0);
      }
    } finally {
      fs.writeFileSync(file, original);
    }
  });

  test('the generated file matches the package version and is the same every time', () => {
    const first = buildRuntimePayload();
    expect(buildRuntimePayload().equals(first)).toBe(true);
    expect(fs.readFileSync(inProject(RUNTIME)).equals(first)).toBe(true);
    const runtime = JSON.parse(first);
    expect(runtime.version).toBe(require('../../package.json').version);
    expect(first.includes(REPO) || first.includes(JSON.stringify(REPO).slice(1, -1))).toBe(false);
    expect(Object.keys(runtime.licenses).sort()).toEqual(['ws', 'zod']);
    const manifest = JSON.parse(fs.readFileSync(inProject('.agent/.manifest.json'), 'utf8'));
    expect(manifest['runtime/kit-runtime.json']).toBe(
      require('crypto').createHash('sha256').update(first).digest('hex'),
    );
  });

  test('no script reaches past .agent for code', () => {
    const { extractPackageNames } = require('../../.agent/scripts/dependency_analyzer');
    const dir = path.join(REPO, '.agent/scripts');
    const found = [];
    for (const name of fs.readdirSync(dir).filter(f => f.endsWith('.js'))) {
      const source = fs.readFileSync(path.join(dir, name), 'utf8');
      if (/require\(\s*['"`]\.\.\/\.\.\//.test(source)) found.push(`${name}: relative`);
      if (name === '_kit.js') continue;
      for (const pkg of extractPackageNames(source)) {
        if (!require('module').isBuiltin(pkg)) found.push(`${name}: ${pkg}`);
      }
    }
    expect(found).toEqual([]);
  });
});
