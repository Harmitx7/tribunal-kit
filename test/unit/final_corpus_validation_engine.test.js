'use strict';

const finalValEngine = require('../../.agent/scripts/final_corpus_validation_engine');
const { trustApprovers, skillFolder, verifiedClaim } = require('../helpers/signed_approvals');

describe('Phase 27 — Final Corpus Validation Engine Unit Tests', () => {
  test('validateSkillUniqueness detects duplicate skill definitions', () => {
    const uniqueSkills = ['skill-1', 'skill-2', 'skill-3'];
    expect(finalValEngine.validateSkillUniqueness(uniqueSkills).valid).toBe(true);

    const dupSkills = ['skill-1', 'skill-2', 'skill-1'];
    const res = finalValEngine.validateSkillUniqueness(dupSkills);
    expect(res.valid).toBe(false);
    expect(res.duplicates).toContain('skill-1');
  });

  test('validateReviewerAuthority rejects automated reviewer for security skills', () => {
    const securityEv = [
      {
        evidence_id: 'E1',
        skill_id: 'agentshield-security',
        reviewer: 'auto-bot-auditor',
        trust_level: 'E5',
      },
    ];
    const res = finalValEngine.validateReviewerAuthority(securityEv);
    expect(res.valid).toBe(false);
    expect(res.invalid_reviews[0].error).toBe('AUTOMATED_SECURITY_REVIEW');
  });

  test('validateReviewerAuthority accepts human officer with E5 trust level', () => {
    const people = trustApprovers('Tribunal Certified Security Officer (STD-100)');
    const folders = ['agentshield-security', 'standard-skill'].map(skill => [
      skill,
      skillFolder(skill),
    ]);
    const validSecurityEv = folders.map(
      ([skill, folder]) => verifiedClaim(people, folder, skill, 'CLM-1').state.evidence[0],
    );
    const res = finalValEngine.validateReviewerAuthority(validSecurityEv);
    people.restore();
    folders.forEach(([, folder]) => folder.remove());
    expect(validSecurityEv.map(e => e.trust_level)).toEqual(['E5', 'E2']);
    expect(res.valid).toBe(true);
    expect(res.invalid_count).toBe(0);
  });
});
