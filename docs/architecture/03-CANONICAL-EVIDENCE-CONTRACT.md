# ADR-03: Canonical Evidence Contract (`v1.0.0`)

- **Status:** LOCKED
- **Date:** 2026-11-26
- **Resolves:** Architectural Finding **D** (Canonical versioned evidence schema, integrity vs. claim correctness separation).
- **Reuses & Harmonizes:** `EvidenceBus` (`src/execution/evidence_bus.js`), `CodebaseEvidenceRecord` `v2.0.0` (`.agent/scripts/codebase_intelligence.js#L130-L147`), `RepositoryCacheContract` (`src/system1/repository_cache_contract.js`), `workspace_provenance.js`, `EngineeringMemoryStore` trust states (`.agent/scripts/engineering_memory.js#L55-L60`).

---

## 1. Fundamental Separation: Event Integrity vs. Claim Correctness

1. **Event Integrity (`integrity.*`):** Cryptographic proof that a specific producer emitted exact bytes at sequence `writerSeq` in a workspace, and those bytes were neither truncated nor altered in storage. Valid integrity answers *"Did agent X really say this?"* — **never** *"Is what agent X said true?"*
2. **Claim Correctness / Verification Status (`verificationStatus` + `verificationMethod`):** Objective determination backed by deterministic tools (`exitCode === 0`, AST/SHA match, test suite, security reproduction oracle) or verified human sign-off (`authorization.approverId` + signature).
3. **Agent Confidence Prohibition:** An agent-supplied `confidence` float (including `EvidenceBus`'s legacy `1.0` default at `evidence_bus.js#L224`) is strictly **advisory metadata** (`metadata.reportedConfidence`). It can NEVER promote `verificationStatus`, waive required reviewers, satisfy quorum, or certify workspace mutations.

---

## 2. Canonical Evidence Envelope Schema (`v1.0.0`)

Runtime validation MUST be enforced using `zod` (`^4.6.7`, already a production dep in `package.json`) in JS and matching `serde` structs in `crates/core`.

```json
{
  "schemaVersion": "1.0.0",
  "eventIdentity": {
    "eventId": "evt_w9a2f1_000042",
    "writerId": "win11-48212-a1b2c3d4",
    "writerSeq": 42,
    "idempotencyKey": "run_abc:task_3:check_tsc",
    "timestamp": "2026-11-26T10:30:00.123Z"
  },
  "workspaceIdentity": {
    "workspaceId": "sha256:9f86d081884c7d659a2feaa0c55ad015...",
    "rootHint": "tribunal-kit"
  },
  "runIdentity": {
    "runId": "run_01J...",
    "sessionId": "sess_...",
    "taskId": "task_3",
    "parentEventIds": ["evt_w9a2f1_000039"]
  },
  "producer": {
    "component": "ValidationRunner",
    "agentId": "deterministic-validator",
    "role": "verifier",
    "engine": "js",
    "version": "9.5.1"
  },
  "executionMode": "DETERMINISTIC_LOCAL",
  "artifactVersion": {
    "packageVersion": "9.5.1",
    "gitCommit": "20b959e1e4a47ff961002310cb95d9b08af2732f",
    "skillVersions": { "security-audit": "3.0.0" },
    "agentSpecDigest": "sha256:..."
  },
  "sourceRefs": [
    {
      "path": "src/commands/learn.js",
      "lineStart": 29,
      "lineEnd": 39,
      "symbol": "cmdLearn"
    }
  ],
  "sourceFingerprints": {
    "workspaceDigest": "sha256:...",
    "gitHead": "20b959e1e4a47ff961002310cb95d9b08af2732f",
    "dirtyTree": true,
    "files": [
      {
        "path": "src/commands/learn.js",
        "sha256": "sha256:...",
        "mode": 0,
        "symlinkTarget": null
      }
    ]
  },
  "evidenceClass": "CHECK_RESULT",
  "domain": "VERIFICATION",
  "payload": {
    "summary": "Path containment check failed on target_file",
    "details": {},
    "reportedConfidence": null
  },
  "integrity": {
    "alg": "sha256",
    "canonicalHash": "sha256:...",
    "prevSegmentHash": "sha256:...",
    "payloadDigest": "sha256:...",
    "durability": "FSYNCED"
  },
  "authenticity": {
    "issuerType": "LOCAL_ENGINE",
    "keyId": "local-process",
    "signatureAlg": "none",
    "signature": null
  },
  "authorization": {
    "impactTier": 3,
    "policyDecision": "REVIEW_REQUIRED",
    "actorType": "SYSTEM",
    "approverId": null,
    "signedTokenDigest": null
  },
  "verificationMethod": {
    "verifier": "ValidationRunner.run",
    "deterministicChecks": ["path-containment-test"],
    "command": "npm test -- test/unit/learn.test.js",
    "exitCode": 1,
    "oracleHash": "sha256:..."
  },
  "verificationStatus": "DETERMINISTICALLY_VERIFIED",
  "freshness": {
    "status": "CURRENT",
    "validUntilWorkspaceDigest": "sha256:...",
    "invalidatedByEventId": null
  },
  "supersession": {
    "supersedesEventIds": [],
    "supersededByEventId": null
  },
  "sensitivity": {
    "classification": "INTERNAL",
    "redactionApplied": true,
    "redactedFields": []
  }
}
```

---

## 3. Enumerations & Mapping from Existing Models

### 3.1 Controlled Vocabularies

- **`executionMode`:** `LIVE_VERIFIED`, `DETERMINISTIC_LOCAL`, `SANDBOX_EVALUATION`, `DRY_RUN`, `MOCK_SIMULATED`, `FIXTURE_REPLAY`.
- **`evidenceClass`:** `FINDING`, `ARTIFACT`, `METRIC`, `OBSERVATION`, `CHECK_RESULT`, `VERDICT`, `APPROVAL`, `RESOLUTION`, `PRECEDENT`, `EXPERIMENT`. (Extends `EvidenceBus` `VALID_EVIDENCE_TYPES` without breaking legacy `FINDING|ARTIFACT|METRIC|OBSERVATION` filters.)
- **`domain`:** `CODEBASE`, `EXECUTION`, `GOVERNANCE`, `CAPABILITY`, `VERIFICATION`, `EXPERIMENT`, `TELEMETRY`.
- **`verificationStatus`:** `UNVERIFIED`, `OBSERVED`, `DETERMINISTICALLY_VERIFIED`, `HUMAN_APPROVED`, `REJECTED`, `CONTRADICTED`, `SUPERSEDED`, `STALE`.
- **`sensitivity.classification`:** `PUBLIC`, `INTERNAL`, `CONFIDENTIAL`, `SECRET_REDACTED`. Mandatory secret-redaction pass (reusing `WeakSet`-safe `redactSecrets` pattern from `src/activity/tracker.js`) runs **before** serialization and hash computation so secrets never reach disk in ledger segments or `quarantine/`.

### 3.2 Adapter Mapping Table (Zero Engine Duplication)

| Existing Record Type | Source File | Mapping into Canonical Envelope `v1.0.0` |
| --- | --- | --- |
| `EvidenceBus` item | `src/execution/evidence_bus.js` | Maps `type` -> `evidenceClass`, moves `confidence` -> `payload.reportedConfidence` (NEVER sets `verificationStatus = VERIFIED`), adds `workspaceIdentity` & `executionMode` (rejecting silent default `1.0`). |
| `CodebaseEvidenceRecord` (`2.0.0`) | `.agent/scripts/codebase_intelligence.js#L130-L147` | Maps to `evidenceClass: 'FINDING'\|'METRIC'`, `domain: 'CODEBASE'`, `sourceRefs`, `sourceFingerprints`. |
| `ResolutionCertificate` | `src/execution/resolution_certificate.js` | Maps to `evidenceClass: 'RESOLUTION'`, `verificationStatus: 'DETERMINISTICALLY_VERIFIED'` only when `CorrectionVerifier` passed with non-mock provider. |
| `EngineeringMemoryRecord` | `.agent/scripts/engineering_memory.js#L55-L275` | Maps `TRUST_STATES` -> `verificationStatus`; enforces non-agent admission guard (ADR-04). |
| Rust `DispatchEvent` | `crates/core/src/commands/telemetry.rs` | Maps to `producer.engine: 'rust'`, `evidenceClass: 'METRIC'\|'OBSERVATION'`, `domain: 'EXECUTION'`. |
