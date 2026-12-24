---
name: tribunal-performance
description: Focused performance code audit pairing logic-reviewer, performance-reviewer, and precedence-reviewer to catch CWV regressions, bundle bloat, memory leaks, and N+1 queries with measured verification.
version: 1.0.0
last-updated: 2026-12-21
required-skills:
  - performance-profiling
  - 60fps-animation
  - gsap-performance
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/bundle_analyzer.js
  - .agent/scripts/test_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - '/tribunal-performance'
  - 'audit performance code'
  - 'check cwv regressions'
---

# /tribunal-performance — Targeted Performance Audit

$ARGUMENTS

Evaluates component, hook, bundle, and query code for latency, Core Web Vitals, and memory regressions using 7-tier precedence and measured evidence. Works in any standard CLI or editor without host-specific runtime dependencies.

## Activation Boundaries

- **Activate when:** Auditing specific files/features for slow renders, large client bundles, CLS/LCP/INP risks, memory leaks, or N+1 queries.
- **Do not activate when:** Auditing full-stack multi-layer architecture across UI + DB + Server (`/tribunal-speed`), running pure benchmark suites (`/performance-benchmarker`), or conducting full security+logic merge reviews (`/tribunal-full`).

## 7-Tier Precedence Alignment

1. Security, Accessibility & Safety (never sacrifice auth/validation/a11y for speed)
2. Explicit User Prompt & Repository Case Law
3. Active Design System & Brownfield Preservation
4. Measured Runtime, Bundle & Browser Evidence (real numbers outrank speculation)
5. Platform & Framework Semantics
6. Domain Performance Guidance
7. Stylistic Preference

## Mandatory Pre-Flight Context Inspection

1. **Manifest & heavy dependencies** (`package.json`, bundler config): Check for non-tree-shakeable imports, missing dynamic imports, and client-side leakage of heavy server utilities.
2. **Baseline metrics**: Run `node .agent/scripts/bundle_analyzer.js` or native build/test checks before claiming an improvement.
3. **Target scope**: Confirm whether the diff touches React rendering, media/CSS, animations, or server/ORM loops.

## Active Review Lenses

- **`precedence-reviewer`**: Enforces Case Law and checks that optimizations do not strip required error handling or accessibility semantics.
- **`logic-reviewer`**: Flags expensive work inside hot render loops, stale/missing dependency arrays, infinite `useEffect` feedback loops, and invalid memoization (e.g., `useMemo` without dependency array or inline `{}` props breaking `React.memo`).
- **`performance-reviewer`**: Audits INP (>50ms synchronous handler work), LCP (lazy-loaded hero image or missing preload/priority), CLS (missing `width`/`height`/`aspect-ratio`), bundle bloat, uncleaned listeners/timers/subscriptions, N+1 DB calls inside loops, and missing caching on expensive reads.

## Verdict Thresholds & Truthfulness Rules

| Metric | Good | Warning | Reject (`REJECTED`) |
| :--- | :--- | :--- | :--- |
| `INP` | `< 200ms` | `200ms - 500ms` | `> 500ms` |
| `LCP` | `< 2.5s` | `2.5s - 4.0s` | `> 4.0s` |
| `CLS` | `< 0.1` | `0.1 - 0.25` | `> 0.25` |

- **Never write "this is fast"** or fabricate Lighthouse/timing scores.
- When browser profiling/Lighthouse cannot run, report static code findings (`[OBSERVED]` in source) + build/bundle byte output, and mark runtime CWV metrics `STATUS: UNVERIFIED_NO_BROWSER` / `[UNVERIFIED]`.

## Capability-Aware Fallbacks & Failure Handling

- **`bundle_analyzer.js` missing**: Run `npm run build` / Vite / Next build output directly and report real chunk sizes.
- **Optimization introduces bug or fails tests**: Revert or fix immediately; Security/Correctness (Tier 1–2) always beats micro-optimization.

## Verification-Before-Completion

1. Confirm all modified files compile and pass existing tests after optimization edits.
2. Report actual before/after bundle or timing output if measured, or explicitly state `[UNVERIFIED]` for unmeasured runtime metrics.
3. Wait for Human Gate approval before committing generated changes in gated workflows.
