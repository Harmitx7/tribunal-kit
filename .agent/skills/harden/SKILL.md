---
name: harden
description: 'Hardens frontend components and views against real-world edge cases: empty/zero-data states, localized error boundaries with retry recovery, CLS-free loading skeletons, extreme i18n text expansion, long/malformed user strings, double-submit races, and offline/network failures.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - ui-component-state-engineer
  - fixing-accessibility
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
inputs:
  target_files: 'array'
  critical_user_flows: 'array'
outputs:
  hardened_components: 'array'
  edge_case_report: 'string'
  verification_status: 'string'
trigger:
  - 'harden'
  - 'harden ui'
  - 'edge cases'
  - 'empty state error state'
  - 'cls skeleton'
  - 'text overflow i18n'
---

# Harden — Production UI Resilience & Edge-Case Defense

Stress-test and harden an already-functional UI against messy production realities: missing data, slow/failed requests, double-clicks, extreme strings, narrow viewports, offline tabs, and partial crashes.

## Mandatory Pre-Flight Context Inspection

1. **Data Shapes & Failure Paths**: Inspect TypeScript types, API schemas, and hook/store states for nullable fields, empty arrays, loading/fetching flags, and error objects.
2. **Framework Error Mechanisms**: Check existing React Error Boundaries / `error.tsx`, Vue `onErrorCaptured` / `<NuxtErrorBoundary>`, or global toast/banner primitives.
3. **Layout Containers**: Inspect flex/grid parents for missing `min-w-0`, fixed pixel widths, rigid `height` clipping, or images lacking dimensions/aspect ratios.
4. **Mutation Handlers**: Identify forms, delete buttons, and optimistic updates vulnerable to rapid double-clicks, stale responses, or uncancelled requests.
5. **Existing Copy & Locale Context**: Check if i18n (`react-intl`, `i18next`, `vue-i18n`) or RTL (`dir="rtl"`) is active in the project.

## Activation & Non-Activation Boundaries

- **Activate when**: Preparing a feature for production, adding missing empty/loading/error states, fixing overflow/wrapping bugs, hardening forms against double-submit or network failure, or eliminating layout shifts.
- **Do NOT activate when**:
  - Exploring initial visual direction or aesthetics before features exist (use `ui-creative-direction-engineer` or `frontend-design`).
  - Backend database resilience, circuit breakers, or server retry queues (use backend resilience skills).
  - Fixing a pure accessibility naming/focus defect without broader resilience work (use `fixing-accessibility`).

## Precedence (T1–T7)

Resilience, data integrity, and preventing silent failure (**T1**) plus accessible error/status communication (**T2**) outrank clean minimal visual minimalism (**T6**) and motion polish (**T7**). Never hide error details or required retry controls solely to keep a card visually sparse.

## The 7 UI Hardening Domains

### 1. Intentional Empty & Zero-Data States

Distinguish **first-run empty** (no items yet → explain value + primary create CTA), **filtered/search empty** (matches = 0 → show active query/filters + clear/reset action), and **permission-restricted empty** (explain lack of access without leaking restricted names). Never render an empty white box or silent blank table body.

### 2. Scoped Error Boundaries & Recovery

Wrap independently failing panels (charts, activity feeds, side widgets) so one throw does not blank the whole shell. Always offer a real recovery action (`Retry` / `Reset filter` / `Reload section`), preserve user-entered form text on failure, and avoid exposing raw stack traces in production UI.

### 3. CLS-Free Loading Skeletons

Reserve final geometry (`aspect-video`, `min-h-[...]`, matching row heights/columns) so swapping skeleton → content produces **CLS ≈ 0**. For fast responses (<150–200ms), avoid flicker by deferring skeleton display or keeping subtle transition timing. Respect `prefers-reduced-motion` (`motion-reduce:animate-none` on pulse shimmer).

### 4. Extreme Strings, Overflow & i18n Expansion

German, Finnish, French, and Spanish copy commonly expands **30–50%** relative to English; unbroken identifiers (URLs, hashes, emails, German compound words) break grids.

- Put `min-w-0` on flex/grid children containing truncated or wrapped text.
- Replace rigid button/badge widths (`w-[120px]`) with `min-w-*` + padding + `flex-wrap` or explicit `truncate` paired with accessible full-text reveal (tooltip/detail view — never silently discard critical info).
- Use `overflow-wrap: anywhere` / `break-words` for user-supplied tokens and URLs; never clip vertical descenders or Hebrew/Arabic diacritics with tight `overflow-hidden` + cramped `line-height`.

### 5. Async Races, Cancellation & Double-Submit Safety

- Abort superseded search/filter fetches with `AbortController` (or use TanStack Query / framework cancellation) so an older slow response never overwrites newer state.
- Guard mutations against double-click submission (`disabled={isPending}` plus `aria-busy={isPending}` or idempotency key on the server).
- Roll back optimistic UI cleanly on error and surface an explicit failure message (`role="alert"`).

### 6. Offline, Timeout & Partial Degradation

Treat `navigator.onLine === false` as a **hint**, not proof (captive portals and local servers report online while unreachable). Pair offline banners with actual failed-request detection, preserve unsaved local edits when safe (warning about sensitive data on shared devices), and disable destructive/network-only mutations with a clear explanation rather than letting clicks silently hang.

### 7. Numeric, Date & Null Boundary Hygiene

Format numbers with `tabular-nums`, handle `0`, negative values, `NaN`, `null`/`undefined`, and extreme values (`1.2M` / `$999,999.99`). Never display `"NaN"`, `"undefined"`, `"Invalid Date"`, or raw ISO strings unless intended for technical logs.

## Negative Constraints & Legitimate Exceptions

- **Never** swallow exceptions inside `catch {}` with empty blocks or misleading `"Something went wrong"` when an actionable message exists.
- **Never** disable a submit button permanently after a failed request; reset pending state in `finally`.
- **Never** truncate error messages, destructive confirmation names, or monetary totals with `ellipsis`. *Exception*: long technical hashes/IDs may middle-truncate only when a copy button or full-value view is adjacent.
- **Never** animate layout dimensions (`width`, `height`) for skeleton loading reveals.

## Failure Handling & Capability-Aware Fallbacks

- **Missing backend / mocked tests**: Test empty, loading, error, long-string, and double-click states via component props/MSW/storybook stories rather than assuming backend triggers them.
- **No browser available**: Perform static state-coverage audit (`null`, `[]`, `isPending`, `error`, `min-w-0`, fixed-width traps, uncancelled `useEffect` fetches) and mark visual overflow/CLS checks as `UNVERIFIED_NO_BROWSER`.

## Verification-Before-Completion

1. Verify each affected view explicitly handles `loading`, `empty` (first-run vs filtered if applicable), `error` (with retry/preserved input), and `success`.
2. Confirm every mutated flex/grid text child has `min-w-0` and no critical text sits inside a fixed-pixel width box.
3. Confirm type checks/tests pass for null/empty/error fixtures (and Playwright viewport checks at 320px/768px/1280px if browser tools are available; otherwise state `UNVERIFIED_NO_BROWSER`).
