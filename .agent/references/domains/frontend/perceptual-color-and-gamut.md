# Perceptual Color Science, Wide Gamut & Theme Consistency (L3 Reference)

> **Scope:** Deep on-demand reference for `better-colors`, `colorize`, `ui-design-system-engineer`, and `ui-accessibility-engineer`. Original Tribunal-kit technical prose (MIT).

## 1. Why OKLab / OKLCH Over HSL & RGB

HSL lightness (`L`) is not perceptually uniform: `hsl(60 100% 50%)` (yellow) appears far brighter than `hsl(240 100% 50%)` (blue), breaking automated ramp generation and dark-mode inversions.

- **OKLCH (`oklch(L C H / α)`):**
  - `L ∈ [0, 1]`: perceptual lightness — approximately uniform across hues, though lightness- and hue-dependent gamut boundaries mean constant `C` is **not** guaranteed to lie inside sRGB (e.g., blues near `H = 245` clip much earlier than mid-green/cyan at low `L`). Always verify actual gamut membership rather than trusting a chroma range alone.
  - `C ∈ [0, ~0.4]`: chroma (colorfulness). Use `0.00–0.03` for tinted neutrals; verify accent chroma programmatically against sRGB and Display-P3 before claiming gamut safety.
  - `H ∈ [0, 360)`: hue angle in degrees (`0–30` warm red/coral, `140–160` emerald/green, `235–265` cobalt/blue, `285–325` violet — only when T3 brand permits).
- **Relative Luminance Contrast (`WCAG 2.2`):** Always verify text/surface pairs via linearized sRGB relative luminance (`L_rel`), never by subtracting OKLCH `L` values alone. Use `ΔL >= 0.45` only as a rough drafting heuristic prior to exact contrast calculation.

## 2. Display-P3 Wide Gamut With Verified sRGB Fallbacks

Declare an exact hex/sRGB-safe fallback first (for legacy browsers that cannot parse `oklch()` — note that an unsupported value inside a custom property becomes invalid at computed-value time unless a valid fallback precedes it), then layer verified `oklch()` and Display-P3 values inside `@supports` (syntax parsing check) + `@media (color-gamut: p3)` (display capability check).

```css
:root {
  /* Legacy hex fallback (sRGB-verified; #0f68a2 vs #f6f9fc = 5.62:1 WCAG 2.2 AA) */
  --accent-bg: #0f68a2;
  --accent-fg: #f6f9fc;
}

@supports (color: oklch(0.5 0.12 245)) {
  :root {
    /* Verified in-sRGB OKLCH (linear sRGB min channel = +0.0049; 5.62:1 vs --accent-fg) */
    --accent-bg: oklch(0.50 0.12 245);
    --accent-fg: oklch(0.98 0.005 245);
  }

  @media (color-gamut: p3) {
    :root {
      /* Verified in-Display-P3 OKLCH (linear P3 min channel = +0.0040; 5.98:1 vs --accent-fg) */
      --accent-bg: oklch(0.48 0.15 245);
    }
  }
}
```

> **Parsing vs. Display Capability:** `@supports (color: oklch(...))` checks only CSS parser support, never physical screen gamut. Pair it with `@media (color-gamut: p3)` for wide-gamut accents and verify gamut membership with a color-space converter (avoiding assuming arbitrary chroma values are in gamut).

## 3. Channel-Agnostic `color-mix()` & State Derivation

Provide an explicit sRGB fallback before `color-mix()` when supporting older engines, and derive hover/active/wash states from semantic tokens in a perceptually controlled space (test resulting foreground contrast after mixing):

```css
.btn-accent {
  background: var(--accent-bg);
  color: var(--accent-fg);
}
.btn-accent:hover:not(:disabled) {
  background: #0c5686;
}
@supports (background: color-mix(in oklch, black, white)) {
  .btn-accent:hover:not(:disabled) {
    background: color-mix(in oklch, var(--accent-bg) 88%, #041827);
  }
  .btn-accent:active:not(:disabled) {
    background: color-mix(in oklch, var(--accent-bg) 78%, #041827);
  }
  .badge-accent-soft {
    background: color-mix(in oklch, var(--accent-bg) 14%, transparent);
    border: 1px solid color-mix(in oklch, var(--accent-bg) 32%, transparent);
  }
}
```

## 4. Three-Surface Status Contrast Triad

Every semantic status (`success`, `warning`, `danger`, `info`) requires three distinct surface roles — never reuse one mid-tone hex for both fills and inline text:

| Surface Role | Usage | Contrast Obligation |
| :--- | :--- | :--- |
| **Strong Fill** | Primary buttons, solid status badges | `fg` vs `bg` ≥ 4.5:1 (≥ 3:1 large text) |
| **Soft Surface** | Inline alerts, tinted callouts, row washes | `fg` (darkened in light / lightened in dark) vs blended soft surface ≥ 4.5:1 |
| **Subtle Border / Focus** | Control outline, focus ring | ≥ 3:1 vs adjacent outer surface (WCAG 1.4.11 unless independent visual cue present) |

## 5. Alpha Compositing, Translucency & `forced-colors`

- **Semi-transparent text, overlays, or borders** change effective contrast depending on whatever scrolls or animates behind them (gradients, photos, shaders). Verify worst-case luminance against both the *lightest* and *darkest* underlying backdrop, rather than assuming a universal opacity threshold guarantees legibility; provide a solid theme-aware fallback under `@media (prefers-reduced-transparency: reduce)`.
- **Dark-mode safety:** Never substitute `white` inside `prefers-reduced-transparency: reduce` overrides; always map to a theme-aware solid token (`var(--surface-overlay-solid)`).
- **Windows High Contrast (`forced-colors: active`):** System colors replace authored backgrounds and drop shadows. Add `border: 1px solid transparent` on elevated cards, popovers, and ghost buttons so boundaries remain legible when shadows vanish.

## 6. Chromatic Adaptation & Theme Polarity Consistency

- Preserve perceived contrast weight when switching light ↔ dark: pure `#000000` background + `#ffffff` text can cause halation for some readers on OLED displays. As a contextual design choice, consider deep tinted neutrals (e.g., `oklch(0.14 0.01 250)` / `#06090d`) with soft off-white text (`oklch(0.93 0.008 250)` / `#e4e8ed`, verified `16.21:1` WCAG contrast, both in sRGB gamut).
- Lower chroma slightly on saturated hues in dark mode where accents appear to vibrate against dark neutrals (exact reduction is hue- and surface-dependent).
- **APCA vs WCAG 2.2:** WCAG 2.2 AA (`4.5:1` / `3:1`) is a W3C technical recommendation — *not* by itself a law (actual legal obligations depend on jurisdiction, e.g., ADA/Section 508, EN 301 549/EAA). Treat APCA (`Lc`) solely as a supplementary, non-normative perceptual check for weight/font-size tuning — never let a passing APCA score waive a failing WCAG 2.2 AA ratio where AA is required.

## 7. Failure Modes & Verification Checklist

- Hardcoded hex tints bypassing semantic tokens → breaks dark mode and P3 consistency.
- Checking `color` against transparent `rgba()` without compositing over its actual backdrop.
- Relying on red/green hue shift alone for error/success without icon or text cue.
- Verify exact sRGB-composited WCAG contrast on all primary text, strong/soft status triads, and control boundaries; flag live backdrop-over-image contrast as `[UNVERIFIED_NO_BROWSER]` when no rendered viewport exists.
