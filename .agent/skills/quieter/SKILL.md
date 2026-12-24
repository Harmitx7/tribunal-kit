---
name: quieter
description: 'Tones down overly busy or loud UI by reducing accent saturation, softening borders into surface steps, calming display weight spikes, cutting ambient loops, and expanding whitespace.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - distill
  - swiss-design
  - baseline-ui
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'quieter'
  - 'tone-down-ui'
  - 'visual-restraint'
  - 'calm-interface'
---

# Quieter — Visual Restraint & De-escalation

Calms visually exhausting or over-decorated interfaces by reducing saturation, border clutter, typographic shouting, and ambient motion while keeping contrast and functional scan paths sharp.

## Precedence & Non-Activation

- **Protect T2/T4:** Never soften contrast below WCAG `4.5:1` (text) or `3:1` (functional boundaries/controls SC 1.4.11 unless clear adjacent cues establish the control). Do not inflate whitespace in dense enterprise/devtools consoles (`T4`) to the point of pushing key data off-screen.
- **Do NOT activate when:** The UI is already flat/timid and needs focal punch (`bolder`), or when structural clutter requires removing controls (`distill`).

## 5 Restraint Levers

1. **Palette Subjugation**
   - Restrict high-chroma color to **one primary action** and genuine semantic alerts. Demote secondary badges, icons, and accent borders to tinted neutrals (`oklch(0.93 0.008 240)` light / `oklch(0.22 0.01 240)` dark).
   - Replace multi-stop decorative gradients with calm solid or subtle surface-stepped neutrals.

2. **Surface Stepping Over Heavy Borders**
   - Replace thick or 100%-opacity black/white outlines with mild surface lightness steps (`ΔL ≈ 2–4%`) or low-alpha hairlines (`oklch(0 0 0 / 0.08)` light, `oklch(1 0 0 / 0.09)` dark) — verifying interactive inputs still pass SC 1.4.11 (`≥3:1` boundary or clear background contrast).

3. **De-escalate Typographic Spikes**
   - Pull ultra-heavy `800–900` weights down to `500–650` (`font-semibold`/`font-medium`) and trim excessive uppercase tracking/all-caps noise except tiny metadata labels.

4. **Silence Ambient Motion**
   - Remove infinite gradient shimmers, pulsing marketing badges, and idle bouncing icons. Keep transitions strictly user-triggered (`hover`/`focus`/`active`) and brief (`≤150ms`).

5. **Breathe With Purposeful Whitespace**
   - On marketing, settings, and reading flows, increase outer container padding and section rhythm by `25–40%` (`24px → 32px`). On dense tables/consoles, preserve row density and add breathing room only around top-level section breaks.

## Verification Criteria

- Primary CTA remains unmistakably distinct from secondary controls despite muted secondary chrome.
- Text and form-control boundaries remain WCAG 2.2 AA compliant (`4.5:1` text, `3:1` UI boundaries/focus rings).
- Zero unprompted continuous animations remain on static elements.
