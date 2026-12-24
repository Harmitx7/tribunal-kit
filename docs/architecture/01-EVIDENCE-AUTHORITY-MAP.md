# ADR-01: Evidence Authority Map & Execution-Mode Classification

- **Status:** LOCKED
- **Date:** 2026-11-26
- **Resolves:** Architectural Findings **A** (EvidenceBus authority & coverage) and **B** (Mock execution investigation & isolation).

---

## 1. EvidenceBus Architecture & Lifecycle Trace

`EvidenceBus` (`src/execution/evidence_bus.js#L145`) stores per-session `EvidenceSession` objects (`L98`) inside an in-memory `Map` (`this._sessions`). Each emitted item is assigned a SHA-256 `provenanceHash` (`L232`), cloned defensively, and deep-frozen (`Object.freeze`). Valid item types are `FINDING`, `ARTIFACT`, `METRIC`, and `OBSERVATION` (`L17`).

**Critical Defect:** `EvidenceBus` has **no disk persistence, no cross-process transport, no `executionMode` or `provider` field, and defaults missing `confidence` to `1.0`** (`evidence_bus.js#L224, L245`).

### 1.1 Complete Runtime Coverage & Bypass Matrix

| Subsystem | Inspected Implementation | Publishes to `EvidenceBus`? | Actual Storage / Output Sink | Classification |
| --- | --- | --- | --- | --- |
| **AgentRuntime & AgentDispatcher** | `src/execution/agent_runtime.js#L50, L419-L430`; `src/execution/agent_dispatcher.js#L20, L29` | **YES** (isolated per instance unless shared via `options.evidenceBus`) | In-memory `EvidenceBus._sessions` only; lost on process exit | **Partial / Ephemeral** |
| **ControlledWriteService & CorrectionRunEngine** | `src/execution/controlled_write_service.js#L104-L376`; `src/execution/correction_run_engine.js#L4-L327` | **NO** | In-memory `activeRequests` Map, `TransactionManager` files, `ResolutionCertificate` JSON | **Bypass** |
| **ReviewExecutor & VerdictAggregator** | `src/execution/review_executor.js`; `src/execution/verdict_aggregator.js#L30-L175` | **NO** | Returns transient `{ reviewRunId, verdict, findings }`; caller (`AgentRuntime`) optionally logs subset | **Bypass** |
| **CLI Commands (`tk review`, `graph`, `memory`, `learn`, `arch`, `case`, `intelligence`)** | `src/commands/*.js` | **NO** | Writes directly to `.memory.idx`, `.agent/evolution/`, `.agent/history/`, stdout | **Complete Bypass** |
| **Rust Native Core (`tribunal-core`)** | `crates/core/src/commands/telemetry.rs#L74-L94`, `memory.rs#L154-L188`, `graph.rs#L92-L97` | **NO** | `.tribunal/telemetry/dispatch.jsonl`, `.agent/history/memory/.memory.idx`, `.tribunal/graph.json` | **Complete Bypass** |
| **Canonical MCP Server & Script MCP Server** | `bin/mcp-server.js`; `.agent/scripts/mcp_server.js#L12`; `src/intelligence/mcp_tools.js` (unwired) | **NO** | JSON-RPC responses + `.agent/.tribunal/session.jsonl` (script server only) | **Complete Bypass** |
| **Swarm Dispatcher** | `.agent/scripts/swarm_dispatcher.js#L323-L653` | **NO** | Prints JSON execution plan/results to stdout | **Complete Bypass** |
| **Autopilot** | `src/autopilot/service.js`; `src/autopilot/workspace_evidence.js#L24-L145`; `src/autopilot/result_cache.js` | **NO** | Ephemeral `workspace_evidence` snapshot + `RepositoryCacheContract` cache entries | **Bypass** |
| **RSI / Evolution / CoEvolution / SkillRemediation** | `src/evolution/engine.js`; `coevolution_orchestrator.js#L175-L204`; `.agent/scripts/skill_remediation_engine.js` | **NO** | `.agent/evolution/`, WAL JSON files, `rejected-buffer.json`, live `SKILL.md` | **Complete Bypass** |
| **EngineeringMemory & CaseMemory** | `.agent/scripts/engineering_memory.js#L55-L282`; `src/intelligence/case_memory.js` | **NO** | `.agent/history/engineering-memory.json` (store) & `.agent/intelligence/cases/` | **Bypass / Conflicting Authority** |

### 1.2 Architectural Conclusion on `EvidenceBus`

`EvidenceBus` **cannot** be treated as already covering the system. Instead, it serves as the **in-process execution session API** that must wrap and forward to a shared **Durable Evidence Ledger** (`TribunalLedger` — see ADR-02 & ADR-03), while CLI commands, MCP handlers, Rust core, Autopilot, Evolution, and CaseMemory become mandatory producers emitting canonical events for governed transitions.

---

## 2. Mock, Simulated & Synthetic Execution Inventory

| Component & Location | Mechanism Observed | Reachability from Production Paths | Contamination Risk |
| --- | --- | --- | --- |
| **`ProviderAdapter` Silent Default Mock** (`src/execution/provider_adapter.js#L300-L301, L443-L521`) | If `reqProvider` is unset and `detectProviderConfig()` finds no API env vars, silently assigns `this.provider = 'mock'`; returns `{ verdict: 'APPROVED', confidence: 0.95, provider: 'mock' }` | **DIRECT** — default constructor in `AgentRuntime`, `ReviewExecutor`, and `ControlledWriteService` | **CRITICAL:** `VerdictAggregator.aggregate()` and `ControlledWriteService.requestWrite()` (`L149-L179`) do not check `provider !== 'mock'`. Unlike `CorrectionVerifier.verify()` (`L130-L131`), mocked reviews can produce `PENDING_COMMIT` / `HUMAN_APPROVAL_REQUIRED`! |
| **`tk review --mock`** (`src/commands/review.js#L696-L796`) | Explicit CLI flag `--mock` for fixture/offline testing | Intentional CLI flag | **MEDIUM:** Must tag all emitted artifacts `MOCK_SIMULATED` and block memory/precedent persistence. |
| **`SwarmDispatcher` Banner** (`.agent/scripts/swarm_dispatcher.js#L540-L653, L940, L965`) | Prints `--- EXECUTION PLAN (MOCK RESULTS) ---` even though `invokeReviewer()` executes real static tools (`security_scan.js`, `schema_validator.js`, `dependency_analyzer.js`, `lint_runner.js`) or returns static placeholder strings (`L585, L647`) when scripts error | CLI / MCP `dispatch_swarm` | **HIGH:** Masks which checks actually ran real static scanners vs fell back to catch-block placeholder strings (`L584-L585`, `L600-L601`, `L612-L613`, `L628-L629`). |
| **`CoEvolutionOrchestrator` Dry Run** (`src/evolution/coevolution_orchestrator.js#L175-L209`) | Starts WAL transaction (`L175`) and records negative findings/mutated files **before** checking `this.harnessCmd === 'SIMULATED_DRY_RUN'` (`L200`) | CoEvolution CLI / loop | **HIGH:** Leaves dangling WAL transactions and mutates state under `SIMULATED_DRY_RUN`. |
| **`SkillRemediationEngine` Simulate** (`.agent/scripts/skill_remediation_engine.js#L146-L202`) | `simulateRemediation()` notes evaluator reads live dir (`L166`), creating live-tree mutation coupling | `remediate simulate` CLI | **HIGH:** Simulation can pollute live workspace state if aborted mid-run. |
| **`ConsolidationExperiment`** (`.agent/scripts/consolidation_experiment.js#L201`) | `// SIMULATED REVIEWER OUTPUTS` harness | Standalone script | **LOW** if confined to `SANDBOX_EVALUATION` mode and blocked from production ledger writes. |
| **Silent Stub / Empty-Catch Swallows** (`swarm_dispatcher.js#L584`, `session_logger.js`, `telemetry.rs#L138`) | Silent catches returning clean strings (`Zero critical vulnerabilities detected`) or dropping records | Production scripts | **HIGH:** Converts execution errors into false-positive clean passes. |

---

## 3. Canonical `execution_mode` Classification & Admission Rules

Every evidence event MUST declare an immutable `executionMode` (ADR-03):

1. `LIVE_VERIFIED` — Real external model provider + verified cryptographic/deterministic tool checks.
2. `DETERMINISTIC_LOCAL` — Pure local static analysis, test runner, compiler, schema validator, git/SHA verification with zero LLM mock substitutes (`provider: 'local-deterministic'`).
3. `SANDBOX_EVALUATION` — Isolated benchmark/eval execution (must never mutate production workspace or promote production precedents).
4. `DRY_RUN` — Side-effect-free simulation (`SIMULATED_DRY_RUN`, `--plan`). Zero WAL/memory/disk mutations allowed.
5. `MOCK_SIMULATED` — `ProviderAdapter` `mock` / `mockHandler`, `--mock` flag, synthetic fixtures.
6. `FIXTURE_REPLAY` — Deterministic test/CI replay from recorded fixtures.

### 3.1 Non-Negotiable Admission & Quarantine Rules

1. **No Silent Mock Fallback in Governed Pipelines:** `ProviderAdapter` called from `ControlledWriteService`, `ReviewExecutor`, `CorrectionRunEngine`, or `AgentRuntime` MUST **fail closed** (throw `PROVIDER_UNCONFIGURED` / `ERR_MOCK_DISALLOWED`) unless the caller explicitly sets `executionMode: 'MOCK_SIMULATED'` (allowed only in test/non-committing dry-run paths).
2. **Aggregator & Write Gate Isolation:** `VerdictAggregator.aggregate()` and `ControlledWriteService` MUST reject (`verdict: 'ERROR'`, `status: 'REJECTED'`) any reviewer payload where `provider === 'mock'` or `executionMode` is in `{MOCK_SIMULATED, DRY_RUN, FIXTURE_REPLAY}`, aligning the entire write pipeline with `CorrectionVerifier.verify()` (`src/execution/correction_verifier.js#L130-L131`).
3. **Quarantined Storage Partitioning:** Non-production modes (`MOCK_SIMULATED`, `DRY_RUN`, `FIXTURE_REPLAY`, `SANDBOX_EVALUATION`) MUST NOT write to `.tribunal/evidence/segments/`, `.agent/history/engineering-memory.json`, `.agent/intelligence/cases/`, or `.agent/evolution/`. Any inspection logs go to ephemeral `.tribunal/sandbox-runs/<runId>/` or memory only.
4. **No Silent Error-to-Pass Fallback in `SwarmDispatcher`:** Catch blocks in `SwarmOrchestrator.invokeReviewer()` (`L584-L629`) MUST emit structured `ERROR` check results rather than returning `"Zero critical vulnerabilities detected"`, and the stdout label `(MOCK RESULTS)` MUST be replaced with the accurate per-worker `executionMode` (`DETERMINISTIC_LOCAL` vs `UNBACKED_HEURISTIC` vs `ERROR`).
