---
name: better-colors
description: 'Engineers perceptually uniform OKLCH color tokens, CSS Relative Color Syntax ramps, Display P3 gamut boundaries, dark-mode chroma desaturation, and exact WCAG 2.2 luminance plus complementary APCA contrast verification.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - colorize
  - baseline-ui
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
  - 'better-colors'
  - 'oklch'
  - 'color-contrast'
  - 'relative-color-syntax'
---

# Better Colors — OKLCH Color Science & Contrast Verification

Use `better-colors` to build perceptually uniform color scales, safe wide-gamut tokens, adaptive light/dark surfaces, and mathematically verified contrast pairs.

## Scope & Non-Activation

- **Use for:** OKLCH palette engineering, CSS Relative Color Syntax (`oklch(from ...)`), `light-dark()` tokens, Display P3 gamut checks, dark-mode chroma calibration, and WCAG 2.2 / APCA contrast audits.
- **Do NOT use for:** Brand mood-board selection or art-direction narratives (`ui-creative-direction-engineer`), layout/spacing fixes (`ui-layout-and-composition-engineer`), or typography hierarchy (`better-typography`).

## Precedence (T1–T7)

**T1** Safety (never hide destructive warnings or convey status by hue alone) > **T2** WCAG 2.2 AA contrast (`4.5:1` normal text, `3.0:1` large text & essential 1.4.11 UI boundaries, `forced-colors` support) > **T3** Explicit user/brand colors (preserve brand hue even if it is violet/purple!) > **T4** Domain utility (distinct data-viz hues safe for CVD) > **T5** Design system / `@layer` / Tailwind v4 `@theme static` tokens > **T6** Creative defaults > **T7** Generic defaults.

## 1. OKLCH Over HSL / RGB

In HSL, yellow (`hsl(60 100% 50%)`) has dramatically higher luminance than blue (`hsl(240 100% 50%)`) despite sharing `L = 50%`, and lightening blue shifts hue toward magenta/violet. OKLCH separates perceptual **Lightness** (`L`: `0`–`1`), **Chroma** (`C`: `0` neutral up to ~`0.37` peak; typical UI `0.005–0.22`), and **Hue** (`H`: `0–360deg`):
- Changing `L` produces predictable step intervals across hues.
- Subtle brand-tinted neutrals (`C: 0.005–0.02`) harmonize surfaces without flat sterile grays.
- Display P3 colors unlock higher chroma on modern screens, but always pair extreme chroma values with sRGB-safe fallbacks or CSS gamut mapping verification so colors do not clip unpredictably.

## 2. Token Architecture & CSS Relative Color Syntax

```css
:root {
  color-scheme: light dark;

  /* Example neutral-teal anchor — replace hue with T3 brand truth */
  --brand-base: oklch(0.52 0.14 210);
  --brand-hover: oklch(from var(--brand-base) calc(l - 0.07) c h);
  --brand-active: oklch(from var(--brand-base) calc(l - 0.12) c h);
  --brand-subtle: oklch(from var(--brand-base) 0.95 0.03 h);

  /* Tinted light/dark surfaces and text */
  --bg-canvas: light-dark(oklch(0.985 0.004 210), oklch(0.145 0.012 210));
  --bg-raised: light-dark(oklch(0.96 0.006 210), oklch(0.19 0.014 210));
  --text-primary: light-dark(oklch(0.20 0.015 210), oklch(0.95 0.008 210));
  --text-muted: light-dark(oklch(0.45 0.015 210), oklch(0.72 0.012 210));
  --border-subtle: light-dark(oklch(0.87 0.010 210), oklch(0.28 0.014 210));
  /* Essential input/control boundary: stronger contrast for WCAG 1.4.11 */
  --border-control: light-dark(oklch(0.55 0.014 210), oklch(0.58 0.016 210));
}

@media (prefers-contrast: more) {
  :root {
    --text-muted: light-dark(oklch(0.28 0.015 210), oklch(0.88 0.008 210));
    --border-subtle: light-dark(oklch(0.45 0.015 210), oklch(0.72 0.012 210));
  }
}
```

For Tailwind v4 projects, expose semantic color tokens inside `@theme static` so utility classes and raw `var()` references resolve consistently across cascade layers (`references/domains/frontend/tailwind-v4-tokens.md`).

## 3. Contrast Verification: Authoritative WCAG 2.2 vs Heuristics

- **Authoritative audit metric (WCAG 2.2):** Compute sRGB **relative luminance** contrast ratio `(L1 + 0.05) / (L2 + 0.05)`:
  - Normal text (`< 24px` or `< 18.66px` bold): **`>= 4.5:1`**
  - Large text (`>= 24px` or `>= 18.66px` bold): **`>= 3.0:1`**
  - UI components, focus rings, icons, and essential input boundaries (WCAG 1.4.11): **`>= 3.0:1`** against adjacent color (*exception:* decorative card dividers not needed to identify an interactive control or state).
- **Quick OKLCH drafting heuristic:** `|ΔL| >= 0.45` (e.g., text `L <= 0.45` on `L ≈ 0.98` light canvas, or text `L >= 0.72` on `L ≈ 0.14` dark canvas) helps *draft* candidates quickly, **but NEVER replaces exact relative luminance calculation**—mid-chroma blues/greens/yellows shift real luminance nonlinearly.
- **Complementary perceptual metric (APCA):** When evaluating dark-mode legibility or small-weight display copy, APCA `Lc` (e.g. `|Lc| >= 75` body text, `|Lc| >= 60` large headings/UI) helps catch harsh halation that WCAG 2.2 misses. Treat APCA as supplemental; WCAG 2.2 AA remains the compliance gate.

## 4. Dark Mode & Color-Vision Safety

- **Avoid harsh raw `#000000` with `#FFFFFF` text** for reading-heavy apps (halation/astigmatism blur); prefer deep tinted neutrals (`oklch(0.14–0.16 0.012 H)`) and off-white ink (`oklch(0.93–0.96 0.008 H)`). True `#000` is fine only when explicitly required for OLED power savings or media theater views (T3/T4).
- **Desaturate accents in dark mode:** Trim chroma by ~20–30% (e.g., `C: 0.20` -> `0.13–0.15`) to stop chromatic vibration on dark cards.
- **Step elevation by lightness, not shadow:** On dark backgrounds raise surfaces by `+0.035–0.05` `L` per layer plus `8–12%` alpha hairline borders.
- **Never encode meaning by color alone:** Pair status colors with icon/shape/text labels for deuteranopia/protanopia users and `@media (forced-colors: active)` (`Canvas`, `CanvasText`, `Highlight`).

## Capability-Aware Fallbacks & Failure Handling

- **Older browser targets / Tailwind v3:** Provide sRGB hex fallback variables before `oklch()` / `oklch(from ...)` declarations, or wrap relative color overrides in `@supports (color: oklch(from white l c h))`.
- **No color-conversion CLI / browser:** Flag estimated contrast ratios as `[INFERRED]` and explicitly list the exact hex/OKLCH pairs needing programmatic luminance verification before release.
- **Out-of-gamut clipping:** If vibrant `oklch()` looks washed out or shifts hue in sRGB exports, reduce `C` until the sRGB channel values fall inside `[0, 1]` rather than letting browsers naively clamp channels.

## Verification Criteria

1. Foreground/background pairs pass exact WCAG 2.2 relative luminance ratios (`4.5:1` / `3.0:1`), not only `ΔL` estimation.
2. Essential input borders, focus indicators, and interactive states pass 1.4.11 (`3.0:1`), while decorative dividers are clearly distinguished.
3. Dark mode reduces accent chroma and steps surface lightness cleanly without halation.
4. No status state depends solely on hue; `prefers-contrast: more` and `forced-colors` preserve legibility.

See `references/domains/frontend/perceptual-color-and-gamut.md` for Display-P3 gamut mapping, 3-surface status contrast triads, `color-mix()` state derivation, and alpha compositing invariants.
