'use strict';

const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '../..');

describe('WS-H Wave 2 — Instruction, Registry & Mirror Contract Consistency', () => {
  test('DEF-040.1: Eliminates stale skill counts, phantom flags, and version drift across .agent configs and skills', () => {
    const slashCommands = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, '.agent', 'config', 'slash-commands.json'), 'utf8'),
    );
    const skillCmd = slashCommands.commands.find(c => c.name === '/skill');
    expect(skillCmd.description).toContain('403-skill');
    expect(skillCmd.description).not.toContain('185-skill');

    const intensityCmd = slashCommands.commands.find(c => c.name === '/intensity');
    expect(intensityCmd.description).toMatch(/Host-only prompt directive/i);

    const systemPrompt = fs.readFileSync(
      path.join(REPO_ROOT, '.agent', 'config', 'system-prompt.md'),
      'utf8',
    );
    expect(systemPrompt).not.toMatch(/^\s*-\s*`\/intensity/m);
    expect(systemPrompt).toContain('64 registered agents');
    expect(systemPrompt).toContain('403 skills');
    expect(systemPrompt).toContain('28 reviewers');

    const resumeWorkflow = fs.readFileSync(
      path.join(REPO_ROOT, '.agent', 'workflows', 'resume.md'),
      'utf8',
    );
    const resumeSkill = fs.readFileSync(
      path.join(REPO_ROOT, '.agent', 'skills', 'resume', 'SKILL.md'),
      'utf8',
    );
    expect(resumeWorkflow).toContain('version: 1.1.0');
    expect(resumeSkill).toContain('version: 1.1.0');
    expect(resumeSkill).toContain('.agent/.tribunal/session.jsonl');

    const teamWorkflow = fs.readFileSync(
      path.join(REPO_ROOT, '.agent', 'workflows', 'team-mode.md'),
      'utf8',
    );
    const teamSkill = fs.readFileSync(
      path.join(REPO_ROOT, '.agent', 'skills', 'team-mode', 'SKILL.md'),
      'utf8',
    );
    expect(teamWorkflow).toContain('version: 1.1.0');
    expect(teamSkill).toContain('version: 1.1.0');
    expect(teamSkill).not.toContain('--mode dag');

    // Mirrors match canonical skills byte-for-byte
    for (const skillName of ['resume', 'team-mode', 'behavioral-modes']) {
      const canonical = fs.readFileSync(
        path.join(REPO_ROOT, '.agent', 'skills', skillName, 'SKILL.md'),
        'utf8',
      );
      const mirror1 = fs.readFileSync(
        path.join(REPO_ROOT, 'skills', skillName, 'SKILL.md'),
        'utf8',
      );
      const mirror2 = fs.readFileSync(
        path.join(REPO_ROOT, '.agents', 'skills', skillName, 'SKILL.md'),
        'utf8',
      );
      expect(mirror1).toBe(canonical);
      expect(mirror2).toBe(canonical);
    }

    // GEMINI.md and behavioral-modes distinguish 3 IDE modes vs 8 cognitive modes and runtime boundaries
    const gemini = fs.readFileSync(
      path.join(REPO_ROOT, '.agent', 'rules', 'GEMINI.md'),
      'utf8',
    );
    const agentsMd = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');
    const behavioral = fs.readFileSync(
      path.join(REPO_ROOT, '.agent', 'skills', 'behavioral-modes', 'SKILL.md'),
      'utf8',
    );
    expect(gemini).toContain('3 top-level modes');
    expect(gemini).toContain('8 cognitive behavioral modes');
    expect(gemini).toContain('Direct IDE edits outside Tribunal tools are not runtime-intercepted');
    expect(agentsMd).toContain('3 top-level modes');
    expect(behavioral).toContain('8 cognitive behavioral modes');
    expect(behavioral).toContain('3 IDE session modes');

    // tribunal-full.md includes all 26 active reviewers + notes 2 deprecated redirects (= 28 total)
    const tf = fs.readFileSync(
      path.join(REPO_ROOT, '.agent', 'workflows', 'tribunal-full.md'),
      'utf8',
    );
    const listedReviewers = (tf.match(/├──\s+[a-z0-9-]+|└──\s+[a-z0-9-]+/g) || []).length;
    expect(listedReviewers).toBeGreaterThanOrEqual(26);
    expect(tf).toContain('28 canonical reviewers');
  });
});
