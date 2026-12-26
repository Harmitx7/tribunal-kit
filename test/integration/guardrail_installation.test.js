'use strict';

/**
 * U43 / U14: the guardrail may only pass when the governance files of the installed profile
 * are really there. All four ways to run it must agree.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '../..');
const CLI = path.join(REPO, 'bin/wrapper.js');
const ENGINE = '.agent/scripts/guardrail_engine.js';
const RULES = ['GEMINI.md', 'GEMINI_PLANNER.md', 'kernel.md'].map(f => `.agent/rules/${f}`);
const PROFILE = '.agent/runtime/payload.json';
const MANIFEST = '.agent/.manifest.json';
const AGENT = '.agent/agents/backend-specialist.md';

const env = { ...process.env, NO_COLOR: '1', TK_SKIP_UPDATE_CHECK: '1' };
const node = (cwd, ...args) => {
  const run = spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 60000 });
  if (run.error) throw run.error;
  return run;
};
const tk = (cwd, ...args) => node(cwd, CLI, ...args);

/** The same without waiting. The four checks only read the project, apart from a report file. */
const start = (cwd, ...args) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, env, timeout: 60000 });
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', text => (stdout += text));
    child.stderr.resume();
    child.on('error', reject);
    child.on('close', status => resolve({ status, stdout }));
  });

/** Runs every entry point and returns their exit codes with the critical rules they report. */
async function verdicts(project) {
  const [quiet, json, scan, scanJson] = await Promise.all([
    start(project, CLI, 'guardrail', '--quiet'),
    start(project, CLI, 'guardrail', '--json'),
    start(project, ENGINE, '--scan'),
    start(project, ENGINE, '--scan', '--json'),
  ]);
  const parse = text => JSON.parse(text.slice(text.search(/^[[{]/m)));
  const critical = results => [
    ...new Set(
      results.flatMap(r => r.violations.filter(v => v.severity === 'critical').map(v => v.rule)),
    ),
  ];
  const report = parse(json.stdout);
  return {
    exits: [quiet, json, scan, scanJson].map(run => run.status),
    report,
    rules: critical(report.results).sort(),
    scriptRules: critical(parse(scanJson.stdout)).sort(),
  };
}

describe('guardrail verdict on installed projects', () => {
  let base;
  const projects = {};

  beforeAll(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'tk guardrail '));
    for (const [name, args] of [
      ['standard', []],
      ['minimal', ['--minimal']],
    ]) {
      projects[name] = path.join(base, name);
      fs.mkdirSync(projects[name]);
      const run = tk(projects[name], 'init', '--quiet', ...args);
      if (run.status !== 0) throw new Error(run.stdout + run.stderr);
    }
  }, 120000);

  afterAll(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

  /** Applies a change, runs the check, and puts the project back. */
  async function withChange(project, change, check) {
    const saved = path.join(base, 'saved');
    const agent = path.join(project, '.agent');
    for (const part of ['rules', 'agents', 'runtime', 'scripts', '.manifest.json']) {
      fs.cpSync(path.join(agent, part), path.join(saved, part), { recursive: true });
    }
    try {
      change(rel => path.join(project, rel));
      check(await verdicts(project));
    } finally {
      for (const part of fs.readdirSync(saved)) {
        fs.rmSync(path.join(agent, part), { recursive: true, force: true });
        fs.cpSync(path.join(saved, part), path.join(agent, part), { recursive: true });
      }
      fs.rmSync(path.join(agent, '.install-incomplete'), { force: true });
      fs.rmSync(saved, { recursive: true });
    }
  }

  test.each(['standard', 'minimal'])(
    'a complete %s installation passes everywhere',
    async name => {
      const { exits, report, rules } = await verdicts(projects[name]);
      expect(rules).toEqual([]);
      expect(exits).toEqual([0, 0, 0, 0]);
      expect(JSON.stringify(report.results)).not.toContain('file-modified');
      expect(report.verdict).toBe('PASSED');
      expect(report.profile).toBe(name);
    },
    60000,
  );

  test('a minimal installation is not told that its reviewer counts are wrong', async () => {
    const { report } = await verdicts(projects.minimal);
    // Its texts describe the complete kit, so claims are compared with that total.
    const { crawlAgents } = require('../../.agent/scripts/integrity_manifest');
    const total = crawlAgents(path.join(REPO, '.agent')).reviewer_count;
    const installed = report.manifest_summary.reviewers;
    expect(installed).toBeLessThan(total);
    const said = JSON.stringify(report.results);
    expect(said).not.toContain(`Claims ${total} reviewers`);
    expect(said).not.toContain(`manifest reports ${installed}"`);
    expect(said).not.toContain('numeric-consistency');
  });

  const edit = (file, change) => p => {
    const data = JSON.parse(fs.readFileSync(p(file), 'utf8'));
    change(data);
    fs.writeFileSync(p(file), JSON.stringify(data));
  };
  const broken = [
    ['all rules deleted', p => RULES.forEach(f => fs.rmSync(p(f))), 'rule-missing'],
    [
      'the rules folder deleted',
      p => fs.rmSync(p('.agent/rules'), { recursive: true }),
      'rule-missing',
    ],
    ...RULES.map(f => [`${path.basename(f)} deleted`, p => fs.rmSync(p(f)), 'rule-missing']),
    ['an empty rule', p => fs.writeFileSync(p(RULES[0]), ''), 'rule-empty'],
    ['a rule with only white space', p => fs.writeFileSync(p(RULES[2]), ' \r\n\t\n'), 'rule-empty'],
    ['a rule replaced by other text', p => fs.writeFileSync(p(RULES[0]), 'x\n'), 'rule-malformed'],
    [
      'a rule that lost sections',
      p => {
        const text = fs.readFileSync(p(RULES[0]), 'utf8');
        fs.writeFileSync(p(RULES[0]), text.slice(0, text.length / 2));
      },
      'rule-malformed',
    ],
    [
      'a rule that lost one heading, but hardly any text',
      p => {
        const text = fs.readFileSync(p(RULES[0]), 'utf8');
        fs.writeFileSync(p(RULES[0]), text.replace(/^## .*$/m, 'no heading'));
      },
      'rule-malformed',
    ],
    [
      'a rule with a NUL character',
      p => fs.appendFileSync(p(RULES[2]), 'a\0b\n'),
      'rule-malformed',
    ],
    [
      'a rule with only its headings left',
      p => {
        const text = fs.readFileSync(p(RULES[1]), 'utf8');
        fs.writeFileSync(p(RULES[1]), text.match(/^#{1,3} .*$/gm).join('\n'));
      },
      'rule-malformed',
    ],
    [
      'a rule that is not text',
      p => fs.appendFileSync(p(RULES[2]), Buffer.from([0xff, 0xfe, 0])),
      'rule-malformed',
    ],
    [
      'a folder in place of a rule',
      p => {
        fs.rmSync(p(RULES[0]));
        fs.mkdirSync(p(RULES[0]));
      },
      'file-unreadable',
    ],
    ['no manifest', p => fs.rmSync(p(MANIFEST)), 'manifest-missing'],
    ['a manifest that is not JSON', p => fs.writeFileSync(p(MANIFEST), '{'), 'manifest-invalid'],
    ['a manifest that is a list', p => fs.writeFileSync(p(MANIFEST), '[]'), 'manifest-invalid'],
    [
      'a manifest without the rules',
      edit(MANIFEST, m => delete m['rules/GEMINI.md']),
      'manifest-invalid',
    ],
    ['no profile record', p => fs.rmSync(p(PROFILE)), 'manifest-missing'],
    [
      'a profile record that is not JSON',
      p => fs.writeFileSync(p(PROFILE), 'x'),
      'manifest-invalid',
    ],
    [
      'a profile record of another installation',
      edit(PROFILE, d => (d.version = '0.0.1')),
      'manifest-invalid',
    ],
    [
      'an installation that did not finish',
      p => fs.writeFileSync(p('.agent/.install-incomplete'), ''),
      'installation-incomplete',
    ],
    ['an agent missing', p => fs.rmSync(p(AGENT)), 'file-missing'],
    ['an empty agent', p => fs.writeFileSync(p(AGENT), ''), 'file-empty'],
    ['an agent with only white space', p => fs.writeFileSync(p(AGENT), '\r\n \n'), 'file-empty'],
    [
      'a folder in place of an agent',
      p => {
        fs.rmSync(p(AGENT));
        fs.mkdirSync(p(AGENT));
      },
      'file-unreadable',
    ],
    [
      'an enforcement script missing',
      p => fs.rmSync(p('.agent/scripts/security_scan.js')),
      'file-missing',
    ],
    [
      'a reference to an agent that does not exist',
      p => fs.appendFileSync(p(AGENT), '\nsee agents/not-there.md\n'),
      'file-exists',
    ],
  ];
  test.each(['standard', 'minimal'])(
    '%s: no broken state passes, in any entry point',
    async name => {
      const wrong = [];
      for (const [label, change, rule] of broken) {
        await withChange(projects[name], change, ({ exits, report, rules, scriptRules }) => {
          const found = {
            exits: exits.join(),
            verdict: report.verdict,
            cli: rules.includes(rule),
            script: scriptRules.includes(rule),
          };
          const expected = { exits: '1,1,1,1', verdict: 'FAILED', cli: true, script: true };
          if (JSON.stringify(found) !== JSON.stringify(expected))
            wrong.push([label, rule, found, rules]);
        });
      }
      expect(wrong).toEqual([]);
    },
    240000,
  );

  test('a profile that this version does not know is refused by name', async () => {
    await withChange(
      projects.standard,
      p => {
        edit(PROFILE, d => (d.profile = 'web'))(p);
        const hash = require('crypto')
          .createHash('sha256')
          .update(fs.readFileSync(p(PROFILE)))
          .digest('hex');
        edit(MANIFEST, m => (m['runtime/payload.json'] = hash))(p);
      },
      ({ exits, rules, report }) => {
        expect(exits).toEqual([1, 1, 1, 1]);
        expect(rules).toContain('profile-unsupported');
        expect(JSON.stringify(report.results)).toContain('web');
      },
    );
  });

  test('added text, other line endings and extra files do not fail the check', async () => {
    await withChange(
      projects.standard,
      p => {
        for (const f of [...RULES, PROFILE, AGENT]) {
          const text = fs.readFileSync(p(f), 'utf8').replace(/\r?\n/g, '\r\n');
          fs.writeFileSync(p(f), text);
        }
        const record = JSON.parse(fs.readFileSync(p(PROFILE), 'utf8'));
        fs.writeFileSync(p(PROFILE), `${JSON.stringify(record, null, 4)}\r\n`);
        fs.appendFileSync(p(RULES[0]), '\r\n## Our own section\r\nBe kind.\r\n');
        fs.writeFileSync(p('.agent/rules/ours.md'), '# Ours\n');
      },
      ({ exits, report }) => {
        expect(exits).toEqual([0, 0, 0, 0]);
        const changed = report.results
          .flatMap(r => r.violations)
          .filter(v => v.rule === 'rule-modified');
        expect(changed.map(v => v.location)).toContain('rules/GEMINI.md');
      },
    );
  });

  test('changed agents and scripts are named, other line endings are not a change', async () => {
    const script = '.agent/scripts/security_scan.js';
    const toCrlf = text => text.replace(/\r?\n/g, '\r\n');
    await withChange(
      projects.standard,
      p => {
        for (const file of ['.agent/agents/debugger.md', '.agent/scripts/_utils.js']) {
          const text = fs.readFileSync(p(file), 'utf8');
          const other = text.includes('\r\n') ? text.replace(/\r\n/g, '\n') : toCrlf(text);
          fs.writeFileSync(p(file), other);
        }
        fs.writeFileSync(p(script), 'process.exit(0);\n');
        fs.writeFileSync(p(AGENT), 'x\n');
      },
      ({ report }) => {
        const found = report.results.flatMap(r => r.violations);
        const changed = found.filter(v => v.rule === 'file-modified');
        expect(changed).toHaveLength(1);
        expect(changed[0].severity).toBe('warning');
        expect(changed[0].message).toMatch(/^2 installed agent or script file\(s\) /);
        expect(changed[0].message).toContain('scripts/security_scan.js');
        expect(changed[0].message).toContain('agents/backend-specialist.md');
      },
    );
  });

  test('an installation of an earlier version is told to update', async () => {
    await withChange(
      projects.standard,
      p => {
        fs.rmSync(p(PROFILE));
        edit(MANIFEST, m => delete m['runtime/payload.json'])(p);
      },
      ({ exits, report }) => {
        expect(exits).toEqual([1, 1, 1, 1]);
        const found = report.results.flatMap(r => r.violations);
        const problem = found.find(v => v.rule === 'manifest-missing');
        expect(problem.message).toContain('earlier version');
        expect(problem.suggestion).toContain('tribunal-kit update');
      },
    );
  });

  test('a minimal installation that loses one of its own agents fails', async () => {
    await withChange(
      projects.minimal,
      p => fs.rmSync(p('.agent/agents/debugger.md')),
      ({ exits, rules }) => {
        expect(exits).toEqual([1, 1, 1, 1]);
        expect(rules).toContain('file-missing');
      },
    );
  });

  test('a minimal installation may name an agent it left out, but not an unknown one', async () => {
    const { omitted } = JSON.parse(fs.readFileSync(path.join(projects.minimal, PROFILE), 'utf8'));
    const mention = name => p => fs.appendFileSync(p(RULES[0]), `\nSee .agent/agents/${name}.md\n`);
    await withChange(projects.minimal, mention(omitted.agents[0]), ({ exits, rules }) => {
      expect(rules).toEqual([]);
      expect(exits).toEqual([0, 0, 0, 0]);
    });
    await withChange(projects.minimal, mention('no-such-agent'), ({ exits, rules }) => {
      expect(exits).toEqual([1, 1, 1, 1]);
      expect(rules).toContain('file-exists');
    });
  }, 60000);

  test('a rule function that throws counts as a failed check', () => {
    const { validate, RULES: all } = require('../../.agent/scripts/guardrail_engine');
    all.boom = () => {
      throw new Error('boom');
    };
    try {
      expect(validate('x', {}, { rules: ['boom'] }).passed).toBe(false);
    } finally {
      delete all.boom;
    }
  });

  test('the script fails when the file to check is missing or not named', () => {
    const project = projects.standard;
    expect(node(project, ENGINE, '--file', 'nope.md').status).toBe(1);
    const json = node(project, ENGINE, '--file', 'nope.md', '--json');
    expect(json.status).toBe(1);
    expect(JSON.parse(json.stdout)[0].violations[0].rule).toBe('file-unreadable');
    expect(node(project, ENGINE, '--file').status).toBe(1);
  });

  test('tk guardrail --path checks that project', () => {
    fs.renameSync(path.join(projects.minimal, RULES[0]), path.join(base, 'held'));
    try {
      expect(tk(base, 'guardrail', '--quiet', '--path', 'standard').status).toBe(0);
      expect(tk(base, 'guardrail', '--quiet', '--path', 'minimal').status).toBe(1);
    } finally {
      fs.renameSync(path.join(base, 'held'), path.join(projects.minimal, RULES[0]));
    }
  });

  test('the kit source itself passes, and fails without a rule', () => {
    const { checkInstallation } = require('../../.agent/scripts/integrity_manifest');
    expect(checkInstallation(REPO)).toEqual({ profile: 'source', problems: [] });
    const copy = path.join(base, 'source');
    for (const f of ['package.json', 'src/commands/init.js', ...RULES.slice(1)]) {
      fs.mkdirSync(path.dirname(path.join(copy, f)), { recursive: true });
      fs.copyFileSync(path.join(REPO, f), path.join(copy, f));
    }
    expect(checkInstallation(copy).problems.map(p => p.rule)).toEqual(['rule-missing']);
  });
});
