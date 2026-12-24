---
name: soft-skill
description: 'Shapes calm, editorial-luxury web surfaces using multi-layered low-opacity ambient elevation, generous breathing room, subdued monochrome OKLCH steps, and gentle ease-out motion.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - taste-skill
  - progressive-blur
  - impeccable
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'soft-skill'
  - 'soft-minimal'
  - 'ambient-depth'
  - 'quiet-luxury-ui'
---

# Soft Skill — Ambient Depth, Breathing Room & Subdued Surfaces

Crafts calm, spacious interfaces using gentle tonal separation, multi-stop ambient lighting, and unhurried ease-out transitions.

## Precedence & Non-Activation

- **Precedence:** T2 Accessibility (`≥4.5:1` text contrast, `≥3:1` control boundaries SC 1.4.11, visible `:focus-visible`, `prefers-reduced-motion`) overrides subtle contrast aesthetics. Do NOT wash out form input borders until fields become invisible.
- **Do NOT activate when:** Building high-density trading/monitoring tables, CLI/terminal tools (`product-aware-heuristics`), or crisp Swiss rule-based grids (`swiss-design`).

## 4 Soft Minimalism Rules

1. **Multi-Layered Ambient Elevation (With Dark-Mode Hairline Swap)**
   - Replace heavy single-layer drop shadows with low-alpha stacked shadows in light mode, and switch to `1px` top/outer luminous hairlines + surface lightness steps (`ΔL ≈ 3–4%`) in dark mode:
     ```css
     .soft-surface {
       background: var(--surface-card, oklch(0.99 0.003 240));
       border: 1px solid oklch(0 0 0 / 0.07);
       box-shadow:
         0 1px 2px oklch(0 0 0 / 0.03),
         0 8px 20px oklch(0 0 0 / 0.04),
         0 24px 48px -8px oklch(0 0 0 / 0.05);
     }
     [data-theme='dark'] .soft-surface {
       background: var(--surface-card, oklch(0.18 0.01 240));
       border-color: oklch(1 0 0 / 0.09);
       box-shadow:
         inset 0 1px 0 oklch(1 0 0 / 0.07),
         0 12px 32px -8px oklch(0 0 0 / 0.4);
     }
     ```

2. **Generous Spatial Cadence**
   - Step card and section padding up `1.25×–1.5×` (`24px → 32–36px` cards, `48px → 64–80px` section gaps) on editorial/marketing/consumer flows while staying aligned to the `8px` grid.

3. **Subdued Low-Chroma OKLCH Harmonies**
   - Anchor surfaces and secondary chrome in tinted low-chroma neutrals (`c ≤ 0.015`, e.g., warm stone or cool slate `oklch(0.97 0.005 240)` canvas + `oklch(0.20 0.012 240)` ink), letting photography or a single restrained accent carry focal weight.

4. **Unhurried Ease-Out Transitions**
   - Use `220–260ms cubic-bezier(0.16, 1, 0.3, 1)` on explicit properties (`transform`, `opacity`, `background-color`, `border-color`) — never `transition: all`, and honor `prefers-reduced-motion: reduce`.

## Verification Criteria

- Inputs, buttons, and cards remain unmistakably distinguishable (passing SC 1.4.11 `3:1` control boundary or clear tonal contrast) in both light and dark modes.
- Dark mode swaps black ambient shadows for subtle top-edge light and surface lightness stepping.
- Mark live visual softness/contrast `[UNVERIFIED]` if no rendered browser viewport was inspected.
