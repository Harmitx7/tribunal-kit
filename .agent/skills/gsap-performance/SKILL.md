---
name: gsap-performance
description: 'Profiles and optimizes GSAP v3 animations for 60fps/120fps frame budgets using compositor-only transforms, gsap.quickTo(), batched DOM reads/writes, scoped will-change, and ScrollTrigger throttling.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - gsap-core
trigger:
  - 'gsap performance'
  - 'gsap jank'
  - 'quickTo'
  - 'gsap 60fps'
  - 'gsap optimize'
references:
  - references/domains/motion/motion-performance.md
  - references/domains/motion/gsap-v3-lifecycle.md
---

# GSAP Performance & Compositor Optimization

Diagnosis and optimization guide for keeping GSAP v3 animations inside the 16.6ms (60Hz) / 8.3ms (120Hz) frame budget without excess GPU memory or layout thrashing.

## Scope & Activation Boundaries

- **Activate when:** Optimizing existing or planned GSAP animations for frame drops, jank, sluggish scroll scrubbing, high-frequency pointer tracking, heavy stagger lists, or GPU layer bloat.
- **Do NOT activate when:** Profiling standard CSS-only transitions without GSAP, debugging WebGPU shaders (use `webgpu-performance`), or conducting general non-GSAP animation audits (use `review-animations`).

## Frame Budget & Property Tiering

| Tier | Properties | Pipeline Cost | Action |
| :--- | :--- | :--- | :--- |
| Fast path | `x`, `y`, `z`, `xPercent`, `yPercent`, `scale`, `scaleX`, `scaleY`, `rotation`, `opacity`/`autoAlpha` | Composite only | Preferred default |
| Moderate | `clipPath`, `filter` (short transitions, small regions), SVG `strokeDashoffset` | Paint + composite | Keep area small; test on mobile |
| Expensive | `width`, `height`, `top`, `left`, `right`, `bottom`, `margin`, `padding`, `borderWidth`, `boxShadow` spread, `blur()` on large layers | Layout + paint + composite | Replace with transforms, `Flip`, or cached layers |

GSAP maps `x` and `y` to CSS transforms automatically. Avoid writing raw `transform` strings or toggling layout geometry inside `onUpdate` callbacks.

## High-Frequency Updates (`gsap.quickTo()` & `quickSetter()`)

Pointer followers, magnetic buttons, and tilt cards fire at 60–240Hz. Calling `gsap.to()` inside `mousemove`/`pointermove` allocates a new tween object per event and thrashes GC. Reuse a single tween with `gsap.quickTo()`:

```js
const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const xTo = gsap.quickTo('#cursor', 'x', { duration: 0.25, ease: 'power3.out' });
const yTo = gsap.quickTo('#cursor', 'y', { duration: 0.25, ease: 'power3.out' });

function onPointerMove(e) {
  if (prefersReduced) return;
  xTo(e.clientX);
  yTo(e.clientY);
}

container.addEventListener('pointermove', onPointerMove, { passive: true });
// Always removeEventListener on teardown.
```

For zero-easing direct writes (e.g. physics loops already computing interpolated coordinates), `gsap.quickSetter('#el', 'x', 'px')` removes interpolation overhead entirely.

## Layer Promotion & GPU Memory Cleanup

- Apply `will-change: transform` sparingly — only on elements actively animating or about to animate immediately. Never slap `will-change` or `force3D: true` globally across cards or table rows; excessive compositor layers exhaust VRAM on mobile GPUs and cause tile flashing.
- Remove dynamic `will-change` (or clear temporary inline transforms with `clearProps: 'transform'`) after one-shot entrance animations finish so browsers release backing textures.
- On pinned `ScrollTrigger` sections, promote only the pinned wrapper, not deep un-animated subtrees.

## Batching DOM Reads & Writes

Interleaving layout reads (`getBoundingClientRect()`, `offsetHeight`, `scrollWidth`) with GSAP writes inside loops forces synchronous reflow per iteration. Collect all geometry measurements first in one read pass, then issue tweens or `gsap.set()` updates inside the write pass. Let GSAP's internal ticker batch style flushes rather than running competing `requestAnimationFrame` loops.

## Scaling Lists & ScrollTrigger Cost

- **Single staggered tween:** Replace loops spawning 100 individual `gsap.to()` calls with one `gsap.to('.item', { ..., stagger: 0.04 })`.
- **Virtualization & viewport gating:** Do not animate off-screen list items. Use `ScrollTrigger.batch()` for grid reveals or pause looping ambient timelines via `IntersectionObserver` / `onLeave` / `onLeaveBack` when scrolled out of view.
- **Scrub tuning:** `scrub: true` reacts frame-tightly; small numeric smoothing (e.g. `scrub: 0.5`–`1`) avoids sudden visual jumps, but test on low-end mobile devices where extra frames continue running after scroll stops.
- **Debounced refreshes:** Call `ScrollTrigger.refresh()` only after actual layout mutations (image/font load, accordion settle, route mount), never directly inside unthrottled `resize`, `scroll`, or `onUpdate` handlers.
- **Passive listener invariant:** Never attach non-passive `wheel` or `touchmove` listeners just to read scroll offset or trigger GSAP updates — always pass `{ passive: true }` and never call `preventDefault()`.

## Profiling & Verification Workflow

1. Record a Chrome DevTools Performance trace with **4× or 6× CPU throttling** on the target interaction/scroll range.
2. Check for purple **Layout** bars, green **Paint** flashes, and long yellow **Scripting** tasks exceeding 16ms.
3. Inspect the **Layers** panel to verify promoted compositor layer count and GPU memory stay bounded.
4. Check `gsap.globalTimeline.getChildren(true, true, true).length` before and after route switches to verify zero leaked tweens.

## Failure Handling & Capability Fallbacks

- **Low-end GPU / battery saver stutter:** Drop expensive filters, large-area blurs, and simultaneous parallax layers; keep core `autoAlpha` + subtle `y` motion only.
- **Reduced-motion mode:** Skip `quickTo()` pointer followers and continuous ambient loops immediately when `(prefers-reduced-motion: reduce)` matches.
- **Font/image shift causing wrong triggers:** Wait for `document.fonts.ready` or image `decode()` before calling `ScrollTrigger.refresh()`, preventing mid-scroll jump glitches.
- **Detached target warnings:** Kill/revert tweens on unmount so the ticker stops executing callbacks against removed DOM nodes.

## Verification Checklist

- Zero layout-thrashing properties (`width`, `height`, `top`, `left`, `margin`, `padding`) animated on hot paths.
- High-frequency pointer/scroll handlers use `gsap.quickTo()` or `gsap.quickSetter()` with `{ passive: true }` listeners removed on teardown.
- `will-change` is scoped only to actively animating elements and cleaned up after one-shot reveals.
- Off-screen repeating animations pause or kill cleanly; zero leaked tweens remain after unmount.
- No unthrottled `ScrollTrigger.refresh()` inside scroll/resize hot loops.
