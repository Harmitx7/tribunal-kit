---
name: performance-profiling
description: Diagnose and eliminate performance bottlenecks across Core Web Vitals (LCP, INP, CLS, TTFB), JavaScript bundle bloat, React re-renders, memory leaks, and SQL EXPLAIN ANALYZE query plans.
version: 1.0.0
last-updated: 2026-12-21
skills:
  - 60fps-animation
  - gsap-performance
  - web-quality-audit
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/bundle_analyzer.js
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  task: 'string'
  target_file: 'string'
outputs:
  result: 'string'
  verification_status: 'boolean'
trigger:
  - 'performance profiling'
  - 'core web vitals'
  - 'bundle bloat'
  - 'memory leak profiling'
  - 'sql explain analyze'
---

# Performance Profiling — Measurement-Driven Optimization

Identifies concrete runtime, bundle, rendering, and query bottlenecks before applying targeted fixes, rejecting guesswork and unmeasured "faster" claims.

## Activation Boundaries

- **Activate when:** Profiling LCP/INP/CLS/TTFB regressions, trimming JS bundle size, fixing React render cascades or `useEffect` leaks, optimizing media loading, or tuning slow SQL queries with `EXPLAIN ANALYZE`.
- **Do not activate when:** Writing initial feature business logic with no performance issue, or running visual pixel-diff tests (`visual-regression-testing`).

## Mandatory Pre-Flight Context Inspection

1. **Profiling surface**: Determine whether the bottleneck is client CWV/bundle, React state/re-renders, Node.js memory/CPU, or database query latency.
2. **Baseline measurement**: Check existing build stats, `bundle_analyzer.js`, Lighthouse JSON, or SQL `EXPLAIN ANALYZE` plans before editing code.
3. **Budget targets**: Confirm whether the repo defines explicit budgets (`lighthouserc.*`, `next.config.*` bundle limits) so thresholds match project policy.

## Core Profiling Domains

### 1. Core Web Vitals (Use INP — FID Is Deprecated)

| Metric | Good | Poor | Primary Levers |
| :--- | :--- | :--- | :--- |
| **LCP** (Loading) | `<= 2.5s` | `> 4.0s` | Preload hero image (`fetchpriority="high"`, **never** `loading="lazy"` on LCP), inline critical CSS, cut TTFB |
| **INP** (Responsiveness) | `<= 200ms` | `> 500ms` | Break >50ms long tasks, defer heavy computation (`startTransition`/Workers), avoid forced synchronous layout |
| **CLS** (Visual stability) | `<= 0.1` | `> 0.25` | Explicit `width`/`height` or `aspect-ratio` on media/embeds, `font-display: swap` + fallback metrics, reserve dynamic slots |
| **TTFB** (Server) | `<= 800ms` | `> 1.8s` | Eliminate N+1 queries, add edge/Redis caching, stream SSR (`Suspense`) |

### 2. Bundle Bloat & Tree-Shaking

- Inspect client chunks (`node .agent/scripts/bundle_analyzer.js . --build`, `npx @next/bundle-analyzer`, or `npx vite-bundle-visualizer`). Target `< 200KB` gzipped initial JS, `< 50KB` gzipped CSS, and `< 500KB` total page weight where applicable.
- Run Lighthouse CWV audits when a browser/CLI is available (`python .agent/skills/performance-profiling/scripts/lighthouse_audit.py <url>` or `npx lighthouse <url> --output=json --output-path=./reports/lighthouse.json`), or enforce CI thresholds in `lighthouserc.js` (`largest-contentful-paint <= 2500`, `cumulative-layout-shift <= 0.1`, `total-byte-weight <= 500000`).
- Replace namespace/monolith imports (`import _ from 'lodash'`, `import moment from 'moment'`) with targeted subpath imports (`lodash-es/debounce`, native `Intl.DateTimeFormat`, or tree-shakeable alternatives) and lazy-load heavy routes/editors via `dynamic()` / `React.lazy()`.
- Verify `'use client'` boundaries are pushed down to leaf interactive widgets so server-only libraries stay out of client chunks.

### 3. React Rendering & Memory Leaks

- **Avoid premature `memo`/`useMemo` clutter**: Profile first; memoize only expensive derivations or hot list items where props stay referentially stable.
- **Always clean up side effects**: Remove `window`/`document` listeners, clear `setInterval`/`setTimeout`, disconnect `ResizeObserver`/`IntersectionObserver`, and pass `AbortController.signal` to `fetch` inside `useEffect` cleanup.
- **Watch stale closures and object-literal props** passed to memoized children.

### 4. Image & Media Loading

- Use AVIF/WebP with responsive `srcset` and `sizes`, explicit `width` and `height`, `decoding="async"`, `loading="lazy"` **only** for below-the-fold images, and `fetchpriority="high"` + eager loading for the primary LCP hero asset.

### 5. Database Query Plans

Run `EXPLAIN (ANALYZE, BUFFERS)` against realistic data before indexing:
- Flag `Seq Scan` on large tables, nested-loop N+1 explosions, unindexed foreign keys/filter predicates, `SELECT *` over wide rows, and `OFFSET` deep pagination.
- Apply targeted indexes (`CREATE INDEX ...`, partial indexes `WHERE is_active`), narrow `SELECT` projections, and keyset cursor pagination (`WHERE id > $cursor ORDER BY id LIMIT 20`).

## Capability-Aware Fallbacks & Failure Handling

- **No browser / Chrome DevTools profiler**: Audit bundle sizes, `'use client'` boundaries, image attributes, listener cleanups, and SQL plans statically/via unit benchmarks; explicitly label live LCP/INP/CLS measurements `[UNVERIFIED]`.
- **DB unavailable**: Inspect ORM queries (`Prisma`, `Drizzle`, SQL) statically for N+1 loops and missing indexes, marking query execution timings `[UNVERIFIED]`.

## Verification-Before-Completion

1. Document baseline vs. post-change measurements from actual executed commands (`bundle_analyzer.js`, `npm run build`, `EXPLAIN ANALYZE`, or Lighthouse).
2. Confirm cleanups (`AbortController`, `removeEventListener`, `clearInterval`) exist on every new async/subscription effect.
3. Never claim a Lighthouse score or latency improvement that was not directly measured.
