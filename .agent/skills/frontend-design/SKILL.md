---
name: frontend-design
description: 'Translates design specifications into production frontend code with semantic HTML, OKLCH relative color tokens, 8px grid/nested-radius math, container queries, APCA/WCAG contrast, and full interactive state coverage.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - baseline-ui
  - better-colors
  - better-ui
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'frontend-design'
  - 'build-ui'
  - 'design-to-code'
  - 'oklch-tokens'
  - 'spatial-grid'
---

# Frontend Design — Production Craft, Spacing Math & Color Science

Converts design intent and Design Decision Records into accessible, responsive, token-driven HTML/CSS/component code with zero placeholder copy and complete interactive states.

## Precedence (T1–T7)

1. **T1 Safety** (escaped rendering, safe URL schemes, zero fabricated proof/metrics).
2. **T2 Accessibility** (semantic HTML, keyboard operation, WCAG 2.2 AA contrast `4.5:1` / `3:1` UI, SC 2.5.8 `≥24×24px` target / `44px` touch, `prefers-reduced-motion`).
3. **T3 Explicit User/Brand Brief** & **T4 Product Utility/Density** (e.g., dense SaaS table != spacious editorial landing page).
4. **T5 Established Design System / `@layer` / Tailwind v4 `@theme static`** (reuse repo tokens before inventing new ones).
5. **T6 Creative Direction** & **T7 Generic Defaults**.

## Activation Boundaries

- **Activate when:** Implementing web components, pages, layouts, token stylesheets, and interactive UI states from a spec, prompt, or DDR.
- **Do NOT activate when:** Writing backend APIs/DB schemas, building native iOS/Android views (`swiftui-expert` / `building-native-ui`), or conducting read-only UI critiques without code changes (`critique`).

## 1. OKLCH Tokens & Relative Color Syntax

Derive hover/active states perceptually from base tokens instead of scattering raw hex codes (provide static fallback values if targeting legacy browsers without Relative Color Syntax):

```css
:root {
  --color-primary: oklch(54% 0.19 250);
  --color-primary-hover: oklch(46% 0.19 250); /* fallback */
  --color-primary-active: oklch(40% 0.19 250);
  --bg-surface: oklch(99% 0.003 250);
  --bg-surface-raised: oklch(96% 0.005 250);
  --text-main: oklch(18% 0.015 250);
  --text-muted: oklch(45% 0.015 250);
  --border-subtle: oklch(0% 0 0 / 0.1);
}

@supports (color: oklch(from red l c h)) {
  :root {
    --color-primary-hover: oklch(from var(--color-primary) calc(l - 0.08) c h);
    --color-primary-active: oklch(from var(--color-primary) calc(l - 0.12) c h);
  }
}

[data-theme='dark'] {
  --bg-surface: oklch(14% 0.008 250);
  --bg-surface-raised: oklch(19% 0.01 250);
  --text-main: oklch(94% 0.005 250);
  --text-muted: oklch(72% 0.012 250);
  --border-subtle: oklch(100% 0 0 / 0.1);
}
```

## 2. Spatial Grid Math & Concentric Radii

- **8px base grid (4px micro-steps for icons/dense badges):** `4, 8, 12, 16, 24, 32, 48, 64px`. Never emit arbitrary off-grid values (`margin-top: 17px`) without an optical-alignment comment.
- **Concentric radius invariant:** `outer_radius = inner_radius + padding_inner`. Example: `16px` padding + `8px` inner media/button → `24px` container radius. Clamp inner radius to `max(0, outer_radius - padding)`.
- **Container queries for reusable components:** Prefer `@container` over viewport `@media` on modular cards/panels so components adapt inside sidebars, drawers, or wide grids alike:
  ```css
  .panel-host {
    container-type: inline-size;
    container-name: panel;
  }
  @container panel (min-width: 450px) {
    .panel-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 1rem;
    }
  }
  ```

## 3. Contrast Calibration (WCAG 2.2 AA + APCA Targets)

- **WCAG 2.2 AA floor (normative):** Normal text `≥4.5:1`; large text (`≥24px` or `≥19px` bold) and meaningful UI boundaries/icons `≥3:1` (SC 1.4.11; decorative/inactive disabled cues exempt).
- **APCA perceptual targets (advisory):** Body text `Lc ≥ 75`, large display headings `Lc ≥ 60`, secondary labels `Lc ≥ 45–60`. When APCA and WCAG disagree (especially dark mode white-on-saturated buttons), pick the ink meeting **both** or document the trade-off.

## 4. Semantic HTML & Complete 5-State Matrix

- Use `<button>`, `<a href>`, `<label for>`, `<nav>`, `<main>`, `<header>`, `<section>`, `<table>` with `<th>` — never clickable `<div>`s.
- Implement every interactive control across **default, `:hover`, `:focus-visible`, `:active`, and `disabled`**, plus **loading, empty, and error** states for async views.
- Enforce `font-variant-numeric: tabular-nums` on dynamic/columnar numbers, `min-w-0` inside flex/grid items to prevent overflow, explicit `aspect-ratio` on media (zero CLS), and real domain copy (no `Lorem ipsum` or invented user counts).

## Failure Handling & Capability Fallbacks

- **Brownfield / Tailwind v4:** Respect existing `@layer` order and `@theme static` tokens; consult `references/domains/frontend/tailwind-v4-tokens.md` and `references/domains/frontend/accessibility-apg.md` when needed.
- **No Browser / Static Execution:** Run typecheck/lint/build and inspect CSS tokens/states statically. Report live contrast, responsive reflow, CLS, and visual alignment as `[UNVERIFIED — requires rendered browser]`.

## Verification Criteria

- All referenced packages/icons exist in `package.json`.
- Zero clickable non-semantic divs, zero raw hex overrides when tokens exist, zero `transition: all`, zero missing `:focus-visible` outlines.
- Every state (default, hover, focus-visible, active, disabled/loading/empty/error) and `prefers-reduced-motion` is accounted for.
- For creative direction presets before coding, see `references/domains/frontend/creative-direction-systems.md`.
