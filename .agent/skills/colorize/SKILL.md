---
name: colorize
description: 'Selects intentional web color palettes using the 60-30-10 budget, domain-appropriate hue temperature, subtle neutral chroma tinting, and semantically aligned OKLCH status tokens.'
version: 1.0.0
last-updated: 2026-12-21
skills:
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
  - 'colorize'
  - 'color-palette'
  - '60-30-10-color'
  - 'semantic-status-colors'
---

# Colorize — Palette Strategy & Semantic Color Allocation

Use `colorize` to design cohesive, non-cliché color systems with disciplined visual restraint—deciding *where* color lives and *how much* chroma belongs on a screen. (For low-level gamut math and contrast formulas, pair with `better-colors`.)

## Scope & Non-Activation

- **Use for:** Selecting brand/accent/neutral palette ratios, enforcing the 60-30-10 visual budget, tinting neutrals to match palette temperature, harmonizing status tokens (success/warn/error/info), and fixing washed-out or rainbow-cluttered interfaces.
- **Do NOT use for:** Deep Relative Color Syntax / APCA luminance calculation (`better-colors`) or non-visual layout work (`ui-layout-and-composition-engineer`).

## Precedence (T1–T7)

**T1** Safety (unambiguous destructive/error states, non-hue redundancy) > **T2** WCAG 2.2 AA contrast (`4.5:1` text, `3.0:1` UI/1.4.11) > **T3** Existing brand hex/OKLCH palette (never discard a user's requested purple/violet brand color!) > **T4** Domain conventions (e.g. financial green/red delta clarity, syntax-highlighting legibility, dark cockpit vs light editorial) > **T5** Design system tokens (`@theme static`) > **T6** Anti-cliché palette rules > **T7** Generic defaults.

## 1. The 60-30-10 Color Allocation Budget

Color fails most often from over-saturation rather than bad hues:
- **60% Quiet Canvas & Surfaces:** Low-chroma tinted neutrals (`C: 0.003–0.012`), giving content space to breathe and protecting text contrast.
- **30% Structural Ink, Borders & Chrome:** Secondary surfaces, navigation rails, typography tiers, and hairline borders (`C: 0.008–0.025`).
- **10% Intentional Accent:** Primary CTAs, active navigation markers, selection highlights, and key data callouts (`C: 0.12–0.20`). Overusing accent color on every card header destroys focal priority.

## 2. Neutral Temperature Harmony

Never mix dead `#808080` un-tinted grays with warm cream backgrounds or cool slate accents:
- **Warm editorial / commerce:** Tint neutrals subtly toward amber/stone (`H: 55–85`, `C: 0.006–0.015`).
- **Cool developer / telemetry / finance:** Tint neutrals subtly toward slate/cyan (`H: 220–255`, `C: 0.006–0.016`).
- **True neutral / monochrome editorial:** Keep `C <= 0.003` so warm/cool photography sets the mood without clashing.

## 3. Harmonized Semantic Status Tokens

Status indicators should share consistent perceptual weight (matching `L` and balanced `C`) rather than jarring `#FF0000` / `#00FF00` primaries, and MUST always pair with an icon or text cue:

```css
:root {
  --status-success-fg: light-dark(oklch(0.42 0.14 150), oklch(0.78 0.14 150));
  --status-success-bg: light-dark(oklch(0.95 0.03 150), oklch(0.22 0.05 150));

  --status-warn-fg: light-dark(oklch(0.44 0.14 75), oklch(0.82 0.14 75));
  --status-warn-bg: light-dark(oklch(0.96 0.04 75), oklch(0.24 0.05 75));

  --status-danger-fg: light-dark(oklch(0.48 0.18 25), oklch(0.78 0.16 25));
  --status-danger-bg: light-dark(oklch(0.95 0.03 25), oklch(0.22 0.06 25));

  --status-info-fg: light-dark(oklch(0.44 0.14 240), oklch(0.78 0.13 240));
  --status-info-bg: light-dark(oklch(0.95 0.03 240), oklch(0.22 0.05 240));
}
```

*Amber/Yellow trap:* Yellow/amber text on white frequently fails `4.5:1`. Keep `--status-warn-fg` dark enough in light mode (`L <= 0.45`, shifted slightly toward warm ochre `H: 65–75`) or render warning text dark on a soft amber tint pill.

## 4. Anti-Cliché Guardrails (Subject to T3 Override)

- Do not default to purple/indigo (`#7c3aed`, `#6366f1`) or neon cyan-on-black cyber gradients when no brand palette is given. Choose domain-grounded palettes (deep forest & parchment, slate & signal orange, cobalt & warm bone, charcoal & copper).
- If the brand or existing repo specifies purple/violet (T3), **preserve it faithfully** and optimize its neutral pairing and contrast instead of overriding the user.

## Capability-Aware Fallbacks & Failure Handling

- **Tailwind v4 / CSS Variables:** Output semantic tokens (`--bg-canvas`, `--accent-primary`, `--status-danger-fg`) mapped cleanly to `@theme static` (`references/domains/frontend/tailwind-v4-tokens.md`), never hardcode raw hex strings across 20 components.
- **No browser:** Verify token contrast math via `better-colors` rules and report visual harmony/light-dark appearance as `[INFERRED]` / `UNVERIFIED_NO_BROWSER`.

## Verification Criteria

1. Accent chroma stays disciplined (~10% visual budget) so primary CTAs stand out clearly.
2. Neutrals share coherent hue temperature across surfaces, borders, and muted ink.
3. All status tokens pair foreground/background contrast (`>= 4.5:1`) with non-color cues.
4. No unrequested purple AI cliché defaults; existing brand colors (T3) remain intact.
