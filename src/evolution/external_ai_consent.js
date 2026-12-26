'use strict';

/**
 * The maintainer's consent to send content of this project to an AI provider.
 *
 * Without it nothing is sent. An API key in the environment is no consent. A consent names the
 * provider, the data, the project and an end date. It is one more statement for the approval check
 * of `tk learn`: signed with the key in TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY by a person in
 * TRIBUNAL_WRITE_APPROVERS.
 *
 * It is stored in the Git folder. In .agent/ it could be committed, and then a switch to another
 * branch could bring back an ended consent. Each worktree has its own file, which only
 * grantConsent writes. The times of all revocations are in one file for all worktrees, to which
 * revokeConsent only ever adds a line. So nothing that happens at the same time can undo a
 * revocation.
 *
 * As with `tk learn`, this does not protect against someone who controls those settings, this
 * program or the stored file.
 */
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  buildEvolutionApprovalPayload,
  _verifyEvolutionAuthorization,
  writeFileDurable,
} = require('./engine');

const API_KEY_NAMES = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  gemini: 'GEMINI_API_KEY',
};
const CONSENT_FILE = 'tribunal-ai-consent.json';
const REVOKED_FILE = 'tribunal-ai-consent-revoked';
const DATA_KINDS = ['last-commit', 'staged-changes', 'log-file'];
const MAX_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

function git(args, cwd, env) {
  return execFileSync('git', args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
    .trim()
    .split('\n');
}

function withoutGitSettings() {
  const env = { ...process.env };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete env[name];
  return env;
}

function locateProject(agentDir) {
  const root = fs.realpathSync.native(path.dirname(agentDir));
  let gitDir, commonDir, top;
  try {
    [gitDir, commonDir, top] = git(
      ['rev-parse', '--absolute-git-dir', '--git-common-dir', '--show-toplevel'],
      root,
      withoutGitSettings(),
    ).map(dir => fs.realpathSync.native(path.resolve(root, dir)));
  } catch {
    throw new Error('A consent needs a Git repository.');
  }
  if (top !== root) throw new Error('A consent needs .agent/ in the top folder of the repository.');
  return { root, gitDir, commonDir };
}

/** Tells apart two projects that were in the same folder one after the other. */
function getFirstCommit(root) {
  try {
    return git(
      ['rev-list', '--max-parents=0', '--first-parent', 'HEAD'],
      root,
      withoutGitSettings(),
    )[0];
  } catch {
    throw new Error('A consent needs a repository with at least one commit.');
  }
}

/** @returns {object|null} the content of a file, or null if there is none */
function readObject(file) {
  let content;
  try {
    content = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
  }
  if (!content || typeof content !== 'object' || Array.isArray(content)) {
    throw new Error(`${file} is damaged or cannot be read. Make a new consent.`);
  }
  return content;
}

/** A time in the future comes from a damaged file or a wrong clock. One day is for time zones. */
const isPossible = time => time > 0 && time < Date.now() + DAY_MS;

/** @returns {number} the time before which every consent has ended */
function readEnd({ commonDir }) {
  const file = path.join(commonDir, REVOKED_FILE);
  if (!fs.existsSync(file)) return 0;
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const times = lines.map(line => (/^\d{13}$/.test(line) ? Number(line) : 0));
  // A damaged line does not matter if there was a revocation after it.
  if (!isPossible(times.at(-1))) {
    throw new Error('The list of revocations is damaged. Repair it with: consent revoke');
  }
  return Math.max(...times.filter(isPossible));
}

/**
 * The statement that is signed. The approver sees `target_file` in the text, so it says everything
 * in plain words. No approval of a skill change can have this target.
 */
function toStatement({ id, provider, data }, root) {
  if (!Object.hasOwn(API_KEY_NAMES, provider)) {
    throw new Error(`The provider must be one of: ${Object.keys(API_KEY_NAMES).join(', ')}.`);
  }
  if (!Array.isArray(data) || !data.length || !data.every(kind => DATA_KINDS.includes(kind))) {
    throw new Error(`The data must be one or more of: ${DATA_KINDS.join(', ')}.`);
  }
  return {
    proposal_id: id,
    target: 'external-ai-consent',
    target_file: `Send ${data.join(', ')} of the project ${root} (first commit ${getFirstCommit(root)}) to ${provider}`,
  };
}

/** @returns {number} when the consent was issued. Throws if it is not valid. */
function assertValid(consent, { root }) {
  if (!consent) throw new Error('There is no consent for this project.');
  const { id, approver, signature, issuedAt, expiresAt } = consent;
  let issued;
  try {
    ({ issued_at: issued } = _verifyEvolutionAuthorization(
      toStatement(consent, root),
      approver,
      path.join(root, '.agent'),
      { approvalId: id, signature, issuedAt, expiresAt, maxApprovalTtlMs: MAX_DAYS * DAY_MS },
    ));
  } catch (error) {
    if (!/signature verification failed/.test(error.message)) throw error;
    throw new Error(
      'The signature does not match. The consent was changed, was signed with another key, or is for another folder or another first commit.',
    );
  }
  return issued;
}

function assertNotEnded(issued, before) {
  if (issued >= before) return;
  const time = new Date(before).toISOString();
  throw new Error(`It was revoked or replaced. Every consent issued before ${time} has ended.`);
}

/** @returns {object} the consent for this project. Throws if there is no valid one. */
function readConsent(agentDir) {
  const project = locateProject(agentDir);
  const consent = readObject(path.join(project.gitDir, CONSENT_FILE));
  const issued = assertValid(consent, project);
  assertNotEnded(issued, readEnd(project));
  return consent;
}

/** Git can be told to read another repository, and the current folder can be inside another one. */
function assertOwnRepository(agentDir, currentDir) {
  const [used] = git(['rev-parse', '--absolute-git-dir'], currentDir, process.env);
  if (fs.realpathSync.native(used) !== locateProject(agentDir).gitDir) {
    throw new Error('The content comes from another repository than the one with the consent.');
  }
}

/**
 * Call this directly before sending.
 * @param {string} kind - the kind of data, one of DATA_KINDS
 * @returns {{ provider: string, apiKey: string }} where it may be sent. Throws if nowhere.
 */
function requireConsent(agentDir, kind, currentDir) {
  const { provider, data } = readConsent(agentDir);
  if (!data.includes(kind)) throw new Error(`The consent does not cover "${kind}".`);
  assertOwnRepository(agentDir, currentDir);
  const name = API_KEY_NAMES[provider];
  if (!process.env[name]) {
    throw new Error(`The consent is for ${provider}, but ${name} is not set.`);
  }
  return { provider, apiKey: process.env[name] };
}

/** An unsigned consent, with the text that the approver has to sign. */
function createConsentRequest({ provider, data, approver, days = 30 }, agentDir) {
  if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) {
    throw new Error(`The number of days must be between 1 and ${MAX_DAYS}.`);
  }
  const now = Date.now();
  const request = {
    id: `AI-${now}-${crypto.randomBytes(4).toString('hex')}`,
    provider,
    data,
    approver,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + days * DAY_MS).toISOString(),
  };
  const { root } = locateProject(agentDir);
  const textToSign = buildEvolutionApprovalPayload(
    toStatement(request, root),
    approver,
    path.join(root, '.agent'),
    { approvalId: request.id, issuedAt: now, expiresAt: now + days * DAY_MS },
  ).toString('utf8');
  return { ...request, textToSign };
}

/** @returns {number} when the consent in this file was issued, 0 if that cannot be read */
function readIssued(file) {
  try {
    const issued = new Date(readObject(file).issuedAt).getTime();
    return isPossible(issued) ? issued : 0;
  } catch {
    return 0;
  }
}

function grantConsent(consent, agentDir) {
  const project = locateProject(agentDir);
  const file = path.join(project.gitDir, CONSENT_FILE);
  const issued = assertValid(consent, project);
  assertNotEnded(issued, readEnd(project));
  assertNotEnded(issued, readIssued(file));
  const { id, provider, data, approver, issuedAt, expiresAt, signature } = consent;
  const content = { id, provider, data, approver, issuedAt, expiresAt, signature };
  writeFileDurable(file, `${JSON.stringify(content, null, 2)}\n`);
}

/** Ends the consents of all worktrees. Needs no approval, because it only ever stops the sending. */
function revokeConsent(agentDir) {
  const { commonDir } = locateProject(agentDir);
  const worktrees = path.join(commonDir, 'worktrees');
  const folders = fs.existsSync(worktrees)
    ? fs.readdirSync(worktrees).map(name => path.join(worktrees, name))
    : [];
  // Later than every stored consent, even if the clock is behind.
  const times = [commonDir, ...folders].map(dir => readIssued(path.join(dir, CONSENT_FILE)));
  try {
    fs.appendFileSync(
      path.join(commonDir, REVOKED_FILE),
      `\n${Math.max(Date.now(), ...times) + 1}\n`,
    );
  } catch (error) {
    throw new Error(
      `The consent was not revoked and still applies: ${error.message}. Remove the API key from the environment to stop the sending.`,
    );
  }
}

/** An older skill_evolution.js sends as soon as it finds an API key. */
function asksForConsent(skillEvolutionFile) {
  return fs.readFileSync(skillEvolutionFile, 'utf8').includes('external_ai_consent');
}

function withoutApiKeys(env) {
  const names = Object.values(API_KEY_NAMES);
  // Windows does not distinguish upper and lower case in these names.
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !names.includes(name.toUpperCase())),
  );
}

module.exports = {
  readConsent,
  requireConsent,
  createConsentRequest,
  grantConsent,
  revokeConsent,
  asksForConsent,
  withoutApiKeys,
};
