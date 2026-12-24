---
name: fixing-motion-performance
description: 'Diagnose and remediate animation jank, dropped frames, read/write DOM thrash, transition: all bloat, and GPU layer saturation via DevTools traces and compositor-safe refactors.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - 60fps-animation
  - motion-engineering
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
inputs:
  task: 'string'
  target_file: 'string'
outputs:
  result: 'string'
  verification_status: 'boolean'
trigger:
  - 'animation jank'
  - 'motion performance'
  - 'dropped frames'
  - 'fix animation lag'
  - 'transition all'
references:
  - references/domains/motion/motion-performance.md
---

# Fixing Motion Performance — Jank Diagnosis & Remediation

Use this skill when existing animations stutter, spike CPU/GPU, or miss 60/120fps budgets. Profile first, classify whether the bottleneck is Script, Style, Layout, Paint, or Composite, then apply the minimal targeted refactor. See `references/domains/motion/motion-performance.md` for pipeline details.

## Activation Boundaries

- **Activate when:** Debugging sluggish transitions, scroll stutter, layout thrash, `height: auto` flicker, `transition: all` regressions, or VRAM pressure from overused `will-change`/`blur()`.
- **DO NOT activate when:** Designing choreography from scratch (`motion-engineering`), tuning GSAP-specific timelines (`gsap-performance`), or writing WebGPU shaders (`webgpu-performance`).

## Triage & Refactor Workflow

1. **Identify cost tier of animated CSS properties:**
   - **Layout (expensive):** `width`, `height`, `top`, `left`, `margin`, `padding`, `flex`, `grid`, `font-size`.
   - **Paint (moderate–high):** `box-shadow`, `border-color`, `background-position`, `filter: blur()`, `backdrop-filter`.
   - **Composite (fast):** `transform` (`translate3d`, `scale`, `rotate`) and `opacity`.
2. **Eliminate read/write interleaving (layout thrash):**
   ```js
   // BAD: synchronous reflow inside loop
   items.forEach(el => {
     const h = el.offsetHeight;
     el.style.transform = `translateY(${h}px)`;
   });
   // GOOD: batch reads, then write inside rAF
   const heights = items.map(el => el.offsetHeight);
   requestAnimationFrame(() => {
     items.forEach((el, i) => {
       el.style.transform = `translateY(${heights[i]}px)`;
     });
   });
   ```
3. **Apply targeted fixes:**
   - `transition: all` -> list explicit compositor properties (`transition: transform 200ms var(--ease-out-ui), opacity 200ms ease-out`).
   - Unthrottled `scroll` listener -> CSS `animation-timeline`, `IntersectionObserver`, or Framer `useScroll`.
   - `setState` inside `rAF` / `mousemove` / `drag` -> DOM ref styles, CSS custom properties, or `useMotionValue`.
   - `height: 0` -> `auto` -> `grid-template-rows: 0fr -> 1fr` for low-frequency accordions, or FLIP `scaleY` transform for large/frequent panels.
   - Animated `backdrop-filter: blur(...)` -> freeze blur radius and animate `opacity` on the blurred layer.

## Decisions & Negative Constraints

- **Avoid** blindly sprinkling `transform: translateZ(0)` or permanent `will-change` across lists; extra compositor layers exhaust mobile GPU VRAM.
- **Avoid** fabricating FPS numbers ("15fps -> 60fps") without capturing an actual trace under CPU throttling (`4x–6x`). Report unmeasured runtime metrics honestly as `[UNVERIFIED]`.
- **Legitimate exceptions:** Small `<200ms` hover tints on `color`/`background-color`/`border-color` rarely cause frame drops.

## Failure Handling & Fallbacks

- If DevTools or browser tracing is unavailable, perform static code triage for Layout/Paint properties, `transition: all`, read/write loops, and React state-in-loop anti-patterns, marking runtime FPS `[UNVERIFIED]`.
- If `scaleX`/`scaleY` warps text or border radii, switch to FLIP or scale only a background pseudo-element.

## Verification Criteria

- Zero `transition: all` declarations remain in modified hot paths.
- DOM reads and writes are separated in `rAF`/scroll loops; `useState` is absent from 60Hz callbacks; `will-change` is scoped and cleared.
- Confirm absence of recurring purple Layout bars or long tasks (`>50ms`) in DevTools Performance when browser tooling is available (`[UNVERIFIED]` otherwise).
