---
name: delight
description: 'Adds restrained, tactile micro-delight moments (copy checkmarks, drag lift, milestone bursts, shortcut keycaps, thoughtful empty states) gated by frequency and reduced-motion.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - micro-interaction
  - accessible-animation
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'delight'
  - 'micro-delight'
  - 'tactile-feedback'
  - 'empty-state-polish'
---

# Delight — Purposeful Micro-Moments of Craft

Elevates key user moments with lightweight, tactile feedback **without slowing frequent workflows, breaking calm utility, or triggering vestibular discomfort.**

## Precedence & Non-Activation

- **Precedence:** T2 (`prefers-reduced-motion: reduce`, WCAG contrast) and T4 (high-frequency operator speed) beat delight.
- **Do NOT add celebratory delight to:** Error/data-loss screens, destructive confirmations, medical/financial warnings, or keyboard actions repeated 100+ times/day.

## 5 Micro-Delight Patterns (With Restraint Gates)

1. **Morphing State Checkmark (Copy / Save)**
   - Swap icon/label into a check icon with a brief transform (`scale(1.12) → 1`, `160–180ms cubic-bezier(0.23, 1, 0.32, 1)`), hold `~1500ms`, then reset cleanly.
   - Always mirror status in an `aria-live="polite"` region (`"Copied link"`) for screen readers. Clear timers on unmount.

2. **Milestone Particle Burst (Rare Events Only)**
   - Restrict to first-time or high-value completions (onboarding finish, published release).
   - Cap at ≤12 lightweight CSS/canvas particles anchored to the triggering button; auto-dispose DOM/RAF on completion; skip entirely under `prefers-reduced-motion: reduce`.

3. **Tactile Drag & Reorder Lift**
   - While dragging: slight elevation shadow, `scale(1.02)`, optional subtle tilt (`1–2deg` on pointer drag only — skip tilt for keyboard reorder). Always pair drag-and-drop with keyboard reorder alternatives (`Space`/Arrow keys).

4. **Characterful Empty States**
   - Replace bare `"No data"` text with a calm visual mark, concise domain-appropriate copy (1–2 short lines, never forced jokes in serious B2B errors), and a clear primary CTA to create or import the first item.

5. **Interactive Keyboard Shortcut Hints**
   - Surface compact keycaps (`⌘K` / `Ctrl+K`) matching the detected OS platform (never show `⌘` exclusively to Windows users) inside command triggers or tooltips, with a subtle `translateY(1px)` press cue when activated.

## Failure Handling & Verification

- **No Browser / Static Check:** Confirm compositor-only properties (`transform`, `opacity`), timer cleanup on unmount, `prefers-reduced-motion` guard, and `aria-live` announcements. Mark visual timing feel `[UNVERIFIED]`.
- **Verify:** Each added delight moment corresponds to an occasional/rare or feedback-critical trigger, incurs zero CLS, and degrades cleanly to instant clear state feedback when motion is disabled.
