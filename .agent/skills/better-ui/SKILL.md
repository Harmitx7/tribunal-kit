---
name: better-ui
description: 'Enforces precision web UI craft invariants: concentric border radius geometry (R_outer = R_inner + Padding), multi-layer ambient shadows, dark-mode stepped lightness elevation, CSS subgrid alignment, and explicit-property transitions.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - baseline-ui
  - better-colors
  - micro-interaction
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
  - 'better-ui'
  - 'concentric-radius'
  - 'multi-layer-shadow'
  - 'ui-craft-invariants'
---

# Better UI — Spatial Geometry, Surface Lighting & Tactile Polish

Use `better-ui` to bring physical geometric discipline, calibrated surface elevation, and crisp interaction feedback to web components after baseline hierarchy is sound.

## Scope & Non-Activation

- **Use for:** Nested border-radius geometry (`R_outer = R_inner + Padding`), multi-layer ambient + key shadows, dark-mode elevation lighting, CSS Subgrid card synchronization, optical button centering, and purposeful entrance stagger.
- **Do NOT use for:** Initial wireframe architecture (`appflow-wireframe`), deep OKLCH gamut math (`better-colors`), or native mobile SwiftUI/React Native (`swiftui-expert`, `building-native-ui`).

## Precedence (T1–T7)

**T1** Safety > **T2** WCAG 2.2 AA (`:focus-visible` `>= 3:1` outline, `prefers-reduced-motion`, `forced-colors` borders) > **T3** Explicit brand radius/surface tokens > **T4** Dense functional views (prefer flat bordered surfaces over heavy shadows in dense tables) > **T5** Design system / `@layer` / Tailwind v4 `@theme static` > **T6** Craft heuristics below > **T7** Generic defaults.

## 1. Concentric Border Radius Geometry

Nested rounded containers look distorted when inner and outer corners share identical radii or invert curvature (`rounded-2xl` inside `rounded-md`). Maintain concentric arcs:

```css
/* R_outer = R_inner + Padding */
.card-shell {
  padding: 16px;
  border-radius: 24px;
}
.card-shell .card-action {
  border-radius: 8px; /* 24px - 16px */
}
```

- When outer padding varies or inner element is `rounded-full` (pill), keep `R_outer >= R_inner` or use `calc(var(--radius-inner) + var(--pad-card))` CSS math.
- For zero-radius sharp architectural themes (T3/T6), enforce `0px` consistently across nested frames rather than mixing sharp and pill corners arbitrarily.

## 2. Multi-Layer Shadows vs Dark-Mode Elevation

- **Light mode:** Replace single muddy drop shadows (`0 4px 6px rgba(0,0,0,0.3)`) with layered ambient + directional key occlusion plus a faint crisp rim:

```css
.surface-elevated {
  box-shadow:
    0 1px 2px oklch(0% 0 0 / 0.05),
    0 4px 12px -2px oklch(0% 0 0 / 0.08),
    0 16px 32px -8px oklch(0% 0 0 / 0.10);
}
```

- **Dark mode:** Drop shadows disappear against dark canvases. Communicate elevation with stepped background lightness (`oklch(0.14)` -> `oklch(0.18)` -> `oklch(0.22)`) and subtle luminous hairline top/all-around borders (`border: 1px solid oklch(1 0 0 / 0.08)`).
- Keep `forced-colors: active` safe by ensuring containers preserve a real CSS `border` (transparent border if shadow-only) so Windows High Contrast mode still renders card boundaries.

## 3. Tactile Feedback, Focus & Transitions

- **Targeted transitions only:** NEVER write `transition: all ...`. Animate explicit GPU-friendly properties: `transition: transform 150ms cubic-bezier(0.2, 0, 0, 1), opacity 150ms ease, border-color 150ms ease`.
- **Active press response:** Give primary buttons/interactive tiles subtle tactile press confirmation (`active:scale-[0.98]`), disabled when `prefers-reduced-motion: reduce` is active.
- **Optical centering:** Pill buttons and icon-plus-label badges often sit visually low due to font ascender/descender metrics; inspect and tune padding by `1px` or use explicit `leading-none` with flex alignment when needed.
- **Focus rings:** Never suppress outlines without replacement (`outline: none` alone is a WCAG T2 violation). Use `:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }`.

## 4. Subgrid Alignment & Staggered Entry

- **Subgrid cards:** Synchronize card headers, descriptions, and footer actions across multi-column rows:

```css
.card-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
  gap: 1rem;
}
.card-grid > .card {
  display: grid;
  grid-template-rows: subgrid;
  grid-row: span 3;
}
```

- **Bounded entry stagger:** If animating list/grid reveals, stagger `30–50ms` per item, cap at 6 items (avoid long delays), start from `opacity: 0; transform: scale(0.97)` (never `scale(0)`), and collapse to instant reveal under `prefers-reduced-motion: reduce`.

## Capability-Aware Fallbacks & Failure Handling

- **Subgrid fallback:** Wrap `grid-template-rows: subgrid` with a clean `display: flex; flex-direction: column;` + `margin-top: auto` footer baseline so older browsers still align footers cleanly.
- **No browser:** Verify `transition` property lists, concentric radius arithmetic, `:focus-visible` rules, and `prefers-reduced-motion` overrides via static inspection; report optical alignment & shadow rendering as `UNVERIFIED_NO_BROWSER`.

## Verification Criteria

1. Nested rounded containers satisfy `R_outer = R_inner + Padding` (or consistent `0px` sharp system).
2. Zero `transition: all` declarations; `:focus-visible` rings and `disabled` states exist on all interactive controls.
3. Dark-mode surfaces distinguish elevation via lightness steps + hairline borders; `forced-colors` keeps borders visible.
4. Staggered animations avoid `scale(0)`, cap delay, and respect `prefers-reduced-motion`.
