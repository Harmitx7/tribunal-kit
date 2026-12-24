---
name: animation-on-scroll
description: 'Build non-scrolljacking scroll reveals, reading progress bars, and pinned scrollytelling using CSS scroll()/view() timelines, Framer Motion useScroll, or scoped GSAP ScrollTrigger.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - 60fps-animation
  - accessible-animation
tools: Read, Grep, Glob, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
inputs:
  task: 'string'
  target_file: 'string'
outputs:
  result: 'string'
  verification_status: 'boolean'
trigger:
  - 'scroll animation'
  - 'scroll-driven'
  - 'scrollytelling'
  - 'scroll-timeline'
  - 'view-timeline'
  - 'parallax'
---

# Animation on Scroll — Non-Scrolljacking Scroll-Driven Motion

Never hijack the native scroll wheel or call `getBoundingClientRect()` inside unthrottled `scroll` handlers. Offload simple reveals and progress bars to CSS Scroll-Driven Animations, reserving JS engines for React-linked transforms or pinned sequences.

## Activation Boundaries

- **Activate when:** Building reading-progress bars, viewport-entry reveals, subtle scroll parallax, or pinned scrollytelling sections.
- **DO NOT activate when:** Deep-debugging GSAP `ScrollTrigger` internals (`gsap-scrolltrigger`) or optimizing compositor budgets (`60fps-animation`).

## Engine Selection

| Use Case | Preferred Engine | Rationale |
| :--- | :--- | :--- |
| Reading / scroll progress bar | CSS `animation-timeline: scroll(root block)` | 0 KB JS, compositor-thread execution |
| Card / section entry reveal | CSS `animation-timeline: view()` | Zero scroll listeners, safe visible fallback |
| React component scrubbed values | Framer Motion `useScroll` + `useTransform` | GPU `MotionValue` updates without re-renders |
| Multi-stage pinned scrollytelling | GSAP `ScrollTrigger` (`gsap.context()`) | Pin spacer calibration and timeline scrubbing |

## Reference Patterns

### 1. CSS `view()` Reveal (Visible Default)
```css
@keyframes card-reveal {
  from { opacity: 0; transform: translateY(32px) scale(0.96); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
.scroll-reveal-card { opacity: 1; transform: none; }

@media (prefers-reduced-motion: no-preference) {
  @supports (animation-timeline: view()) {
    .scroll-reveal-card {
      view-timeline-name: --card-tl;
      view-timeline-axis: block;
      animation: card-reveal ease-out both;
      animation-timeline: --card-tl;
      animation-range: entry 10% cover 35%;
    }
  }
}
```

### 2. CSS `scroll()` Progress Bar & Framer `useScroll`
```css
@keyframes scale-progress { from { transform: scaleX(0); } to { transform: scaleX(1); } }
.scroll-progress-line {
  position: fixed; inset: 0 0 auto 0; height: 3px;
  transform-origin: 0% 50%; transform: scaleX(0);
}
@supports (animation-timeline: scroll()) {
  .scroll-progress-line { animation: scale-progress linear both; animation-timeline: scroll(root block); }
}
```
In React, smooth `useScroll({ target: ref, offset: ['start end', 'end start'] })` via `useSpring(..., { stiffness: 280, damping: 35, restDelta: 0.001 })` and bind `useTransform` straight to `style`.

### 3. Scoped GSAP `ScrollTrigger` Cleanup
Wrap timelines in `gsap.context(() => { ... }, containerRef)` and call `ctx.revert()` on unmount. **Never** run `ScrollTrigger.getAll().forEach(t => t.kill())` inside a single component's cleanup—it wipes unrelated triggers (see `references/domains/motion/gsap-v3-lifecycle.md`).

## Decisions & Negative Constraints

- **Avoid** starting elements at `opacity: 0` outside `@supports (animation-timeline: view())` and `@media (prefers-reduced-motion: no-preference)`.
- **Avoid** calling `preventDefault()` on passive `wheel`/`touchmove` listeners or overriding native scroll inertia.
- **Avoid** `overflow: hidden` on ancestors of `position: sticky` or pinned elements (`overflow-x: clip` prevents horizontal bleed safely).
- **Legitimate exceptions:** Deterministic `scaleX` reading-progress bars communicate page position and may stay active under `prefers-reduced-motion: reduce`.

## Failure Handling & Fallbacks

- **Unsupported `animation-timeline`:** Cards remain visible at `opacity: 1; transform: none`.
- **Late-loading images shifting pins:** Pass `invalidateOnRefresh: true` on function `end` offsets and call `ScrollTrigger.refresh()` after image/accordion layout changes.

## Verification Criteria

- Zero `preventDefault()` on passive scroll/touch listeners and zero unthrottled `getBoundingClientRect()` scroll loops.
- Content stays visible (`opacity: 1`) when `animation-timeline` is unsupported or `prefers-reduced-motion: reduce` is active; GSAP cleans up via `ctx.revert()` / `mm.revert()`.
