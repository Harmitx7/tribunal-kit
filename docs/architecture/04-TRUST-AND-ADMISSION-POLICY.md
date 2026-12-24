# ADR-04: Trust, Producer ACLs & Admission Policy

- **Status:** LOCKED
- **Date:** 2026-11-26
- **Resolves:** Architectural Findings **B** (Mock isolation) and **F** (Authorization, unauthorized promotion, evaluator manipulation).

---

## 1. Producer Authorization Matrix (Least Privilege)

Only components running within an explicitly verified trust role may emit privileged `evidenceClass` and `verificationStatus` combinations. Unrecognized or untrusted producers are rejected at ledger ingestion (`ERR_UNAUTHORIZED_PRODUCER`).

| Producer Role | Allowed `evidenceClass` | Maximum Allowed `verificationStatus` | Forbidden Transitions |
| --- | --- | --- | --- |
| **Worker / Reviewer LLM Agent (`AgentRuntime`, `ReviewExecutor`)** | `FINDING`, `ARTIFACT`, `OBSERVATION`, `METRIC` | `UNVERIFIED` or `OBSERVED` | **NEVER** `DETERMINISTICALLY_VERIFIED`, `HUMAN_APPROVED`, `PRECEDENT`, or `APPROVAL`; **NEVER** waives `CRITICAL` findings |
| **Deterministic Local Tool / Validator (`ValidationRunner`, `SecurityReproduction`, `CorrectionVerifier`, `security_scan.js`, `graph.rs`)** | `CHECK_RESULT`, `ARTIFACT`, `FINDING`, `METRIC` | `DETERMINISTICALLY_VERIFIED` (or `REJECTED`) | **NEVER** emits `HUMAN_APPROVED` or skips missing dependencies as "clean" |
| **Governance Aggregator (`VerdictAggregator`, `ConflictResolver`, `CorrectionRunEngine`)** | `VERDICT`, `RESOLUTION` | `DETERMINISTICALLY_VERIFIED` (subject to quorum & non-mock check) | **NEVER** promotes `MOCK_SIMULATED` / `DRY_RUN` / `FIXTURE_REPLAY` results |
| **Signed / Verified Human Gate (`ControlledWriteService.approveWrite`, `cmdLearn --approve`)** | `APPROVAL`, `PRECEDENT` | `HUMAN_APPROVED` | Self-approval by any agent ID forbidden (`controlled_write_service.js` invariant + `evolution/engine.js` must reject `'AutoPromote CoEvolution Gate'`) |
| **Ledger Compactor / Freshness Sweeper** | `OBSERVATION` (tombstone/invalidation) | `STALE`, `SUPERSEDED`, `CONTRADICTED` | **NEVER** deletes or mutates prior raw history without writing tombstones & preserving audit hash chain |

---

## 2. Fail-Closed Admission Pipeline (Before Ledger Append & State Promotion)

Every candidate event passes 6 deterministic gates before `appendEvent()` returns success:

1. **Schema & Size Gate:** Must pass canonical `v1.0.0` `zod` (JS) or `serde` (Rust) validation and `byteLength <= 256 KiB`. Unknown extra trust fields stripped/rejected.
2. **Secret Redaction Gate:** Apply cycle-safe secret redaction (`WeakSet`-guarded traversal) to `payload`, `verificationMethod.command`, and `sourceRefs`. Secrets detected inside unredacted governed artifacts MUST be redacted and flagged in `sensitivity.redactedFields`.
3. **Workspace Binding Gate:** Verify `workspaceIdentity.workspaceId === computeRepositoryId(activeWorkspaceRoot)` and canonicalize all `sourceRefs[].path` via `assertWithinRoot` + symlink checks. Cross-workspace events are dropped/rejected (`ERR_CROSS_WORKSPACE_POLLUTION`).
4. **Execution-Mode Isolation Gate:**
   - If `executionMode` is `MOCK_SIMULATED`, `DRY_RUN`, `FIXTURE_REPLAY`, or `SANDBOX_EVALUATION`, OR `producer.provider === 'mock'`:
     - **BLOCK** persistence into the production ledger `.tribunal/ledger/`.
     - **BLOCK** `ControlledWriteService` transitions to `PENDING_COMMIT` / `HUMAN_APPROVAL_REQUIRED`.
     - **BLOCK** writes into `EngineeringMemoryStore`, `CaseMemory`, `CaseLawManager`, or `.agent/evolution/`.
5. **Capability / Producer ACL Gate:** Reject if an LLM agent attempts to emit `DETERMINISTIC_LOCAL` or `HUMAN_APPROVED` or set `verificationStatus: 'DETERMINISTICALLY_VERIFIED'`.
6. **Freshness Pre-Check for Governed Commits:** Before `ControlledWriteService.commitWrite()` or `approveWrite()` consumes prior verification evidence, assert `event.freshness.status === 'CURRENT'` AND live `workspaceDigest` matches `event.sourceFingerprints.workspaceDigest` (preventing post-verification edit TOCTOU, matching `workspace_evidence.js` & `correction_run_engine.js`).

---

## 3. Specific Vulnerability Remediations Locked for Phase 1

1. **`ProviderAdapter` (`src/execution/provider_adapter.js#L300-L301`):** Remove silent fallback `|| 'mock'`. Default behavior when no provider is configured and `options.allowMock !== true` MUST return an explicit unconfigured provider error (`fail-closed`), allowing `mock` ONLY when explicitly requested in test harnesses or explicit `--mock` dry-run mode.
2. **`VerdictAggregator` & `ControlledWriteService` (`verdict_aggregator.js#L30-L175`, `controlled_write_service.js#L149-L179`):** Reject any review result containing `provider === 'mock'` or `mockMode === true`, matching `CorrectionVerifier` (`correction_verifier.js#L130-L131`).
3. **`EngineeringMemoryStore` (`engineering_memory.js#L274`):** Change default `status` from `TRUST_STATES.VERIFIED` to `TRUST_STATES.UNVERIFIED`. Enforce that promotion to `VERIFIED` / `REPEATEDLY_VERIFIED` cites at least one `DETERMINISTICALLY_VERIFIED` or `HUMAN_APPROVED` ledger `eventId` whose `workspaceId` & freshness check pass.
4. **`CoEvolutionOrchestrator` (`coevolution_orchestrator.js#L175-L209`) & `evolution/engine.js` & `commands/learn.js`:**
   - Guard `SIMULATED_DRY_RUN` **at entry** before `wal.beginTransaction()`, `rejected-buffer.json` writes, or `SKILL.md` edits.
   - Deprecate unattended `'AutoPromote CoEvolution Gate'` approval paths; automated evolution stops at `PROPOSAL_CREATED` / `EVAL_PASSED_AWAITING_HUMAN`.
   - Enforce `assertWithinRoot(agentDest, dest)` in `src/commands/learn.js#L29-L39` (disallowing arbitrary `path.isAbsolute(p.target_file)` targets outside `.agent/`).
5. **`SwarmDispatcher` (`.agent/scripts/swarm_dispatcher.js#L584-L647, L940, L965`):** Replace swallowed catch blocks with explicit `status: 'error'` / `DETERMINISTIC_ERROR` findings, and replace hardcoded `(MOCK RESULTS)` banner with per-worker `executionMode` telemetry (`DETERMINISTIC_LOCAL` when script executes cleanly, `HEURISTIC_FALLBACK` only if explicitly allowed in non-governed inspection).
