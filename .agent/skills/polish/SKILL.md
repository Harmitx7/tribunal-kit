---
name: polish
description: 'Runs a final pre-ship 10-point UI craft sweep covering grid alignment, text-wrap/measure, tabular-nums, focus-visible rings, press feedback, dark-mode contrast, overflow, empty/loading states, and reduced-motion.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - better-ui
  - harden
  - baseline-ui
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'polish'
  - 'pre-ship-polish'
  - 'ui-polish-pass'
  - 'final-ui-check'
---

# Polish — Final Pre-Ship UI Craft Sweep

Targeted finishing pass executed right before release or PR handoff to catch edge-case visual and interaction rough edges **without redesigning layout architecture or breaking contracts.**

## Precedence & Non-Activation

- **Precedence:** T2 (keyboard focus, contrast, reduced-motion) and T5 (existing repo tokens) govern every fix. Preserve existing routes, handlers, and `data-testid`s.
- **Activate when:** Feature logic works and you need a crisp final quality sweep on alignment, typography, states, overflow, dark mode, and tactile polish.
- **Do NOT activate when:** Major IA/layout rethinking is needed (`ui-reasoning-engine` / `shape`) or conducting a read-only planning audit (`improve-ui`).

## Pre-Ship 10-Point Inspection Matrix

| # | Check | Concrete Rule & Fix |
| :- | :--- | :--- |
| **1** | **Grid & Spacing** | Verify margins, paddings, and flex/grid gaps snap to `4px`/`8px` increments (`0.25rem`/`0.5rem`). |
| **2** | **Type & Measure** | Multi-line display headings use `text-wrap: balance`; prose columns cap at `55–68ch` with `1.45–1.6` line-height. |
| **3** | **Tabular Numerals** | Counters, prices, timestamps, and table numbers use `font-variant-numeric: tabular-nums`. |
| **4** | **Focus Visibility** | Every interactive control has a crisp, unclipped `:focus-visible` ring (`outline-offset: 2px`; avoid `overflow-hidden` clipping rings). |
| **5** | **Press & Hover States** | Buttons/interactive cards define distinct `:hover` and `:active` (`scale(0.97)` or background step) with explicit property transitions (`≤160ms`). |
| **6** | **Dark Mode Surfaces** | Dark surfaces step lightness (`ΔL ~2–4%`) with `1px` subtle borders (`oklch(1 0 0 / 0.08–0.12)`) rather than invisible dark-on-dark drop shadows. |
| **7** | **Overflow & Long Strings** | Flex/grid children carry `min-w-0`; long emails/URLs/IDs use `truncate`, `line-clamp-*`, or `overflow-wrap: anywhere` instead of breaking layout. |
| **8** | **Zero-Data Empty States** | Lists, tables, and filtered searches render a clear empty state with reset/create action instead of blank whitespace. |
| **9** | **Loading & Zero CLS** | Async blocks reserve dimensions via matching skeletons or explicit `aspect-ratio` so loaded data does not jump. |
| **10** | **Reduced Motion** | Animations/transitions degrade cleanly under `@media (prefers-reduced-motion: reduce)` and respect `prefers-reduced-transparency` where blur is used. |

## Failure Handling & Verification

- **No Browser / Static Pass:** Verify items 1–10 directly in CSS/JSX source and run project lint/typecheck/build (`lint_runner.js` / `verify_all.js`). Mark live rendered focus clipping, dark-mode contrast, and CLS `[UNVERIFIED — requires browser check]` rather than claiming full visual sign-off.
- **Verify:** Report exact items checked, `[OBSERVED]` fixes applied with `file:line`, lint/build output, and any remaining `[UNVERIFIED]` viewport items.
