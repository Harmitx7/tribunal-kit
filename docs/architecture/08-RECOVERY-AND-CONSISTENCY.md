# ADR-08: Failure Semantics, Recovery & Consistency Guarantees

- **Status:** LOCKED
- **Date:** 2026-11-26
- **Resolves:** Architectural Finding **H** (Deterministic behavior across all 9 failure modes; distinguishing optional telemetry vs. governed ledger failures).

---

## 1. Fundamental Failure Classification Rule

Tribunal separates runtime events into two strict durability/criticality classes:

1. **Class G — Governed Evidence Events:** Any event gating state transitions, security verdicts, write commits, human approvals, resolution certificates, capability/skill mutations, benchmark promotions, or memory trust escalations (`CHECK_RESULT`, `VERDICT`, `APPROVAL`, `RESOLUTION`, `PRECEDENT`, `CONTRADICTED`, `COMPACTION_SEAL`).
   - **Rule:** **FAIL CLOSED.** If Class G persistence fails, authorization fails, or ledger integrity is compromised, the governed operation MUST abort with an explicit error and NEVER proceed or report success.
2. **Class T — Optional Diagnostic Telemetry:** Best-effort execution tracing, latency timings, UI progress events (`OBSERVATION`, `METRIC` heartbeats).
   - **Rule:** **DEGRADE GRACEFULLY WITH AUDIT WARNING.** Emit a structured `TELEMETRY_DROPPED` / `WARN` indicator onto the run summary without crashing non-governed inspection commands (unless `--strict-telemetry` is explicitly passed). Never silently fake `"0 errors"`.

---

## 2. Deterministic Runtime Matrix (All 9 Required Failure Modes)

| Failure Scenario | Governed Path Behavior (Class G) | Optional Telemetry Behavior (Class T) | Recovery & Operator Remedy |
| --- | --- | --- | --- |
| **1. Evidence persistence fails (`ENOSPC`, `EPERM`, `EROFS`)** | **Abort immediately (`ERR_LEDGER_WRITE_FAILED`).** Refuse to mark `PENDING_COMMIT`, commit file, issue `ResolutionCertificate`, or promote memory. Keep workspace untouched. | Increment dropped counter in memory; print stderr warning `⚠ Telemetry unpersisted`; continue read-only CLI inspection. | Free disk space / fix permissions on `.tribunal/ledger/`; run compaction if ledger reached 256 MiB cap. |
| **2. Event is malformed (bad JSON, missing field, invalid enum, >256 KiB)** | **Reject at admission (`ERR_MALFORMED_EVIDENCE`).** Do NOT append partial bytes. Return actionable Zod/Serde validation error to caller. | Reject frame cleanly; log summarized validation error (`ERR_MALFORMED_TELEMETRY`); redact secrets before logging. | Fix emitting schema mismatch or externalize oversized artifact blobs into content-addressed store. |
| **3. Event is duplicated (`eventId` / `idempotencyKey` collision)** | **Idempotent No-Op if canonicalHash matches** (returns existing committed `eventId`). **If payload differs -> `ERR_EQUIVOCATION`**, halt write, quarantine segment, fail closed. | Exact duplicate ignored safely during replay/projection build. | Investigate split writer ID bug on equivocation; rebuild clean projection from sealed verified segments. |
| **4. Process crashes during publication (`SIGKILL` / power loss mid-write)** | Unacknowledged in-flight write is absent or incomplete on EOF. Next reader owning recovery acquires `manifest.lock`, validates prefix lines, quarantines truncated trailing bytes to `segments/quarantine/`, seals valid prefix, and updates `manifest.json`. Governed op stays rolled back/incomplete (`State = ABORTED/RECOVERABLE`). | Truncated trailing heartbeat discarded to quarantine without failing subsequent session reads. | Automatic tail fence repair on next `tk` / MCP invocation; no manual JSON editing required. |
| **5. Graph projection cache is stale (`projection-meta.json` lags `manifest.json` or `workspaceDigest` drifted)** | **Never trust stale projection cache for governance.** Automatically trigger incremental replay of missing segments + targeted file re-hash; fail closed if rebuild fails. | Serve stale graph with explicit `stale: true, driftedPaths: [...]` metadata or rebuild inline if within query budget. | Delete `.tribunal/ledger/checkpoints/graph-projection.json` at any time to force clean deterministic rebuild. |
| **6. Recovery detects corruption (mid-segment hash/CRC break, `prevSegmentHash` gap, corrupted `manifest.json`)** | **NEVER silently swallow corruption** (explicitly bans `session_logger.js#L58` `.catch(() => null)` and `telemetry.rs#L138` silent skip!). Move corrupted file to `quarantine/`, flag epoch `INTEGRITY_COMPROMISED` in manifest/stderr, abort Class G commits referencing compromised epoch until operator inspects or resets ledger. | Quarantine damaged telemetry segment, rebuild valid projection from surviving intact sealed segments, emit prominent integrity banner. | Run `tk ledger verify --repair-manifest` to inspect quarantined files and restore from uncorrupted sealed segments + re-verify workspace. |
| **7. Authorization fails (wrong producer role, invalid signature, AI self-approval, cross-workspace event)** | **Hard Reject (`ERR_UNAUTHORIZED_PRODUCER` / `ERR_APPROVAL_INVALID`)** + append security rejection audit record (if ledger writable) using redacted metadata. | Blocked from ledger; warning emitted to audit log. | Verify `--approver` human identity, Ed25519/HMAC key config, or workspace root alignment. |
| **8. Required evidence record is missing (commit without passing `ValidationRunner`, promotion without non-mock `CHECK_RESULT`)** | **Fail Closed (`ERR_MISSING_PREREQUISITE_EVIDENCE`).** `ControlledWriteService`, `VerdictAggregator`, and `EngineeringMemory` refuse promotion or commit. | Missing optional metric yields `unknown` / `unmeasured` (`null`), never inferred `100%` or `APPROVED`. | Execute required deterministic check or live non-mock review first. |
| **9. Graph query exceeds budget (depth > 4, nodes > 250, deadline > 200ms)** | Governance queries fall back to exact deterministic dependency check on explicitly impacted files (`ControlledWriteService` never silently skips security check due to query cap!). | Context query stops traversal deterministically by relevance score / BFS distance and returns `{ nodes, edges, truncated: true, budgetExceeded: reason }`. | Narrow query root files or run offline `tk graph` rebuild to warm projection index. |

---

## 3. Interrupted Compaction Crash Safety

Compaction MUST execute in strict invariant order while holding `manifest.lock`:
1. Write full compacted epoch snapshot + tombstones to temporary sealed file `sealed/.compact-<epoch>.tmp`.
2. `fsyncSync(tmpFd)` and verify written SHA-256 matches computed epoch digest.
3. Rename `sealed/.compact-<epoch>.tmp` -> `sealed/epoch-<epoch>.jsonl` and `fsync` parent dir (POSIX/where supported).
4. Write `manifest.json.tmp` referencing `epoch-<epoch>.jsonl` and dropping superseded segment entries; `fsyncSync`, then atomic `renameSync` over `manifest.json`.
5. **ONLY AFTER** step 4 succeeds, unlink superseded source segments (or move to archive).

**Crash Before Step 4:** `manifest.json` still lists all original sealed segments; `epoch-<epoch>.jsonl` is orphaned unreferenced and cleaned safely on next recovery -> **zero data loss**.  
**Crash Between Step 4 & Step 5:** Replay only reads segments listed in `manifest.json` -> orphaned old source files are ignored & safely swept -> **zero duplicate double-counting**.
