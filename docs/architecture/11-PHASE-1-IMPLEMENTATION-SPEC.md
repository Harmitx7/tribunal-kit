# ADR-11: Phase 1 Implementation Specification

- **Status:** LOCKED (Implementation Blueprint Only — DO NOT EXECUTE IN PHASE 0.5)
- **Date:** 2026-11-26
- **Objective:** Deliver the smallest reliable Phase 1 slice connecting existing governance, provenance, memory, and graph engines onto one tamper-evident segmented ledger without adding production dependencies or breaking backward compatibility.

---

## 1. Phase 1 Scope Boundaries

### 1.1 Included in Phase 1

1. **Track 1A — Critical Isolation & Security Prerequisite Fixes:** Eliminate silent `'mock'` defaults in governed review paths, enforce non-mock rejection in `VerdictAggregator` & `ControlledWriteService`, fix `learn.js` path traversal, remove unattended `'AutoPromote CoEvolution Gate'`, fix `EngineeringMemoryStore` unsafe default `VERIFIED`, fix `CoEvolutionOrchestrator` `SIMULATED_DRY_RUN` leak & `WALTransactionManager` symlink/fsync gaps, and remove `SwarmDispatcher` swallowed error-to-clean fallbacks.
2. **Track 1B — Writer-Isolated Segmented Durable Ledger (`src/evidence/`) + `EvidenceBus` & Governance Producers:** Implement zero-dep JS ledger + Rust lock/parity updates (`crates/core/src/commands/memory.rs`, `telemetry.rs`, `graph.rs`), bridge `EvidenceBus` without breaking legacy caller APIs, and emit Class G records from `ControlledWriteService`, `CorrectionRunEngine`, `bin/mcp-server.js`, and `src/commands/review.js`.
3. **Track 1C — Rebuildable Typed Graph Projection Materializer (`src/graph/projection.js`):** Build pure deterministic projection over existing topology extractors (`semantic_graph.js`, `architecture_extractor.js`, `dependency_graph_engine.js`) + ledger replay, enforce freshness invalidation (ADR-05), and expose bounded `query_evidence_graph` (or extend `query_semantic_graph` compatibly) inside `bin/mcp-server.js`.

### 1.2 Explicitly Excluded from Phase 1 (Deferred to Phase 2+)

- Autonomous Karpathy-style self-improving loop modifying live skills/prompts without human approval (`CoEvolution` stays strictly proposal-only / human-gated).
- SQLite / native database indexes (rejected under ADR-003 & Node >=18 constraints unless optional cached layer in Phase 3+).
- Embedding/vector retrieval engines (Phase 2+ additive signal only, never governance authority).
- New TUI panels or breaking CLI subcommand renames.

---

## 2. File-by-File Proposed Changes

### 2.1 Track 1A — Security & Mock Isolation Fixes (Existing Files)

| File Path | Proposed Modification | Rationale / Reference |
| --- | --- | --- |
| `src/execution/provider_adapter.js` | At constructor (`L300-L301`), stop defaulting unconfigured provider silently to `'mock'`. Set `this.provider = reqProvider \|\| detected.provider \|\| (options.allowMock ? 'mock' : null)`; throw `ERR_PROVIDER_UNCONFIGURED` when executing reviews without a real or explicitly opted-in mock provider. | Blocks silent `APPROVED (0.95)` mock reviews (ADR-01). |
| `src/execution/verdict_aggregator.js` | In `VerdictAggregator.aggregate()` (`L30`), inspect every reviewer result (`provider`, `executionMode`) and reject (`verdict: 'ERROR'` / `'REJECTED'`) if `provider === 'mock'` or non-live `executionMode` appears in governed aggregation. | Aligns aggregator with `CorrectionVerifier.verify()` (`L130-L131`). |
| `src/execution/controlled_write_service.js` | In `requestWrite()` (`L149-L179`) & `commitWrite()` (`L370`), reject mock/simulated verdict inputs, record Class G ledger events synchronously, and re-verify live workspace digest + freshness pre-commit. | Prevents mock-to-`PENDING_COMMIT` bypass (ADR-04, ADR-05). |
| `src/commands/learn.js` | In `cmdLearn()` (`L29-L39`), replace raw `isAbsolute` dest write with `assertWithinRoot(agentDest, path.resolve(agentDest, p.target_file))` + symlink ancestor guard. | Closes arbitrary file overwrite vulnerability (ADR-07). |
| `src/evolution/engine.js` | Reject `'AutoPromote CoEvolution Gate'` or non-human `approverName` patterns in `approveEvolutionProposal()` (`L255`); require human identity + ledger `PRECEDENT`/`APPROVAL` audit trail. | Enforces human gate authority (ADR-04, ADR-07). |
| `src/evolution/coevolution_orchestrator.js` | Move `this.harnessCmd === 'SIMULATED_DRY_RUN'` check (`L200`) **above** `this.wal.beginTransaction()` (`L175`), negative-memory writes, and `SKILL.md` mutations. | Stops dry-run state/WAL leaks (ADR-01, ADR-07). |
| `src/evolution/wal_transaction_manager.js` | Add `.lock` ownership, `fsyncSync`, and `assertNoSymlinkAncestors` + `O_NOFOLLOW` to write/rollback (`L57`, `L117`, `L215`). | Eliminates symlink/crash hazards on rollback (ADR-02, ADR-07). |
| `.agent/scripts/engineering_memory.js` | Change `L274` default from `TRUST_STATES.VERIFIED` to `TRUST_STATES.UNVERIFIED`; require ledger verified event reference & non-mock provenance to store `VERIFIED`. | Fixes trust default contradiction (`L166` vs `L274`). |
| `.agent/scripts/swarm_dispatcher.js` | In `invokeReviewer()` (`L584-L629`), return structured error object instead of `"Zero critical..."` on exception; fix `L940`/`L965` `(MOCK RESULTS)` label to report per-worker `executionMode`. | Removes false-clean masked failures (ADR-01). |
| `.agent/scripts/skill_remediation_engine.js` | Copy candidate `SKILL.md` into isolated temp/worktree dir rather than mutating `.agent/skills/` during `simulateRemediation()` (`L146-L167`). | Prevents live skill contamination during simulation (ADR-01). |

### 2.2 Track 1B — Canonical Ledger & Cross-Runtime Parity

| File Path | Type | Responsibility |
| --- | --- | --- |
| `src/evidence/schema.js` | **NEW** | Zod `v1.0.0` `CanonicalEvidenceEnvelope` schema, controlled vocabularies (`executionMode`, `evidenceClass`, `verificationStatus`), producer ACL checks, canonical JSON serializer, and `WeakSet` secret redactor adapter. |
| `src/evidence/ledger.js` | **NEW** | `TribunalLedger` class managing `.tribunal/ledger/`: writer-isolated segments (`active/`, `sealed/`, `quarantine/`), `O_NOFOLLOW` + `assertNoSymlinkAncestors`, `fsyncSync`, `manifest.lock`, crash tail-fence repair, idempotent `replayLedger()`, crash-safe compaction, and quota guards (ADR-02, ADR-08). |
| `src/evidence/index.js` | **NEW** | Barrel + shared helpers bridging `RepositoryCacheContract` (`computeRepositoryId`) & `workspace_provenance.js`. |
| `src/execution/evidence_bus.js` | **MODIFY** | Keep `EvidenceBus`/`EvidenceSession` method signatures backward-compatible; optionally attach `ledger` sink so emitted findings/artifacts/metrics forward as normalized `UNVERIFIED`/`OBSERVED` events without auto-trusting `confidence: 1.0`. |
| `src/execution/correction_run_engine.js` | **MODIFY** | Persist run initialization, `Verification` pass/fail, and `ResolutionCertificate` (with `workspaceDigest`) into Class G ledger. |
| `src/commands/review.js` | **MODIFY** | Persist explicit `executionMode` (`MOCK_SIMULATED` quarantined if `--mock`, otherwise `DETERMINISTIC_LOCAL` / `LIVE_VERIFIED`) to sandbox or ledger. |
| `src/commands/memory.js` | **MODIFY** | Extract shared `.lock` protocol module used identically by ledger manifest locking and `.memory.idx` locking. |
| `crates/core/src/commands/memory.rs` | **MODIFY** | Acquire `.memory.idx.lock` matching JS `memory.js#L36-L58` (`create_new` PID JSON lock) before unique temp write + rename. |
| `crates/core/src/commands/telemetry.rs` | **MODIFY** | Emit canonical schema-compatible segment or locked event records; stop silently discarding corrupted lines (`L138-L140`) without integrity flag. |
| `crates/core/src/commands/graph.rs` | **MODIFY** | Extend `oxc_ast` walker beyond `ImportDeclaration`/`ExportNamedDeclaration` (`L54-L57`) to capture CommonJS `require()`/`module.exports`, matching JS `semantic_graph.js` parity. |

### 2.3 Track 1C — Graph Projection & MCP Wiring

| File Path | Type | Responsibility |
| --- | --- | --- |
| `src/graph/projection.js` | **NEW** | Deterministic `GraphProjectionEngine`: consumes `semantic_graph.js`, `architecture_extractor.js`, `dependency_graph_engine.js`, specialist registry, and `TribunalLedger.replay()`, writes `.tribunal/ledger/checkpoints/graph-projection.json`, evaluates 10-case freshness (ADR-05), and exposes bounded `querySubgraph()` (ADR-06). |
| `bin/mcp-server.js` | **MODIFY** | Wire read-only `query_evidence_graph` / updated `query_semantic_graph` projection queries + emit Class G/T events for governed MCP tool actions (`dispatch_swarm` / write gates); evaluate wiring read-only subset of `src/intelligence/mcp_tools.js` (`tribunal_search_cases`, `tribunal_get_case`) routed cleanly through `CaseMemory` + workspace isolation check. |
| `test/` & `scripts/benchmark-*.js` | **NEW / MODIFY** | Implement automated T01–T17 acceptance tests (ADR-10) and Phase 1 empirical ledger/projection benchmarks (ADR-09). |

### 2.4 Explicitly Unchanged Reused Infrastructure

- `src/execution/transaction_manager.js` (`assertNoSymlinkAncestors`, `O_NOFOLLOW`, `fsyncSync`, pre-image hash check — reused directly)
- `src/system1/repository_cache_contract.js` (`computeRepositoryId`, `computeCacheKey`, `FORBIDDEN_ARTIFACT_TYPES` — reused verbatim)
- `src/execution/workspace_provenance.js` & `src/autopilot/workspace_evidence.js` (fingerprinting primitives — reused verbatim)
- `src/execution/correction_verifier.js` & `src/execution/resolution_certificate.js`
- `src/supply_chain/dependency_graph_engine.js` & `.agent/scripts/architecture_extractor.js` & `.agent/scripts/architecture_mapper.js`
