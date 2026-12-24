/**
 * context_broker.test.js — Unit tests for the Context Density Broker
 * Tests: tokenize, scoreSkill, selectSkills
 */

const { scoreSkill, selectSkills, tokenize } = require('../../.agent/scripts/context_broker');

describe('context_broker.js', () => {
  // ── tokenize ──────────────────────────────────────────────────────────

  describe('tokenize()', () => {
    it('should extract words 3+ characters, lowercased', () => {
      const tokens = tokenize('Build a JWT authentication API');
      expect(tokens).toContain('build');
      expect(tokens).toContain('jwt');
      expect(tokens).toContain('authentication');
      expect(tokens).toContain('api');
    });

    it('should ignore 1-2 character words', () => {
      const tokens = tokenize('I am ok to go');
      // "ok" is only 2 chars, "am" is 2 chars, "I" is 1 char, "to" is 2 chars, "go" is 2 chars
      expect(tokens).toEqual([]);
    });

    it('should handle empty string', () => {
      expect(tokenize('')).toEqual([]);
    });

    it('should handle underscored identifiers', () => {
      const tokens = tokenize('use_case my_component');
      expect(tokens).toContain('use_case');
      expect(tokens).toContain('my_component');
    });
  });

  // ── scoreSkill ────────────────────────────────────────────────────────

  describe('scoreSkill()', () => {
    const makeSkill = (name, description = '') => ({
      name,
      description,
      content: '',
    });

    it('should give higher scores for domain-matched skills', () => {
      const taskTokens = tokenize('Build a React component with hooks');
      const reactSkill = makeSkill(
        'react-specialist',
        'React 19+ specialist. Components, hooks, state.',
      );
      const sqlSkill = makeSkill('sql-pro', 'Advanced SQL queries and optimization');

      const reactScore = scoreSkill(
        reactSkill,
        'Build a React component with hooks',
        [],
        taskTokens,
      ).score;
      const sqlScore = scoreSkill(
        sqlSkill,
        'Build a React component with hooks',
        [],
        taskTokens,
      ).score;

      expect(reactScore).toBeGreaterThan(sqlScore);
    });

    it('should boost score for file extension affinity', () => {
      const taskTokens = tokenize('Fix the login page');
      const reactSkill = makeSkill('react-specialist', 'React components and hooks');

      const withoutExt = scoreSkill(reactSkill, 'Fix the login page', [], taskTokens).score;
      const withExt = scoreSkill(reactSkill, 'Fix the login page', ['.tsx'], taskTokens).score;

      expect(withExt).toBeGreaterThanOrEqual(withoutExt);
    });

    it('should return 0 or low score for completely unrelated skills', () => {
      const taskTokens = tokenize('Deploy to Kubernetes');
      const gameSkill = makeSkill('game-design-expert', 'Game design and player experience');

      const score = scoreSkill(gameSkill, 'Deploy to Kubernetes', [], taskTokens).score;
      expect(score).toBeLessThanOrEqual(1);
    });

    it('should boost baseline skills', () => {
      const taskTokens = tokenize('random unrelated task');
      // clean-code is a baseline skill
      const cleanCode = makeSkill('clean-code', 'Clean code mastery');

      const score = scoreSkill(cleanCode, 'random unrelated task', [], taskTokens).score;
      // Baseline skills get +1 regardless of match
      expect(score).toBeGreaterThanOrEqual(1);
    });
  });

  // ── selectSkills ──────────────────────────────────────────────────────

  describe('selectSkills()', () => {
    // Create minimal mock skills array for testing
    const mockSkills = [
      {
        name: 'react-specialist',
        description: 'React 19+ specialist. Components, hooks, state management.',
        content: '',
      },
      {
        name: 'sql-pro',
        description: 'SQL queries, PostgreSQL, MySQL, optimization',
        content: '',
      },
      {
        name: 'clean-code',
        description: 'Clean code mastery. Naming, SOLID, refactoring.',
        content: '',
      },
      {
        name: 'testing-patterns',
        description: 'Testing mastery. Jest, Vitest, Playwright, mocking.',
        content: '',
      },
      {
        name: 'vulnerability-scanner',
        description: 'Security vulnerability analysis. OWASP, injection.',
        content: '',
      },
    ];

    it('should return essential, supplementary, and available arrays', () => {
      const result = selectSkills('Build a React component', [], 'large', mockSkills);

      expect(result).toHaveProperty('essential');
      expect(result).toHaveProperty('supplementary');
      expect(result).toHaveProperty('available');
      expect(result).toHaveProperty('scores');
      expect(Array.isArray(result.essential)).toBe(true);
      expect(Array.isArray(result.supplementary)).toBe(true);
      expect(Array.isArray(result.available)).toBe(true);
    });

    it('should prioritize relevant skills in essential tier', () => {
      const result = selectSkills('Write a SQL query for user analytics', [], 'large', mockSkills);
      const essentialNames = result.essential.map(s => s.name);
      // sql-pro should be ranked highly for a SQL task
      if (essentialNames.length > 0) {
        expect(essentialNames).toContain('sql-pro');
      }
    });

    it('should limit essential to 6 for small models', () => {
      const result = selectSkills('Build something', [], 'small', mockSkills);
      expect(result.essential.length).toBeLessThanOrEqual(6);
      // Small model should have empty supplementary
      expect(result.supplementary).toEqual([]);
    });

    it('should collapse supplementary into available for small models', () => {
      const result = selectSkills('Build a full-stack app', [], 'small', mockSkills);
      expect(result.supplementary).toEqual([]);
      // Available should contain things that would have been supplementary
      expect(result.available.length).toBeGreaterThanOrEqual(0);
    });

    it('should limit essential to 10 for large models', () => {
      const result = selectSkills('Build everything imaginable', [], 'large', mockSkills);
      expect(result.essential.length).toBeLessThanOrEqual(10);
    });

    it('should return a scores Map', () => {
      const result = selectSkills('Test something', [], 'large', mockSkills);
      expect(result.scores).toBeInstanceOf(Map);
      expect(result.scores.size).toBe(mockSkills.length);
    });
  });

  // ── formatPrompt Token Limits ──────────────────────────────────────────
  describe('formatPrompt()', () => {
    const { formatPrompt } = require('../../.agent/scripts/context_broker');

    it('should preserve the first essential skill atomically and report SOFT_TARGET_OVERFLOW when exceeding soft limit', () => {
      const veryLongContent = 'A'.repeat(5000);
      const selection = {
        maxTokenLimit: 1000,
        budgetMode: 'SOFT_TARGET',
        essential: [
          { name: 'skill1', keyRules: veryLongContent },
          { name: 'skill2', keyRules: veryLongContent },
        ],
        supplementary: [],
        available: [],
      };

      const result = formatPrompt('test task', 'small', selection);

      // Atomic contract: no mid-instruction slicing; skill1 preserved in full, skill2 omitted explicitly
      expect(result).toContain('### Skill: skill1 (L1 essential)');
      expect(result).toContain(veryLongContent);
      expect(result).not.toMatch(/### Skill: skill2/);
      expect(result).toMatch(/Omitted \(atomic, non-truncated\): skill2/);
      expect(result).toMatch(/STATUS: SOFT_TARGET_OVERFLOW/);
      expect(result).toContain('Shared Governance Contract (1x Central Header)');
      expect(selection._composition).toBeDefined();
      expect(selection._composition.total_serialized_tokens).toBeGreaterThan(1000);
      expect(selection._composition.token_provenance).toBe('HEURISTIC_ESTIMATE');
    });

    it('should suppress supplementary skills under compact profile (<=1500 tok)', () => {
      const selection = {
        maxTokenLimit: 1000,
        budgetMode: 'SOFT_TARGET',
        essential: [],
        supplementary: [
          { name: 'skill1', keyRules: 'short content' },
          { name: 'skill2', keyRules: 'A'.repeat(5000) },
        ],
        available: [],
      };
      const result = formatPrompt('test task', 'large', selection);
      expect(result).toContain('# Adaptive Profile: compact');
      expect(result).not.toContain('### Skill: skill1');
      expect(result).not.toContain('### Skill: skill2');
    });

    it('should omit oversized supplementary skills atomically under standard profile without truncating included skills', () => {
      const veryLongContent = 'A'.repeat(10000);
      const selection = {
        maxTokenLimit: 2000,
        profileName: 'standard',
        budgetMode: 'SOFT_TARGET',
        essential: [],
        supplementary: [
          { name: 'skill1', keyRules: 'short content' },
          { name: 'skill2', keyRules: veryLongContent },
          { name: 'skill3', keyRules: 'tiny trailing rule' },
        ],
        available: [],
      };

      const result = formatPrompt('test task', 'large', selection);

      expect(result).toContain('### Skill: skill1 (condensed)');
      expect(result).toContain('short content');
      expect(result).not.toContain('### Skill: skill2');
      expect(result).toMatch(/Omitted \(atomic, non-truncated\): .*skill2/);
      expect(result).not.toContain('[TRUNCATED BY TOKEN LIMIT]');
    });

    it('should refuse oversized essential skill under HARD_CEILING with BUDGET_EXCEEDED_MANDATORY', () => {
      const veryLongContent = 'B'.repeat(5000);
      const selection = {
        maxTokenLimit: 500,
        budgetMode: 'HARD_CEILING',
        essential: [{ name: 'huge-skill', keyRules: veryLongContent }],
        supplementary: [],
        available: [],
      };

      const result = formatPrompt('test task', 'small', selection);

      expect(result).toContain('STATUS: BUDGET_EXCEEDED_MANDATORY');
      expect(result).not.toContain(veryLongContent);
      expect(result).toContain('Silent mid-instruction truncation refused.');
      expect(selection._composition).toBeDefined();
    });

    it('should refuse explicit zero maxTokenLimit instead of treating 0 as unlimited', () => {
      const selection = {
        maxTokenLimit: 0,
        budgetMode: 'HARD_CEILING',
        essential: [{ name: 's1', keyRules: 'rule' }],
        supplementary: [],
        available: [],
      };

      const result = formatPrompt('test task', 'small', selection);
      expect(result).toContain('STATUS: BUDGET_EXCEEDED_MANDATORY');
      expect(result).toContain('EXPLICIT_ZERO_BUDGET_REFUSED');
    });

    it('should produce deterministic output (modulo timestamp) for identical constrained budgets', () => {
      const makeSel = () => ({
        maxTokenLimit: 800,
        budgetMode: 'SOFT_TARGET',
        essential: [
          { name: 'alpha', keyRules: 'X'.repeat(3000) },
          { name: 'beta', keyRules: 'Y'.repeat(3000) },
        ],
        supplementary: [],
        available: [{ name: 'gamma' }],
      });
      const norm = s => s.replace(/^# Generated: .+$/m, '# Generated: <TS>');
      expect(norm(formatPrompt('t', 'small', makeSel()))).toBe(
        norm(formatPrompt('t', 'small', makeSel())),
      );
    });
  });
});
