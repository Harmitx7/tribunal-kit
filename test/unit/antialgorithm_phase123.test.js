'use strict';

const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '../..');
const AGENT_DIR = path.join(REPO_ROOT, '.agent');

const { detectTaskContext, extractIntent } = require('../../.agent/scripts/intent_extractor');
const { loadSkills, selectSkills, formatPrompt, extractKeyRules } = require('../../.agent/scripts/context_broker');
const { runVisualAudit } = require('../../.agent/scripts/visual_audit');
const { resolveTypedSkillGraph } = require('../../src/execution/skill_graph_resolver');

describe('Antialgorithm Integration (Phases 1-3)', () => {
  const allSkills = loadSkills(AGENT_DIR);

  const scenarios = [
    {
      name: 'New landing page',
      task: 'Build a new marketing landing page for a developer observability product',
      files: ['src/pages/Landing.tsx'],
      expectedFreedom: 'open',
      expectedDepth: 'deep',
      expectInSelection: ['ui-reasoning-engine', 'ui-design-director'],
      mustKeepEssential: ['landing-page'],
    },
    {
      name: 'New dashboard',
      task: 'Build a new data-dense operational analytics dashboard for SRE incident triage',
      files: ['src/pages/Dashboard.tsx'],
      expectedFreedom: 'open',
      expectedDepth: 'deep',
      expectInSelection: ['ui-reasoning-engine', 'ui-design-director'],
      mustKeepEssential: ['ui-implementation-engineer', 'ui-layout-and-composition-engineer'],
    },
    {
      name: 'New product workflow',
      task: 'Create a new multi-step onboarding application workflow for team workspace setup',
      files: ['src/features/onboarding/Flow.tsx'],
      expectedFreedom: 'open',
      expectedDepth: 'deep',
      expectInSelection: ['ui-reasoning-engine'],
      mustKeepEssential: ['ui-implementation-engineer'],
    },
    {
      name: 'Open component composition',
      task: 'Create a new reusable notification preferences panel component with open layout',
      files: ['src/components/PreferencesPanel.tsx'],
      expectedFreedom: 'open',
      expectedDepth: 'compact',
      expectInSelection: ['ui-reasoning-engine'],
      mustKeepEssential: ['ui-implementation-engineer', 'nextjs-react-expert'],
    },
    {
      name: 'Routine CSS fix',
      task: 'Fix a CSS button alignment and padding bug in the existing submit button',
      files: ['src/components/Button.css'],
      expectedFreedom: 'none',
      expectedDepth: 'none',
      mustExcludeCreative: ['ui-reasoning-engine', 'ui-design-director', 'ui-creative-direction-engineer', 'design-lab'],
    },
    {
      name: 'Backend-only task',
      task: 'Implement a backend-only PostgreSQL endpoint returning paginated invoice records JSON',
      files: ['src/api/invoices.js'],
      expectedFreedom: 'none',
      expectedDepth: 'none',
      mustExcludeCreative: ['ui-reasoning-engine', 'ui-design-director', 'ui-creative-direction-engineer', 'design-lab'],
    },
    {
      name: 'Exact visual-reference reproduction',
      task: 'Reproduce the exact layout and styling from the provided Figma reference screenshot',
      files: ['src/pages/Home.tsx'],
      expectedFreedom: 'constrained',
      expectedDepth: 'none',
      mustExcludeCreative: ['ui-reasoning-engine', 'ui-design-director', 'ui-creative-direction-engineer', 'design-lab'],
    },
    {
      name: 'Design-system maintenance',
      task: 'Update existing design-system spacing token variable in tailwind config without changing layouts',
      files: ['src/styles/tokens.css'],
      expectedFreedom: 'constrained',
      expectedDepth: 'none',
      mustExcludeCreative: ['ui-reasoning-engine', 'ui-design-director', 'ui-creative-direction-engineer', 'design-lab'],
    },
    {
      name: 'Explicit brand direction',
      task: 'Build a new landing page using explicit brand-mandated electric violet #7C3AED palette and existing DESIGN.md',
      files: ['src/pages/Brand.tsx'],
      expectedFreedom: 'constrained',
      expectedDepth: 'compact',
      expectInSelection: ['ui-reasoning-engine', 'ui-design-director'],
      mustKeepEssential: ['landing-page', 'better-colors'],
    },
  ];

  describe('Phase 1: Deterministic creative-task classification & routing', () => {
    it.each(scenarios)('classifies "$name" deterministically with auditable reasons', s => {
      const ctx = detectTaskContext(s.task, s.files);
      expect(ctx.creativeFreedom).toBe(s.expectedFreedom);
      expect(ctx.creativeDepth).toBe(s.expectedDepth);
      expect(Array.isArray(ctx.creativeReasons)).toBe(true);
      expect(ctx.creativeReasons.length).toBeGreaterThan(0);

      const intent = extractIntent(s.task, s.files);
      expect(intent.context.creativeFreedom).toBe(s.expectedFreedom);
      expect(intent.context.creativeDepth).toBe(s.expectedDepth);
    });

    it.each(scenarios)('routes "$name" without displacing essential skills or leaking creative specialists', s => {
      const sel = selectSkills(s.task, s.files, 'large', allSkills);
      expect(sel.creativeClassification).toBeDefined();
      expect(sel.creativeClassification.creativeFreedom).toBe(s.expectedFreedom);
      expect(sel.creativeClassification.creativeDepth).toBe(s.expectedDepth);

      const essNames = sel.essential.map(x => x.name);
      const activeNames = [...essNames, ...sel.supplementary.map(x => x.name)];

      if (s.expectInSelection) {
        for (const req of s.expectInSelection) {
          expect(activeNames).toContain(req);
        }
      }
      if (s.mustKeepEssential) {
        for (const req of s.mustKeepEssential) {
          expect(essNames).toContain(req);
        }
      }
      if (s.mustExcludeCreative) {
        for (const banned of s.mustExcludeCreative) {
          expect(activeNames).not.toContain(banned);
        }
      }
    });

    it('emits creative mode header in formatPrompt only when creativeDepth is active', () => {
      const deepSel = selectSkills(scenarios[0].task, scenarios[0].files, 'large', allSkills);
      const deepPrompt = formatPrompt(scenarios[0].task, 'large', deepSel);
      expect(deepPrompt).toContain('# Creative Mode: open / deep');

      const cssSel = selectSkills(scenarios[4].task, scenarios[4].files, 'large', allSkills);
      const cssPrompt = formatPrompt(scenarios[4].task, 'large', cssSel);
      expect(cssPrompt).not.toContain('# Creative Mode:');
    });
  });

  describe('Phase 2: Antialgorithm protocol & L1 condensation survival', () => {
    it('retains core Antialgorithm divergence rules inside L1 extracted limit (<=1650 chars)', () => {
      const urePath = path.join(AGENT_DIR, 'skills/ui-reasoning-engine/SKILL.md');
      const ure = fs.readFileSync(urePath, 'utf8');
      const l1 = extractKeyRules(ure);
      expect(l1.length).toBeLessThanOrEqual(1650);
      expect(l1).toMatch(/conventional first/i);
      expect(l1).toMatch(/structural alternative/i);
      expect(l1).toMatch(/T1 Safety/i);
      expect(l1).toMatch(/T6 Creative Divergence/i);
    });

    it('keeps creative-direction-systems.md strictly below 2,000 estimated tokens while preserving unique sections', () => {
      const cdsPath = path.join(AGENT_DIR, 'references/domains/frontend/creative-direction-systems.md');
      const cds = fs.readFileSync(cdsPath, 'utf8');
      const estTokens = Math.round(cds.length / 4);
      expect(estTokens).toBeLessThan(2000);
      expect(cds).toMatch(/Genre.*Posture.*Macrostructure/i);
      expect(cds).toMatch(/Direction Gate/i);
      expect(cds).toMatch(/Two-Axis Exploration/i);
      expect(cds).toMatch(/Brownfield/i);
      expect(cds).toMatch(/6-Axis Structural Fingerprint/i);
      expect(cds).toMatch(/Competitor-Swap/i);
      expect(cds).toMatch(/conventional first/i);
    });
  });

  describe('Phase 3: Graph reconciliation, inventory accuracy & purple brand-waiver governance', () => {
    it('reconciles ui-reasoning-engine frontmatter with ui_typed_dependency_graph and prevents cycles', () => {
      const graphPath = path.join(AGENT_DIR, 'config/ui_typed_dependency_graph.json');
      const graph = JSON.parse(fs.readFileSync(graphPath, 'utf8'));
      const hasUreToDirector = graph.edges.some(
        e => e.from === 'ui-reasoning-engine' && e.to === 'ui-design-director',
      );
      const hasFrontendToUre = graph.edges.some(
        e => e.from === 'tribunal-frontend' && e.to === 'ui-reasoning-engine',
      );
      expect(hasUreToDirector).toBe(true);
      expect(hasFrontendToUre).toBe(true);

      const ure = fs.readFileSync(path.join(AGENT_DIR, 'skills/ui-reasoning-engine/SKILL.md'), 'utf8');
      expect(ure).toMatch(/-\s+better-ui\b/);

      const resolved = resolveTypedSkillGraph(['tribunal-frontend', 'ui-reasoning-engine', 'create'], {}, REPO_ROOT);
      expect(resolved.graphInvariants.hardTarjanSccCount).toBe(0);
      expect(resolved.graphInvariants.sccAlgorithmsAgree).toBe(true);
    });

    it('reconciles skills_inventory.json entry for ui-reasoning-engine', () => {
      const inv = JSON.parse(fs.readFileSync(path.join(AGENT_DIR, 'skills_inventory.json'), 'utf8'));
      const ureInv = inv.skillMap['ui-reasoning-engine'];
      expect(ureInv.purpose).not.toBe('Domain specialized execution.');
      expect(ureInv.hasVbc).toBe(true);
      expect(ureInv.dependencies).toContain('better-ui');
    });

    it('allows explicit T3 purple brand waiver in visual_audit.js while still detecting unmotivated default purple', () => {
      const os = require('os');
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-va-'));
      const unwaivedFile = path.join(tmpDir, 'DefaultPurple.tsx');
      const waivedOptionFile = path.join(tmpDir, 'BrandPurple.tsx');
      const inlineWaivedFile = path.join(tmpDir, 'InlineBrandPurple.tsx');

      try {
        fs.writeFileSync(
          unwaivedFile,
          '<button className="hover:opacity-90 focus-visible:outline-2" style={{ color: "#7C3AED" }}>Go</button>',
        );
        fs.writeFileSync(
          waivedOptionFile,
          '<button className="hover:opacity-90 focus-visible:outline-2" style={{ color: "#7C3AED" }}>Go</button>',
        );
        fs.writeFileSync(
          inlineWaivedFile,
          '/* brand-waiver: T3 explicit brand palette */\n<button className="hover:opacity-90 focus-visible:outline-2" style={{ color: "#7C3AED" }}>Go</button>',
        );

        const defaultRes = runVisualAudit(unwaivedFile);
        expect(defaultRes.violations.some(v => v.rule === 'NO_PURPLE_CLICHE')).toBe(true);

        const optRes = runVisualAudit(waivedOptionFile, { allowBrandPurple: true });
        expect(optRes.violations.some(v => v.rule === 'NO_PURPLE_CLICHE')).toBe(false);

        const inlineRes = runVisualAudit(inlineWaivedFile);
        expect(inlineRes.violations.some(v => v.rule === 'NO_PURPLE_CLICHE')).toBe(false);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
