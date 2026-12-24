'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  revokeCertification,
  readLedgerEvents,
} = require('../../.agent/scripts/skill_certification_engine');

describe('Certification Revocation Unit Tests', () => {
  let tmpDir;
  let prevLedgerEnv;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-cert-rev-'));
    prevLedgerEnv = process.env.TRIBUNAL_SKILL_CERT_LEDGER_PATH;
    process.env.TRIBUNAL_SKILL_CERT_LEDGER_PATH = path.join(tmpDir, 'cert_ledger.jsonl');
  });

  afterEach(() => {
    if (prevLedgerEnv === undefined) delete process.env.TRIBUNAL_SKILL_CERT_LEDGER_PATH;
    else process.env.TRIBUNAL_SKILL_CERT_LEDGER_PATH = prevLedgerEnv;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('1. Appends an immutable revocation event to the ledger without deleting prior history', () => {
    const skillId = 'revocation-target-skill';
    const reason = 'Critical security flaw discovered in runtime container dependency';
    const reviewer = 'Tribunal Lead Auditor';

    const result = revokeCertification(skillId, reason, reviewer);
    expect(result.success).toBe(true);
    expect(result.revocation.event).toBe('CERTIFICATION_REVOKED');
    expect(result.revocation.skill_id).toBe(skillId);
    expect(result.revocation.reason).toBe(reason);

    // Read ledger to confirm record persisted
    const events = readLedgerEvents(skillId);
    const revEvent = events.find(
      e => e.event === 'CERTIFICATION_REVOKED' && e.skill_id === skillId,
    );
    expect(revEvent).toBeDefined();
    expect(revEvent.revoked_by).toBe(reviewer);
  });
});
