'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { assertWithinRoot } = require('../utils/path_containment');
const { VALIDATION_REGISTRY } = require('./validation_runner');

// Checks are registered by trusted application code, never by a finding or MCP input.
class SecurityReproduction {
  constructor({
    workspace,
    fingerprintWorkspace,
    validationRunner,
    checks = {},
    registry = VALIDATION_REGISTRY,
    trustedCode = false,
  }) {
    this.workspace = workspace;
    this.fingerprintWorkspace = fingerprintWorkspace;
    this.validationRunner = validationRunner;
    this.checks = checks;
    this.registry = registry;
    this.trustedCode = trustedCode === true;
  }

  async runCheck(finding, snapshot) {
    try {
      if (!this.trustedCode)
        throw new Error('Reproduction executes host code and requires trustedCode: true');
      if (
        !finding ||
        typeof finding.id !== 'string' ||
        !Object.prototype.hasOwnProperty.call(this.checks, finding.id)
      )
        throw new Error('No trusted reproduction check registered');
      const check = this.checks[finding.id];
      const config = this.registry[check.validationId];
      const fixture = assertWithinRoot(this.workspace, path.resolve(check.fixture));
      const stat = fs.lstatSync(fixture);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024)
        throw new Error('Invalid reproduction fixture');
      if (
        !config ||
        config.purpose !== 'security_reproduction' ||
        config.command !== process.execPath ||
        !Array.isArray(config.args) ||
        config.args.length !== 1 ||
        path.resolve(config.args[0]) !== fixture
      )
        throw new Error('Reproduction command is not allowlisted');
      const fixtureHash = crypto
        .createHash('sha256')
        .update(fs.readFileSync(fixture))
        .digest('hex');
      if (
        !/^[a-f0-9]{64}$/i.test(snapshot || '') ||
        this.fingerprintWorkspace(this.workspace) !== snapshot
      )
        throw new Error('Workspace snapshot is stale');
      const result = await this.validationRunner.run(check.validationId);
      if (
        result.status !== 'PASSED' ||
        result.exitCode !== 0 ||
        !/^[a-f0-9]{64}$/i.test(result.commandFingerprint || '')
      )
        throw new Error('Reproduction check failed');
      const output = JSON.parse(result.stdout);
      if (!output || output.findingId !== finding.id || typeof output.reproduced !== 'boolean')
        throw new Error('Invalid finding-specific reproduction result');
      if (
        this.fingerprintWorkspace(this.workspace) !== snapshot ||
        crypto.createHash('sha256').update(fs.readFileSync(fixture)).digest('hex') !== fixtureHash
      )
        throw new Error('Workspace or fixture changed during reproduction');
      return {
        status: 'PASSED',
        findingId: finding.id,
        findingHash: crypto.createHash('sha256').update(JSON.stringify(finding)).digest('hex'),
        snapshot,
        fixtureHash,
        commandFingerprint: result.commandFingerprint,
        reproduced: output.reproduced,
        validationId: check.validationId,
      };
    } catch (error) {
      return { status: 'FAILED', reason: error.message };
    }
  }

  async captureBaseline(finding, snapshot) {
    const result = await this.runCheck(finding, snapshot);
    return result.status === 'PASSED' && result.reproduced === true
      ? result
      : {
          status: 'FAILED',
          reason: result.reason || 'Finding was not reproduced before correction',
        };
  }

  async verifyCorrection(finding, baseline, snapshot) {
    if (
      !baseline ||
      baseline.status !== 'PASSED' ||
      baseline.findingId !== finding.id ||
      baseline.findingHash !==
        crypto.createHash('sha256').update(JSON.stringify(finding)).digest('hex') ||
      baseline.reproduced !== true ||
      baseline.snapshot === snapshot
    )
      return { status: 'FAILED', reason: 'Missing or invalid reproduction baseline' };
    const result = await this.runCheck(finding, snapshot);
    if (
      result.status !== 'PASSED' ||
      result.reproduced !== false ||
      result.fixtureHash !== baseline.fixtureHash ||
      result.commandFingerprint !== baseline.commandFingerprint ||
      result.validationId !== baseline.validationId
    )
      return {
        status: 'FAILED',
        reason: result.reason || 'Reproduction did not verify the correction',
      };
    return { status: 'PASSED', findingId: finding.id, baseline, corrected: result };
  }
}

module.exports = { SecurityReproduction };
