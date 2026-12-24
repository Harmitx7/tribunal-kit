'use strict';

/**
 * src/evidence/store_registry.js — Canonical Persistence Store Classification (Stage 4.1)
 * =========================================================================================
 * Authoritative Stage 4.1 mapping reconciling immutable module IDs (`M057`/`M059`/`M060`
 * vs `M420`/`M433`/`M454`), actual read/write authority vs derived projections, and
 * unlisted disk stores without prematurely deleting Stage 5 candidates.
 */

const STORE_ROLES = Object.freeze({
  AUTHORITATIVE: 'AUTHORITATIVE',
  SPECIALIZED_DOMAIN_STORE: 'SPECIALIZED_DOMAIN_STORE',
  STANDALONE_PRIMARY_INDEX: 'STANDALONE_PRIMARY_INDEX',
  DERIVED_PROJECTION: 'DERIVED_PROJECTION',
  ACTIVE_COMPATIBILITY_LOG: 'ACTIVE_COMPATIBILITY_LOG',
  LEGACY_READ_ONLY: 'LEGACY_READ_ONLY',
  MIGRATION_ADAPTER: 'MIGRATION_ADAPTER',
  RETIREMENT_CANDIDATE: 'RETIREMENT_CANDIDATE',
  RETIRED: 'RETIRED',
});

const STORE_CLASSIFICATION_TABLE = Object.freeze([
  Object.freeze({
    id: 'tribunal_ledger',
    moduleId: 'STAGE4_CANONICAL_LEDGER',
    name: 'TribunalLedger (.tribunal/ledger/)',
    paths: ['src/evidence/ledger.js', 'src/evidence/schema.js'],
    role: STORE_ROLES.AUTHORITATIVE,
    durabilityClass: 'GOVERNED_AND_TELEMETRY',
    ownerLock: 'manifest.lock + per-writer .writer.lock + idempotency lock (ownership_lock)',
    stage5Action: 'KEEP_AUTHORITATIVE',
  }),
  Object.freeze({
    id: 'transaction_manager',
    moduleId: 'TRANSACTION_MANAGER',
    name: 'TransactionManager (.agent/transactions/ & .agent/evolution/wal/)',
    paths: ['src/execution/transaction_manager.js'],
    role: STORE_ROLES.SPECIALIZED_DOMAIN_STORE,
    durabilityClass: 'GOVERNED',
    ownerLock: 'tx.lock / wal.lock (ownership_lock) + ledger WRITE_INTENT/COMMIT/ABORTED',
    stage5Action: 'UNIFIED_TX_AUTHORITY_IN_STAGE5B',
  }),
  Object.freeze({
    id: 'wal_transaction_manager',
    moduleId: 'M420',
    name: 'WalTransactionManager [M420] (src/evolution/wal_transaction_manager.js -> TransactionManager)',
    paths: ['src/evolution/wal_transaction_manager.js'],
    replacedBy: 'src/execution/transaction_manager.js',
    role: STORE_ROLES.RETIRED,
    durabilityClass: 'RETIRED_CONSOLIDATED_WAL',
    ownerLock: 'Retired in Stage 5B; unified under TransactionManager with .agent/evolution/wal/ historical recovery preserved',
    stage5Action: 'CONSOLIDATED_UNDER_TRANSACTION_MANAGER_IN_STAGE5B',
  }),
  Object.freeze({
    id: 'controlled_write_tokens',
    moduleId: 'CONTROLLED_WRITE_SERVICE',
    name: 'ControlledWriteService (.agent/controlled-writes/)',
    paths: ['src/execution/controlled_write_service.js'],
    role: STORE_ROLES.SPECIALIZED_DOMAIN_STORE,
    durabilityClass: 'GOVERNED',
    ownerLock: 'consumed_tokens.lock + ledger reserveIdempotency/completeIdempotency',
    stage5Action: 'KEEP_HUMAN_GATE_STATE',
  }),
  Object.freeze({
    id: 'evolution_consumed_journal',
    moduleId: 'EVOLUTION_ENGINE',
    name: 'Evolution Consumed Journal & TX (.agent/evolution/)',
    paths: ['src/evolution/engine.js'],
    role: STORE_ROLES.SPECIALIZED_DOMAIN_STORE,
    durabilityClass: 'GOVERNED',
    ownerLock: 'locks/<proposalId>.lock + consumed_approvals.lock + ledger',
    stage5Action: 'KEEP_EVOLUTION_JOURNAL',
  }),
  Object.freeze({
    id: 'cli_rust_memory_index',
    moduleId: 'CLI_MEMORY_STORE',
    name: 'CLI / Rust Memory Index (.agent/history/memory/.memory.idx, deriving MEMORY.md)',
    paths: ['src/commands/memory.js', 'crates/core/src/commands/memory.rs'],
    role: STORE_ROLES.STANDALONE_PRIMARY_INDEX,
    durabilityClass: 'ADVISORY_INDEX',
    ownerLock: '.memory.idx.lock (cross-runtime ownership_lock)',
    stage5Action: 'CONSOLIDATED_WITH_LEDGER_PROJECTION_BRIDGE',
  }),
  Object.freeze({
    id: 'engineering_memory_store',
    moduleId: 'ENGINEERING_MEMORY',
    name: 'EngineeringMemoryStore & ExecutionStateStore',
    paths: ['.agent/scripts/engineering_memory.js'],
    role: STORE_ROLES.SPECIALIZED_DOMAIN_STORE,
    durabilityClass: 'GOVERNED_SEEDS_AND_PROOFS',
    ownerLock: 'execution_states.json.lock (ownership_lock) + WeakMap/Ed25519 seals',
    stage5Action: 'KEEP_SPECIALIZED_STORE',
  }),
  Object.freeze({
    id: 'case_memory',
    moduleId: 'M454',
    name: 'CaseMemory [M454] (.agent/intelligence/cases/ & cases.index.json)',
    paths: ['src/intelligence/case_memory.js'],
    role: STORE_ROLES.MIGRATION_ADAPTER,
    durabilityClass: 'ADVISORY_UNLESS_CERTIFIED',
    ownerLock: '<caseId>.lock (ownership_lock) + bridge to TribunalLedger',
    stage5Action: 'KEEP_SPECIALIZED_CASE_MEMORY',
  }),
  Object.freeze({
    id: 'evidence_bus',
    moduleId: 'M433',
    name: 'EvidenceBus [M433] (In-Memory Session Bus + Ledger Bridge)',
    paths: ['src/execution/evidence_bus.js'],
    role: STORE_ROLES.MIGRATION_ADAPTER,
    durabilityClass: 'ADVISORY_BRIDGE',
    ownerLock: 'Bridges to TribunalLedger when configured (no fabricated confidence=1.0)',
    stage5Action: 'KEEP_SPECIALIZED_RUNTIME_EVIDENCE_BUS',
  }),
  Object.freeze({
    id: 'negative_memory',
    moduleId: 'NEGATIVE_MEMORY',
    name: 'Negative Memory Buffer (.agent/history/skill-optimization/rejected-buffer.json)',
    paths: ['src/evolution/negative_memory.js'],
    role: STORE_ROLES.MIGRATION_ADAPTER,
    durabilityClass: 'ADVISORY_INDEX',
    ownerLock: 'rejected-buffer.json.lock (ownership_lock) + bridge to ledger',
    stage5Action: 'RETAIN_OR_PROJECT',
  }),
  Object.freeze({
    id: 'session_logger_and_telemetry',
    moduleId: 'SESSION_LOGGER_AND_TELEMETRY',
    name: 'Session Logger & Rust Dispatch Telemetry (.agent/.tribunal/session.jsonl & .tribunal/telemetry/)',
    paths: [
      '.agent/scripts/session_logger.js',
      'crates/core/src/commands/telemetry.rs',
      'scripts/telemetry_gc.js',
    ],
    role: STORE_ROLES.ACTIVE_COMPATIBILITY_LOG,
    durabilityClass: 'TELEMETRY_BEST_EFFORT',
    ownerLock: 'session.jsonl.lock / dispatch.jsonl.lock / summary.json.lock',
    stage5Action: 'CUTOVER_ACTIVE_WRITES_TO_LEDGER',
  }),
  Object.freeze({
    id: 'correction_run_store',
    moduleId: 'CORRECTION_RUN_ENGINE',
    name: 'CorrectionRunEngine (.agent/correction-runs/)',
    paths: ['src/execution/correction_run_engine.js'],
    role: STORE_ROLES.SPECIALIZED_DOMAIN_STORE,
    durabilityClass: 'GOVERNED',
    ownerLock: 'correction-runs run-level lock + ledger GOVERNANCE_PENDING',
    stage5Action: 'UNIFIED_WITH_LEDGER_CHECKPOINTS_AND_LOCK',
  }),
  Object.freeze({
    id: 'evolution_pipeline_store',
    moduleId: 'EVOLUTION_PIPELINE_STORE',
    name: 'Evolution Pipeline, RSI Watcher & Circuit Breaker State',
    paths: [
      'src/evolution/evolution_pipeline.js',
      'src/evolution/rsi_watcher.js',
      'src/evolution/rsi_circuit_breaker.js',
    ],
    role: STORE_ROLES.SPECIALIZED_DOMAIN_STORE,
    durabilityClass: 'ADVISORY_RUNTIME_STATE',
    ownerLock: 'evolution state JSONs (candidates/, rollbacks/, active_evolutions/, rsi_circuit_breaker.json)',
    stage5Action: 'LOCKED_WITH_OWNERSHIP_LOCK',
  }),
  Object.freeze({
    id: 'legacy_case_law_instincts_fitness',
    moduleId: 'LEGACY_CASE_LAW_INSTINCTS',
    name: 'Case Law, Instincts & Fitness Summary Projections',
    paths: [
      'src/intelligence/case_law.js',
      '.agent/scripts/instinct_store.js',
      'crates/core/src/commands/fitness.rs',
    ],
    role: STORE_ROLES.MIGRATION_ADAPTER,
    durabilityClass: 'ADVISORY_INDEX',
    ownerLock: 'case-law/, instincts.json, fitness-summary.json',
    stage5Action: 'RETAIN_OR_PROJECT',
  }),
  Object.freeze({
    id: 'script_mcp_server',
    moduleId: 'M057',
    name: 'Script MCP Server [M057] (.agent/scripts/mcp_server.js -> bin/mcp-server.js)',
    paths: ['.agent/scripts/mcp_server.js'],
    replacedBy: 'bin/mcp-server.js',
    role: STORE_ROLES.RETIRED,
    durabilityClass: 'RETIRED_COMPATIBILITY_SHIM',
    ownerLock: 'Retired in Stage 5A; consumers migrated to bin/mcp-server.js',
    stage5Action: 'RETIRED_IN_STAGE5A',
  }),
  Object.freeze({
    id: 'script_memory_consolidator',
    moduleId: 'M059',
    name: 'Script Memory Consolidator [M059] (.agent/scripts/memory_consolidator.js -> RETIRED)',
    paths: ['.agent/scripts/memory_consolidator.js'],
    replacedBy: 'src/commands/memory.js',
    role: STORE_ROLES.RETIRED,
    durabilityClass: 'RETIRED_LEGACY_COMPATIBILITY',
    ownerLock: 'Retired in Stage 5A; top-level side-effect & bogus confidence:1.0 eliminated',
    stage5Action: 'RETIRED_IN_STAGE5A',
  }),
  Object.freeze({
    id: 'script_memory_engine',
    moduleId: 'M060',
    name: 'Script Memory Engine [M060] (.agent/scripts/memory_engine.js -> src/commands/memory.js)',
    paths: ['.agent/scripts/memory_engine.js'],
    replacedBy: 'src/commands/memory.js',
    role: STORE_ROLES.RETIRED,
    durabilityClass: 'RETIRED_UNCOORDINATED_INDEX',
    ownerLock: 'Retired in Stage 5A; MemoryEngine API consolidated into OwnershipLock-backed src/commands/memory.js',
    stage5Action: 'RETIRED_IN_STAGE5A',
  }),
]);

function getStoreClassification(idOrPath) {
  const needle = String(idOrPath || '').toLowerCase();
  return (
    STORE_CLASSIFICATION_TABLE.find(
      entry =>
        entry.id.toLowerCase() === needle ||
        (entry.moduleId && entry.moduleId.toLowerCase() === needle) ||
        entry.paths.some(p => p.toLowerCase().includes(needle)),
    ) || null
  );
}

module.exports = {
  STORE_ROLES,
  STORE_CLASSIFICATION_TABLE,
  getStoreClassification,
};
