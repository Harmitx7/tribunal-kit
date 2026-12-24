---
name: baseline-ui
description: 'Performs rapid baseline cleanup on messy web UIs by snapping arbitrary spacing to a 4/8px grid, capping per-component font sizes, fixing sub-4.5:1 contrast, softening harsh borders, and enforcing accessible primitives with skeleton loading.'
version: 1.0.0
last-updated: 2026-12-21
skills: []
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  task: 'string'
  target_file: 'string'
outputs:
  result: 'string'
  verification_status: 'boolean'
trigger:
  - 'baseline-ui'
  - 'ui-deslop'
  - 'ui-cleanup'
  - 'quick-hierarchy-fix'
---

# Baseline UI — Rapid Hierarchy & Deslop Pass

Use `baseline-ui` as a fast, deterministic stabilization pass on rough or generated web UI code before deeper art direction or polish.

## Scope & Non-Activation

- **Use for:** Fast cleanup of inconsistent spacing, muddy gray-on-gray text, harsh `1px solid #000` dividers, missing interactive feedback, unstyled loading/destructive flows, and mixed arbitrary font sizes.
- **Do NOT use for:** Full brand art direction (`ui-creative-direction-engineer`), complex multi-step UX research (`ui-ux-researcher`), or native mobile apps (`building-native-ui`, `swiftui-expert`).

## Precedence (T1–T7)

**T1** Safety (destructive confirmations, data integrity) > **T2** WCAG 2.2 AA contrast/focus/keyboard/reduced-motion > **T3** Explicit user & brand tokens > **T4** Functional density & workflow scope > **T5** Existing design system / `@layer` / Tailwind v4 `@theme static` > **T6** Creative defaults > **T7** Generic fallbacks.
*Note:* Never strip an intentional high-contrast border or brand token (T2/T3) just to match a soft-border default (T6).

## Stack & Primitive Baseline

Inspect `package.json` before adding or assuming libraries:
- **Styling:** Stick to existing Tailwind utilities / CSS tokens first (check v3 vs v4 `@theme static`; see `references/domains/frontend/tailwind-v4-tokens.md`). Use `cn` (`clsx` + `tailwind-merge`) when present for conditional class composition.
- **Accessible primitives:** For dialogs, menus, comboboxes, tabs, and popovers with keyboard/focus semantics, use the project's established unstyled primitive library (`Base UI`, `React Aria`, or `Radix`) rather than hand-rolled `div`s (`references/domains/frontend/accessibility-apg.md`).
- **Destructive actions:** Gate irreversible deletes/resets behind an `AlertDialog` (explicit cancel default focus, clear consequence copy) or undo toast—never instant single-click destruction.
- **Loading feedback:** Match layout silhouette with structural skeletons for predictable lists/cards; use inline button spinners only for brief command submits.
- **Motion:** Use `motion/react` (when already installed) or lightweight CSS transitions—only when motion clarifies state, respecting `prefers-reduced-motion`.

## 5-Step Baseline Deslop Sequence

1. **Grid alignment:** Replace arbitrary offsets (`mt-[13px]`, `p-[7px_11px]`) with the 4/8px scale (`4, 8, 12, 16, 24, 32, 48px`), keeping compact `2px`/`6px` only for optical icon nudges or hairline badge alignment.
2. **Type compression:** Cap each component context at roughly 3 size steps (e.g., `12px` meta, `14px` body/control, `18–24px` title). Set heading line-height tight (`1.15–1.25`, `text-wrap: balance`) and body prose comfortable (`1.5–1.6`, `max-w-[65ch]`).
3. **Contrast lift:** Replace low-contrast `#888`-on-dark or `#aaa`-on-white text with verified tokens meeting WCAG 2.2 AA (`>= 4.5:1` normal text, `>= 3.0:1` large text and essential UI boundaries under 1.4.11).
4. **Border softening (with cue exception):** Replace harsh opaque black/white framing lines with subtle surface steps or low-alpha hairlines (`oklch(1 0 0 / 0.10)` dark, `oklch(0 0 0 / 0.10)` light)—*exception:* form inputs, focus rings, and interactive boundaries that rely on the border as their visual cue MUST still maintain `>= 3.0:1` contrast (WCAG 1.4.11).
5. **Alignment & tactile states:** Left-align text baselines with adjacent action controls, group related actions via `gap-*`, and add visible `hover`, `:focus-visible`, `disabled`, and subtle active press feedback (`active:scale-[0.98]`, no `transition: all`).

## Quick Repair Table

| Raw Pattern | Baseline Fix | Why |
| :--- | :--- | :--- |
| `padding: 15px 23px` | `padding: 16px 24px` | Aligns to 4/8px spacing rhythm |
| `color: #888` on `#181818` | Semantic muted token verified `>= 4.5:1` | Restores readability & AA compliance |
| `border: 1px solid #000` on card | `border: 1px solid var(--border-subtle)` | Removes heavy box clutter without losing separation |
| `<div onClick={...}>` | semantic `<button type="button">` | Preserves keyboard Enter/Space & screen-reader role |
| `13px / 14px / 15px` soup | `12px / 14px / 16px` scale | Establishes clear visual rank |
| Empty white container during fetch | Layout-matched skeleton or Empty State CTA | Prevents layout shift and dead-end perception |

## Capability-Aware Fallbacks & Failure Handling

- **Missing packages:** Do not import `motion/react`, `clsx`, `tailwind-merge`, or Radix/Base UI unless verified in `package.json`. Fall back to CSS transitions and semantic HTML (`<dialog>`, `<button>`, `<details>`) when zero-dependency.
- **Brownfield preservation:** Never delete existing `data-testid` attributes, form field `name`s, or ARIA hooks while cleaning styling.
- **No-browser verification:** Run linter/typecheck/build and compute contrast ratios mathematically from token values; mark rendered alignment checks as `UNVERIFIED_NO_BROWSER`.

## Verification Criteria

1. Arbitrary magic-number spacing values are replaced with scale tokens (except documented optical nudges).
2. Text and essential UI boundaries meet WCAG 2.2 AA (`4.5:1` / `3.0:1` with 1.4.11 cue compliance).
3. Interactive controls are semantic elements with `hover`, `:focus-visible`, `active`, and `disabled` states.
4. Destructive actions require confirmation/undo and loading/empty states are present.
5. **Progressive enhancement & zero-JS viability:** Minimal sites and core content routes render semantic HTML + CSS first (`<a href>`, `<details>`, native `<form>`), remaining readable and navigable when JavaScript is disabled or slow to load.
