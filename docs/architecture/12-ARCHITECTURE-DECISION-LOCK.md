# ADR-12: Architecture Decision Lock & Phase 1 Release Gate

- **Status:** LOCKED — READY FOR HUMAN SIGN-OFF
- **Date:** 2026-11-26
- **Authoritative Suite:** `docs/architecture/00-DISCOVERY-REVALIDATION.md` through `12-ARCHITECTURE-DECISION-LOCK.md`

---

## 1. Consolidated Locked Decisions

| Decision ID | Locked Choice | Rejected Alternatives | Governing ADR |
| --- | --- | --- | --- |
| **DL-01** | **Writer-Isolated Segmented Event Ledger + Atomic Lock-Protected Manifest** under `.tribunal/ledger/` (zero new prod deps; Node `>=18` + Rust parity) | Single shared JSONL file; `WALTransactionManager` raw reuse; `better-sqlite3` (violates ADR-003); `node:sqlite` (breaks Node 18/20) | [02-PERSISTENCE-DECISION.md](./02-PERSISTENCE-DECISION.md) |
| **DL-02** | **Canonical Evidence Envelope `v1.0.0`** via `zod` + `serde`, separating immutable `integrity` hashes from verified `verificationStatus` and relegating `confidence` to non-authoritative metadata | Legacy `EvidenceBus` in-memory `Map` defaulting `confidence: 1.0` | [03-CANONICAL-EVIDENCE-CONTRACT.md](./03-CANONICAL-EVIDENCE-CONTRACT.md) |
| **DL-03** | **Fail-Closed Mock Isolation & Producer ACLs:** prohibit silent `ProviderAdapter` `'mock'` fallback, reject `provider === 'mock'` in `VerdictAggregator` & `ControlledWriteService`, isolate `SIMULATED_DRY_RUN` before WAL/disk writes | Permitting silent `'mock'` `0.95 APPROVED` fallback or auto-promoting evolution without human approval | [01-EVIDENCE-AUTHORITY-MAP.md](./01-EVIDENCE-AUTHORITY-MAP.md), [04-TRUST-AND-ADMISSION-POLICY.md](./04-TRUST-AND-ADMISSION-POLICY.md) |
| **DL-04** | **Reuse `workspace_provenance.js`, `workspace_evidence.js`, `RepositoryCacheContract`** for 10-case invalidation (preserving historical records as `STALE`) | Deleting stale evidence or caching `FINAL_VERDICT` / `HUMAN_APPROVAL` across workspace mutations | [05-FRESHNESS-AND-INVALIDATION.md](./05-FRESHNESS-AND-INVALIDATION.md) |
| **DL-05** | **Rebuildable 6-Domain Typed Graph Projection (`src/graph/projection.js`)** layered over fixed Rust/JS topology extractors + ledger replay | Treating `.tribunal/graph.json` or JSON caches as an independent source of truth; building duplicate AST parsers | [06-GRAPH-PROJECTION-CONTRACT.md](./06-GRAPH-PROJECTION-CONTRACT.md) |
| **DL-06** | **Class G (Fail-Closed `fsyncSync`) vs. Class T (Bounded Graceful Degradation)** error semantics & crash-safe compaction | Swallowing corrupt JSON lines silently (`.catch(() => null)` / skipping lines) | [08-RECOVERY-AND-CONSISTENCY.md](./08-RECOVERY-AND-CONSISTENCY.md) |

---

## 2. Non-Negotiable Architecture Invariants

1. **No simulated/mock/dry-run/sandbox evidence may acquire verified authority or mutate production workspace/memory state.**
2. **Agent claims and reported `confidence` values never establish verified truth or waive deterministic/human gates.**
3. **Graph projection artifacts are strictly derived caches (`Zero Second Source of Truth`); deleting `checkpoints/` MUST rebuild identically from `.tribunal/ledger/` + codebase.**
4. **All file writes, ledger locks, and rollbacks enforce `assertWithinRoot` + `assertNoSymlinkAncestors` + `O_NOFOLLOW`.**
5. **Every governed decision binds strictly to current `workspaceId` + live `workspaceDigest` + current policy & oracle digests.**
6. **Zero silent corruption handling; Class G persistence/auth/freshness failures abort fail-closed.**
7. **Autonomous evaluation loops MUST NOT modify their own evaluators, oracle hashes, or security policies.**
8. **Zero additional production npm dependencies (`ws`, `zod` only).**

---

## 3. Unresolved Blockers & Prerequisites

| Blocker | Risk Severity | Impact on Phase 1 Execution | Resolution Owner |
| --- | --- | --- | --- |
| **B1. Active Uncommitted Governance Remediation Working Tree (~71 dirty/untracked paths)** | **HIGH** | Phase 1 edits in `controlled_write_service.js`, `correction_run_engine.js`, `evaluation_runner.js`, `bin/mcp-server.js` overlap directly with uncommitted working-tree changes (`git status -s`). Merge conflicts or lost remediation fixes will occur if Phase 1 begins on top of unlanded work. | Land/commit or checkpoint current governance remediation branch + verify `jest.governance.config.cjs` before branching Phase 1. |
| **B2. Non-Git Root Mirror Drift (`scripts/mirror_to_root.js`)** | **MEDIUM** | Outer workspace root `.agent/` differs in size/timestamps from `tribunal-kit/.agent/`, causing confusion if MCP/CLI runs from outer root instead of `tribunal-kit/`. | Clarify single runtime invocation root or exclude/guard runtime `.agent/history/` and `.tribunal/` state from mirroring. |
| **B3. Absence of Real Non-Dry-Run Persistence & Multi-Process Benchmarks** | **MEDIUM** | Current `.tribunal/evals/baseline_report.json` ran with `dryRun: true, runsPerScenario: 1`. Real latency (`fsyncSync` on Windows NTFS + Rust/JS parity lock contention) must be measured pre/post Track 1B. | Run baseline benchmark harness as Step 1 of Phase 1 before performance sign-off. |
| **B4. Wrapper vs. Semantic Graph Native Routing Gap (`bin/wrapper.js`)** | **LOW-MEDIUM** | `'graph'` is in `POSITIONAL_PATH_COMMANDS` (`L252`) but absent from `RUST_COMMANDS` (`L16-L42`), while `src/mcp/semantic_graph.js` invokes `getBinaryPath()` directly and Rust `graph.rs` lacks CJS `require()`. | Fix `graph.rs` CJS parsing and align `wrapper.js` routing in Track 1B. |

---

## 4. Explicit Phase 1 Verdict

> ### **VERDICT: CONDITIONAL GO (Phase 1 Track 1A -> 1B -> 1C)**
>
> Proceeding to Phase 1 implementation is **APPROVED ONLY UNDER THE FOLLOWING HARD CONDITIONS:**
> 1. **Pre-Flight Condition (B1):** Stabilize and verify the existing uncommitted governance remediation working tree before introducing Phase 1 ledger changes.
> 2. **Strict Execution Order (Track 1A First):** Remediate the live bypasses (`ProviderAdapter` silent `'mock'`, `VerdictAggregator`/`ControlledWriteService` mock gap, `learn.js` path traversal, `CoEvolutionOrchestrator` `SIMULATED_DRY_RUN` leak, `EngineeringMemoryStore` default `VERIFIED`, `SwarmDispatcher` swallowed error strings) **before or atomically with** persisting events into `.tribunal/ledger/` — otherwise the persistent ledger would faithfully record and project poisoned/mock approvals.
> 3. **Release Gate:** Phase 1 cannot ship without passing all **17 acceptance tests** ([10-ACCEPTANCE-TEST-MATRIX.md](./10-ACCEPTANCE-TEST-MATRIX.md)) on **Windows, Linux, and macOS** in CI plus measured baselines matching [09-BENCHMARK-SPECIFICATION.md](./09-BENCHMARK-SPECIFICATION.md).
> 4. **Zero-Scope-Creep Lock:** No autonomous prompt/skill auto-promotion and no new production dependencies (`package.json`) in Phase 1.
