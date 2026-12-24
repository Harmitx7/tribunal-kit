---
name: ui-responsive-engineer
description: 'Engineers web responsive adaptation from 320px to ultrawide viewports using CSS container queries (@container), fluid clamp() scaling, CSS Subgrid, horizontal overflow containment, and >=44x44px touch target ergonomics.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - adapt
  - better-ui
  - ui-layout-and-composition-engineer
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  componentMarkup: 'string'
  targetBreakpoints: 'array'
  containerQuerySupport: 'boolean'
outputs:
  responsivePatch: 'string'
  overflowAuditReport: 'object'
  touchTargetReport: 'object'
trigger:
  - 'responsive-engineer'
  - 'container-queries'
  - 'fluid-layout'
  - 'viewport-adaptation'
---

# UI Responsive Engineer — Web Viewport & Container Adaptation

## Mandatory Pre-Flight Context Inspection

Before modifying or validating responsive web layouts, inspect these 5 critical parameters:

1. **Fluid Type & Spacing Clamps**: Verify display headings and major spacing use `clamp(min, preferred, max)` with `rem` anchors (so 200% browser text zoom still scales cleanly under WCAG 1.4.4).
2. **Container Query Preference**: Prefer `@container` (`container-type: inline-size`) over viewport `@media` for reusable cards, widgets, and embedded panels so they adapt inside sidebars and drawers alike.
3. **Horizontal Overflow Containment**: Confirm zero unintended horizontal page scroll at `320px` CSS width (WCAG 1.4.10 Reflow). Use `min-w-0` on flex/grid children, `overflow-x: clip` on outer wrappers, and reserve `overflow-x: auto` strictly for 2D data tables, code blocks, and timelines.
4. **Touch Target Ergonomics**: Ensure interactive targets satisfy WCAG 2.5.8 AA (`>= 24x24px` minimum with clearance) and enforce `>= 44x44px` hit areas on `pointer: coarse` / primary mobile web controls (expanding hitboxes via padding or centered pseudo-elements when icons stay `16–20px`).
5. **Subgrid & Alignment Preservation**: Use CSS Subgrid (`grid-template-rows: subgrid`) on multi-column card grids so titles, summaries, and action footers align cleanly across uneven content lengths.

## Activation Boundaries & Precedence (T1–T7)

- **Activate when:** Engineering responsive web layouts, auditing mobile-web viewports (`320px–768px`), fixing horizontal overflow, converting `@media` widget rules to `@container`, or verifying touch targets.
- **DO NOT activate when:** Building native iOS/Android/React Native/Expo/SwiftUI screens (route to `building-native-ui`, `mobile-design`, or `swiftui-expert`), or authoring backend APIs/database queries.
- **Precedence:** **T1** Safety > **T2** WCAG 2.2 AA (1.4.10 Reflow at 320px, 1.4.4 200% zoom, 2.5.8 Target Size, `prefers-reduced-motion`) > **T3** Brand/user layout requirements > **T4** Dense-app functionality (never delete needed table columns on mobile—provide scoped `overflow-x: auto` or responsive card-row views) > **T5** Design system / `@layer` / Tailwind v4 `@theme static` > **T6** Creative defaults > **T7** Generic defaults.

## Multi-Pass Responsive Engineering Protocol

| Pass | Phase | Core Action | Observable Target |
| :--- | :--- | :--- | :--- |
| **Pass 1** | **Viewport Stress Test** | Inspect layout behavior across `320px`, `375px`, `768px`, `1024px`, `1440px`, and `2560px` (plus `400%` zoom). | Overflow & Clipping Audit |
| **Pass 2** | **Fluid Clamp Generation** | Replace rigid stepped jumps with `clamp(minRem, preferredVw, maxRem)` (using `generateFluidClamp()` when present). | Fluid Scale Tokens |
| **Pass 3** | **Container Query Refactor** | Apply `container-type: inline-size` on component hosts and `@container (min-width: ...)` on internal grids. | Component Adaptability |
| **Pass 4** | **Touch Target Fortification** | Enforce `min-h-[44px] min-w-[44px]` or centered pseudo-element hit areas on touch controls and safe-area insets for sticky bottom bars. | Ergonomic Hit Targets |
| **Pass 5** | **Subgrid & Wrapping** | Apply `subgrid` row tracks, `flex-wrap` tag clusters, and `overflow-x: auto` wrappers around wide tables. | Aligned Presentation |

## Technical Architecture & Responsive Recipes

### 1. Fluid Typography Math & Container Query Card

Verify `src/design_intelligence/spatial_layout_engine.js` exists before calling `generateFluidClamp`; otherwise compute linear slope `(max - min) / (maxW - minW)` directly.

```javascript
const { generateFluidClamp } = require('../../src/design_intelligence/spatial_layout_engine');

// Fluid clamp from 320px (2rem) to 1280px (3.5rem)
const h1Size = generateFluidClamp(2.0, 3.5, 320, 1280);
// Result: clamp(2rem, 1.5000rem + 2.5000vw, 3.5rem)
```

```css
.dashboard-card-container {
  container-type: inline-size;
  container-name: card-grid;
}

.responsive-card {
  display: grid;
  grid-template-rows: subgrid;
  grid-row: span 3;
  padding: clamp(1rem, 0.8rem + 1cqi, 2rem);
}

@container card-grid (max-width: 30rem) {
  .responsive-card-header {
    flex-direction: column;
    align-items: flex-start;
    gap: 0.5rem;
  }
}
```

### 2. Touch Target Floor in Tailwind v4

```html
<button
  type="button"
  aria-label="Settings"
  className="relative p-2 rounded-[8px] hover:bg-[var(--surface-1)] focus-visible:outline-2 focus-visible:outline-offset-2 active:scale-[0.98] before:absolute before:inset-0 before:m-auto before:h-[44px] before:w-[44px]"
>
  <svg aria-hidden="true" className="w-5 h-5 text-[var(--text-primary)]" fill="none" viewBox="0 0 24 24" stroke="currentColor">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 6v6l4 2" />
  </svg>
</button>
```

## Capability-Aware Fallbacks & Failure Handling

- **Inconsistent media ratios (product catalogs / avatars):** Lock card media slots with explicit CSS `aspect-ratio` (e.g. `aspect-[4/3]` or `aspect-square`) plus `object-fit: cover` (or `object-fit: contain` for uncropped technical/packaged goods) and `width`/`height` attributes to prevent CLS and ragged card heights.
- **No-JS / progressive enhancement:** Keep core navigation (`<a href>`), disclosures (`<details><summary>`), and forms (`action`/`method`) operable without client JavaScript; layer JS enhancements progressively without blanking SSR/HTML content.
- **Tailwind v4 vs v3:** Check `package.json` and `references/domains/frontend/tailwind-v4-tokens.md`. Use Tailwind v4 native `@container` / `@sm:` variants when v4 is installed; use explicit CSS `@container` rules on v3.
- **Sticky element breaks:** If `position: sticky` stops sticking after an overflow fix, replace `overflow-x: hidden` with `overflow-x: clip`.
- **No browser:** Verify CSS `min-w-0`, `clamp()`, logical properties (`padding-inline`, `margin-inline`), and touch target sizing statically; report actual rendered `scrollWidth <= innerWidth` checks as `UNVERIFIED_NO_BROWSER`.

## Tribunal Verification & Guardrails

### Verification-Before-Completion (VBC)

1. Confirm zero unintended horizontal overflow at `320px` CSS width (and scoped `overflow-x: auto` on wide tables/code).
2. Confirm interactive controls meet `>= 44x44px` touch floor on coarse pointers and `>= 24x24px` WCAG 2.5.8 minimum everywhere.
3. Confirm headings/spacing `clamp()` formulas keep `rem` scaling for 200% zoom and reusable widgets use `@container` where parent widths vary.
4. Run `.agent/scripts/lint_runner.js` / `.agent/scripts/verify_all.js` and report concrete output without fabricating browser checks.
