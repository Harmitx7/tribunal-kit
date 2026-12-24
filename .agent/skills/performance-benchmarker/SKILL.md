---
name: performance-benchmarker
description: Run standardized, evidence-only performance benchmarks (Lighthouse CI, bundle analysis, API autocannon load tests, SQL EXPLAIN ANALYZE) and compare measured before/after metrics without synthetic numbers.
version: 1.0.0
last-updated: 2026-12-21
required-skills:
  - performance-profiling
  - web-quality-audit
  - 60fps-animation
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/bundle_analyzer.js
  - .agent/scripts/verify_all.js
trigger:
  - '/performance-benchmarker'
  - 'run performance benchmark'
  - 'lighthouse benchmark'
  - 'before after latency benchmark'
---

# /performance-benchmarker — Measured Performance Benchmarking

$ARGUMENTS

Captures reproducible before/after benchmarks across Core Web Vitals, bundle sizes, API latency, and database query plans. Never claims optimization gains without observed tool measurements.

## Activation Boundaries

- **Activate when:** Recording baseline metrics, verifying an optimization with before/after measurements, enforcing release performance gates, or comparing bundle/API latency over time.
- **Do not activate when:** Reviewing source code statically without running benchmarks (`/tribunal-performance`), investigating functional bugs (`/debug`), or running a multi-agent source audit (`/tribunal-speed`).

## Mandatory Pre-Flight Context Inspection

1. **Build & runtime readiness** (`package.json`): Confirm the production build (`npm run build`) and target URL (`http://localhost:3000` or configured port) run in production mode — never benchmark dev-mode HMR bundles as production numbers.
2. **Available measurement tools**: Check which tools exist locally (`node .agent/scripts/bundle_analyzer.js`, `lighthouse`, `autocannon`, `psql` / `EXPLAIN ANALYZE`, Chromium) before invoking them.
3. **Baseline record**: Identify any prior `./reports/` JSON/text snapshots to compute genuine deltas rather than illustrative placeholders.

## Benchmark Suite (Execute Relevant Layers)

Run commands portable to the active OS (PowerShell-safe timestamps rather than POSIX-only `$(date ...)` when on Windows):

```bash
# 1. Production Bundle Analysis
node .agent/scripts/bundle_analyzer.js . --build

# 2. Lighthouse Core Web Vitals (requires reachable URL + Chromium)
npx lighthouse http://localhost:3000 --output=json --output-path=./reports/lighthouse.json --only-categories=performance,accessibility,best-practices,seo

# 3. API Load / Latency Check (requires target endpoint running)
npx autocannon -c 10 -d 20 http://localhost:3000/api/health
```

For SQL hotspots, inspect actual `EXPLAIN (ANALYZE, BUFFERS)` output on realistic row counts rather than estimating query cost.

## Performance Thresholds (Flagging & Release Gates)

| Metric | Good | Warning | Blocking Fail |
| :--- | :--- | :--- | :--- |
| `LCP` | `<= 2.5s` | `2.5s - 4.0s` | `> 4.0s` |
| `INP` | `<= 200ms` | `200ms - 500ms` | `> 500ms` |
| `CLS` | `<= 0.1` | `0.1 - 0.25` | `> 0.25` |
| Client JS Bundle | `< 500KB` | `500KB - 1MB` | `> 1MB` |
| API `p99` Latency | `< 500ms` | `500ms - 2000ms` | `> 2000ms` |

## Truthful Reporting Invariant

- Report **only** metrics emitted by executed tools during the current run.
- Never copy example numbers (e.g., `4.2s -> 1.9s` or `95/100`) into a report when a tool did not run.
- When Chromium/Lighthouse is absent, mark Core Web Vitals as `STATUS: UNVERIFIED_NO_BROWSER`, report bundle/API/unit timings separately, and persist raw outputs to `./reports/`.

## Capability-Aware Fallbacks & Failure Handling

- **`lighthouse` or Chromium unavailable**: Run `.agent/scripts/bundle_analyzer.js` and `npm run build` size analysis, plus Node/HTTP latency probes (`autocannon` or timing script) if local server runs; emit `STATUS: UNVERIFIED_NO_BROWSER` for Lighthouse CWV.
- **Sandboxed server isolation**: Launch the production server (`npm run start`) and benchmark it inside the **same** command invocation so port binding stays reachable, then clean up the process.
- **`autocannon` not installed**: Use available load tool (`hey`, `wrk`, or a small Node `fetch` timing check) and note sample concurrency explicitly.

## Verification-Before-Completion

1. Every reported metric cites the exact command, environment (`prod` vs. `dev`), sample size, and output path.
2. Before/after comparisons show identical workload and viewport conditions.
3. Missing tools or unexecuted browser probes are flagged explicitly (`UNVERIFIED_NO_BROWSER` / `[UNVERIFIED]`), never filled with estimates.
