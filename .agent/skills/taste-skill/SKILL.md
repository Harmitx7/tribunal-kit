---
name: taste-skill
description: 'Enforces senior design judgment on typography scale/measure, 8px spatial alignment, tactile :active press feedback, subtle surface elevation, and domain-faithful color restraint.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - better-ui
  - impeccable
  - baseline-ui
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'taste-skill'
  - 'design-taste'
  - 'senior-ui-taste'
---

# Taste Skill — Senior Frontend Aesthetic Discipline

Distills practical craft standards that eliminate amateur visual friction across typography, spacing, depth, and tactile state responses.

## Precedence & Non-Activation

- **Precedence:** T1 Safety > T2 WCAG 2.2 AA (`4.5:1` text / `3:1` UI, keyboard focus, reduced motion) > T3 Explicit Brand Palette (if the user/brand specifies purple, neon, or 3D motifs, honor T3!) > T4 Task Density > T5 Repo Tokens > T6 Taste Defaults.
- **Activate when:** Raising baseline visual craft during UI generation or refactoring generic template screens.
- **Do NOT activate when:** Writing backend/CLI logic or overriding explicit T3 brand guidelines.

## 5 Practical Rules of Design Taste

1. **Reject Unmotivated AI Visual Clichés (Unless T3-Mandated)**
   - Skip default purple-to-indigo tech gradients, glowing neon card outlines, iridescent blobs, and repetitive 3-column Bento grids when the product domain suggests clearer editorial, industrial, or analytical framing.

2. **Typography Governs 80% of Perceived Quality**
   - Calibrate tracking and wrapping: `-0.025em` + `text-wrap: balance` on display titles (`≥28px`); `55–68ch` measure and `1.45–1.55` line-height on body prose; `font-variant-numeric: tabular-nums` on dynamic metrics and tables.

3. **Strict 8px / 4px Spatial Math**
   - Derive every padding, margin, and gap from `4px`/`8px` steps (`4, 8, 12, 16, 24, 32, 48, 64px`) and enforce concentric radii (`R_outer = R_inner + padding`). Replace arbitrary pixel nudges (`17px`, `13px`) with token spacing.

4. **Immediate Tactile Press Feedback**
   - Interactive controls respond cleanly to press (`transform: scale(0.97)` on `:active`, `100–160ms cubic-bezier(0.23, 1, 0.32, 1)`), with explicit property transitions (never `transition: all`) and `@media (prefers-reduced-motion: reduce)` bypass.

5. **Tonal Separation Over Heavy Lines**
   - Prefer mild surface lightness shifts (`ΔL ~2–4%`) + subtle `1px` borders (`oklch(0 0 0 / 0.08)` light, `oklch(1 0 0 / 0.09)` dark) over harsh `1px solid #000` boxes, while preserving `≥3:1` control boundary contrast (SC 1.4.11) on form inputs.

## Verification Criteria

- Zero arbitrary off-grid margins/paddings or raw un-tokenized colors where design tokens exist.
- Interactive controls implement distinct hover, `:focus-visible`, `:active`, and disabled states.
- Any static review notes rendered optical polish `[UNVERIFIED]` when no browser viewport was checked.
