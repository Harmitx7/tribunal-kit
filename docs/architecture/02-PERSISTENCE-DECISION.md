# ADR-02: Durable Persistence Architecture Decision

- **Status:** LOCKED
- **Date:** 2026-11-26
- **Resolves:** Architectural Finding **C** (Persistence architecture, OS parity, crash recovery, compaction, zero-dependency constraint).

---

## 1. Decision Summary

**Selected Architecture:** **Option 2 — Writer-Isolated Segmented Append-Only Event Ledger + Lock-Protected Atomic Index/Checkpoint Manifest + Rebuildable Typed Graph Projections** stored under `.tribunal/ledger/` (outside packaged npm files).

This rejects Phase 0's naive single-file `.tribunal/evidence.jsonl` append design while strictly preserving:
- **ADR-003 (Zero New Production Dependencies):** Uses only Node.js built-ins (`fs`, `path`, `crypto`) and Rust standard library + existing crates (`serde`, `serde_json`, `sha2`, `chrono` per `crates/core/Cargo.toml`).
- **`engines.node >= 18.0.0` Compatibility:** No `node:sqlite` (Node `22.5+`) or native compilation addons (`better-sqlite3`).
- **Rust / JS Dual-Engine Parity:** Identical deterministic binary/NDJSON line framing and lock-protocol file layout shareable across compiled `tribunal-core`, Node CLI (`bin/wrapper.js`), and MCP servers (`bin/mcp-server.js`).

---

## 2. Evaluation of Architectural Options Across OS & Concurrency Axes

| Axis | 1. Shared Single JSONL + Lock | 2. Writer-Isolated Segmented Logs + Atomic Manifest (**SELECTED**) | 3. Existing WAL (`WALTransactionManager`) | 4. Embedded DB (`better-sqlite3` / `node:sqlite`) |
| --- | --- | --- | --- | --- |
| **Windows NTFS Concurrency** | Contention on exclusive lock; unbuffered writes risk cluster split if lock bypassed (`memory.rs#L183` pattern) | **Lock-free appends per active writer segment** (`O_CREAT|O_EXCL` unique filename); locks needed *only* at rare segment seal / compaction | Rewrites entire tx JSON per step without file locks or `fsync` (`wal_transaction_manager.js#L57`) | Good WAL mode concurrency if same driver; `node:sqlite` unusable on Node 18/20; fails ADR-003 with `better-sqlite3` |
| **macOS / Linux Concurrency** | Advisory `flock` / `.lock` required across Rust+Node | Clean POSIX `O_WRONLY|O_APPEND` per writer PID + `O_NOFOLLOW` ancestor guards | Same missing-lock bug | Native ABI rebuilds across Darwin arm64/x64 & Linux musl/glibc |
| **Concurrent MCP + CLI + Rust Processes** | Every event serializes behind one lock; stalled writer blocks all | Parallel writers never block each other; readers inspect immutable sealed segments + active writer segments | Designed for multi-file edit rollback, not multi-writer event streams | Multi-process `SQLITE_BUSY` retry coordination required across `rusqlite` & Node |
| **Partial Write / Crash Recovery** | Corrupted tail blocks shared file until repaired globally | Isolated to crashed writer's open segment; unaffected writers remain clean; tail repair truncates only incomplete final line | Partial `.tmp` file safe, rollback unsafe (`writeFileSync` without symlink check `L215`) | Built-in B-tree WAL recovery, at dependency cost |
| **Zero-Dep & Node >=18 Constraint** | Pass | **Pass** | Pass (incomplete) | **FAIL** (`better-sqlite3` violates ADR-003; `node:sqlite` violates Node >=18) |

---

## 3. Detailed Storage & Durability Specification

### 3.1 Physical Directory Layout

```text
.tribunal/ledger/
  manifest.json            # Atomic schemaVersion, sealed segment list + SHA-256 digests, compaction epoch
  manifest.lock            # Exclusive O_CREAT|O_EXCL PID/timestamp lock for manifest updates & compaction
  segments/
    active/
      seg-<epochMs>-<writerId>.jsonl       # Owned exclusively by one live writer process
    sealed/
      seg-<epochMs>-<writerId>.jsonl       # Closed, fsynced, digest-verified, immutable
    quarantine/
      seg-<epochMs>-<writerId>.corrupt     # Corrupt / truncated fragments preserved for audit
  checkpoints/
    projection-meta.json   # Last indexed segment digests + cursor offsets
    graph-projection.json  # Materialized typed graph cache (100% rebuildable from sealed+active)
```

*(Note: `.agent/.tribunal/` legacy session logs and `.tribunal/telemetry/dispatch.jsonl` remain readable for backward-compatible ingestion/migration during Phase 1–2.)*

### 3.2 Lifecycle Mechanics (All 13 Mandatory Guarantees)

| Dimension | Exact Specification |
| --- | --- |
| **Writer Ownership** | Each process creates a unique `writerId = "<hostHash6>-<pid>-<rand8hex>"` and opens `.tribunal/ledger/segments/active/seg-<epoch>-<writerId>.jsonl` with `O_WRONLY \| O_CREAT \| O_EXCL \| O_NOFOLLOW` (plus parent symlink check via `TransactionManager.assertNoSymlinkAncestors`). Only that writer process appends to that segment file. |
| **Event Identity** | Globally unique `eventId = "evt_<writerId>_<writerSeq>"` paired with canonical `integrity.canonicalHash = sha256(canonicalJsonWithoutHash)` and optional `idempotencyKey`. |
| **Ordering Semantics** | Strict **per-writer total order** via monotonic `writerSeq` (1, 2, 3...) + hash-chaining (`prevSegmentHash` links each record to prior record hash inside the segment). Cross-writer order is a **causal partial order DAG** via `runId` + `parentEventIds[]`; wall-clock `timestamp` is advisory only, never authoritative for causality. |
| **Idempotency** | Replay & projection builders maintain a deterministic deduplication set of `(eventId)` and `(idempotencyKey)` scoped by `workspaceId`. Re-ingesting a duplicate `eventId` is a strict no-op; conflicting payload with an existing `eventId` raises an `EQUIVOCATION_CORRUPTION` error and quarantines the offending segment. |
| **Durability Guarantees** | **Two durability tiers:** **(1) Governed Events** (`WRITE_APPROVAL`, `WRITE_COMMIT`, `RESOLUTION_CERTIFICATE`, `VERDICT`, `TRUST_PROMOTION`, `COMPACTION_SEAL`) MUST execute `fsyncSync(fd)` before returning control to the caller (modeled on `transaction_manager.js#L55, L326`). **(2) Best-Effort Telemetry** (`OBSERVATION`, progress heartbeats) flushes OS buffers via `writeSync` and `fsync`s on segment seal or timer (<= 2s). |
| **Atomic Publication** | Each line is serialized as a single UTF-8 NDJSON frame ending in `\n` with embedded `integrity.canonicalHash` and `byteLength`. Sealing closes the FD after `fsyncSync`, moves `active/` -> `sealed/` (handle-closed rename works reliably on Windows NTFS once owned exclusively by the sealing writer or under `manifest.lock`), and atomically updates `manifest.json` using `.tmp` + `fsyncSync` + `renameSync`. |
| **Crash Recovery** | On startup or read, segments in `active/` whose owning PID is dead (or stale > lease TTL) are scanned line-by-line: complete valid JSON lines passing `canonicalHash` & `prevSegmentHash` are preserved; a truncated final line lacking `\n` or failing JSON/hash on EOF is trimmed (with quarantined copy of trimmed bytes saved to `quarantine/`), sealed, and registered in `manifest.json`. |
| **Corruption Detection** | Any **mid-segment** parse failure, `prevSegmentHash` break, or `canonicalHash` mismatch is treated as `CORRUPTION` (never `.catch(() => null)` or silent skip like `session_logger.js#L58` / `telemetry.rs#L138`). Offending segment is flagged in `manifest.json` (`state: 'CORRUPTED'`), quarantined, and governance trust queries touching that epoch degrade to fail-closed `INTEGRITY_UNKNOWN`. |
| **Replay** | `replayLedger(options)` reads all `sealed/` segments listed in `manifest.json` (verifying segment SHA-256 against manifest) followed by valid prefix lines in `active/`, deduplicates by `eventId`, validates topological order via `writerSeq` & `parentEventIds`, and reconstructs projections deterministically. |
| **Compaction** | Acquires `manifest.lock` (`wx` + PID metadata + stale lock lease expiry >= 15s, modeled on `memory.js#L36-L58` and `transaction_manager.js`). Reads eligible old `sealed/` segments, emits compacted `EPOCH_SNAPSHOT` + `TOMBSTONE` summary records into a new sealed epoch segment, `fsyncSync`s, verifies snapshot digest, atomically swaps `manifest.json` with new epoch pointer, and *only then* unlinks compacted source segments. Interrupted compaction leaves old segments intact in `manifest.json` for idempotent re-run. |
| **Retention** | Governance records (`APPROVAL`, `COMMIT`, `RESOLUTION`, `CONTRADICTED`, `SECURITY_REPRODUCTION`) are retained until explicit archival policy (`minRetentionDays: 90` default or epoch compaction preserves summary). Ephemeral `OBSERVATION` telemetry obeys LRU segment cap before full eviction. |
| **Schema Migration** | Every record carries `"schemaVersion": "1.0.0"` and `manifest.json` carries `ledgerFormatVersion: 1`. Readers run deterministic pure upcasters (`v1 -> vN`) on known minor bumps and **fail closed** (`ERR_UNSUPPORTED_SCHEMA_VERSION`) on unknown major versions (mirroring `repository_cache_contract.js#L232-L235`). |
| **Storage Limits** | Default soft caps: `MAX_SEGMENT_BYTES = 4 MiB` (auto-rotate/seal), `MAX_EVENT_BYTES = 256 KiB` (reject oversized inline blobs; store heavy AST/diff payloads as external content-addressed artifacts), `MAX_LEDGER_BYTES = 256 MiB` (triggers compaction; if still full, non-governed `OBSERVATION` events drop with warning while governed events fail closed rather than silently vanishing). |

---

## 4. Windows NTFS & Cross-Platform Lock Rules

1. **Windows Open-Handle Rename Constraint:** On Windows NTFS, `fs.renameSync(activePath, sealedPath)` fails with `EPERM`/`EBUSY` if *any* reader still holds an open handle to `activePath`. Mitigation: active segments MUST be opened read-only briefly (`readFileSync`/`openSync` -> close immediately in `try/finally`) by readers, and writers close their FD *before* moving to `sealed/`. If move returns `EBUSY` because another reader holds an active handle, the writer writes a `.sealed.marker` sentinel and defers physical move to next cleanup pass under `manifest.lock` once idle.
2. **Unified Cross-Engine Lock Protocol:** Both Rust (`crates/core/src/commands/memory.rs`) and Node (`src/commands/memory.js` + ledger `manifest.lock`) MUST share the exact same `.lock` JSON payload `{ pid, host, startedAtMs, nonce }` created via `O_CREAT | O_EXCL` (`wx` in Node, `create_new(true)` in Rust), fixing the current Rust unlocked `.memory.idx` bug (`memory.rs#L177-L188`).
