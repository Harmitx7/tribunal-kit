---
name: ui-ux-pro-max
description: 'Directs high-craft web UI architecture using Display-P3 OKLCH palettes, stepped dark-mode neutral lightness, fluid clamp() typography scales, layered occlusion shadows, asymmetric compositions, and full 5-state control styling.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - ui-reasoning-engine
  - product-aware-heuristics
  - frontend-design
  - web-design-guidelines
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
  - 'ui-ux-pro-max'
  - 'high-craft-ui'
  - 'display-p3-ui'
---

# UI/UX Pro Max — High-Craft Web Design Engineering

Use `ui-ux-pro-max` when building flagship web surfaces that demand deliberate visual identity, crisp typographic hierarchy, wide-gamut OKLCH surface depth, and complete interactive states—without falling back to generic AI boilerplate.

## Scope & Non-Activation

- **Use for:** High-craft marketing pages, flagship product launches, editorial workspaces, and bespoke design-system makeovers on the web.
- **Do NOT use for:** Low-level native iOS/Android apps (`building-native-ui`, `swiftui-expert`), raw functional CRUD tables where extreme compactness outweighs expressive asymmetry (`T4`), or quick one-file spacing cleanups (`baseline-ui`).

## Precedence (T1–T7) — Override Rules

Apply creative rules strictly beneath higher-priority invariants:
**T1** Safety & data clarity > **T2** WCAG 2.2 AA contrast (`4.5:1` / `3.0:1`), keyboard focus rings, `prefers-reduced-motion` > **T3** Explicit user/brand directives (if the user or existing brand mandates purple, Inter, or a split hero, **keep it and elevate its craft**!) > **T4** Functional product scope (dense enterprise cockpits need predictable scannability over artistic asymmetry) > **T5** Design system / Tailwind v4 `@theme static` tokens > **T6** Anti-cliché heuristics below > **T7** Generic defaults.

## 1. Anti-Cliché Creative Defaults (T6 Only)

When no brand system (T3) or dense-utility constraint (T4) dictates otherwise:
- **Color character:** Skip default generic violet/purple gradients; ground surfaces in tinted neutrals paired with purposeful accents (e.g., obsidian + signal amber/orange, cool slate + electric cyan, warm bone + forest emerald).
- **Typography voice:** Pair a distinct display voice (verified in project fonts or clean editorial serif/grotesk) with an effortless body face—never mix competing novelty fonts.
- **Hero & grid rhythm:** Avoid repetitive cookie-cutter 50/50 left-text/right-illustration heroes and identical 3-box bento grids; use asymmetric ratios (`7:5`, `8:4`), typographic scale contrast, or subtle paper/film grain over flat radial mesh blobs.
- **Restrained translucency:** Reserve `backdrop-filter` blur for floating overlays, sticky nav bars, and command palettes—never blur-wash primary data cards where contrast suffers.

## 2. OKLCH & Display-P3 Surface Architecture

```css
:root {
  --bg-base: oklch(0.11 0.008 240);
  --bg-surface: oklch(0.15 0.010 240);
  --bg-raised: oklch(0.19 0.012 240);
  --border-subtle: oklch(1 0 0 / 0.09);
  --text-main: oklch(0.95 0.006 240);
  --text-muted: oklch(0.71 0.012 240);
  --color-accent: oklch(0.67 0.19 235);
  --color-accent-hover: oklch(from var(--color-accent) calc(l - 0.07) c h);
}
```

- Step dark surfaces by ~`0.04` OKLCH Lightness (`0.11 -> 0.15 -> 0.19`) with `8–12%` luminous hairline borders rather than heavy black drop shadows.
- On saturated Display-P3 accents (`C: 0.18–0.26`), verify fallback behavior in sRGB and check exact WCAG 2.2 relative luminance on button/badge text pairs.

## 3. Fluid Type Scale & Reading Measure

| Role | Fluid Size | Weight | Line-Height | Tracking |
| :--- | :--- | :--- | :--- | :--- |
| `--text-hero` | `clamp(2.5rem, 1.5rem + 4.5vw, 4.5rem)` | `700–800` | `0.98–1.05` | `-0.035em` |
| `--text-h1` | `clamp(2rem, 1.4rem + 2.5vw, 3rem)` | `700` | `1.08–1.15` | `-0.025em` |
| `--text-h2` | `clamp(1.5rem, 1.2rem + 1.4vw, 2rem)` | `600` | `1.18` | `-0.02em` |
| `--text-body` | `1rem` | `400` | `1.55–1.6` | `0` |
| `--text-sm` | `0.875rem` | `400–500` | `1.45` | `0` |

Apply `text-wrap: balance` on headings, `max-width: 65ch` on prose blocks, and `tabular-nums` on metrics/prices.

## 4. Layered Depth & Complete Interactive States

- **Light-mode occlusion:** Combine a tight contact shadow + soft medium key shadow + crisp subtle perimeter hairline rather than one blurry shadow.
- **Full 5-state coverage:** Every interactive element MUST style `default`, `hover`, `:focus-visible` (`>= 3:1` outline), `active` (`scale(0.98)`), and `disabled` (reduced opacity + non-clickable cursor), plus loading/empty states for async containers.
- **Motion discipline:** Animate `transform` and `opacity` only (`cubic-bezier(0.22, 1, 0.36, 1)` or spring physics), never `transition: all`, and honor `prefers-reduced-motion`.

## Capability-Aware Fallbacks & Failure Handling

- **Missing custom webfonts / offline env:** Fall back cleanly to verified repo fonts or `system-ui` / `Georgia` stacks without inventing broken CDN links.
- **No browser:** Run lint/typecheck/build (`lint_runner.js`, `verify_all.js`), audit contrast math and state selectors statically, and report rendered aesthetics as `UNVERIFIED_NO_BROWSER` rather than claiming visual quality pass.

## Verification Criteria

1. T1–T5 constraints (safety, WCAG 2.2 AA contrast & focus, brand truth, functional density, design system tokens) remain unbroken by T6 styling choices.
2. Every control implements `hover`, `focus-visible`, `active`, and `disabled`; async views include loading/empty/error states.
3. No `transition: all`, no sub-4.5:1 muted text, no `320px` overflow, and `prefers-reduced-motion` is respected.
4. Build/lint verification passes with concrete command evidence.
