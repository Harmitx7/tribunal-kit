'use strict';

/**
 * case_memory.js — Tribunal Intelligence: Case Memory System
 * ============================================================================
 * Phase 7B implementation of persistent, local-first case intelligence.
 *
 * Every completed governance event is stored here as an immutable case.
 * Cases are NEVER mutated after finalization; corrections create linked
 * cases to maintain untampered historical truth.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  assertNoSymlinkPath,
  unlinkWithWinRetry,
  writeFileExclusiveAtomic,
} = require('../utils/ownership_lock');
const { TribunalLedger } = require('../evidence');

function resolveCaseMemoryScope(options) {
  if (typeof options === 'string') {
    const trimmed = options.trim();
    if (!trimmed || trimmed.includes('\0')) {
      throw new Error(
        'Security Violation: CaseMemory string argument must be a non-empty workspace path.',
      );
    }
    return { workspace: path.resolve(trimmed), agentDir: null };
  }
  if (
    options === undefined ||
    options === null ||
    typeof options !== 'object' ||
    Array.isArray(options)
  ) {
    throw new Error(
      'Invalid CaseMemory configuration: expected non-empty options object with workspace, workspaceRoot, or agentDir; refusing silent fallback to process.cwd().',
    );
  }
  const hasWs = Object.prototype.hasOwnProperty.call(options, 'workspace');
  const hasWsRoot = Object.prototype.hasOwnProperty.call(options, 'workspaceRoot');
  const hasAgent = Object.prototype.hasOwnProperty.call(options, 'agentDir');
  if (hasWs && (typeof options.workspace !== 'string' || !options.workspace.trim() || options.workspace.includes('\0'))) {
    throw new Error('Security Violation: CaseMemory option "workspace" must be a non-empty string.');
  }
  if (
    hasWsRoot &&
    (typeof options.workspaceRoot !== 'string' ||
      !options.workspaceRoot.trim() ||
      options.workspaceRoot.includes('\0'))
  ) {
    throw new Error(
      'Security Violation: CaseMemory option "workspaceRoot" must be a non-empty string.',
    );
  }
  if (
    hasAgent &&
    (typeof options.agentDir !== 'string' || !options.agentDir.trim() || options.agentDir.includes('\0'))
  ) {
    throw new Error('Security Violation: CaseMemory option "agentDir" must be a non-empty string.');
  }

  const wsResolved = hasWs ? path.resolve(options.workspace) : null;
  const wsRootResolved = hasWsRoot ? path.resolve(options.workspaceRoot) : null;
  if (wsResolved && wsRootResolved && wsResolved.toLowerCase() !== wsRootResolved.toLowerCase()) {
    throw new Error(
      `Security Violation: Ambiguous CaseMemory workspace ("${wsResolved}") mismatches workspaceRoot ("${wsRootResolved}").`,
    );
  }
  const resolvedAgent = hasAgent ? path.resolve(options.agentDir) : null;
  const resolvedWorkspace =
    wsResolved ||
    wsRootResolved ||
    (resolvedAgent
      ? path.basename(resolvedAgent) === '.agent'
        ? path.dirname(resolvedAgent)
        : resolvedAgent
      : null);

  if (!resolvedWorkspace && options.allowDefaultCwd === true) {
    return { workspace: process.cwd(), agentDir: null };
  }
  if (!resolvedWorkspace) {
    throw new Error(
      'Invalid CaseMemory configuration: missing workspace, workspaceRoot, or agentDir; refusing silent fallback to process.cwd().',
    );
  }
  if (resolvedAgent && (wsResolved || wsRootResolved)) {
    const rel = path.relative(resolvedWorkspace, resolvedAgent);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(
        `Security Violation: CaseMemory agentDir ("${resolvedAgent}") escapes workspace ("${resolvedWorkspace}").`,
      );
    }
  }
  return { workspace: resolvedWorkspace, agentDir: resolvedAgent };
}

class CaseMemory {
  constructor(options) {
    const scope = resolveCaseMemoryScope(options);
    const opts = typeof options === 'object' && options !== null ? options : {};
    this.workspace = scope.workspace;
    this.agentDir = scope.agentDir || path.join(this.workspace, '.agent');
    this.intelligenceDir = path.join(this.agentDir, 'intelligence');
    this.casesDir = path.join(this.intelligenceDir, 'cases');
    const ledgerDirPath = opts.ledgerDir || path.join(this.workspace, '.tribunal', 'ledger');
    const shouldAttachLedger = Boolean(
      opts.ledger ||
        opts.enableLedger === true ||
        (!opts.disableLedger && fs.existsSync(ledgerDirPath)),
    );
    this.durable = opts.durable === true;
    this.strictLedger = opts.strictLedger === true || opts.enableLedger === true;
    this.lastLedgerError = null;
    this.ledger =
      opts.ledger ||
      (shouldAttachLedger
        ? new TribunalLedger({ workspaceRoot: this.workspace, ledgerDir: opts.ledgerDir })
        : null);

    // Ensure directories exist
    this._ensureDirectories();
  }

  _ensureDirectories() {
    if (!fs.existsSync(this.agentDir)) fs.mkdirSync(this.agentDir, { recursive: true });
    if (!fs.existsSync(this.intelligenceDir))
      fs.mkdirSync(this.intelligenceDir, { recursive: true });
    if (!fs.existsSync(this.casesDir)) fs.mkdirSync(this.casesDir, { recursive: true });
  }

  /**
   * Generates a deterministic hash for repository states based on current context.
   */
  _generateFingerprint(data) {
    return crypto
      .createHash('sha256')
      .update(typeof data === 'string' ? data : JSON.stringify(data))
      .digest('hex');
  }

  _getCasePath(caseId) {
    if (!caseId || typeof caseId !== 'string') {
      throw new Error('Security Violation: Invalid case identifier: must be a non-empty string.');
    }
    const cleanId = caseId.trim();
    if (
      cleanId.includes('..') ||
      cleanId.includes('/') ||
      cleanId.includes('\\') ||
      cleanId.includes('\0')
    ) {
      throw new Error(`Security Violation: Path traversal detected in caseId: "${caseId}".`);
    }
    const resolved = path.resolve(this.casesDir, `${cleanId}.json`);
    const rel = path.relative(this.casesDir, resolved);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`Security Violation: Path traversal detected in caseId: "${caseId}".`);
    }
    return resolved;
  }

  _buildFinalizedCase(caseData) {
    if (!caseData || !caseData.caseId) {
      throw new Error('Cannot store case: caseId is missing.');
    }
    const { caseId } = caseData;
    const casePath = this._getCasePath(caseId);
    const finalizedCase = {
      caseId,
      timestamp: caseData.timestamp || new Date().toISOString(),
      repositoryFingerprint: caseData.repositoryFingerprint || 'UNKNOWN',
      changeFingerprint: caseData.changeFingerprint || null,
      findingFingerprint: caseData.findingFingerprint || null,
      impactTier: caseData.impactTier || 'UNKNOWN',
      policyDecision: caseData.policyDecision || {},
      selectedReviewers: caseData.selectedReviewers || [],
      reviewResults: caseData.reviewResults || [],
      correctionAttempts: caseData.correctionAttempts || [],
      validationResults: caseData.validationResults || [],
      evidence: caseData.evidence || {},
      finalVerdict: caseData.finalVerdict || 'UNRESOLVED',
      resolutionCertificate: caseData.resolutionCertificate || null,
      tokenUsage: caseData.tokenUsage || { input: 0, output: 0 },
      latency: caseData.latency || 0,
      failureModes: caseData.failureModes || [],
      regressions: caseData.regressions || [],
      linkedParentCase: caseData.linkedParentCase || null,
      _recordHash: '',
    };
    finalizedCase.trustTier = 'UNVERIFIED_ADVISORY';
    finalizedCase.authoritative = false;
    finalizedCase._recordHash = this._generateFingerprint({ ...finalizedCase, _recordHash: '' });
    return { caseId, casePath, finalizedCase };
  }

  _buildCaseLedgerEvent(finalizedCase) {
    return {
      evidenceClass: 'GOVERNED',
      domain: 'MEMORY',
      evidenceType: 'CASE_RECORDED',
      idempotencyKey: `case:${finalizedCase.caseId}`,
      workspace: { workspaceId: this.ledger.workspaceId },
      execution: {
        executionMode: 'UNCONFIGURED',
        executionEnvironment: 'LOCAL_DEV',
        executionMethod: 'HEURISTIC',
        authoritative: false,
      },
      producer: { producerId: 'case-memory', producerKind: 'RUNTIME' },
      verification: {
        verificationStatus: 'UNVERIFIED_ADVISORY',
        verificationMethod: 'NONE',
        checkOutcome: 'NOT_APPLICABLE',
      },
      payload: {
        caseId: finalizedCase.caseId,
        finalVerdict: finalizedCase.finalVerdict,
        recordHash: finalizedCase._recordHash,
        repositoryFingerprint: finalizedCase.repositoryFingerprint,
      },
    };
  }

  _isFatalLedgerError(ledgerErr) {
    const code = ledgerErr && ledgerErr.code;
    return Boolean(
      this.strictLedger ||
        code === 'ERR_MANIFEST_CORRUPT' ||
        code === 'ERR_CORRUPT_LEDGER' ||
        code === 'ERR_SEGMENT_CORRUPT' ||
        code === 'ERR_EQUIVOCATION' ||
        code === 'ERR_CROSS_WORKSPACE_POLLUTION' ||
        code === 'ERR_LEDGER_QUOTA_EXCEEDED',
    );
  }

  _rollbackCreatedCases(casePaths) {
    for (const p of casePaths) {
      try {
        assertNoSymlinkPath(p, this.casesDir);
        if (fs.existsSync(p)) {
          unlinkWithWinRetry(p);
        }
      } catch (_) {}
    }
  }

  _handleLedgerError(ledgerErr) {
    this.lastLedgerError = ledgerErr ? ledgerErr.message : String(ledgerErr);
    if (this._isFatalLedgerError(ledgerErr)) {
      throw ledgerErr;
    }
    console.warn(`[case_memory] Advisory ledger mirror failed: ${this.lastLedgerError}`);
  }

  _isCaseRecordedInLedger(caseId) {
    if (!this.ledger || typeof this.ledger.queryEvents !== 'function') return false;
    const recorded = this.ledger.queryEvents(
      { domain: 'MEMORY', evidenceType: 'CASE_RECORDED' },
      { strict: true },
    );
    const expectedKey = `case:${caseId}`;
    return recorded.some(
      ev => ev.idempotencyKey === expectedKey || ev.payload?.caseId === caseId,
    );
  }

  _tryRecoverUnledgeredCase(caseId, rawCaseData, incomingFinalized) {
    if (!this.ledger) return null;
    const existing = this.getCase(caseId);
    if (!existing) return null;
    if (this._isCaseRecordedInLedger(caseId)) return null;
    const hasExplicitTimestamp =
      rawCaseData && rawCaseData.timestamp !== undefined && rawCaseData.timestamp !== null;
    if (hasExplicitTimestamp) {
      if (existing._recordHash !== incomingFinalized._recordHash) return null;
    } else {
      const rebuiltWithExistingTs = this._generateFingerprint({
        ...incomingFinalized,
        timestamp: existing.timestamp,
        _recordHash: '',
      });
      if (existing._recordHash !== rebuiltWithExistingTs) return null;
    }
    return existing;
  }

  /**
   * Finalizes and stores an immutable governance case.
   *
   * @param {Object} caseData The raw case outcome structure
   * @throws {Error} If the caseId already exists to enforce immutability
   * @returns {Object} The finalized, frozen case record
   */
  storeCase(caseData) {
    const { caseId, casePath, finalizedCase } = this._buildFinalizedCase(caseData);
    let recordToCommit = finalizedCase;
    let createdOnDisk = false;

    try {
      writeFileExclusiveAtomic(casePath, JSON.stringify(finalizedCase, null, 2), {
        containmentRoot: this.casesDir,
        mode: 0o644,
        fsync: this.durable,
        allowDirectExclusiveFallback: true,
      });
      createdOnDisk = true;
    } catch (writeErr) {
      if (writeErr && writeErr.code === 'EEXIST') {
        const recovered = this._tryRecoverUnledgeredCase(caseId, caseData, finalizedCase);
        if (recovered) {
          recordToCommit = recovered;
        } else {
          throw new Error(
            `Immutability violation: Case ${caseId} already exists and cannot be overwritten.`,
          );
        }
      } else {
        throw writeErr;
      }
    }

    if (this.ledger) {
      try {
        this.ledger.appendEvent(this._buildCaseLedgerEvent(recordToCommit), {
          allowDowngradeAdvisory: true,
        });
      } catch (ledgerErr) {
        if (createdOnDisk && this._isFatalLedgerError(ledgerErr)) {
          this._rollbackCreatedCases([casePath]);
        }
        this._handleLedgerError(ledgerErr);
      }
    }

    return recordToCommit;
  }

  /**
   * Stores multiple immutable governance cases safely while batching Class G ledger admission
   * when supported by TribunalLedger to preserve governed durability at lower lock/fsync cost.
   *
   * @param {Array<Object>} cases
   * @param {Object} [options]
   * @returns {Array<Object>}
   */
  storeCasesBatch(cases = [], options = {}) {
    if (!Array.isArray(cases)) {
      throw new Error('CaseMemory.storeCasesBatch expects an array of case objects.');
    }
    if (cases.length === 0) return [];

    const seenIds = new Set();
    const prepared = cases.map(raw => {
      const built = this._buildFinalizedCase(raw);
      if (seenIds.has(built.caseId)) {
        throw new Error(
          `Immutability violation: Duplicate caseId "${built.caseId}" in batch.`,
        );
      }
      seenIds.add(built.caseId);
      assertNoSymlinkPath(built.casePath, this.casesDir);
      if (fs.existsSync(built.casePath)) {
        const recovered = this._tryRecoverUnledgeredCase(built.caseId, raw, built.finalizedCase);
        if (recovered) {
          return { ...built, raw, finalizedCase: recovered, recoveredFromDisk: true };
        }
        throw new Error(
          `Immutability violation: Case ${built.caseId} already exists and cannot be overwritten.`,
        );
      }
      return { ...built, raw, recoveredFromDisk: false };
    });

    const written = [];
    const createdPaths = [];
    for (const item of prepared) {
      if (item.recoveredFromDisk) {
        written.push(item.finalizedCase);
        continue;
      }
      try {
        writeFileExclusiveAtomic(item.casePath, JSON.stringify(item.finalizedCase, null, 2), {
          containmentRoot: this.casesDir,
          mode: 0o644,
          fsync: options.fsync !== undefined ? options.fsync : this.durable,
          allowDirectExclusiveFallback: true,
        });
        createdPaths.push(item.casePath);
        written.push(item.finalizedCase);
      } catch (writeErr) {
        if (writeErr && writeErr.code === 'EEXIST') {
          const recovered = this._tryRecoverUnledgeredCase(
            item.caseId,
            item.raw,
            item.finalizedCase,
          );
          if (recovered) {
            written.push(recovered);
            continue;
          }
          this._rollbackCreatedCases(createdPaths);
          throw new Error(
            `Immutability violation: Case ${item.caseId} already exists and cannot be overwritten.`,
          );
        }
        this._rollbackCreatedCases(createdPaths);
        throw writeErr;
      }
    }

    if (this.ledger) {
      try {
        const events = written.map(c => this._buildCaseLedgerEvent(c));
        if (typeof this.ledger.appendEventsBatch === 'function') {
          this.ledger.appendEventsBatch(events, { allowDowngradeAdvisory: true });
        } else {
          for (const ev of events) {
            this.ledger.appendEvent(ev, { allowDowngradeAdvisory: true });
          }
        }
      } catch (ledgerErr) {
        if (this._isFatalLedgerError(ledgerErr)) {
          this._rollbackCreatedCases(createdPaths);
        }
        this._handleLedgerError(ledgerErr);
      }
    }

    return written;
  }

  /**
   * Retrieves an immutable case.
   *
   * @param {string} caseId
   * @returns {Object|null} The case record, or null if missing.
   */
  getCase(caseId) {
    const casePath = this._getCasePath(caseId);
    const casesRel = path.relative(this.workspace, this.casesDir);
    if (casesRel && !casesRel.startsWith('..') && !path.isAbsolute(casesRel)) {
      assertNoSymlinkPath(this.casesDir, this.workspace);
    }
    assertNoSymlinkPath(casePath, this.casesDir);
    if (!fs.existsSync(casePath)) return null;

    try {
      const data = fs.readFileSync(casePath, 'utf8');
      const caseRecord = JSON.parse(data);

      // Immutability Integrity Check: fail closed on corruption rather than returning tampered data
      const storedHash = caseRecord._recordHash;
      const computedHash = this._generateFingerprint({ ...caseRecord, _recordHash: '' });

      if (storedHash !== computedHash) {
        console.warn(
          `[Tribunal Case Memory] CORRUPTION ERROR: Case ${caseId} fails internal integrity hash (rejected).`,
        );
        return null;
      }

      return Object.freeze(caseRecord); // Prevent accidental in-memory mutation
    } catch (e) {
      console.error(`[Tribunal Case Memory] Failed to read case ${caseId}:`, e);
      return null;
    }
  }

  /**
   * Scans all stored cases without loading full objects immediately.
   * Useful for indexing.
   */
  *listCaseIds() {
    const casesRel = path.relative(this.workspace, this.casesDir);
    if (casesRel && !casesRel.startsWith('..') && !path.isAbsolute(casesRel)) {
      assertNoSymlinkPath(this.casesDir, this.workspace);
    }
    if (!fs.existsSync(this.casesDir)) return;
    const files = fs.readdirSync(this.casesDir);
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const fullPath = path.join(this.casesDir, file);
      assertNoSymlinkPath(fullPath, this.casesDir);
      const st = fs.lstatSync(fullPath);
      if (!st.isFile()) continue;
      yield file.replace(/\.json$/, '');
    }
  }
}

module.exports = { CaseMemory };
