---
name: react-doctor
description: 'Diagnoses and resolves React rendering, state, effect, and memory-leak pathologies: cascading re-renders, unstable prop references, derived-state duplication, missing useEffect cleanups, stale closures, and unvirtualized large lists.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - react-specialist
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
inputs:
  target_files: 'array'
  symptom: 'string'
outputs:
  diagnosis_report: 'string'
  patched_files: 'array'
  verification_status: 'string'
trigger:
  - 'react-doctor'
  - 'react re-renders'
  - 'useeffect cleanup'
  - 'stale closure'
  - 'react memory leak'
  - 'derived state'
---

# React Doctor — Rendering, State & Effect Diagnostics

Diagnose and cure concrete React performance and lifecycle bugs rather than blindly sprinkling `useMemo` or `useCallback` everywhere. Check `package.json` first to see whether the **React Compiler** (`babel-plugin-react-compiler`) is enabled, because compiler-managed codebases avoid manual memoization boilerplate unless profiler evidence proves an escape hatch is needed.

## Mandatory Pre-Flight Context Inspection

1. **React Version & Compiler Status**: Read `package.json` and `next.config.*`/`vite.config.*` for React 18 vs 19 and `reactCompiler`.
2. **State & Data Libraries**: Identify Zustand, Jotai, Redux Toolkit, or TanStack Query so selector and invalidation fixes follow the repo's store conventions.
3. **Symptom & Profiling Scope**: Distinguish unnecessary child re-renders, infinite `useEffect` loops, stale closures, hydration mismatches, or DOM/listener leaks.
4. **Effect Dependencies & ESLint Rules**: Check whether `eslint-plugin-react-hooks` (`exhaustive-deps`) is active.
5. **Test Coverage**: Locate component tests before refactoring state ownership or colocation.

## Activation & Non-Activation Boundaries

- **Activate when**: Fixing React re-render cascades, `useEffect` bugs, stale closures, memory leaks, derived-state sync bugs, list key/virtualization bottlenecks, or hydration warnings.
- **Do NOT activate when**:
  - Working in **Vue / Nuxt** (use `vue-expert`).
  - Architecting greenfield Next.js App Router RSC/Server Actions (use `nextjs-react-expert`).
  - Auditing CSS bundle bloat or visual tokens unrelated to React runtime behavior (use `ui-design-debt-auditor`).

## Precedence (T1–T7)

Correctness, leak prevention, and race-free async state (**T1**) take precedence over micro-optimizations (**T5**). Never suppress `exhaustive-deps` with an eslint-disable comment just to silence a warning without fixing the underlying dependency cycle.

## Diagnostic Triage Protocol

### 1. Derived State & `useEffect` Elimination

Never mirror props or other state into `useState` via `useEffect` — that adds an extra render pass and causes out-of-sync bugs:

- **Compute during render** when cheap (`const fullName = `${first} ${last}``).
- **Use `key` to reset state** when switching entities (`<Editor key={documentId} doc={doc} />`) instead of `useEffect(() => setDraft(doc), [doc])`.
- **Keep event logic in event handlers**, not `useEffect` watching a boolean flag.

### 2. Re-Render Isolation & State Colocation

- **Push state down**: Move fast-changing state (`hover`, search input, modal `open`) into the smallest leaf component instead of the page root.
- **Lift content up (`children`)**: Pass expensive static subtrees as `children` into a stateful wrapper so wrapper state updates skip re-rendering `children`.
- **Granular store selectors**: Replace `const { user, theme } = useAppStore()` with `const user = useAppStore(s => s.user)` so unrelated store slices do not trigger re-renders.
- **Split contexts**: Separate state Context from dispatch/actions Context so action-only consumers never re-render when state changes.
- **Manual memoization rule**: When React Compiler is **off**, stabilize callbacks/objects passed to `React.memo` children or `useEffect` deps; when React Compiler is **on**, omit redundant `useMemo`/`useCallback` unless profiling reveals an uncompiled boundary.

### 3. Effect Cleanup, Cancellation & Stale Closures

Every subscription, timer, observer, or async fetch inside `useEffect` must clean up on unmount or dependency change:

```tsx
useEffect(() => {
  const controller = new AbortController();
  let active = true;

  fetch(`/api/search?q=${encodeURIComponent(query)}`, { signal: controller.signal })
    .then(res => res.json())
    .then(data => {
      if (active) setResults(data);
    })
    .catch(err => {
      if (err.name !== 'AbortError' && active) setError(err);
    });

  return () => {
    active = false;
    controller.abort();
  };
}, [query]);
```

- Use functional state updates (`setCount(c => c + 1)`) or `useEffectEvent` (when available in your React version) instead of capturing stale outer closures inside timers/listeners.

### 4. List Keys & Large List Virtualization

- Never use array index as `key` on reorderable, filterable, or stateful lists (causes DOM/state corruption).
- Virtualize tables/feeds exceeding ~150–200 complex rows (`@tanstack/react-virtual` or existing repo virtualizer — check `package.json` first).

## Negative Constraints & Legitimate Exceptions

- **Never** add `useMemo` around trivial primitives/string concatenation (`const label = `${a} ${b}``) — memoization overhead exceeds computation.
- **Never** hide an infinite loop by deleting dependencies from `useEffect([...])`.
- **Never** read `window`, `localStorage`, or non-deterministic `Date.now()` directly during initial SSR/hydration render. *Exception*: wrap browser-only reads in `useEffect` or `useSyncExternalStore` with a stable server snapshot.
- **Index keys exception**: Purely static, non-reordered skeleton placeholder lists (`Array.from({ length: 5 })`) may use index keys.

## Failure Handling & Capability-Aware Fallbacks

- **StrictMode double-invocation surprises**: Verify effects are idempotent under React StrictMode mount → cleanup → remount instead of disabling StrictMode.
- **No React DevTools / browser profiler**: Audit statically for inline prop churn into memoized children, uncleaned listeners, `useEffect` state mirrors, and missing `AbortController`; mark runtime frame/commit counts as `UNVERIFIED_NO_BROWSER`.

## Verification-Before-Completion

1. Confirm zero `react-hooks/exhaustive-deps` violations and clean `tsc --noEmit`.
2. Re-read patched hooks/effects to verify every listener/timer/fetch has a teardown path.
3. Run unit/component tests covering rapid prop changes, unmount mid-fetch, and state reset behavior.
