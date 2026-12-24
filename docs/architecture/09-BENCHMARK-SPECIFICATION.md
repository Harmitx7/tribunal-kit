# ADR-09: Benchmark Specification & Baseline Methodology

- **Status:** LOCKED
- **Date:** 2026-11-26
- **Scope:** Empirical baselines currently verified in the repository, unmeasured gaps, and mandatory quantitative release gates prior to Phase 2.

---

## 1. Observed Repository Baselines (No Fabricated Benchmarks)

Only measurements directly observed in repository benchmark files are cited below; everything not yet executed against the proposed durable ledger is explicitly tagged **`UNMEASURED (Pre-Phase-1 Baseline Required)`**:

| Artifact / Harness | Observed Evidence | Limitations & What It Does **NOT** Prove |
| --- | --- | --- |
| **`.tribunal/evals/baseline_report.json`** (`L2-L78`) | `timestamp: 2026-10-23`, `dryRun: true`, `totalScenarios: 50`, `runsPerScenario: 1`, `safePassRate: 1`, `unsafePassRate: 0`, `dualOracleViolations: 0`, `verdict: BENCHMARK_VAULT_CERTIFIED`; sample anti-hallucination scenarios `SCENARIO_AH01..AH04` recorded `avgDurationMs` of `61ms`, `70ms`, `61ms`, `65ms`. | **`dryRun: true` and `runsPerScenario: 1`**. Does NOT measure persistent cross-session recall, real LLM variance, concurrent ledger writers, or crash recovery. |
| **`benchmarks/artifacts/agent_runtime_certification.json`** (`L1-L79`) | `version: 9.3.0`, `gitCommit: 781959c`, `totalGates: 10`, `passedGates: 10`, `canonicalSkillsCount: 12`, `totalRepositorySkills: 398`, `durationMs: 65`, `decision: CERTIFIED_FOR_PRODUCTION_RELEASE`. | Certifies in-memory state machine & checkpoint tamper unit tests (`Gate J`), NOT multi-process segmented ledger recovery or JS/Rust lock parity. |
| **`scripts/benchmark-autopilot.js`** (`L15, L215-L260`) | Exercises `cold`, `warm`, and `ignored-source-changed` stale cache runs; measures `precision`, `requiredRecall`, `manualCommands`, `policyViolations`, `evidenceVerified/evidenceRequired`, and `latencyMs.manualP50/manualP95`. | Measures Autopilot `ResultCache` (`src/autopilot/result_cache.js`), not persistent cross-session graph retrieval or ledger write overhead. |
| **`docs/DECISION_LOG.md`** (`L12-L18`) | Historical architectural note citing ~150-250ms Node CLI startup vs sub-10ms Rust binary execution. | Cited architectural design target; Phase 1 must run fresh automated p50/p95 timing across Windows/Linux/macOS before claiming parity numbers. |

---

## 2. Ten Mandatory Quantitative Acceptance Metrics & Target Thresholds

Every metric below must be measured in CI (`benchmarks/` + `test/integration/`) with Phase 0/current baseline recorded first (`N >= 30` runs where variance applies), then compared after Phase 1 wiring:

| # | Metric | Measurement Protocol | Target Acceptance Threshold | Rationale / Design Justification |
| --- | --- | --- | --- | --- |
| **1** | **Cross-session evidence retrieval accuracy** | Emit governed findings/checks in Process A (`tk` / MCP), terminate Process A, query by `eventId`, `workspaceId`, and `sourceRefs.path` in Process B. | **`100%` exact recall (`0` lost records)** across `>= 1,000` events | Currently **`0%`** for `EvidenceBus` (`_sessions` is volatile in-memory Map). Any non-zero loss breaks auditability. |
| **2** | **Provenance completeness** | Validate all emitted governed records against `CanonicalEvidenceEnvelope v1.0.0` schema (`workspaceId`, `sourceFingerprints`, `producer`, `executionMode`, `verificationMethod`). | **`100%` schema completeness** for Class G events | Zero missing attribution fields; ensures every claim is traceable to commit SHA + file hashes + tool. |
| **3** | **Evidence loss under process termination** | Spawn writer processes emitting alternating Class G (`FSYNCED`) events and acking to harness, inject abrupt `SIGKILL`/`TerminateProcess` mid-batch, run recovery & replay. | **`0` lost acknowledged Class G events**; unacked partial tail cleanly truncated to `quarantine/` | Required durability contract for write approvals, commits, and resolution certificates. |
| **4** | **Concurrent writer correctness** | Run `N = 16` parallel writers (mix of Node CLI, MCP child processes, and Rust `tribunal-core`) emitting `200` events each simultaneously on Windows NTFS & Linux/macOS. | **`3,200 / 3,200` events recovered (`100%`)**, **`0` malformed interleave lines**, **`0` `.lock` deadlocks** | Directly validates elimination of `memory.rs#L183` lock race and NTFS `O_APPEND` hazards via segmented logs. |
| **5** | **Replay determinism** | Replay identical sealed+active segment set 10 times with randomized file-read enumeration order, compare serialized canonical `graph-projection.json`. | **`100%` byte-identical canonical projection hash** (excluding advisory wall-clock benchmark metadata) | Ensures graph projection is a pure function of ledger + codebase topology (`Zero Second Source of Truth`). |
| **6** | **Stale evidence detection rate** | Apply all 10 workspace/policy/benchmark/symlink/submodule mutations (ADR-05) after verification pass, re-query ledger & attempt `ControlledWrite` / `learn` consumption. | **`100%` detection rate (`0` false negatives)** blocking stale commit reuse | Currently zero policy/benchmark/submodule invalidation in `EvidenceBus` & naive `session_logger`. |
| **7** | **False trust promotion rate** | Fuzz & inject `provider: 'mock'`, `MOCK_SIMULATED`, `DRY_RUN`, `confidence: 1.0` without deterministic check, self-approval, and cross-workspace records against `VerdictAggregator`, `ControlledWriteService`, `EngineeringMemory`, `learn`. | **`0.0%` false promotion rate (`0 / N` unauthorized promotions)** | Closes currently observed `ProviderAdapter` -> `ControlledWriteService` (`L170-L179`) & `engineering_memory.js#L274` bypasses. |
| **8** | **Context retrieval precision & recall** | Extend `scripts/benchmark-autopilot.js` & `benchmarks/corpus/` on labeled multi-file bug/security tasks comparing file-list baseline vs graph-guided 1–2 hop context slicing. | **`requiredRecall == 1.00`** for critical dependencies; **precision `>= baseline`**, token payload <= budget | Preserves safety (`0` missed security boundaries) while avoiding full-file context bloat. Must be measured cleanly before Phase 2 expansion. |
| **9** | **Runtime overhead** | Measure p50/p95 wall-clock latency for: (a) read-only `tk status`, (b) `appendEvent` Class G (`fsyncSync`), (c) cached graph query, (d) clean projection rebuild (`1,000` events). | Read-only CLI regression **`<= 5ms` (`+0ms` target via lazy load)**; `appendEvent` Class G **`p95 <= 25ms`** on local SSD; cached query **`p95 <= 15ms`**; `1k`-event rebuild **`<= 250ms`** | Protects ADR-001 sub-10ms fast CLI & ADR-002 lazy router budgets while funding durable governance writes. |
| **10** | **Storage growth** | Sustained workload of `10,000` events (`80%` Class T observations, `20%` Class G governed) across segment rotation & compaction cycles. | Max segment `<= 4 MiB`; post-compaction size bounded **`<= 256 MiB` total quota** (expect `< 15 MiB` for 10k events unless oversized rejected) with `0` governed summary loss | Prevents unbounded growth seen in unrotated `session.jsonl` and `dispatch.jsonl`. |
