---
name: impeccable
description: 'Establishes production-grade UI craft across optical typography, tabular numerals, OKLCH surface stepping, discrete @starting-style motion, 8px grids, and WCAG 2.2 AA target sizing.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - better-ui
  - better-colors
  - baseline-ui
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'impeccable'
  - 'ui-craft'
  - 'production-craft'
  - 'optical-polish'
---

# Impeccable — Production-Grade Frontend Craft

Synthesizes typography, perceptual color steps, compositor-safe transitions, spatial geometry, and accessibility into a single cohesive engineering bar.

## Precedence & Non-Activation

- **Precedence:** T1 Safety > T2 WCAG 2.2 AA (`≥4.5:1` / `≥3:1`, `≥24×24px` target size, reduced motion) > T3 User Brand > T4 App Utility & Density > T5 Repo Design System > T6 Craft Defaults.
- **Activate when:** Building or elevating customer-facing web apps, SaaS interfaces, or component libraries requiring high tactile and visual precision.
- **Do NOT activate when:** Writing native mobile (`building-native-ui` / `swiftui-expert`) or running isolated backend tasks.

## 4 Core Craft Pillars

1. **Optical Typography & Rhythm**
   - **Tracking by size:** Display headings (`≥32px`) use `-0.025em` to `-0.03em`; body (`14–16px`) uses neutral tracking; small caps/captions (`11–12px`) use `+0.01em` to `+0.04em`.
   - **Numeric alignment:** Apply `font-variant-numeric: tabular-nums` to KPIs, prices, timers, and table columns so digits never jitter horizontally.
   - **Line wrapping & measure:** Apply `text-wrap: balance` on multi-line headings, `text-wrap: pretty` (where supported) on prose, and cap prose blocks at `55–68ch`.

2. **OKLCH Surface Stepping & Adaptive Contrast**
   - Build elevation through subtle perceptual lightness steps (`ΔL ≈ 2–4%` between base canvas, card, and raised popover) + `1px` low-opacity hairlines rather than heavy murky shadows.
   - Target `≥7:1` for primary body copy where feasible and strictly `≥4.5:1` (`≥3:1` large text & meaningful UI boundaries) in both light and dark modes.

3. **Intentional, Compositor-Safe Motion**
   - Transitions exist only for spatial continuity, press feedback (`scale(0.97)` on `:active`), or state clarity.
   - **Duration ceiling:** Micro-feedback `≤160ms`; menus/popovers `≤220ms`; drawers/page changes `≤300ms`. Enter from `scale(0.96)` + `opacity: 0` anchored to trigger origin.
   - **Discrete DOM entry:** Use `@starting-style` + `transition-behavior: allow-discrete` for native popovers/dialogs entering from `display: none`, wrapped with `@media (prefers-reduced-motion: reduce)` fallback.

4. **Spatial Math, Portability & Target Ergonomics**
   - Align spacing to `4px`/`8px` increments (`4, 8, 12, 16, 24, 32, 48, 64px`); enforce concentric radii (`R_outer = R_inner + padding`).
   - Prefer left-aligned structural axes over generic centered cards on app workspaces; use `@container` queries so components adapt cleanly across narrow sidebars and full grids.
   - Enforce **WCAG 2.2 SC 2.5.8** minimum `24×24px` CSS clickable targets (`44×44px` on touch/mobile contexts).

## Failure Handling & Verification

- **No Browser / Static Review:** Audit CSS properties (`tabular-nums`, `text-wrap`, `@starting-style` fallback, `prefers-reduced-motion`, non-`all` transitions) and semantic markup. Mark rendered optical balance and live contrast `[UNVERIFIED — requires browser inspection]`.
- **Browser Support:** `@starting-style` degrades gracefully to instant appear in older engines — never block core visibility on entry animation completion.
- **Verify:** All interactive controls satisfy `≥24×24px` (or `44×44px` touch), numeric columns use `tabular-nums`, and zero arbitrary off-grid margins or raw un-tokenized colors sneak into new code.
