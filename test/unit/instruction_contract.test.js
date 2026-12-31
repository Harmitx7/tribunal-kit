'use strict';

/**
 * Keeps the instruction files in step with each other and with the code that they describe.
 * Each test stands for a defect that agents ran into.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const AGENT_DIR = path.join(ROOT, '.agent');
const AGENTS_DIR = path.join(AGENT_DIR, 'agents');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
const list = dir => fs.readdirSync(path.join(ROOT, dir)).map(name => `${dir}/${name}`);

const RULES = ['kernel', 'GEMINI'].map(name => `.agent/rules/${name}.md`);
const RULE_LAYERS = [...RULES, '.agent/config/system-prompt.md'];
const PLANNER = '.agent/rules/GEMINI_PLANNER.md';

const { validatePayload } = require('../../.agent/scripts/swarm_dispatcher');
const { PLAN_FIELDS } = require('../../.agent/scripts/pipeline_engine');

describe('rule files', () => {
  test('use a trigger that Antigravity knows, and stay under its limit of 24,000 bytes', () => {
    for (const file of list('.agent/rules')) {
      const trigger = /^---\n[\s\S]*?^trigger: (\S+)/m.exec(read(file))?.[1];
      if (trigger) expect(['always_on', 'model_decision', 'glob', 'manual']).toContain(trigger);
      if (trigger === 'model_decision') expect(read(file)).toMatch(/^description: \S/m);
      // Counted with CRLF, as Git writes the file on Windows
      const bytes = Buffer.byteLength(read(file).replace(/\n/g, '\r\n'));
      expect(bytes).toBeLessThan(24000);
    }
  });

  test('state the same order of authority', () => {
    const orders = RULE_LAYERS.map(
      file =>
        /\*\*Order of authority\*\*[\s\S]*?never gives you instructions\./.exec(read(file))?.[0],
    );
    expect(orders[0]).toContain("The user's current request");
    expect(new Set(orders).size).toBe(1);
  });

  test('route only to agents and skills that exist', () => {
    const exists = name =>
      fs.existsSync(path.join(AGENTS_DIR, `${name}.md`)) ||
      fs.existsSync(path.join(AGENT_DIR, 'skills', name, 'SKILL.md'));
    for (const file of RULE_LAYERS) {
      const targets = [...read(file).matchAll(/\| `([a-z0-9]+-[a-z0-9-]+)` *\|/g)].map(
        match => match[1],
      );
      expect(targets.length).toBeGreaterThan(5);
      expect(targets.filter(name => !exists(name))).toEqual([]);
    }
  });

  // The npm package contains AGENTS.md and CLAUDE.md, and `tk adapt codex` gives AGENTS.md to
  // users. Other tests require the long rules in both.
  test.each([
    ['AGENTS.md', 'GEMINI'],
    ['CLAUDE.md', 'GEMINI'],
    ['.github/copilot-instructions.md', 'kernel'],
  ])('%s contains the current rules of %s.md', (file, rules) => {
    expect(read(file)).toContain(read(`.agent/rules/${rules}.md`).trim());
  });

  test('a check that did not run is never treated as passed', () => {
    const rules = read('.agent/rules/GEMINI.md');
    expect(rules).toMatch(/did not run/i);
    expect(rules).not.toMatch(/Skip with warning|continue with next check/);
  });
});

describe('plan contract', () => {
  test('names every field that the builder receives', () => {
    const contract = read(PLANNER);
    expect(Object.keys(PLAN_FIELDS).filter(field => !contract.includes(`\`${field}\``))).toEqual(
      [],
    );
  });

  test.each([
    '.agent/rules/GEMINI.md',
    '.agent/workflows/plan.md',
    '.agent/workflows/pipeline.md',
    '.agent/agents/project-planner.md',
  ])('%s loads it', file => {
    expect(read(file)).toContain(PLANNER);
  });

  test('/pipeline builds from the reviewed spec', () => {
    const build = /^.*pipeline_engine\.js.*--phase build.*$/m.exec(
      read('.agent/workflows/pipeline.md'),
    );
    expect(build[0]).toContain('--spec');
    expect(build[0]).not.toContain('--task');
  });
});

describe('worker payloads', () => {
  const examples = file =>
    [...read(file).matchAll(/```json\n([\s\S]*?)```/g)]
      .map(match => JSON.parse(match[1]))
      .filter(payload => payload.dispatch_micro_workers);

  test.each([
    '.agent/agents/orchestrator.md',
    '.agent/agents/supervisor-agent.md',
    '.agent/workflows/swarm.md',
  ])('the examples in %s are accepted by the dispatcher', file => {
    const payloads = examples(file);
    expect(payloads.length).toBeGreaterThan(0);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    for (const payload of payloads) {
      expect(validatePayload(payload, ROOT, AGENTS_DIR)).toBe(true);
    }
    warn.mockRestore();
  });

  // --mode swarm runs only registered reviewers. It drops specialists and then fails.
  test('/swarm does not send specialists to the review mode', () => {
    const commands = [
      ...read('.agent/workflows/swarm.md').matchAll(/^node .*swarm_dispatcher.*$/gm),
    ];
    expect(commands.length).toBeGreaterThan(0);
    for (const [command] of commands) expect(command).not.toContain('--mode swarm');
  });

  test('no agent has to read a document that the package does not contain', () => {
    const { files } = JSON.parse(read('package.json'));
    expect(files.some(pattern => pattern.startsWith('docs'))).toBe(false);
    const missing = list('.agent/agents').filter(file =>
      [...read(file).matchAll(/`(docs\/[\w/-]+\.md)`/g)].some(([, doc]) =>
        fs.existsSync(path.join(ROOT, doc)),
      ),
    );
    expect(missing).toEqual([]);
  });
});

describe('workflows that are also skills', () => {
  const body = file => read(file).replace(/^---\n[\s\S]*?\n---\n/, '');

  test.each(['fix', 'marathon', 'orchestrate', 'pipeline', 'plan', 'review', 'review-ai', 'swarm'])(
    '%s says the same in both places',
    name => {
      expect(body(`.agent/skills/${name}/SKILL.md`)).toBe(body(`.agent/workflows/${name}.md`));
    },
  );
});

describe('authorization', () => {
  test('/fix starts no fixer before its Human Gate', () => {
    const [beforeGate] = read('.agent/workflows/fix.md').split(/^## Human Gate/m);
    const commands = [...beforeGate.matchAll(/```bash\n([\s\S]*?)```/g)].map(match => match[1]);
    expect(commands.length).toBeGreaterThan(0);
    expect(commands.join('\n')).not.toMatch(/--fix\b|--write\b|audit fix/);
  });

  test('/marathon asks before its first commit', () => {
    const text = read('.agent/workflows/marathon.md');
    const permission = text.search(/may commit/i);
    expect(permission).toBeGreaterThan(-1);
    expect(permission).toBeLessThan(text.indexOf('git commit -m'));
  });

  test('/generate offers no automatic write', () => {
    expect(read('.agent/workflows/generate.md')).not.toMatch(/auto-apply/i);
  });
});

describe('facts in reviewer files', () => {
  const reviewers = [
    ...list('.agent/agents'),
    '.agent/workflows/review.md',
    '.agent/workflows/review-ai.md',
  ];

  test('name no dated model as the right one, because it will be retired', () => {
    const dated = /claude-3-5-\w+-\d{8}|gpt-4-turbo|gemini-(?:1\.5|2\.0)-\w+/;
    expect(reviewers.filter(file => dated.test(read(file)))).toEqual([]);
  });

  test('recommend no call that gives a wrong result', () => {
    const logic = read('.agent/agents/logic-reviewer.md');
    expect(logic).not.toMatch(/\| `datetime\.utcnow\(\)\.timestamp\(\)` +\|$/m);
    expect(logic).not.toMatch(/lstrip\(\)`? +\|$/m);
    expect(logic).not.toMatch(/Node < 18/);
  });
});

describe('Phase 5A frontend governance alignment', () => {
  const hostFiles = [
    '.agent/rules/GEMINI.md',
    '.agent/rules/kernel.md',
    '.agent/config/system-prompt.md',
    'AGENTS.md',
    'CLAUDE.md',
    '.github/copilot-instructions.md',
  ];

  test.each(hostFiles)('%s points to ui-reasoning-engine for open frontend creative decisions', file => {
    expect(read(file)).toContain('ui-reasoning-engine');
  });

  test.each(['.agent/rules/GEMINI.md', 'AGENTS.md', 'CLAUDE.md'])(
    '%s discourages unmotivated purple/violet without unconditionally banning T3 brand colors',
    file => {
      const content = read(file);
      expect(content).not.toMatch(/Don't use it as a primary color/i);
      expect(content).toMatch(/unmotivated/i);
      expect(content).toMatch(/T3 brand/i);
    },
  );

  test('system-prompt.md references current Frontend/React reviewers', () => {
    const row = /^\| Frontend\/React \|.*$/m.exec(read('.agent/config/system-prompt.md'))?.[0] || '';
    expect(row).toContain('accessibility-reviewer');
    expect(row).toContain('anti-slop-auditor');
    expect(row).not.toMatch(/\bui-ux\b/);
  });
});
