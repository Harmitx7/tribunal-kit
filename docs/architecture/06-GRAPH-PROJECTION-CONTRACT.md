# ADR-06: Typed Graph Projection Contract

- **Status:** LOCKED
- **Date:** 2026-11-26
- **Resolves:** Architectural Finding **G** (Reconciling existing graph engines, canonical IDs, ontology separation, rebuildable projection invariant).

---

## 1. Investigation of Existing Graph Mechanisms (8 Discovered Components)

Phase 0 reported 4 graph mechanisms. Source audit confirms **8 active or static graph builders/artifacts** with non-overlapping semantics and important parity bugs:

| Mechanism | File & Output Artifact | Actual Semantics & Edge Coverage | Known Gap / Parity Defect |
| --- | --- | --- | --- |
| **1. MCP Semantic Graph (JS/Rust)** | `src/mcp/semantic_graph.js#L33-L102` + `crates/core/src/commands/graph.rs#L54-L97` -> `.tribunal/graph.json` | File-level module AST import/export graph | `graph.rs#L54-L57` only parses ES `ImportDeclaration`/`ExportNamedDeclaration`, omitting CommonJS `require()`/`.cjs`/`.mjs` supported in JS `semantic_graph.js`; `wrapper.js#L16-L42` excludes `graph` from `RUST_COMMANDS` despite listing `'graph'` at `L252`. |
| **2. History YAML Graph Builder** | `.agent/scripts/graph_builder.js#L294` -> `.agent/history/snapshots/` & YAML | File-level dependency snapshots for scripts | Separate artifact format from `.tribunal/graph.json`. |
| **3. Architecture Fact Extractor** | `.agent/scripts/architecture_extractor.js#L18-L467` -> `.agent/history/architecture-model.json` | Deep AST-visitor system topology (routes, DB ops, auth guards, provenance, L1-L3) | Static snapshot only; drifted size between `tribunal-kit/.agent/` and mirrored parent `.agent/`. |
| **4. Architecture Mapper** | `.agent/scripts/architecture_mapper.js#L34` -> `.agent/history/architecture.idx.json` | Macro System Model index consumed by `system-architect` & `architecture-auditor` | Coexists alongside `architecture-model.json` without unified edge schema. |
| **5. Blast Radius Engine** | `.agent/scripts/blast_radius_engine.js` | Downstream transitive impact computation | Reads graph snapshots without evidence freshness binding. |
| **6. Codebase Intelligence (`v2.0.0`)** | `.agent/scripts/codebase_intelligence.js#L20, L147` | Symbol/file findings wrapped in `CodebaseEvidenceRecord` | Schema `v2.0.0` is separate from `EvidenceBus` & `.tribunal/graph.json`. |
| **7. Supply-Chain Dependency Graph** | `src/supply_chain/dependency_graph_engine.js#L72, L214` | Package PURL dependency DAG, cycle detection (`detectCycles`), SBOM blast radius | Pure third-party dependency domain (correctly distinct from internal JS AST). |
| **8. Static Benchmark/Skill Graphs** | `benchmarks/artifacts/canonical_execution_graph.json`, `complete_skill_dependency_graph.json` | Pre-computed capability & certification artifacts | Static snapshots, not live ledger projections. |

---

## 2. Consolidation Policy (Zero Engine Duplication)

- **REUSE, do not delete:** Keep existing exported artifacts (`.tribunal/graph.json`, `architecture.idx.json`, `architecture-model.json`, `DependencyGraphEngine`) intact for backward compatibility with existing CLI flags and agents.
- **CONSOLIDATE via Adapter Projection:** Introduce **one unified typed Graph Projection Materializer** (`src/graph/projection.js` + parity reader in Rust when needed) that **reads** structural topology extracts (`semantic_graph`, `architecture_extractor`, `dependency_graph_engine`, specialist registry) AND **replays** the **Canonical Evidence Ledger** (`.tribunal/ledger/`) into a single rebuildable projection cache (`.tribunal/ledger/checkpoints/graph-projection.json`).
- **Fix Parity Break First:** Phase 1 updates `crates/core/src/commands/graph.rs` (or documents deterministic fallback) so CommonJS `require()` imports match JS `semantic_graph.js`, eliminating silent empty `imports:[]` on `.js` modules.

---

## 3. Typed Graph Ontology (6 Strictly Distinct Domains)

A single `GraphNode` MUST carry `domain` and `kind` so probabilistic claims never masquerade as verified code facts or deterministic evidence.

| Domain | Canonical Node `kind` | Canonical Edge Types | Authority / Source of Truth |
| --- | --- | --- | --- |
| **1. Codebase Relationships** | `File`, `Module`, `Symbol`, `Package`, `Endpoint`, `SchemaEntity` | `IMPORTS`, `EXPORTS`, `DECLARES`, `DEPENDS_ON_PKG`, `HANDLES_ROUTE` | Deterministic extractors (`semantic_graph.js`/`graph.rs`, `architecture_extractor.js`, `dependency_graph_engine.js`) fingerprinted by SHA-256 |
| **2. Knowledge Claims & Precedents** | `Claim`, `CasePrecedent`, `EngineeringLesson`, `Constraint` | `CLAIMS_ABOUT`, `DERIVED_FROM`, `APPLIES_TO`, `CONTRADICTS`, `SIMILAR_TO` | `CaseMemory`, `EngineeringMemoryStore` (only after passing ADR-04 admission; tagged `UNVERIFIED`/`OBSERVED`/`HUMAN_APPROVED`) |
| **3. Execution Dependencies** | `Run`, `Session`, `TaskStep`, `WriteTransaction` | `SPAWNED`, `DEPENDS_ON_TASK`, `MUTATED_FILE`, `BLOCKED_BY` | `AgentDispatcher`, `ControlledWriteService`, `CorrectionRunEngine` ledger events |
| **4. Capability Relationships** | `Agent`, `Skill`, `Workflow`, `PolicyRule`, `Tool` | `USES_SKILL`, `GOVERNED_BY`, `AUDITS_DOMAIN`, `ROUTES_TO` | `.agent/config/specialist-registry.json`, `.agent/skill_topic_map.json`, `.agent/agents/*.md`, `.agent/workflows/*.md` |
| **5. Verification Evidence** | `EvidenceEvent`, `CheckResult`, `Verdict`, `Approval`, `ResolutionCert` | `VERIFIES`, `SUPPORTS`, `REFUTES`, `APPROVED_BY`, `SUPERSEDES`, `INVALIDATES` | Canonical Evidence Ledger (`.tribunal/ledger/`), `ValidationRunner`, `VerdictAggregator`, `CorrectionVerifier` |
| **6. Experiment Lineage** | `Proposal`, `ExperimentRun`, `SkillMutation`, `BenchmarkOracle` | `PROPOSES_CHANGE`, `EVALUATED_ON`, `IMPROVED_METRIC`, `REJECTED_BY`, `ROLLED_BACK_TO` | `CoEvolutionOrchestrator`, `EvolutionEngine`, `EvaluationRunner` (explicitly tagging `SANDBOX_EVALUATION` vs `LIVE`) |

---

## 4. Canonical Node/Edge Identity & Zero-Conflict Rebuild Invariant

1. **Canonical Node ID Format:**
   `<domain>:<kind>:<workspaceId12>:<canonicalKey>`
   - Codebase file key: POSIX-normalized repo-relative path (`src/commands/learn.js`).
   - Symbol key: `<posixPath>#<symbolName>@<kind>`.
   - Ledger event / verdict / experiment key: `eventIdentity.eventId` or deterministic content hash.
2. **Canonical Edge ID Format:**
   `edge_<sha256_16(fromNodeId + '|' + edgeType + '|' + toNodeId + '|' + provenanceEventId)>`
3. **Rebuildability Invariant (`Zero Second Source of Truth`):**
   - `graph-projection.json` is strictly an **ephemeral materialized view**.
   - Deleting `.tribunal/ledger/checkpoints/` MUST cause zero data loss: `rebuildProjection(workspaceRoot)` MUST deterministically reconstruct identical canonical node sets, edge sets, trust states, and freshness flags strictly from `.tribunal/ledger/segments/**` + current workspace extractors.
   - Direct mutation of `graph-projection.json` by agents or skills without first appending a valid, authorized ledger event is strictly forbidden and automatically overwritten on next replay or checksum mismatch.
4. **Query Budget Guard:** Every graph traversal/query API (`querySubgraph`) MUST enforce bounded defaults (`maxDepth <= 4`, `maxNodes <= 250`, `maxEdges <= 1000`, `deadlineMs <= 200`) returning explicit `truncated: true` + `budgetExceeded` metadata rather than unbounded expansion into agent context windows.
