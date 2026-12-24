---
name: bolder
description: 'Amplifies overly timid or flat UI through measured contrast jumps, a single high-chroma accent, structural framing, and tactile press mechanics without breaking WCAG or app density.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - better-colors
  - impeccable
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'bolder'
  - 'more-punch'
  - 'increase-contrast'
  - 'visual-presence'
---

# Bolder — Calibrated Visual Presence & Contrast Amplification

Targeted intensity modifier for interfaces that read as washed-out, timid, or interchangeable. Amplifies *deliberately* along 2–3 axes rather than shouting across every element.

## Precedence & Non-Activation

- **Respect T2/T3/T4/T5:** Never sacrifice WCAG contrast (`4.5:1` text, `3:1` UI), brand palette (T3), or design-system tokens (T5). On dense enterprise screens or forms (T4), bold up **only** primary CTAs, active indicators, and key KPIs — never borders or body text.
- **Do NOT activate when:** The UI is already visually noisy or over-saturated (use `quieter` or `distill`), or when the brief requests calm clinical/editorial restraint.

## 5 Targeted Amplification Levers (Pick 2–3, Not All 5)

1. **Typographic Contrast Scaling**
   - Widen the ratio between display headlines and body copy (e.g., `1rem` body paired with `clamp(2.5rem, 5vw, 4.5rem)` display headline, ratio ≥2.5×).
   - Pair heavy display weights (`700–900` with `-0.03em` tracking) against crisp `400` body copy. Avoid bolding secondary labels so focal hierarchy holds.

2. **Single High-Chroma Accent (80/15/5 Rule)**
   - Introduce **one** distinctive domain-grounded accent — e.g., high-vis amber/orange (`oklch(0.68 0.22 40)`), cobalt (`oklch(0.45 0.28 260)`), or electric lime (`oklch(0.85 0.25 130)` with **dark** foreground text for contrast!).
   - Reserve it for primary CTA, active nav marker, and one hero anchor. Never flood cards or body copy with the accent.

3. **Crisp Structural Framing**
   - Replace faint low-contrast borders with decisive `1.5–2px solid var(--foreground)` outlines on key interactive frames (cards, primary buttons, callouts).
   - For brutalist/editorial directions only, pair with crisp solid offset shadows (`box-shadow: 4px 4px 0 var(--foreground)`). Skip offset shadows in sleek corporate or Apple-style UIs.

4. **Asymmetric Focal Anchoring**
   - Break centered 50/50 symmetry on marketing/hero sections: left-align headline copy (`col-span-7`) against an offset media/data frame (`col-span-5`), or let one featured metric break the row baseline.

5. **Tactile Press Feedback**
   - Pair bold offset buttons with a crisp `:active` press sink:
     ```css
     .btn-bold:active {
       transform: translate(2px, 2px);
       box-shadow: 2px 2px 0 var(--foreground);
     }
     ```
   - Transition only `transform` and `box-shadow` (`100–140ms ease-out`), never `transition: all`.

## Guardrails & Fallbacks

- **Contrast Trap:** Bright accents (lime, yellow, cyan) fail WCAG with white text; compute foreground luminance first and flip to dark ink (`oklch(0.18 0.01 260)`) whenever contrast `<4.5:1`.
- **No Browser Fallback:** Verify font-weight availability, hex/OKLCH token compliance, and `:active`/`:focus-visible` CSS rules statically; flag rendered visual weight and ink balance `[UNVERIFIED]`.

## Verification Criteria

- Named which 2–3 levers were applied and why (T4/T6 match).
- Only 1 primary high-chroma accent dominates per screen; body copy remains neutral and legible (`≥4.5:1`).
- Focus-visible indicator stays clearly distinct from thick structural borders (use `outline-offset: 2px`).
