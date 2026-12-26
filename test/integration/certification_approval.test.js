'use strict';

const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const S = '../../.agent/scripts/';
const cert = require(`${S}skill_certification_engine`);
const authoring = require(`${S}skill_test_authoring_engine`);
const expansion = require(`${S}skill_coverage_expansion_engine`);
const acquisition = require(`${S}skill_evidence_acquisition_engine`);
const humanValidation = require(`${S}skill_human_validation`);
const corpus = require(`${S}corpus_validation_engine`);
const finalCorpus = require(`${S}final_corpus_validation_engine`);
const approvals = require('../helpers/signed_approvals');

const REVIEWER = 'Dana Reviewer';
const SKILLS = ['api-patterns', 'api-security-auditor'];

const claimOf = skill =>
  authoring.extractTestableClaims(skill).find(c => c.type === 'OUTPUT_CONFORMANCE');

// The two places where a person approves a test, driven the same way.
const REVIEW_PATHS = {
  'coverage expansion': {
    make: skill => expansion.authorExpansionTest(skill, claimOf(skill)),
    review: (test, name, approval) => expansion.reviewExpansionTest(test, name, { approval }),
    execute: test => expansion.executeExpansionTest(test),
  },
  'test authoring': {
    make: skill => authoring.generateTestSpecification(skill, { name: skill }, claimOf(skill)),
    review: (test, name, approval) =>
      authoring.approveSpecification(
        authoring.prepareReviewPackage(test),
        test,
        'APPROVED',
        name,
        'Looks right',
        { approval },
      ),
    execute: test => authoring.executeApprovedTest(test),
  },
};

let people;
let folders;

beforeEach(() => {
  people = approvals.trustApprovers(REVIEWER, 'Second Person');
  folders = [];
});

afterEach(() => {
  people.restore();
  for (const folder of folders) folder.remove();
});

function newFolder(skill) {
  const folder = approvals.skillFolder(skill);
  folders.push(folder);
  return folder;
}

describe.each(Object.keys(REVIEW_PATHS))('%s: approving a test', pathName => {
  const { make, review, execute } = REVIEW_PATHS[pathName];

  function expectUnverified(test, result) {
    expect(result.review_decision).toBe('UNVERIFIED');
    expect(result.approval_request).toEqual(cert.testReviewRequest(test));
    expect(test.review.status).toBe('REVIEW_REQUIRED');
    expect(() => execute(test)).toThrow(/Must be 'APPROVED'/);
  }

  describe.each(SKILLS)('for %s', skill => {
    test.each([
      'Completely Made Up',
      REVIEWER,
      'Tribunal Certified Security Officer (STD-100)',
      'human:dana',
      'SecAudit Human Officer',
    ])('the name "%s" alone is not an approval', name => {
      const spec = make(skill);
      expectUnverified(spec, review(spec, name));
    });
  });

  test('environment flags are not an approval', () => {
    const flags = { TRIBUNAL_APPROVED: '1', TRIBUNAL_HUMAN_APPROVED: 'true', CI: 'true' };
    const before = Object.fromEntries(Object.keys(flags).map(k => [k, process.env[k]]));
    Object.assign(process.env, flags);
    try {
      const spec = make(SKILLS[0]);
      expectUnverified(spec, review(spec, REVIEWER));
    } finally {
      for (const [k, v] of Object.entries(before)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  test('a key supplied with the approval is not a trust root', () => {
    const own = crypto.generateKeyPairSync('ed25519');
    const pem = own.publicKey.export({ type: 'spki', format: 'pem' });
    const spec = make(SKILLS[0]);
    const approval = approvals.sign(own.privateKey, cert.testReviewRequest(spec), REVIEWER, {
      public_key: pem,
      publicKey: pem,
    });
    expectUnverified(spec, review(spec, REVIEWER, approval));
  });

  test.each([
    ['is expired', { expires_at: new Date(Date.now() - 1000).toISOString() }, /expired/i],
    ['has no expiry', { expires_at: undefined }, /expir/i],
    ['has no nonce', { nonce: undefined }, /nonce/i],
  ])('a signed approval that %s is refused', (_title, overrides, reason) => {
    const spec = make(SKILLS[0]);
    const approval = people.approve(cert.testReviewRequest(spec), REVIEWER, overrides);
    const result = review(spec, REVIEWER, approval);
    expectUnverified(spec, result);
    expect(result.review_reason).toMatch(reason);
  });

  test('a correctly signed approval by someone who is not an approver is refused', () => {
    const spec = make(SKILLS[0]);
    const approval = people.approve(cert.testReviewRequest(spec), 'Somebody Else');
    expectUnverified(spec, review(spec, 'Somebody Else', approval));
  });

  test("another person's name on a signed approval is refused", () => {
    const spec = make(SKILLS[0]);
    const approval = people.approve(cert.testReviewRequest(spec), REVIEWER);
    expectUnverified(spec, review(spec, 'Second Person', approval));
  });

  test('without a configured trusted key nothing can be approved', () => {
    const spec = make(SKILLS[0]);
    const approval = people.approve(cert.testReviewRequest(spec));
    delete process.env.TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY;
    expectUnverified(spec, review(spec, REVIEWER, approval));
  });

  test('an approval for other content is refused', () => {
    const spec = make(SKILLS[0]);
    const approval = people.approve(cert.testReviewRequest(spec));
    spec.expected.exit_status = 7;
    expectUnverified(spec, review(spec, REVIEWER, approval));
  });

  test('an approval for another operation is refused', () => {
    const spec = make(SKILLS[0]);
    const request = cert.testReviewRequest(spec);
    const approval = people.approve({ ...request, remediation_id: `REM-${spec.id}` });
    expectUnverified(spec, review(spec, REVIEWER, approval));
  });

  test('a valid signed approval approves the test once', () => {
    const spec = make(SKILLS[1]);
    const approval = people.approve(cert.testReviewRequest(spec));
    const result = review(spec, REVIEWER, approval);
    expect(result.review_decision).toBe('APPROVED');
    expect(result.reviewer).toBe(REVIEWER);
    expect(spec.review.status).toBe('APPROVED');

    // A person who puts the test on hold cannot be overruled with the old approval.
    spec.review.status = 'HOLD';
    const again = review(spec, REVIEWER, approval);
    expectUnverified(spec, again);
    expect(again.review_reason).toMatch(/already used/i);
  });

  test('a status set by hand does not unlock execution', () => {
    const spec = make(SKILLS[0]);
    spec.review = { status: 'APPROVED', reviewer: REVIEWER, decision: 'APPROVED' };
    expect(() => execute(spec)).toThrow(/verified human approval/i);
  });

  test('a test changed after its approval cannot be executed', () => {
    const spec = make(SKILLS[0]);
    review(spec, REVIEWER, people.approve(cert.testReviewRequest(spec)));
    spec.expected.exit_status = 9;
    expect(() => execute(spec)).toThrow(/verified human approval/i);
  });

  test('an execution that ran nothing is reported as unverified, never as passed', () => {
    const spec = make(SKILLS[0]);
    review(spec, REVIEWER, people.approve(cert.testReviewRequest(spec)));
    const run = execute(spec);
    expect(run.status).toBe('UNVERIFIED');
    expect(run.provenance).toBe('SIMULATED');
    expect(run.repeatability.classification).toBe('UNVERIFIED');
    expect(run.repeatability.passed_runs).toBe(0);
  });
});

describe('test authoring: other decisions', () => {
  test.each(['REJECTED', 'HOLD'])('%s needs no signature, because it grants nothing', decision => {
    const spec = REVIEW_PATHS['test authoring'].make(SKILLS[0]);
    const pkg = authoring.prepareReviewPackage(spec);
    authoring.approveSpecification(pkg, spec, decision, 'Anyone', 'No');
    expect(spec.review.status).toBe(decision);
  });

  test('a test without a verified approval is not written into the test folder', () => {
    const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-materialize-'));
    try {
      const spec = REVIEW_PATHS['test authoring'].make(SKILLS[0]);
      spec.review.status = 'APPROVED';
      const refused = authoring.materializeTest(spec, { testDir });
      expect(refused.success).toBe(false);
      expect(refused.error).toMatch(/verified human approval/i);
      expect(fs.readdirSync(testDir)).toEqual([]);

      const good = REVIEW_PATHS['test authoring'].make(SKILLS[0]);
      const approval = people.approve(cert.testReviewRequest(good));
      REVIEW_PATHS['test authoring'].review(good, REVIEWER, approval);
      expect(authoring.materializeTest(good, { testDir }).success).toBe(true);
    } finally {
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  });
});

describe('promoting evidence', () => {
  const skill = 'sample-skill';
  let folder;
  let test_;
  let pkg;
  let run;

  beforeEach(() => {
    folder = newFolder(skill);
    test_ = {
      id: `TEST-${crypto.randomUUID()}`,
      skill_id: skill,
      claim: { id: 'CLM-1', statement: 'Returns a status', testability: 'DIRECT' },
      test_type: 'POSITIVE',
      review: { status: 'APPROVED' },
      independence: {
        verified: true,
        expectation_source: 'contract.outputs',
        implementation_source: 'skill.runtime_execution',
      },
      evidence_sources: [{ source_hash: folder.sourceHash }],
    };
    pkg = approvals.approvedReview(people, test_);
    run = approvals.passingRun();
  });

  const promote = (approval, over = {}) =>
    cert.promoteEvidence(
      over.test || test_,
      over.pkg || pkg,
      over.run || run,
      {},
      {
        agentDir: folder.agentDir,
        evidenceApprovals: { [test_.id]: approval },
      },
    );
  const request = () => cert.evidenceApprovalRequest(test_, pkg, run);
  const events = () =>
    cert
      .readLedgerEvents(skill)
      .filter(e => e.event === 'EVIDENCE_PROMOTED' && e.test_id === test_.id);

  function expectUnverified(result, reason) {
    expect(result).toMatchObject({ promoted: false, code: 'UNVERIFIED', status: 'UNVERIFIED' });
    if (reason) expect(result.reason).toMatch(reason);
    expect(result.evidence).toBeUndefined();
    expect(events()).toHaveLength(0);
  }

  test('a passing result without a signed approval stays unverified and says what to sign', () => {
    const result = promote(undefined);
    expectUnverified(result, /humanApproval/);
    expect(result.approval_request).toEqual(request());
  });

  test('a review approved by name only is refused even when the evidence is signed', () => {
    const named = { ...pkg, review_approval: undefined };
    expectUnverified(promote(people.approve(request()), { pkg: named }), /review/i);
  });

  test('a signed result is verified, and names the person who signed', () => {
    const result = promote(people.approve(request(), 'Second Person'));
    expect(result.promoted).toBe(true);
    expect(result.evidence.reviewer).toBe(REVIEWER);
    expect(result.evidence.evidence_approver).toBe('Second Person');
    expect(cert.verifyEvidenceRecord(result.evidence)).toMatchObject({ verified: true });
  });

  test('the same approval gives the same evidence, not a second one', () => {
    const approval = people.approve(request());
    const first = promote(approval);
    const second = promote(approval);
    expect(second.evidence.evidence_id).toBe(first.evidence.evidence_id);
    expect(events()).toHaveLength(1);
  });

  test('a used nonce cannot be used for another result', () => {
    const nonce = crypto.randomUUID();
    expect(promote(people.approve(request(), REVIEWER, { nonce })).promoted).toBe(true);
    run = approvals.passingRun();
    const replay = promote(people.approve(request(), REVIEWER, { nonce }));
    expect(replay.promoted).toBe(false);
    expect(replay.code).toBe('UNVERIFIED');
    expect(replay.reason).toMatch(/already used/i);
  });

  test('an approval cannot be moved to another execution result', () => {
    const approval = people.approve(request());
    expectUnverified(promote(approval, { run: approvals.passingRun() }), /mismatch/);
    expectUnverified(promote(approval, { run: { ...run, note: 'changed' } }), /mismatch/);
  });

  test('a review approval cannot stand in for the evidence approval', () => {
    expectUnverified(promote(pkg.review_approval), /mismatch/);
  });

  test.each([
    ['expired', { expires_at: new Date(Date.now() - 1).toISOString() }],
    ['without expiry', { expires_at: undefined }],
    ['without nonce', { nonce: undefined }],
  ])('an evidence approval %s is refused', (_t, overrides) => {
    expectUnverified(promote(people.approve(request(), REVIEWER, overrides)));
  });

  test('a simulated run cannot be promoted, even when it is signed', () => {
    run = { ...run, provenance: 'SIMULATED' };
    expectUnverified(promote(people.approve(request())), /simulated/i);
  });

  test.each([
    ['claim', t => ({ ...t, claim: { id: 'CLM-1', statement: 'Cures everything' } })],
    ['claim id', t => ({ ...t, claim: { ...t.claim, id: 'CLM-2' } })],
    ['test type', t => ({ ...t, test_type: 'SAFETY' })],
    [
      'independence',
      t => ({ ...t, independence: { ...t.independence, expectation_source: 'contract.state' } }),
    ],
  ])('a test whose %s differs from the reviewed one is refused', (_t, change) => {
    expectUnverified(promote(people.approve(request()), { test: change(test_) }), /reviewed/i);
  });

  test('evidence that is not tied to a source version is refused', () => {
    test_ = { ...test_, evidence_sources: [] };
    pkg = approvals.approvedReview(people, test_);
    expectUnverified(promote(people.approve(request())), /source/i);
  });

  test('a revocation ends earlier evidence, and a new signature is needed afterwards', () => {
    const approval = people.approve(request());
    const { evidence } = promote(approval);
    expect(cert.verifyEvidenceRecord(evidence).verified).toBe(true);

    cert.revokeCertification(skill, 'Flaw found');
    expect(cert.verifyEvidenceRecord(evidence)).toMatchObject({ verified: false });
    expect(promote(approval)).toMatchObject({ promoted: false, code: 'UNVERIFIED' });

    expect(promote(people.approve(request())).promoted).toBe(true);
  });

  test('a further ledger entry cannot undo a revocation', () => {
    const { evidence } = promote(people.approve(request()));
    const first = cert.revokeCertification(skill, 'First');
    const again = promote(people.approve(request())).evidence;
    cert.revokeCertification(skill, 'Second');
    const known = cert.readLedgerEvents(skill).find(e => e.event === 'CERTIFICATION_REVOKED');
    expect(first.success).toBe(true);
    for (const event_id of [null, undefined, known.event_id]) {
      cert.appendLedgerEvent({ event: 'CERTIFICATION_REVOKED', skill_id: skill, event_id });
      expect(cert.verifyEvidenceRecord(evidence).verified).toBe(false);
      expect(cert.verifyEvidenceRecord(again).verified).toBe(false);
    }
  });

  describe('with a ledger file', () => {
    const NAME = 'TRIBUNAL_SKILL_CERT_LEDGER_PATH';
    let before;
    beforeEach(() => {
      before = process.env[NAME];
    });
    afterEach(() => {
      if (before === undefined) delete process.env[NAME];
      else process.env[NAME] = before;
    });

    test('another ledger path does not hide a revocation in the default ledger', () => {
      process.env[NAME] = path.join(folder.agentDir, 'other.jsonl');
      const { evidence } = promote(people.approve(request()));
      expect(cert.verifyEvidenceRecord(evidence).verified).toBe(true);
      const read = fs.readFileSync;
      const exists = fs.existsSync;
      const line = JSON.stringify({
        event: 'CERTIFICATION_REVOKED',
        skill_id: skill,
        event_id: 'E',
      });
      jest
        .spyOn(fs, 'existsSync')
        .mockImplementation(f => f === cert.LEDGER_PATH || exists.call(fs, f));
      jest
        .spyOn(fs, 'readFileSync')
        .mockImplementation((f, ...rest) =>
          f === cert.LEDGER_PATH ? `${line}\n` : read.call(fs, f, ...rest),
        );
      try {
        expect(cert.verifyEvidenceRecord(evidence).verified).toBe(false);
      } finally {
        jest.restoreAllMocks();
      }
    });

    test('a revocation and a used approval count in every ledger, wherever they were written', () => {
      const { evidence } = promote(people.approve(request()));
      const other = () => {
        process.env[NAME] = path.join(folder.agentDir, `${crypto.randomUUID()}.jsonl`);
      };
      other();
      const human = humanValidation.createReviewPackage(`skill-${crypto.randomUUID()}`, 1, 2);
      const validate = approval =>
        humanValidation.processHumanValidation(human, 'ACCEPT', REVIEWER, 'Good', { approval });
      const approval = people.approve(validate().approval_request);
      expect(validate(approval).status).toBe('VERIFIED');
      expect(cert.verifyEvidenceRecord(evidence).verified).toBe(true);
      cert.revokeCertification(skill, 'Flaw found');
      const again = promote(people.approve(request())).evidence;
      for (const change of [() => {}, other, () => delete process.env[NAME]]) {
        change();
        expect(cert.verifyEvidenceRecord(evidence).verified).toBe(false);
        expect(cert.verifyEvidenceRecord(again).verified).toBe(true);
        expect(validate(approval).unverified_reason).toMatch(/already used/);
      }
    });

    test('a revocation is kept where it can be written, and a failure is reported', () => {
      const { evidence } = promote(people.approve(request()));
      const configured = path.join(folder.agentDir, 'ledger.jsonl');
      process.env[NAME] = configured;
      process.env.TRIBUNAL_WRITE_TEST_LEDGER = '1';
      const open = fs.openSync;
      const refuse = blocked =>
        jest.spyOn(fs, 'openSync').mockImplementation((file, ...rest) => {
          // Never write into the ledger of the package in this test.
          if (file === blocked || file === cert.LEDGER_PATH) throw new Error('EPERM: refused');
          return open.call(fs, file, ...rest);
        });
      refuse(cert.LEDGER_PATH);
      try {
        expect(() => cert.revokeCertification(skill, 'Flaw found')).toThrow(/EPERM: refused/);
      } finally {
        jest.restoreAllMocks();
        delete process.env.TRIBUNAL_WRITE_TEST_LEDGER;
      }
      expect(fs.existsSync(configured)).toBe(true);
      expect(fs.readFileSync(configured, 'utf8')).toContain('CERTIFICATION_REVOKED');
      expect(cert.verifyEvidenceRecord(evidence).verified).toBe(false);
    });

    test('says what to sign even when the approval lock cannot be taken', () => {
      process.env[NAME] = path.join(folder.agentDir, 'ledger.jsonl');
      fs.mkdirSync(`${process.env[NAME]}.approvals.lock`);
      let result;
      expect(() => (result = promote(undefined))).not.toThrow();
      expectUnverified(result, /ledger/i);
      expect(result.approval_request).toEqual(request());
    }, 30000);

    test('two processes cannot both use one approval', async () => {
      process.env[NAME] = path.join(folder.agentDir, 'ledger.jsonl');
      const list = Array.from({ length: 12 }, (_, i) => {
        const human = humanValidation.createReviewPackage('race-skill', 1, i);
        const { approval_request } = humanValidation.processHumanValidation(human, 'ACCEPT');
        return { human, approval: people.approve(approval_request) };
      });
      const input = path.join(folder.agentDir, 'list.json');
      fs.writeFileSync(input, JSON.stringify(list));
      const code = `
        const [module_, input, start] = process.argv.slice(1);
        const { processHumanValidation } = require(module_);
        const list = JSON.parse(require('fs').readFileSync(input, 'utf8'));
        while (Date.now() < Number(start));
        console.log(JSON.stringify(list.map(({ human, approval }) =>
          processHumanValidation(human, 'ACCEPT', undefined, undefined, { approval }).status)));`;
      const args = [require.resolve(`${S}skill_human_validation`), input, Date.now() + 2500];
      const runs = await Promise.all(
        [1, 2].map(
          () =>
            new Promise((resolve, reject) => {
              const child = spawn(process.execPath, ['-e', code, ...args.map(String)], {
                env: { ...process.env },
              });
              let text = '';
              child.stdout.on('data', data => (text += data));
              child.stderr.on('data', data => (text += data));
              child.on('error', reject);
              child.on('close', () => resolve(text));
            }),
        ),
      );
      const [a, b] = runs.map(text => JSON.parse(text));
      expect(a.map((status, i) => [status, b[i]].filter(s => s === 'VERIFIED').length)).toEqual(
        Array(12).fill(1),
      );
    }, 60000);

    test('a damaged ledger does not stop a revocation, a refusal or a human validation', () => {
      const { evidence } = promote(people.approve(request()));
      const file = path.join(folder.agentDir, 'ledger.jsonl');
      process.env[NAME] = file;
      fs.writeFileSync(file, '{"torn');
      let revoked;
      expect(() => (revoked = cert.revokeCertification(skill, 'Flaw found'))).not.toThrow();
      expect(revoked).toMatchObject({
        success: true,
        revocation: { previous_status: 'UNKNOWN' },
      });
      // Repairing the damaged line must not lose the revocation.
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      expect(lines[0]).toBe('{"torn');
      fs.writeFileSync(file, lines.slice(1).join('\n'));
      expect(cert.verifyEvidenceRecord(evidence).verified).toBe(false);

      fs.writeFileSync(file, '{"torn');
      const human = humanValidation.createReviewPackage(skill, 1, 2);
      expect(
        humanValidation.processHumanValidation(human, 'ACCEPT', REVIEWER, 'Good'),
      ).toMatchObject({
        status: 'UNVERIFIED',
        unverified_reason: expect.stringMatching(/ledger/i),
      });
      process.env[NAME] = folder.agentDir; // a folder: nothing can be written
      const stale = { ...test_, evidence_sources: [{ source_hash: '0'.repeat(64) }] };
      expect(promote(undefined, { test: stale })).toMatchObject({
        promoted: false,
        reason: expect.stringMatching(/SOURCE_STALE/),
      });
    });

    test.each(['{"event":', 'null'])('a damaged ledger (%s) gives a reason, not a crash', line => {
      const approval = people.approve(request());
      const { evidence } = promote(approval);
      process.env[NAME] = path.join(folder.agentDir, 'ledger.jsonl');
      fs.writeFileSync(process.env[NAME], `${line}\n`);
      expect(cert.verifyEvidenceRecord(evidence)).toMatchObject({
        verified: false,
        reason: expect.stringMatching(/ledger/i),
      });
      expect(promote(approval)).toMatchObject({
        code: 'UNVERIFIED',
        reason: expect.stringMatching(/ledger/i),
      });
      const review = cert.approveTestReview(
        test_,
        people.approve(cert.testReviewRequest(test_)),
        REVIEWER,
      );
      expect(review).toMatchObject({ valid: false, reason: expect.stringMatching(/ledger/i) });
    });
  });

  test('a run in which not every repetition passed is not promoted', () => {
    run.repeatability.passed_runs = 0;
    const result = promote(people.approve(request()));
    expect(result).toMatchObject({ promoted: false, code: 'PROMOTION_REJECTED' });
  });

  test.each([
    ['simulated', r => ({ ...r, provenance: 'SIMULATED' })],
    ['failed', r => ({ ...r, status: 'FAIL' })],
    ['with a failed assertion', r => ({ ...r, assertions: { failed: ['x'] } })],
    [
      'too short',
      r => ({ ...r, repeatability: { classification: 'DETERMINISTIC', runs: 1, passed_runs: 1 } }),
    ],
    [
      'not repeatable',
      r => ({ ...r, repeatability: { classification: 'UNSTABLE', runs: 5, passed_runs: 5 } }),
    ],
    [
      'partly failed',
      r => ({ ...r, repeatability: { classification: 'STABLE', runs: 5, passed_runs: 4 } }),
    ],
  ])('a record made by hand from a signed run that is %s is refused', (_title, change) => {
    const { evidence } = promote(people.approve(request()));
    const bad = change(run);
    const forged = {
      ...evidence,
      execution_hash: bad.evidence.hash,
      repeatability: bad.repeatability,
      authorization: {
        ...evidence.authorization,
        execution: cert.executionSummary(bad),
        evidence_approval: people.approve(cert.evidenceApprovalRequest(test_, pkg, bad)),
      },
    };
    forged.evidence_id = cert.evidenceIdFor(forged.authorization);
    expect(cert.verifyEvidenceRecord(forged)).toMatchObject({
      verified: false,
      reason: expect.stringMatching(/execution/i),
    });
  });

  test.each([
    ['is not independent', { independence: { verified: false } }, /independent/i],
    [
      'expects what the implementation returned',
      {
        independence: { verified: true, expectation_source: 'runtime', implementation_source: 'x' },
      },
      /CIRCULAR/,
    ],
    ['names no source version', { evidence_sources: [] }, /source version/],
  ])('a record made by hand from a signed test that %s is refused', (_title, change, reason) => {
    const { evidence } = promote(people.approve(request()));
    const bad = { ...test_, ...change };
    const review = approvals.approvedReview(people, bad);
    const forged = {
      ...evidence,
      source_freshness: { source_hash: bad.evidence_sources[0]?.source_hash },
      authorization: {
        reviewed_test: review.reviewed_test,
        review_approval: review.review_approval,
        execution: cert.executionSummary(run),
        evidence_approval: people.approve(cert.evidenceApprovalRequest(bad, review, run)),
      },
    };
    forged.evidence_id = cert.evidenceIdFor(forged.authorization);
    expect(cert.verifyEvidenceRecord(forged)).toMatchObject({
      verified: false,
      reason: expect.stringMatching(reason),
    });
  });

  test('an approval is read once, so it cannot change while it is checked', () => {
    const nonce = crypto.randomUUID();
    expect(promote(people.approve(request(), REVIEWER, { nonce })).promoted).toBe(true);
    run = approvals.passingRun();
    const signed = people.approve(request(), REVIEWER, { nonce });
    let reads = 0;
    const shifting = Object.defineProperty({ ...signed }, 'nonce', {
      enumerable: true,
      get: () => (++reads > 3 ? 'another' : nonce),
    });
    expect(promote(shifting).promoted).toBe(false);
  });

  test('an evidence record is only as good as its signatures', () => {
    const { evidence } = promote(people.approve(request()));
    for (const change of [
      { claim_id: 'CLM-9' },
      { evidence_id: 'EVD-other' },
      { trust_rank: 5 },
      { skill_id: 'other-skill' },
      { test_id: 'T' },
      { reviewer: 'Somebody Else' },
      { evidence_approver: 'Somebody Else' },
      { execution_hash: 'other' },
      { trust_level: 'E5' },
      { repeatability: { classification: 'DETERMINISTIC', runs: 500, passed_runs: 500 } },
      { source_freshness: { verified: true, source_hash: 'other' } },
      { authorization: undefined },
      { authorization: { ...evidence.authorization, evidence_approval: undefined } },
      { authorization: { ...evidence.authorization, review_approval: undefined } },
    ]) {
      expect(cert.verifyEvidenceRecord({ ...evidence, ...change }).verified).toBe(false);
    }
    people.restore();
    expect(cert.verifyEvidenceRecord(evidence).verified).toBe(false);
  });

  test.each([
    ['review_approval', 'reviewer', /^Test review: /],
    ['evidence_approval', 'evidence_approver', /^Evidence: /],
  ])('a forged %s is refused even when the record names no signer', (part, signer, reason) => {
    const { evidence } = promote(people.approve(request()));
    expect(cert.verifyEvidenceRecord(evidence).verified).toBe(true);
    const { authorization } = evidence;
    const forged = {
      ...evidence,
      [signer]: undefined,
      authorization: {
        ...authorization,
        [part]: { ...authorization[part], signature: Buffer.alloc(64).toString('base64') },
      },
    };
    expect(cert.verifyEvidenceRecord(forged)).toEqual({
      verified: false,
      reason: expect.stringMatching(reason),
    });
  });

  describe('and the results built on it', () => {
    const claims = () => [test_.claim];
    const states = approval =>
      cert.evaluateClaimStates(
        claims(),
        [{ test_id: test_.id, skill_id: skill, claim_id: 'CLM-1', test_type: 'POSITIVE' }],
        { [test_.id]: pkg },
        { [test_.id]: run },
        { agentDir: folder.agentDir, evidenceApprovals: { [test_.id]: approval } },
      );
    const certify = s =>
      cert.evaluateSkillCertification(skill, claims(), s, { agentDir: folder.agentDir });

    test('an unsigned result gives an UNVERIFIED claim and no certification', () => {
      const result = states(undefined);
      expect(result['CLM-1']).toMatchObject({ status: 'UNVERIFIED', certifying: false });
      const skillResult = certify(result);
      expect(skillResult.behavioral_certified).toBe(false);
      expect(skillResult.coverage).toBe(0);
      expect(skillResult.claims_summary.unverified).toBe(1);
      expect(skillResult.reason).toMatch(/human approval/i);
    });

    test('a review that was refused gives an UNVERIFIED claim, not a pending one', () => {
      const refused = expansion.reviewExpansionTest(test_, 'Anyone');
      const result = cert.evaluateClaimStates(
        claims(),
        [{ test_id: test_.id, skill_id: skill, claim_id: 'CLM-1', test_type: 'POSITIVE' }],
        { [test_.id]: refused },
        { [test_.id]: run },
        { agentDir: folder.agentDir },
      );
      expect(result['CLM-1'].status).toBe('UNVERIFIED');
    });

    test('a signed result certifies', () => {
      const skillResult = certify(states(people.approve(request())));
      expect(skillResult).toMatchObject({ status: 'BEHAVIORALLY_CERTIFIED', coverage: 100 });
    });

    test('the word VERIFIED in a claim state is not counted without its evidence', () => {
      expect(certify({ 'CLM-1': { status: 'VERIFIED' } }).coverage).toBe(0);
      const other = states(people.approve(request()))['CLM-1'];
      const moved = cert.evaluateSkillCertification(
        skill,
        [{ id: 'CLM-7', testability: 'DIRECT' }],
        { 'CLM-7': other },
        { agentDir: folder.agentDir },
      );
      expect(moved.coverage).toBe(0);
    });

    test.each([
      ['FAIL', 'EXECUTION_FAILED'],
      ['PASS', 'NONDETERMINISTIC'],
    ])('a failed test is not hidden by a passing one, in any order (%s)', (status, expected) => {
      const failed = {
        ...run,
        status,
        repeatability: { ...run.repeatability, classification: 'NONDETERMINISTIC' },
      };
      const items = [test_.id, 'FAILED-TEST'].map(test_id => ({
        test_id,
        skill_id: skill,
        claim_id: 'CLM-1',
        test_type: 'POSITIVE',
      }));
      const approval = people.approve(request());
      for (const inventory of [items, [...items].reverse()]) {
        const result = cert.evaluateClaimStates(
          claims(),
          inventory,
          { [test_.id]: pkg, 'FAILED-TEST': pkg },
          { [test_.id]: run, 'FAILED-TEST': failed },
          { agentDir: folder.agentDir, evidenceApprovals: { [test_.id]: approval } },
        );
        expect(result['CLM-1']).toMatchObject({ status: expected, certifying: false });
      }
    });

    test.each([
      ['TEST_REJECTED', { review_decision: 'REJECTED' }, false],
      ['STALE', { source_evidence: [{ source_hash: '1'.repeat(64) }] }, false],
      // Nothing was found against the claim: a test that is not finished yet does not count.
      ['VERIFIED', { review_decision: 'UNVERIFIED' }, true],
    ])(
      'next to a passing test, another test can make the claim %s',
      (status, change, certifies) => {
        const items = [test_.id, 'OTHER-TEST'].map(test_id => ({
          test_id,
          skill_id: skill,
          claim_id: 'CLM-1',
          test_type: 'POSITIVE',
        }));
        const approval = people.approve(request());
        for (const inventory of [items, [...items].reverse()]) {
          const result = cert.evaluateClaimStates(
            claims(),
            inventory,
            { [test_.id]: pkg, 'OTHER-TEST': { ...pkg, ...change } },
            { [test_.id]: run, 'OTHER-TEST': run },
            { agentDir: folder.agentDir, evidenceApprovals: { [test_.id]: approval } },
          );
          expect(result['CLM-1']).toMatchObject({ status, certifying: certifies });
          expect(certify(result).behavioral_certified).toBe(certifies);
        }
      },
    );

    test('two statements with one claim id are two claims, in any order', () => {
      const signed = states(people.approve(request()));
      const list = [test_.claim, { ...test_.claim, statement: 'Never leaks secrets' }];
      for (const order of [list, [...list].reverse()]) {
        const result = cert.evaluateSkillCertification(skill, order, signed, {
          agentDir: folder.agentDir,
        });
        expect(result).toMatchObject({ coverage: 50, behavioral_certified: false });
      }
    });

    test('a claim that is listed twice counts once', () => {
      const signed = states(people.approve(request()));
      const list = [...Array(19).fill(test_.claim), { id: 'CLM-2', testability: 'DIRECT' }];
      const result = cert.evaluateSkillCertification(skill, list, signed, {
        agentDir: folder.agentDir,
      });
      expect(result.coverage).toBe(50);
      expect(result.behavioral_certified).toBe(false);
    });

    test('evidence does not cover another statement with the same claim id', () => {
      const result = cert.evaluateSkillCertification(
        skill,
        [{ ...test_.claim, statement: 'Never leaks secrets' }],
        states(people.approve(request())),
        { agentDir: folder.agentDir },
      );
      expect(result.coverage).toBe(0);
    });

    test('evidence for an older version of the skill does not certify the new one', () => {
      const old = states(people.approve(request()));
      fs.appendFileSync(folder.file, 'changed\n');
      expect(certify(old).behavioral_certified).toBe(false);
    });
  });
});

describe('results that no one signed', () => {
  test('test results alone do not certify a skill', () => {
    const claims = [claimOf(SKILLS[0])];
    const raw = { test_id: 'T', skill_id: SKILLS[0], ...approvals.passingRun() };
    const result = authoring.evaluateCertification(SKILLS[0], [raw], claims);
    expect(result.status).toBe('UNVERIFIED');
    expect(result.verified_claims).toBe(0);
    expect(result.coverage_pct).toBe(0);
  });

  test('verified evidence for the claims does certify a skill, counting a claim once', () => {
    const folder = newFolder('sample-skill');
    const one = approvals.verifiedClaim(people, folder, 'sample-skill', 'CLM-1');
    const claims = ['CLM-1', 'CLM-2'].map(id => ({ id, testability: 'DIRECT' }));
    const result = { ...one.run, promoted_evidence: one.state.evidence[0] };
    const options = { agentDir: folder.agentDir };
    const half = authoring.evaluateCertification('sample-skill', [result, result], claims, options);
    expect(half).toMatchObject({ status: 'PARTIAL', verified_claims: 1, coverage_pct: 50 });
    const all = () =>
      authoring.evaluateCertification('sample-skill', [result], claims.slice(0, 1), options);
    expect(all()).toMatchObject({ status: 'BEHAVIORALLY_CERTIFIED', verified_claims: 1 });

    fs.appendFileSync(folder.file, 'changed\n');
    expect(all()).toMatchObject({ status: 'UNVERIFIED', verified_claims: 0 });
  });

  function skillWithAssertions() {
    const folder = newFolder('asserting-skill');
    fs.writeFileSync(
      folder.file,
      '---\nname: asserting-skill\ndescription: Deterministic test skill\ntriggers:\n  - build widget\nverification:\n  assertions:\n    - Exit code 0\n---\n# Skill\nUse `run_command` cleanly.\n',
    );
    return folder.agentDir;
  }
  const pass = () => ({
    status: 'PASS',
    stdout_hash: 'same',
    observation: { exit_code: 0, artifacts: [], assertions: ['Exit code 0'] },
  });

  test.each([
    ['its own mock run', undefined, 'SIMULATED'],
    ['a run supplied by the caller', () => [pass(), pass(), pass()], 'CALLER_SUPPLIED'],
  ])('evidence acquisition does not certify %s', (_title, executor, provenance) => {
    const agentDir = skillWithAssertions();
    // The mock run hashes the time, so it only looks repeatable while the clock stands still.
    jest.useFakeTimers({ now: Date.now() });
    let result;
    try {
      result = acquisition.acquireEvidenceForSkill('asserting-skill', { agentDir, executor });
    } finally {
      jest.useRealTimers();
    }
    expect(result.state).toBe('AWAITING_VALIDATION');
    expect(result.execution_provenance).toBe(provenance);
    expect(result.certification.behavioral.status).toBe('UNVERIFIED');
    expect(result.certification.safety.status).toBe('UNVERIFIED');
    expect(result.certification.overall.status).toBe('HUMAN_REQUIRED');
    expect(result.verified_scenarios).toBe(0);
    expect(result.coverage).toBe(0);
    expect(result.review_package.hash).toMatch(/^[0-9a-f]{64}$/);
    // The person who signs must see where the results came from.
    expect(result.review_package.observations.execution_provenance).toBe(provenance);
  });
});

describe('recording a human validation', () => {
  const makePkg = () => humanValidation.createReviewPackage('sample-skill', { a: 1 }, { b: 2 });

  test('a name alone is recorded as unverified', () => {
    const pkg = makePkg();
    const result = humanValidation.processHumanValidation(pkg, 'ACCEPT', REVIEWER, 'Good');
    expect(result).toMatchObject({ decision: 'ACCEPT', status: 'UNVERIFIED' });
    expect(result.approval_request.candidate_digest).toMatch(/^[0-9a-f]{64}$/);
  });

  test('a signature for this package and decision is recorded as verified', () => {
    const pkg = makePkg();
    const { approval_request } = humanValidation.processHumanValidation(
      pkg,
      'ACCEPT',
      REVIEWER,
      'Good',
    );
    const approval = people.approve(approval_request);
    const run = (p, decision, reason = 'Good') =>
      humanValidation.processHumanValidation(p, decision, REVIEWER, reason, { approval });
    expect(run(pkg, 'ACCEPT', 'Another reason').status).toBe('UNVERIFIED');
    expect(run(pkg, 'REJECT').status).toBe('UNVERIFIED');
    expect(run({ ...pkg, observations: { b: 3 } }, 'ACCEPT').status).toBe('UNVERIFIED');
    expect(run(pkg, 'ACCEPT').status).toBe('VERIFIED');
    expect(run(pkg, 'ACCEPT')).toMatchObject({
      status: 'UNVERIFIED',
      unverified_reason: expect.stringMatching(/already used/),
    });
  });

  test('a skill id that is not text is refused, because its uses cannot be found again', () => {
    const pkg = humanValidation.createReviewPackage(['x'], 1, 2);
    const { approval_request } = humanValidation.processHumanValidation(pkg, 'ACCEPT');
    const approval = people.approve(approval_request);
    const result = humanValidation.processHumanValidation(pkg, 'ACCEPT', undefined, undefined, {
      approval,
    });
    expect(result.status).toBe('UNVERIFIED');
  });

  test('a signature from before a revocation is not accepted after it', () => {
    const pkg = humanValidation.createReviewPackage('revoked-skill', {}, {});
    const first = humanValidation.processHumanValidation(pkg, 'ACCEPT', REVIEWER, 'Good');
    const approval = people.approve(first.approval_request);
    cert.revokeCertification('revoked-skill', 'Flaw found');
    const after = humanValidation.processHumanValidation(pkg, 'ACCEPT', REVIEWER, 'Good', {
      approval,
    });
    expect(after.status).toBe('UNVERIFIED');
  });
});

describe('checking evidence that was handed in', () => {
  let one;

  beforeEach(() => {
    one = approvals.verifiedClaim(people, newFolder('sample-skill'), 'sample-skill', 'CLM-1');
  });

  const nameOnly = skill_id => ({
    evidence_id: 'EVD-1',
    test_id: 'T-1',
    claim_id: 'C-1',
    skill_id,
    reviewer: 'Tribunal Certified Security Officer (STD-100)',
    trust_level: 'E5',
    execution_hash: 'H',
    source_hash: 'S',
  });

  test.each(['agentshield-security', 'standard-skill'])(
    'reviewer authority over %s is not a name',
    skill => {
      const result = finalCorpus.validateReviewerAuthority([nameOnly(skill)]);
      expect(result.valid).toBe(false);
      expect(result.invalid_reviews[0].error).toBe('UNVERIFIED_HUMAN_APPROVAL');
    },
  );

  test('lineage needs signatures, not matching names', () => {
    const [evidence] = one.state.evidence;
    expect(corpus.validateEvidenceLineage(evidence, one.test, one.review, one.run).valid).toBe(
      true,
    );
    const unsigned = { ...evidence, authorization: undefined };
    const result = corpus.validateEvidenceLineage(unsigned, one.test, one.review, one.run);
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/UNVERIFIED/);
  });

  test('a wave with unsigned promoted evidence is rejected', () => {
    const folder = folders[0];
    const wave = promotedEvidence =>
      corpus.validateWave({ promotedEvidence }, null, { agentDir: folder.agentDir });
    expect(wave(one.state.evidence).status).toBe('PASS');
    expect(wave([{ ...one.state.evidence[0], authorization: undefined }]).status).toBe('FAIL');
  });

  test('a wave cannot newly certify a skill without verified evidence for it', () => {
    const { agentDir } = folders[0];
    const snapshot = status => ({ skills: { 'sample-skill': { status } } });
    const wave = (status, promotedEvidence) =>
      corpus.validateWave(
        { promotedEvidence, currentSnapshot: snapshot(status) },
        snapshot('PARTIAL'),
        { agentDir },
      );
    for (const status of ['BEHAVIORALLY_CERTIFIED', 'HIGH_CONFIDENCE']) {
      expect(wave(status, []).status).toBe('FAIL');
      expect(wave(status, undefined).status).toBe('FAIL');
      expect(wave(status, one.state.evidence).status).toBe('PASS');
    }
    expect(wave('PARTIAL', []).status).toBe('PASS');
    const first = corpus.validateWave(
      { currentSnapshot: snapshot('BEHAVIORALLY_CERTIFIED') },
      null,
      { agentDir },
    );
    expect(first.status).toBe('FAIL');
  });

  test('a wave checks the age of lineage evidence, stated coverage and revocations', () => {
    const skill = 'wave-skill'; // revoked below, so not shared with other tests
    const { agentDir, file } = newFolder(skill);
    const own = approvals.verifiedClaim(people, folders.at(-1), skill, 'CLM-1');
    const [evidence] = own.state.evidence;
    const lineageRecords = [
      { evidence, testSpec: own.test, reviewPkg: own.review, execResult: own.run },
    ];
    const snapshot = (extra = {}) => ({
      skills: { [skill]: { status: 'BEHAVIORALLY_CERTIFIED', ...extra } },
    });
    const wave = (data, before = null) => corpus.validateWave(data, before, { agentDir });
    const total = verified => snapshot({ claims_summary: { total: verified, verified } });
    expect(wave({ lineageRecords, currentSnapshot: total(1) }).status).toBe('PASS');
    expect(wave({ lineageRecords, currentSnapshot: total(50) }).status).toBe('FAIL');

    // Unchanged since the last wave: accepted, but the result says that it was not checked.
    const carried = wave({ currentSnapshot: snapshot() }, snapshot());
    expect(carried.status).toBe('PASS');
    expect(carried.warnings.join()).toMatch(/NOT_CHECKED_AGAIN \[wave-skill\]/);

    fs.appendFileSync(file, 'changed\n');
    const stale = wave({ lineageRecords, currentSnapshot: snapshot() });
    expect(stale.status).toBe('FAIL');
    expect(stale.errors.join()).toMatch(/STALE_EVIDENCE/);

    cert.revokeCertification(skill, 'Flaw found');
    const revoked = wave({ currentSnapshot: snapshot() }, snapshot());
    expect(revoked.status).toBe('FAIL');
  });

  test('a wave does not accept a summary that is unusable, too low or larger than its evidence', () => {
    const skill = 'summary-skill'; // never revoked by another test
    const folder = newFolder(skill);
    const { agentDir } = folder;
    const { evidence } = approvals.verifiedClaim(people, folder, skill, 'CLM-1').state;
    const wave = (now, before, promotedEvidence = evidence) => {
      const snapshot = profile => ({
        skills: { [skill]: { status: 'BEHAVIORALLY_CERTIFIED', ...profile } },
      });
      return corpus.validateWave(
        { promotedEvidence, currentSnapshot: snapshot(now) },
        before && snapshot(before),
        { agentDir },
      );
    };
    const counts = (verified, total = verified) => ({ claims_summary: { verified, total } });
    expect(wave(counts(1)).status).toBe('PASS');
    for (const verified of ['x', '1', {}, [1, 2], NaN, null, -5, 0, 1.5]) {
      expect([verified, wave(counts(verified), null, []).status]).toEqual([verified, 'FAIL']);
      expect([verified, wave(counts(verified)).status]).toEqual([verified, 'FAIL']);
    }
    expect(wave(counts(1, 'x')).status).toBe('FAIL');
    expect(wave(counts(1, 50)).errors.join()).toMatch(/2% of its claims/);
    expect(wave({ status: 'HIGH_CONFIDENCE', ...counts(1, 50) }).status).toBe('FAIL');
    // The same status with more verified claims than before is not a carried-over status.
    const grown = wave(counts(400), counts(4), []);
    expect(grown.errors.join()).toMatch(/evidence for 400 claim\(s\) in this wave, found 0/);
    expect(wave(counts(4), counts(4), []).status).toBe('PASS');
    expect(wave(counts(2, 1)).errors.join()).toMatch(/INVALID_SUMMARY/);
    // Fields that say different things: a reader may use the one that was not checked.
    for (const profile of [
      { status: 'PARTIAL', certification_status: 'BEHAVIORALLY_CERTIFIED' },
      { certification_status: 'PARTIAL', ...counts(1) },
      { status: 'PARTIAL', behavioral_certified: true, coverage: 100 },
    ]) {
      expect(wave(profile).errors.join()).toMatch(/CONTRADICTORY_STATUS \[summary-skill\]/);
    }
    const agreeing = { certification_status: 'BEHAVIORALLY_CERTIFIED', behavioral_certified: true };
    expect(wave({ ...agreeing, ...counts(1) }).status).toBe('PASS');
    // Without a total nobody can tell how much of the skill is covered.
    expect(wave({}).warnings.join()).toMatch(/NO_CLAIM_TOTAL \[summary-skill\]/);
  });

  test.each(['statement', 'claim_statement'])(
    'the final corpus compares the %s of a claim',
    key => {
      const run = statement =>
        finalCorpus.runFullCorpusValidation({
          claimRegistry: [{ claim_id: 'CLM-1', skill_id: 'sample-skill', [key]: statement }],
          evidenceRegistry: one.state.evidence,
          terminalClassifications: [
            { skill_id: 'sample-skill', terminal_state: 'BEHAVIORALLY_CERTIFIED' },
          ],
        }).results.certification_support.valid;
      expect(run('Statement of CLM-1')).toBe(true);
      expect(run(undefined)).toBe(true);
      expect(run('Never leaks secrets')).toBe(false);
    },
  );

  test('one verified claim does not support a certification of many claims', () => {
    const claimRegistry = ['CLM-1', 'CLM-2', 'CLM-3'].map(claim_id => ({
      claim_id,
      skill_id: 'sample-skill',
    }));
    const result = finalCorpus.runFullCorpusValidation(
      {
        claimRegistry,
        testRegistry: [one.test],
        evidenceRegistry: one.state.evidence,
        terminalClassifications: [
          { skill_id: 'sample-skill', terminal_state: 'BEHAVIORALLY_CERTIFIED' },
        ],
        totalCorpusCount: 1,
      },
      { agentDir: path.join(folders[0].agentDir, 'skills') },
    );
    expect(result.results.certification_support).toEqual({
      valid: false,
      unsupported_skills: ['sample-skill'],
    });
  });

  test('evidence whose skill file is not found is not fresh', () => {
    const result = finalCorpus.validateSourceFreshness([], one.state.evidence, folders[0].agentDir);
    expect(result.valid).toBe(false);
  });

  test('a corpus cannot list a skill as certified without verified evidence for it', () => {
    const run = (terminal_state, evidenceRegistry) =>
      finalCorpus.runFullCorpusValidation(
        {
          skills: [{ name: 'sample-skill' }],
          claimRegistry: [{ claim_id: 'CLM-1', skill_id: 'sample-skill' }],
          testRegistry: [one.test],
          evidenceRegistry,
          terminalClassifications: [{ skill_id: 'sample-skill', terminal_state }],
          totalCorpusCount: 1,
        },
        { agentDir: path.join(folders[0].agentDir, 'skills') },
      );
    expect(run('BEHAVIORALLY_CERTIFIED', one.state.evidence).status).toBe('PASS');
    expect(run('BEHAVIORALLY_CERTIFIED', []).status).toBe('FAIL');
    expect(run('HIGH_CONFIDENCE', []).status).toBe('FAIL');
    expect(run('UNPROVABLE', []).status).toBe('PASS');
  });
});
