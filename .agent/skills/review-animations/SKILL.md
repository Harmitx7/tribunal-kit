---
name: review-animations
description: 'Audits diffs and live UI transitions against ten craft, timing, easing, origin, interruptibility, GPU compositing, passive-scroll, and accessibility gates with tiered PASS/WARN/BLOCK findings.'
version: 1.0.0
last-updated: 2026-12-21
trigger:
  - 'review animations'
  - 'audit motion'
  - 'animation review'
  - 'motion audit'
  - 'review transition'
references:
  - references/domains/motion/motion-performance.md
---

# Animation & Interaction Craft Review

Read-only audit discipline for reviewing CSS transitions, Web Animations, Motion/Framer Motion, Spring, and GSAP diffs. Default posture is skeptical: an animation that "runs without errors" but lags, pops from the wrong origin, fires on keyboard power-paths, or drops frames is a finding.

## Scope & Activation Boundaries

- **Activate when:** Reviewing a PR/diff, inspecting sluggish or jarring UI motion, auditing accessibility (`prefers-reduced-motion`), or evaluating compositor safety across interactive components.
- **Do NOT activate when:** Authoring new animations from scratch without a review target, or tuning WebGPU compute/fragment shaders (`webgpu-performance`).

## The Ten Audit Gates

Every animated interaction in scope is scored against all ten gates:

1. **Purpose Gate:** Must explain spatial origin, confirm state change, preserve continuity, or prevent jarring unmount pops. Pure decoration on high-frequency workflows is a `BLOCK`.
2. **Frequency Gate:**
   - 100+/day or keyboard-initiated shortcuts (command palette navigation, row selection, focus ring jumps): **0ms / no animation**.
   - Tens/day (dropdowns, tabs, accordions): subtle, snappy (`120ms–200ms`).
   - Occasional (modals, drawers, route reveals): standard (`180ms–280ms`).
   - Rare/onboarding: expressive motion allowed if interruptible and reduced-motion-safe.
3. **Easing Gate:** Entering/exiting UI uses `ease-out` or crisp custom cubic-bezier (e.g. `cubic-bezier(0.22, 1, 0.36, 1)`). Using `ease-in` for UI entrances delays feedback during the exact frame the user watches — `BLOCK`.
4. **Duration Gate:** Micro-interactions stay ≤`220ms`; UI overlays/drawers stay ≤`300ms`. Exceeding `300ms` on functional UI requires explicit justification.
5. **Origin & Mass Gate:** Popovers, menus, and tooltips anchor `transform-origin` to their trigger (never generic center). Never scale from `0` — start at `scale(0.92–0.97)` paired with `opacity: 0` (centered modals exempt from trigger origin, still avoid `scale(0)`).
6. **Interruptibility Gate:** Rapidly toggled controls, toasts, and drags must retarget smoothly from current velocity/position (CSS transitions, springs, or GSAP `overwrite: 'auto'`). Keyframes restarting from `0%` on toggle are a `WARN`/`BLOCK`.
7. **Compositor Gate:** Only `transform` and `opacity` on hot frames. Animating `width`, `height`, `top`, `left`, `margin`, `padding`, or large-area `blur()` triggers layout/paint thrash — `BLOCK`.
8. **Cleanup & Listener Gate:** Verify active timers, `requestAnimationFrame` loops, GSAP contexts (`ctx.revert()`/`mm.revert()`), and permanent `will-change` flags are cleaned up. Verify `wheel`/`touchstart`/`touchmove` observation listeners pass `{ passive: true }` and never call `preventDefault()` on normal scroll.
9. **Accessibility & Input Gate:** `prefers-reduced-motion: reduce` must swap translation/scale/parallax for instant settle or gentle opacity-only crossfade. Hover motion must be gated inside `@media (hover: hover) and (pointer: fine)` so touch taps never get sticky hover states.
10. **Asymmetry & Cohesion Gate:** Presses/holds/destructive confirms feel deliberate while releases/dismissals snap faster (typically 70–85% of enter duration). Curves and tone match product personality (enterprise tools stay restrained; no bouncy overshoot on financial tables).

## Quick Timing Reference

| Interaction | Enter | Exit | Recommended Curve |
| :--- | :--- | :--- | :--- |
| Active press (`:active`) | `80ms–120ms` | `100ms–140ms` | `ease-out` / snappy spring |
| Tooltip / popover / menu | `120ms–180ms` | `100ms–140ms` | `cubic-bezier(0.22, 1, 0.36, 1)` |
| Drawer / modal / sheet | `200ms–280ms` | `150ms–220ms` | `cubic-bezier(0.16, 1, 0.3, 1)` |
| Toast enter / swipe-out | `180ms–240ms` | `140ms–180ms` | Interruptible spring or `ease-out` |

## Remediation Hierarchy

When reporting fixes, prefer the least invasive solution that fixes the root cause:
1. Remove unnecessary animation (especially on keyboard/high-frequency actions).
2. Convert layout/paint animation to `transform`/`opacity` or FLIP.
3. Fix duration, easing curve, `transform-origin`, or interruptibility.
4. Add missing `prefers-reduced-motion`, hover media query, passive listener, or teardown cleanup.

## Reporting Format & Failure Handling

Report each finding with exact `file:line`, gate number, severity (`BLOCK` | `WARN` | `INFO`), certainty (`[OBSERVED]` | `[INFERRED]` | `[UNVERIFIED]`), and concrete patch suggestion. Do not mark a diff `PASS` if any `BLOCK` gate fails or if visual/runtime timing was not verified when browser tooling is available.

If no runtime browser/DevTools trace is available in the environment, explicitly classify frame-rate assertions as `[INFERRED]` from static CSS/JS inspection and recommend a 4× CPU-throttled Performance trace before final sign-off.
