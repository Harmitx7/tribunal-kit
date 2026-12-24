---
name: tribunal-speed
description: Scoped full-stack performance audit fanning out across Frontend (vitals-reviewer), Database (db-latency-auditor), and Server (throughput-optimizer) file partitions into one ranked impact report.
version: 1.0.0
last-updated: 2026-12-21
required-skills:
  - performance-profiling
  - observability
  - edge-computing
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/bundle_analyzer.js
  - .agent/scripts/verify_all.js
trigger:
  - '/tribunal-speed'
  - 'full-stack performance audit'
  - 'latency bottleneck swarm'
---

# /tribunal-speed — Scoped Full-Stack Performance Audit

$ARGUMENTS

Partitions changed or target files by layer (Frontend, Database, Server) and runs up to 3 specialized performance lenses in parallel plus 1 synthesis step (5 bounded calls max), returning a single ranked latency report. Host-agnostic across any CLI or editor harness.

## Activation Boundaries

- **Activate when:** Auditing end-to-end latency across UI + API + Database layers, validating pre-deploy full-stack throughput, or triaging multi-layer bottlenecks.
- **Do not activate when:** Reviewing a single UI component (`/tribunal-performance`), measuring live Lighthouse/autocannon numbers (`/performance-benchmarker`), or running full security/logic audits (`/tribunal-full`).

## 7-Tier Precedence Alignment

1. Security, Accessibility & Safety (never disable auth, validation, or parameterized queries for throughput)
2. Explicit User Prompt & Repository Case Law
3. Active Design System & Brownfield Preservation
4. Measured Runtime, Query Plan & Browser Evidence
5. Platform & Framework Semantics
6. Domain Performance Guidance
7. Stylistic Preference

## Mandatory Pre-Flight Context Inspection

1. **File partition map**: Classify target files cleanly by layer:
   - **Frontend**: `.tsx`, `.jsx`, `.vue`, `.css`, `.module.css`
   - **Database**: `.sql`, `schema.prisma`, Drizzle/Knex/ORM query modules
   - **Server**: `.ts`/`.js`/`.py` handlers in `/api`, `/server`, `/routes`, `/services`, `/middleware`, `/lib`
2. **Call budget & token discipline**: Skip any specialist whose partition has 0 files; pass only targeted relevant excerpts rather than full-project dumps.
3. **Resilience policy**: Execute specialists independently (`allSettled` semantics) so one failure never drops sibling findings.

## 3 Scoped Specialist Lenses

| Specialist | Scoped Checks |
| :--- | :--- |
| **`vitals-reviewer`** (Frontend) | LCP hero preload/priority issues, INP >50ms handlers, CLS unreserved media, React 19 `use()` / Suspense waterfalls, missing `content-visibility: auto; contain-intrinsic-size`, View Transitions jank, non-passive scroll/touch listeners, `useGSAP`/observer leaks |
| **`db-latency-auditor`** (Database) | N+1 loops, missing `LIMIT` on unbounded lists, unindexed `WHERE`/`ORDER BY`/`FK` columns, wide `SELECT *`, over-long transactions, missing pool limits |
| **`throughput-optimizer`** (Server) | Sync `fs.*` / CPU work on event loop, serialized `await` loops convertible to bounded `Promise.all`, unbounded global `Map` caches without TTL/eviction, missing streaming or connection reuse |

## Synthesis & Truthful Evidence Standard

Rank issues strictly **Critical -> High -> Medium -> Low** with `[SPECIALIST] [file:line] [pattern] [concrete fix]`:

- Distinguish **`[OBSERVED]`** (directly read in code / measured via `bundle_analyzer.js` or `EXPLAIN ANALYZE`) from **`[INFERRED]`** (static complexity/waterfall estimate) and **`[UNVERIFIED]`** (needs live load test or browser trace).
- **Never** invent fake millisecond reductions (e.g., `-1200ms p95`) as measured fact; label unexecuted runtime savings as `Estimated impact (unmeasured)` until benchmarked via `/performance-benchmarker`.

## Capability-Aware Fallbacks & Failure Handling

- **Specialist failure**: Retry up to 3 times with narrower file slices; if still failing, emit `[SPECIALIST FAILED: <name> — <reason>]` visibly in the synthesis report while delivering sibling results.
- **No browser / live DB**: Complete static multi-layer code audit, run `.agent/scripts/bundle_analyzer.js` if applicable, mark live CWV/DB timings `[UNVERIFIED]`, and recommend `/performance-benchmarker`.

## Verification-Before-Completion

1. Confirm every cited `file:line` and symbol exists in the inspected workspace.
2. Verify any proposed parallelization (`Promise.all`) or caching keeps error handling, rate/concurrency bounds, and data consistency intact.
3. Present the unified report at the Human Gate before applying multi-layer edits.
