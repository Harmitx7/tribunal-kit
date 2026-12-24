---
name: 60fps-animation
description: 'Enforce compositor-only CSS, WAAPI, and rAF pipelines sustaining 60fps/120fps by eliminating layout thrash, bounding will-change VRAM, and guarding @starting-style and scroll-timeline.'
version: 1.0.0
last-updated: 2026-12-21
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
  - '60fps'
  - '120fps'
  - 'compositor'
  - 'will-change'
  - 'layout thrashing'
references:
  - references/domains/motion/motion-performance.md
---

# 60fps Animation — Compositor Pipeline & Frame Budgeting

Frame budgets leave `16.6ms` at 60Hz and `8.3ms` at 120Hz for JS, Style, Layout, Paint, and Composite. Defer runtime profiling to `fixing-motion-performance`, curve choices to `motion-engineering` / `to-spring-or-not-to-spring`, and reduced-motion UX to `accessible-animation`. Read `references/domains/motion/motion-performance.md` for rendering pipeline diagrams.

## Activation Boundaries

- **Activate when:** Authoring high-frame-rate CSS/WAAPI/rAF animations, converting geometry transitions to compositor properties, or scoping `will-change` memory budgets.
- **DO NOT activate when:** Profiling an existing DevTools trace (`fixing-motion-performance`) or writing WebGPU shaders (`webgpu-performance`).

## Compositor Pipeline Rules

1. **Animate compositor properties only:** `transform` (`translate3d`, `scale`, `rotate`) and `opacity` (plus simple `clip-path` when profiled). Never animate `width`, `height`, `margin`, `padding`, `top`, `left`, or `border-width` on hot paths.
2. **Replace geometry transitions with scale math:**
   ```css
   /* BAD: triggers layout reflow every frame */
   .bar-bad { transition: width 220ms ease-out; }
   /* GOOD: GPU compositor scale */
   .bar-good {
     transform-origin: left center;
     transform: scaleX(var(--progress, 0));
     transition: transform 220ms cubic-bezier(0.16, 1, 0.3, 1);
   }
   ```
3. **Avoid animating `box-shadow` directly:** Pre-render the elevated shadow on `::after` and transition its `opacity`.
4. **Native `@starting-style` for entry from `display: none`:**
   ```css
   dialog[open] {
     opacity: 1;
     transform: scale(1);
     transition: opacity 200ms ease-out, transform 200ms ease-out;
     @starting-style { opacity: 0; transform: scale(0.96); }
   }
   ```
5. **Separate DOM reads and writes in `requestAnimationFrame`:** Batch all `getBoundingClientRect()` / `offsetHeight` calls before mutating `style.transform`.
6. **Bound `will-change` VRAM:** Never apply `will-change: transform` globally (`*`, long lists, idle elements). Add it immediately before active motion and reset to `auto` on `transitionend`/`animationend`.

## Decisions & Negative Constraints

- **Avoid** JS `scroll` listeners where CSS `animation-timeline: scroll()` / `view()` suffices.
- **Avoid** animating `filter: blur()` or `backdrop-filter` radius on large surfaces; cross-fade `opacity` of a pre-blurred static layer instead.
- **Legitimate exceptions:** Brief (`<200ms`) `color`/`background-color`/`border-color` hover states rarely drop frames and do not require pseudo-element workarounds.

## Failure Handling & Capability Fallbacks

- **Unsupported `@starting-style` or `animation-timeline`:** Author base CSS so elements default to visible (`opacity: 1; transform: none`), guarding scroll animations inside `@supports (animation-timeline: view())`.
- **Cancelled transitions (`will-change` stuck):** Clear `will-change` via `animation.finished.finally(...)` or a bounded timeout fallback alongside `transitionend`.
- **Variable refresh rates (60Hz–120Hz):** Drive custom `rAF` physics with clamped delta-time (`Math.min(dt, 0.05)`), never fixed `1/60` increments.

## Verification Criteria

- Zero hot-path animations mutate `width`, `height`, `top`, `left`, `margin`, or `padding`.
- `will-change` is scoped to active elements and cleared on completion; `rAF` loops batch reads before writes.
- Unsupported browsers fall back cleanly to visible resting states.
- Verify compositor execution / absence of Layout & Paint churn in DevTools Performance when a browser is available (otherwise mark runtime FPS `[UNVERIFIED]`).
