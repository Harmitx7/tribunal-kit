---
name: adapt
description: 'Refactors web UI components to adapt across container widths and viewports using @container queries, CSS Subgrid, fluid clamp() sizing, drawer-to-modal morphing, and touch-safe overflow containment.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - tailwind-patterns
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
  - 'adapt'
  - 'container-query-refactor'
  - 'drawer-to-modal'
  - 'responsive-adapt'
---

# Adapt — Component-Level Responsive Adaptation

Use `adapt` to turn fixed-width or breakpoint-brittle web components into layout-resilient modules that respond to their **parent container**, not only the browser window.

## Scope & Non-Activation

- **Use for:** Web/CSS component reflow, converting brittle `@media` rules to `@container` queries, drawer-to-modal pattern switching, fluid `clamp()` spacing/type transitions, and fixing horizontal overflow across `320px`–`2560px`.
- **Do NOT use for:** Native iOS/Android/React Native/Expo/SwiftUI screens (route to `building-native-ui` or `swiftui-expert`), macro page architecture (`ui-layout-and-composition-engineer`), or backend API changes.

## Precedence (T1–T7)

When adaptation trade-offs conflict, resolve in strict order:
**T1** Safety & data integrity > **T2** WCAG 2.2 AA (1.4.10 Reflow at `320px` CSS width / 400% zoom, 2.5.8 target size, `prefers-reduced-motion`) > **T3** Explicit user/brand directives > **T4** Functional scope & dense-app utility (preserve table columns via scoped horizontal scroll, never drop user actions) > **T5** Design system / `@layer` / Tailwind v4 `@theme static` tokens > **T6** Creative direction > **T7** Generic defaults.

## Core Adaptation Patterns

### 1. Container Queries Over Global Viewport Rules

Scope reusable widgets (cards, side panels, embedded tables, toolbar clusters) with `container-type: inline-size` so the same component adapts inside a `300px` sidebar, a `640px` drawer, or a `1200px` grid cell.

```css
.metric-host {
  container-type: inline-size;
  container-name: metric;
}

.metric-card {
  display: grid;
  gap: var(--space-3, 0.75rem);
  grid-template-columns: 1fr;
}

@container metric (min-width: 24rem) {
  .metric-card {
    grid-template-columns: minmax(6rem, 7.5rem) 1fr;
    align-items: center;
  }
}
```

- **Avoid:** Querying `@container` without setting `container-type: inline-size` on an ancestor; setting `container-type: size` on auto-height cards (collapses intrinsic height).
- **Keep `@media` for:** Macro page shells, viewport-coupled navigation chrome, `pointer: coarse`, `hover: hover`, and `prefers-reduced-motion`.

### 2. Fluid Scaling & Content-Driven Breakpoints

Replace stair-step jumps with `clamp(min, preferred, max)` where scaling improves continuity:

```css
.section-pad {
  padding-inline: clamp(1rem, 0.5rem + 2.5cqi, 2.5rem);
}
.hero-title {
  font-size: clamp(1.75rem, 1.25rem + 2.2vw, 3rem);
}
```

- Define breakpoints where **content wraps awkwardly or line measure exceeds `75ch`**, never around vendor device names.
- Never let `clamp()` floor/ceiling break 200% browser text zoom (keep `rem` terms in the preferred expression so font size still responds to root font changes).

### 3. Drawer-on-Compact -> Modal-on-Wide

Switch complex dialogs/filters based on viewport width and pointer ergonomics:
- Below `48rem` (`768px`) or short landscape heights: render as a bottom sheet / drawer with drag-to-dismiss handle, safe-area bottom padding (`env(safe-area-inset-bottom)`), explicit close button (never gesture-only), and scroll-locked body.
- At `>= 48rem`: render as a centered dialog modal or anchored popover with focus trapping and `Escape` dismissal (`references/domains/frontend/accessibility-apg.md`).

### 4. Subgrid, Overflow Containment & Touch Floors

- **Subgrid alignment:** For multi-column card rows with variable titles/metadata, set `grid-template-rows: subgrid; grid-row: span 3;` on cards so headers, body, and action footers lock onto shared horizontal tracks.
- **Overflow guard:** Put `min-w-0` on flex/grid children containing long URLs, code, or translated strings; use `overflow-x: clip` on outer shells (preserves `position: sticky`), and reserve `overflow-x: auto` exclusively for wide data tables, code blocks, and timelines (permitted under WCAG 1.4.10 for 2D content).
- **Touch targets:** Meet WCAG 2.5.8 AA (`>= 24x24px` minimum with spacing) and prefer `>= 44x44px` on `pointer: coarse` / primary mobile web CTAs (expand hit area via padding or centered pseudo-element when icons remain `16–20px`).

## Multilingual & Script Caveat

Avoid hardcoded `left`/`right` margins, `float`, or fixed pixel widths on button labels—translated strings expand 30–40%. Use logical properties (`margin-inline`, `padding-inline`, `inset-inline-start`). For RTL/bidi mirroring or Arabic/Hebrew/CJK line breaking, defer to `ui-multilingual-typography` (and `references/domains/frontend/typography-multilingual-deep.md` when present).

## Capability-Aware Fallbacks & Failure Handling

- **Tailwind v4 projects:** Prefer `@container`, `@sm:`, `@md:` container variants and `@theme static` tokens (`references/domains/frontend/tailwind-v4-tokens.md`). Verify Tailwind version before emitting v4-only syntax.
- **Legacy browser targets:** Wrap `@container` and `subgrid` enhancements inside `@supports (container-type: inline-size)` or provide a single-column flex/grid baseline first.
- **No browser / text-only environment:** Audit CSS/markup for fixed pixel widths, missing `min-w-0`, physical directional properties, and viewport-only `@media` inside reusable components; report rendered overflow/wrap checks as `UNVERIFIED_NO_BROWSER` rather than claiming pass.
- **Failure path:** If refactoring introduces a visual regression or `position: sticky` breaks, check whether `overflow: hidden` was introduced instead of `overflow-x: clip`, or whether a `container-type` ancestor created an unintended containing block.

## Verification Checklist

1. Zero unintended horizontal page overflow at `320px`, `768px`, `1280px`, and `1440px` (2D tables/code explicitly scoped with `overflow-x: auto`).
2. Reusable adapted components react to parent width changes inside narrow sidebars, not just window resize.
3. All interactive controls maintain `>= 44x44px` effective hit area on touch (`pointer: coarse`) and stay reachable inside drawer/modal scroll bounds.
4. Run `.agent/scripts/lint_runner.js` / build checks and report concrete command output; flag untested viewports as `[UNVERIFIED]`.
