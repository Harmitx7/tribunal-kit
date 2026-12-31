'use strict';

/**
 * What a person approved in the plan must reach the builder, and the validation that the
 * /pipeline workflow documents must really run.
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ENGINE = path.resolve(__dirname, '../../.agent/scripts/pipeline_engine.js');
const { buildPhase, PLAN_FIELDS } = require(ENGINE);

const BAD_CODE = 'const password = "hunter2hunter2";\neval(input);\n';

describe('pipeline_engine: handoff from the plan to the builder', () => {
  let workspace;
  let outside;

  const run = (...args) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [ENGINE, ...args], {
      cwd: workspace,
      encoding: 'utf8',
    });
    return { status, output: stdout + stderr };
  };
  const write = (file, content) => {
    const target = path.join(workspace, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, typeof content === 'string' ? content : JSON.stringify(content));
  };
  const spec = extra => ({ task_type: 'general', stack: [], spec: 'Add a phone field', ...extra });
  const build = (...args) => run('--phase', 'build', '--output', 'prompt', ...args);

  beforeEach(() => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-pipeline-'));
    outside = `${workspace}-outside.txt`;
    fs.mkdirSync(path.join(workspace, '.agent/skills'), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(outside, { force: true });
  });

  test('validates a file without --task, as /pipeline documents it', () => {
    write('bad.js', BAD_CODE);
    write('good.js', "'use strict';\n\nmodule.exports = { answer: 42 };\n");

    const bad = run('--phase', 'validate', '--code', './bad.js');
    expect(bad.output).toContain('eval()');
    expect(bad.status).toBe(1);
    expect(run('--phase', 'validate', '--code', './good.js').status).toBe(0);
  });

  test('a validation without a file fails instead of showing the help', () => {
    expect(run('--phase', 'validate').status).toBe(1);
  });

  test('builds from the reviewed spec without --task', () => {
    write('spec.json', spec({ non_goals: ['Do not touch billing'] }));

    const { status, output } = build('--spec', 'spec.json');
    expect(output).toContain('Add a phone field');
    expect(output).toContain('Do not touch billing');
    expect(status).toBe(0);
  });

  test('gives every field of the plan to the builder', () => {
    const plan = Object.fromEntries(
      Object.keys(PLAN_FIELDS).map(field => [field, [`${field}-first`, `${field}-second`]]),
    );
    const { prompt } = buildPhase(spec(plan), path.join(workspace, '.agent'));
    for (const field of Object.keys(PLAN_FIELDS)) {
      expect(prompt).toContain(`- ${field}-first\n- ${field}-second`);
    }
  });

  test('keeps constraints from the engine and constraints written as sentences', () => {
    const agentDir = path.join(workspace, '.agent');
    const promptFor = constraints => buildPhase(spec({ constraints }), agentDir).prompt;
    expect(promptFor({ type_safe: true })).toContain('- type safe: true');
    expect(promptFor(['Keep Node 18'])).toContain('- Keep Node 18');
  });

  test('gives the builder the current content of the file that it changes', () => {
    write('src/form.js', 'const current = "content";\n');
    write('spec.json', spec({ target_file: 'src/form.js' }));

    expect(build('--spec', 'spec.json').output).toContain('const current = "content";');
    expect(build('--task', 'Add a phone', '--file', 'src/form.js').output).toContain(
      'const current = "content";',
    );
  });

  test('a new file has no current content', () => {
    const { status, output } = build('--task', 'Add a phone', '--file', 'src/new.js');
    expect(output).toContain('Target: src/new.js');
    expect(output).not.toContain('Current File Content');
    expect(status).toBe(0);
  });

  test('says where the rest of a long file is', () => {
    write('src/long.js', Array.from({ length: 250 }, (_, i) => `line(${i});`).join('\n'));

    const { output } = build('--task', 'Add a phone', '--file', 'src/long.js');
    expect(output).not.toContain('line(249);');
    expect(output).toMatch(/50 more lines.*src\/long\.js/);
  });

  test('never reads a file outside the workspace', () => {
    fs.writeFileSync(outside, 'private-content');
    write('spec.json', spec({ target_file: `../${path.basename(outside)}` }));

    for (const { status, output } of [
      build('--spec', 'spec.json'),
      build('--task', 'Read it', '--file', outside),
    ]) {
      expect(output).not.toContain('private-content');
      expect(status).toBe(1);
    }
  });
});
