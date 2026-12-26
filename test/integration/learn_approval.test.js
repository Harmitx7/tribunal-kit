'use strict';

/**
 * TK-035: only the holder of the key that the maintainer configured can approve a skill change
 * with `tk learn`. Nothing that comes with the command may decide who is trusted.
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { cmdLearn } = require('../../src/commands/learn');
const evolution = require('../../src/evolution/engine');

const CLI = path.resolve(__dirname, '../../bin/wrapper.js');
const KEY = 'TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY';
const NAMES = 'TRIBUNAL_WRITE_APPROVERS';
const ORIGINAL = '# Demo\noriginal\n';
const APPROVED = '# Demo\napproved change\n';
const MINUTE = 60000;

const newKeys = () => crypto.generateKeyPairSync('ed25519');
const pem = ({ publicKey }) => publicKey.export({ type: 'spki', format: 'pem' }).toString();

describe('approving a skill change with tk learn', () => {
  const maintainer = newKeys();
  const stranger = newKeys();
  let project;
  let agentDir;
  let skill;
  let savedEnv;

  beforeEach(() => {
    savedEnv = { [KEY]: process.env[KEY], [NAMES]: process.env[NAMES] };
    process.env[KEY] = pem(maintainer);
    process.env[NAMES] = 'alice';
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'tk learn '));
    agentDir = path.join(project, '.agent');
    skill = path.join(agentDir, 'skills', 'demo', 'SKILL.md');
    fs.mkdirSync(path.dirname(skill), { recursive: true });
    fs.writeFileSync(skill, ORIGINAL);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const [name, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(project, { recursive: true, force: true, maxRetries: 5 });
  });

  const propose = (change = APPROVED) => {
    const proposal = evolution.createEvolutionProposal({
      target: 'skill-instructions',
      targetFile: 'skills/demo/SKILL.md',
      currentBehavior: 'original',
      observedEvidence: 'Observed in 10 runs.',
      proposedChange: change,
      expectedEffect: 'better',
      testsRequired: ['t'],
      regressionRequirements: ['r'],
      evidenceType: 'VERIFIED_TEST_RESULT',
    });
    evolution.saveEvolutionProposal(proposal, agentDir);
    return proposal;
  };
  const proposalFile = ({ proposal_id: id }) =>
    path.join(agentDir, 'evolution', 'proposals', `${id}.json`);
  const readProposal = proposal => JSON.parse(fs.readFileSync(proposalFile(proposal), 'utf8'));
  const editProposal = (proposal, change) => {
    const data = readProposal(proposal);
    change(data);
    fs.writeFileSync(proposalFile(proposal), JSON.stringify(data));
  };

  /** The values of an approval, signed the way a person holding the private key would. */
  const sign = (proposal, { keys = maintainer, hmac, by = 'alice', ...times } = {}) => {
    const issuedAt = times.issuedAt ?? Date.now() - 1000;
    const expiresAt = times.expiresAt ?? issuedAt + 10 * MINUTE;
    const approvalId = times.approvalId || `apr-${crypto.randomBytes(4).toString('hex')}`;
    const payload = evolution.buildEvolutionApprovalPayload(proposal, by, agentDir, {
      approvalId,
      issuedAt,
      expiresAt,
    });
    const signature = hmac
      ? crypto.createHmac('sha256', hmac).update(payload).digest('hex')
      : crypto.sign(null, payload, keys.privateKey).toString('base64');
    return { approver: by, signature, approvalId, issuedAt, expiresAt };
  };
  const approve = (proposal, approval, flags = {}) =>
    cmdLearn({ path: project, approve: proposal.proposal_id, ...approval, ...flags }, true);
  const cliArgs = (proposal, approval, extra = []) => [
    CLI,
    'learn',
    `--path=${project}`,
    `--approve=${proposal.proposal_id}`,
    `--approver=${approval.approver}`,
    `--signature=${approval.signature}`,
    `--approval-id=${approval.approvalId}`,
    `--issued-at=${new Date(approval.issuedAt).toISOString()}`,
    `--expires-at=${new Date(approval.expiresAt).toISOString()}`,
    ...extra,
  ];
  const usedApprovals = () => {
    const file = path.join(agentDir, 'evolution/locks/consumed_approvals.json');
    if (!fs.existsSync(file)) return [];
    return Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).consumedApprovals);
  };
  const expectUnchanged = () => expect(fs.readFileSync(skill, 'utf8')).toBe(ORIGINAL);

  describe('the genuine approval', () => {
    test('is accepted on the command line, applied once and recorded', () => {
      const proposal = propose();
      const approval = sign(proposal);
      const run = spawnSync(process.execPath, cliArgs(proposal, approval), {
        env: process.env,
        encoding: 'utf8',
      });
      expect(run.stderr).toBe('');
      expect(run.status).toBe(0);
      expect(fs.readFileSync(skill, 'utf8')).toBe(APPROVED);
      const saved = readProposal(proposal);
      expect(saved.status).toBe('APPLIED');
      expect(saved.approval).toMatchObject({ approved_by: 'alice', auth_scheme: 'ED25519' });
      const journal = path.join(agentDir, 'evolution/locks/consumed_approvals.json');
      expect(Object.keys(JSON.parse(fs.readFileSync(journal, 'utf8')).consumedApprovals)).toEqual([
        approval.approvalId,
      ]);

      fs.writeFileSync(skill, ORIGINAL);
      const again = spawnSync(process.execPath, cliArgs(proposal, approval), {
        env: process.env,
        encoding: 'utf8',
      });
      expect(again.status).toBe(1);
      expect(again.stderr).toMatch(/already been APPLIED/);
      expectUnchanged();
    });

    test('is accepted from an approval file in the project', async () => {
      const proposal = propose();
      fs.writeFileSync(path.join(project, 'approval.json'), JSON.stringify(sign(proposal)));
      await approve(proposal, {}, { 'approval-file': 'approval.json' });
      expect(fs.readFileSync(skill, 'utf8')).toBe(APPROVED);
    });
  });

  describe('a trusted key, secret or name list supplied by the caller', () => {
    const ways = () => [
      ['approvalPublicKey', pem(stranger), { keys: stranger }],
      ['approvalSecret', 'mine', { hmac: 'mine' }],
      ['authorizedApprovers', 'mallory', { by: 'mallory' }],
      ['writeToken', 'token', {}],
    ];

    test.each(ways().map(([name], i) => [name, i]))(
      '--%s is refused, whatever the maintainer configured',
      async (name, index) => {
        const [, value, signer] = ways()[index];
        for (const configured of ['key and names', 'names only', 'nothing']) {
          process.env[KEY] = pem(maintainer);
          process.env[NAMES] = 'alice';
          if (configured !== 'key and names') delete process.env[KEY];
          if (configured === 'nothing') delete process.env[NAMES];
          const proposal = propose(`${APPROVED}${configured}\n`);
          const approval = sign(proposal, signer);
          const args = cliArgs(proposal, approval, [`--${name}=${value}`]);
          const run = spawnSync(process.execPath, args, { env: process.env, encoding: 'utf8' });
          expect(run.status).toBe(1);
          expect(run.stderr + run.stdout).toContain(name);
          await expect(approve(proposal, approval, { [name]: value })).rejects.toThrow(name);
          expectUnchanged();
          expect(readProposal(proposal).status).toBe('PROPOSED');
        }
      },
      60000,
    );

    test('a service object that vouches for itself is refused', async () => {
      const proposal = propose();
      const humanApproval = {
        cryptographicVerified: true,
        workspaceRoot: project,
        approverId: 'alice',
        timestamp: Date.now(),
        signature: 'x',
      };
      const service = {
        requireSignedApproval: true,
        previewWrite() {},
        activeRequests: new Map([['t', { status: 'PENDING_COMMIT', humanApproval }]]),
      };
      await expect(
        approve(proposal, {}, { controlledWriteService: service, writeToken: 't' }),
      ).rejects.toThrow(/controlledWriteService/);
      expectUnchanged();
    });

    test('an approval file cannot bring its own key', async () => {
      const proposal = propose();
      const bundle = {
        ...sign(proposal, { keys: stranger }),
        approvalPublicKey: pem(stranger),
        authorizedApprovers: ['alice'],
      };
      fs.writeFileSync(path.join(project, 'approval.json'), JSON.stringify(bundle));
      await expect(approve(proposal, {}, { approvalFile: 'approval.json' })).rejects.toThrow(
        /signature verification failed/,
      );
      expectUnchanged();
    });
  });

  test.each([
    ['an untrusted key', p => sign(p, { keys: stranger }), /signature verification failed/],
    [
      'a trusted name with a damaged signature',
      p => ({ ...sign(p), signature: Buffer.alloc(64, 1).toString('base64') }),
      /signature verification failed/,
    ],
    ['no signature', p => ({ ...sign(p), signature: undefined }), /requires a valid crypto/],
    ['a name that is not trusted', p => sign(p, { by: 'mallory' }), /allowlist/],
    [
      'an expired approval',
      p => sign(p, { issuedAt: Date.now() - 20 * MINUTE, expiresAt: Date.now() - 10 * MINUTE }),
      /has expired/,
    ],
    [
      'an expired approval with a later date written on it',
      p => ({
        ...sign(p, { issuedAt: Date.now() - 20 * MINUTE, expiresAt: Date.now() - 10 * MINUTE }),
        expiresAt: Date.now() + 10 * MINUTE,
      }),
      /signature verification failed/,
    ],
  ])('%s does not change the skill', async (_label, approvalFor, reason) => {
    const proposal = propose();
    await expect(approve(proposal, approvalFor(proposal))).rejects.toThrow(reason);
    expectUnchanged();
    expect(readProposal(proposal).status).toBe('PROPOSED');
  });

  test.each([
    [
      'whose evidence is only a claim',
      data => (data.evidence_type = 'REVIEWER_CLAIM'),
      /Poisoning/,
    ],
    ['for a file that is not a skill', data => (data.target_file = 'skills/demo/x.md'), /strictly/],
    ['with a wrong checksum', data => (data.candidate_digest = 'a'.repeat(64)), /mismatch/],
  ])('a proposal %s is not approved, also with a genuine signature', async (_l, change, reason) => {
    const proposal = propose();
    editProposal(proposal, data => {
      change(data);
      if (!/^a+$/.test(data.candidate_digest)) {
        data.candidate_digest = evolution.computeProposalCandidateDigest(data);
      }
    });
    const approval = sign(readProposal(proposal));
    await expect(approve(proposal, approval)).rejects.toThrow(reason);
    expectUnchanged();
    expect(readProposal(proposal).status).toBe('PROPOSED');
    expect(usedApprovals()).toEqual([]);
  });

  test('an approval that the ledger cannot record is refused before anything changes', async () => {
    const proposal = propose();
    const approval = sign(proposal, { approvalId: 'a'.repeat(200) });
    await expect(approve(proposal, approval)).rejects.toThrow(/cannot be recorded/);
    expectUnchanged();
    expect(readProposal(proposal).status).toBe('PROPOSED');
    expect(usedApprovals()).toEqual([]);
  });

  test('a ledger that fails after the change is reported as that, not as a refusal', async () => {
    const proposal = propose();
    const { TribunalLedger } = require('../../src/evidence/ledger');
    jest.spyOn(TribunalLedger.prototype, 'appendEvent').mockImplementation(() => {
      throw new Error('ledger is full');
    });
    const said = [];
    jest.spyOn(console, 'error').mockImplementation(text => said.push(String(text ?? '')));
    const { setLogLevels } = require('../../src/utils/logger');
    const before = process.exitCode;
    setLogLevels(true, false);
    try {
      await expect(approve(proposal, sign(proposal))).resolves.toBeUndefined();
      // Also with --quiet, and for a program that only looks at the exit code.
      expect(process.exitCode).toBe(1);
    } finally {
      setLogLevels(false, false);
      process.exitCode = before;
    }
    expect(fs.readFileSync(skill, 'utf8')).toBe(APPROVED);
    expect(readProposal(proposal).status).toBe('APPLIED');
    expect(said.join('\n')).toMatch(/is in place, but .*ledger is full/);
  });

  test('no success is printed when the ledger refuses the entry for a change', async () => {
    const proposal = propose();
    const { TribunalLedger } = require('../../src/evidence/ledger');
    jest.spyOn(TribunalLedger.prototype, 'appendEvent').mockImplementation(() => {
      throw new Error('ledger is full');
    });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    const before = process.exitCode;
    try {
      const flags = { path: project, approve: proposal.proposal_id, ...sign(proposal) };
      await expect(cmdLearn(flags)).resolves.toBeUndefined();
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = before;
    }
    expect(fs.readFileSync(skill, 'utf8')).toBe(APPROVED);
    expect(log.mock.calls.join('\n')).not.toMatch(/Applied certified|Approved evolution/);
  });

  test('a change that was interrupted is not finished without a ledger', async () => {
    const proposal = propose();
    const approval = sign(proposal);
    const { approver, ...signed } = approval;
    expect(() =>
      evolution.applyEvolutionProposal(proposal.proposal_id, agentDir, {
        ...signed,
        approverName: approver,
        approvalChannel: 'CLI_INTERACTIVE',
        onPhaseForTest: phase => {
          if (phase === 'AFTER_TARGET_WRITE_BEFORE_MARK_APPLIED') throw new Error('stopped');
        },
      }),
    ).toThrow('stopped');
    const ledger = path.join(project, '.tribunal');
    fs.renameSync(ledger, `${ledger}.away`);
    fs.writeFileSync(ledger, 'not a folder');
    await expect(approve(proposal, approval)).rejects.toThrow(/ledger cannot be opened/);
    expect(readProposal(proposal).status).toBe('APPLYING');
    fs.rmSync(ledger);
    fs.renameSync(`${ledger}.away`, ledger);
    await expect(approve(proposal, approval)).resolves.toBeUndefined();
    expect(readProposal(proposal).status).toBe('APPLIED');
  });

  test('a change that the ledger already has is not reported as missing there', async () => {
    const proposal = propose();
    const approval = sign(proposal);
    const before = fs.readFileSync(proposalFile(proposal));
    await approve(proposal, approval);
    // As after a restored backup of .agent/evolution. The skill keeps the approved text.
    fs.rmSync(path.join(agentDir, 'evolution'), { recursive: true });
    fs.mkdirSync(path.dirname(proposalFile(proposal)), { recursive: true });
    fs.writeFileSync(proposalFile(proposal), before);
    await expect(approve(proposal, approval)).rejects.toThrow(/Replay Violation/);
    const again = spawnSync(process.execPath, cliArgs(proposal, approval), {
      env: process.env,
      encoding: 'utf8',
    });
    expect(again.status).toBe(1);
    expect(again.stderr).toContain('did not accept');
    expect(again.stdout + again.stderr).not.toMatch(/Approved evolution|Applied certified|missing/);
  });

  test('without a ledger that can be opened, nothing is changed', async () => {
    const proposal = propose();
    fs.writeFileSync(path.join(project, '.tribunal'), 'not a folder');
    await expect(approve(proposal, sign(proposal))).rejects.toThrow(/ledger cannot be opened/);
    expectUnchanged();
    expect(readProposal(proposal).status).toBe('PROPOSED');
    expect(usedApprovals()).toEqual([]);
  });

  test('another spelling of the proposal id is not the same proposal', async () => {
    const proposal = propose();
    const approval = sign(proposal);
    const id = proposal.proposal_id.toLowerCase();
    await expect(approve(proposal, approval, { approve: id })).rejects.toThrow(/not found/);
    expect(() => evolution.approveEvolutionProposal(id, 'alice', agentDir, approval)).toThrow(
      /not found/,
    );
    expectUnchanged();
    expect(usedApprovals()).toEqual([]);
  });

  test('a run that stopped before its change can be repeated, also for the settings file', async () => {
    const proposal = evolution.createEvolutionProposal({
      target: 'context-weights',
      currentBehavior: 'original',
      observedEvidence: 'Observed in 10 runs.',
      proposedChange: 'heavier tests',
      expectedEffect: 'better',
      testsRequired: ['t'],
      regressionRequirements: ['r'],
      evidenceType: 'VERIFIED_TEST_RESULT',
    });
    evolution.saveEvolutionProposal(proposal, agentDir);
    const approval = sign(proposal);
    const rename = fs.renameSync;
    const stop = jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to).endsWith('.tx.json')) throw new Error('stopped');
      return rename(from, to);
    });
    await expect(approve(proposal, approval)).rejects.toThrow('stopped');
    stop.mockRestore();
    await expect(approve(proposal, approval)).resolves.toBeUndefined();
    expect(fs.readFileSync(path.join(agentDir, 'evolution/active_config.json'), 'utf8')).toContain(
      'heavier tests',
    );
  });

  test('without the list of used approvals, the ledger still stops a second use', async () => {
    const proposal = propose();
    const approval = sign(proposal);
    await approve(proposal, approval);
    fs.rmSync(path.join(agentDir, 'evolution/locks/consumed_approvals.json'));
    fs.writeFileSync(skill, ORIGINAL);
    const tx = path.join(agentDir, 'evolution/tx', `${proposal.proposal_id}.tx.json`);
    const interrupted = { ...JSON.parse(fs.readFileSync(tx, 'utf8')), phase: 'STAGED' };
    for (const status of ['APPROVED', undefined, 'APPLYING', undefined]) {
      if (status) editProposal(proposal, data => (data.status = status));
      if (status === 'APPLYING') fs.writeFileSync(tx, JSON.stringify(interrupted));
      await expect(approve(proposal, approval)).rejects.toThrow(/Replay Violation/);
      expectUnchanged();
    }
  });

  test('an approval file cannot replace missing settings of the maintainer', async () => {
    delete process.env[KEY];
    delete process.env[NAMES];
    const proposal = propose();
    const bundle = {
      ...sign(proposal, { hmac: 'my-secret' }),
      approvalSecret: 'my-secret',
      authorizedApprovers: ['alice'],
      approvalPublicKey: pem(stranger),
    };
    fs.writeFileSync(path.join(project, 'approval.json'), JSON.stringify(bundle));
    await expect(approve(proposal, {}, { approvalFile: 'approval.json' })).rejects.toThrow(
      /allowlist|UNAVAIL/,
    );
    expectUnchanged();
  });

  test('an approval for other content does not count', async () => {
    const approval = sign(propose());
    const other = propose('# Demo\nsomething else\n');
    await expect(approve(other, approval)).rejects.toThrow(/signature verification failed/);
    expectUnchanged();
  });

  test('content changed after signing is refused, also with a matching checksum', async () => {
    for (const refresh of [false, true]) {
      const proposal = propose(`${APPROVED}${refresh}\n`);
      const approval = sign(proposal);
      editProposal(proposal, data => {
        data.proposed_change = 'changed after approval\n';
        if (refresh) data.candidate_digest = evolution.computeProposalCandidateDigest(data);
      });
      await expect(approve(proposal, approval)).rejects.toThrow(/signature verification failed/);
      expectUnchanged();
    }
  });

  test('content changed between approval and use is refused', async () => {
    const proposal = propose();
    const approval = sign(proposal);
    evolution.approveEvolutionProposal(proposal.proposal_id, 'alice', agentDir, approval);
    editProposal(proposal, data => {
      data.proposed_change = 'changed after approval\n';
    });
    await expect(approve(proposal, approval)).rejects.toThrow(/changed after approval/);
    expectUnchanged();
  });

  test.each([
    ['the maintainer changed the key', () => (process.env[KEY] = pem(newKeys()))],
    ['the approver lost the right', () => (process.env[NAMES] = 'bob')],
    ['the settings were removed', () => delete process.env[KEY]],
  ])('an approval is no longer valid after %s', async (_label, revoke) => {
    const unused = propose();
    const approved = propose('# Demo\nsecond\n');
    const approvals = [sign(unused), sign(approved)];
    evolution.approveEvolutionProposal(approved.proposal_id, 'alice', agentDir, approvals[1]);
    revoke();
    await expect(approve(unused, approvals[0])).rejects.toThrow(/verification|allowlist|UNAVAIL/);
    await expect(approve(approved, approvals[1])).rejects.toThrow(/verification|allowlist|UNAVAIL/);
    expectUnchanged();
  });

  test('a rejected proposal cannot be applied with its earlier approval', async () => {
    const proposal = propose();
    const approval = sign(proposal);
    evolution.approveEvolutionProposal(proposal.proposal_id, 'alice', agentDir, approval);
    await cmdLearn({ path: project, reject: proposal.proposal_id }, true);
    await expect(approve(proposal, approval)).rejects.toThrow(/lacks cryptographically verified/);
    expectUnchanged();
  });

  test('one approval id cannot be used for a second proposal', async () => {
    const first = propose();
    const second = propose('# Demo\nsecond\n');
    await approve(first, sign(first, { approvalId: 'apr-same' }));
    await expect(approve(second, sign(second, { approvalId: 'apr-same' }))).rejects.toThrow(
      /already been used/,
    );
    expect(fs.readFileSync(skill, 'utf8')).toBe(APPROVED);
  });

  test('of several commands using one approval at the same time, one succeeds', async () => {
    const proposal = propose();
    const args = cliArgs(proposal, sign(proposal));
    const runs = await Promise.all(
      Array.from(
        { length: 4 },
        () =>
          new Promise((resolve, reject) => {
            const child = spawn(process.execPath, args, { env: process.env });
            let said = '';
            child.stdout.on('data', text => (said += text));
            child.stderr.on('data', text => (said += text));
            child.on('error', reject);
            child.on('close', status => resolve({ status, said }));
          }),
      ),
    );
    expect(runs.filter(({ status }) => status === 0)).toHaveLength(1);
    for (const { said } of runs.filter(({ status }) => status !== 0)) {
      expect(said).toMatch(/Replay Violation|Concurrent Approval Conflict/);
    }
    expect(fs.readFileSync(skill, 'utf8')).toBe(APPROVED);
  }, 30000);

  test('when the use of an approval cannot be recorded, nothing is changed', async () => {
    const proposal = propose();
    const approval = sign(proposal);
    const rename = fs.renameSync;
    let refused = 0;
    jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (path.basename(String(to)) === 'consumed_approvals.json') {
        refused++;
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      }
      return rename(from, to);
    });
    await expect(approve(proposal, approval)).rejects.toThrow(/disk full/);
    expect(refused).toBeGreaterThan(0);
    expectUnchanged();
    expect(readProposal(proposal).status).toBe('PROPOSED');
  });

  test('a damaged record of used approvals stops every approval', async () => {
    const proposal = propose();
    fs.writeFileSync(path.join(agentDir, 'evolution/locks/consumed_approvals.json'), '{"consu');
    await expect(approve(proposal, sign(proposal))).rejects.toThrow();
    expectUnchanged();
  });

  test.each([['APPROVED'], ['APPLYING'], ['COMPLETED']])(
    'a made-up %s record on disk does not count, and is not reported as approved',
    async state => {
      const proposal = propose();
      const approval = sign(proposal, { keys: stranger });
      editProposal(proposal, data => {
        data.status = state === 'APPROVED' ? 'APPROVED' : 'APPLYING';
        data.approval = {
          approval_id: approval.approvalId,
          approved_by: 'alice',
          signature: approval.signature,
          issued_at: approval.issuedAt,
          expires_at: approval.expiresAt,
          candidate_digest: evolution.computeProposalCandidateDigest(data),
          workspace_id: evolution.resolveWorkspaceIdentity(agentDir),
          policy_digest: evolution.computeEvolutionPolicyDigest(),
          human_gate_cleared: true,
          cryptographic_verified: true,
        };
      });
      if (state !== 'APPROVED') {
        const sha = text => crypto.createHash('sha256').update(text).digest('hex');
        const tx = {
          phase: state === 'COMPLETED' ? 'COMPLETED' : 'STAGED',
          pre_exists: true,
          pre_sha256: sha(ORIGINAL),
          post_sha256: sha(APPROVED),
        };
        fs.mkdirSync(path.join(agentDir, 'evolution/tx'), { recursive: true });
        fs.writeFileSync(
          path.join(agentDir, 'evolution/tx', `${proposal.proposal_id}.tx.json`),
          JSON.stringify(tx),
        );
      }
      const log = jest.spyOn(console, 'log').mockImplementation(() => {});
      await expect(
        cmdLearn({ path: project, approve: proposal.proposal_id, ...approval }, false),
      ).rejects.toThrow(/signature verification failed/);
      expect(log.mock.calls.join('\n')).not.toMatch(/Approved/);
      expectUnchanged();
    },
  );

  test('listing, rejecting and learning need no approval settings', () => {
    delete process.env[KEY];
    delete process.env[NAMES];
    const proposal = propose();
    const run = (...args) =>
      spawnSync(process.execPath, [CLI, 'learn', `--path=${project}`, ...args], {
        env: process.env,
        encoding: 'utf8',
      });
    const list = run('--status');
    expect(list.status).toBe(0);
    expect(list.stdout).toContain(proposal.proposal_id);
    fs.mkdirSync(path.join(agentDir, 'scripts'));
    fs.writeFileSync(path.join(agentDir, 'scripts', 'skill_evolution.js'), '');
    const learn = run('--head', '--dry-run');
    expect(learn.status).toBe(0);
    expect(learn.stdout).toContain('Learn cycle complete');
    expect(run(`--reject=${proposal.proposal_id}`).status).toBe(0);
    expect(readProposal(proposal).status).toBe('REJECTED');
    expectUnchanged();
  });
});
