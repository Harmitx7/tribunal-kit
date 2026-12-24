---
name: gsap-scrolltrigger
description: 'Builds and debugs GSAP v3 ScrollTrigger interactions including scrub, pin/pinSpacing, toggleActions, batch(), scrollerProxy(), containerAnimation horizontal scroll, refreshPriority, and cleanup.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - gsap-core
trigger:
  - 'ScrollTrigger'
  - 'gsap scroll'
  - 'scrollTrigger'
  - 'scrollerProxy'
  - 'containerAnimation'
  - 'gsap pin'
references:
  - references/domains/motion/gsap-v3-lifecycle.md
  - references/domains/motion/motion-performance.md
---

# GSAP ScrollTrigger

Implementation and debugging reference for scroll-linked triggers, pinned sections, scrubbed timelines, batched reveals, custom scroller proxies, and horizontal `containerAnimation` tracks.

## Scope & Activation Boundaries

- **Activate when:** `gsap` is installed or explicitly selected and the task involves `ScrollTrigger` (scroll reveals, `scrub`, `pin`, `snap`, `ScrollTrigger.batch()`, `ScrollTrigger.scrollerProxy()`, or fake horizontal scroll via `containerAnimation`).
- **Do NOT activate when:** The project uses pure CSS scroll-driven animations (`animation-timeline: scroll()`/`view()`), native `IntersectionObserver`, or Motion `useScroll` without GSAP requested.

## Registration & Structural Invariants

Register once before creating any trigger:

```js
gsap.registerPlugin(ScrollTrigger);
```

1. **Top-level only:** Attach `scrollTrigger` to a standalone tween or a parent `gsap.timeline({ scrollTrigger: ... })` — never to a child tween inside a timeline.
2. **Choose `scrub` OR `toggleActions`, never both:** When both are set, `scrub` takes precedence.
3. **Never animate the pinned element itself:** Pin the outer wrapper and animate transforms/opacity on inner children.
4. **Page-order refreshes:** Create triggers top-to-bottom (scroll `0` → `max`). For async/dynamic creation, assign `refreshPriority` (lower value = refreshed first) so pin spacers compute accurately.
5. **No production markers:** Remove `markers: true` (or gate behind dev env) before shipping.

## Trigger Positions & Config Reference

Format `start` / `end` as `"triggerPosition viewportPosition"` (e.g. `'top 80%'`, `'center center'`), absolute scroll pixels (`500`), relative distances (`'+=1200'`, `'+=100%'`), `'max'`, or `clamp(top bottom)` (GSAP 3.12+) to stay within page scroll bounds. Function values recalculate on `ScrollTrigger.refresh()`.

| Option | Key Behavior |
| :--- | :--- |
| `trigger` / `endTrigger` | Selector or element defining start/end boundaries |
| `scrub` | `true` for 1:1 scroll lock, or numeric lag in seconds (e.g. `0.6`) |
| `toggleActions` | `"onEnter onLeave onEnterBack onLeaveBack"` — each: `play`, `pause`, `resume`, `reset`, `restart`, `complete`, `reverse`, `none` (default `'play none none none'`) |
| `pin` / `pinSpacing` | `pin: true` pins trigger; `pinSpacing` defaults `true` (`false` or `'margin'` when layout manages spacing) |
| `horizontal` / `scroller` | Set `horizontal: true` for native horizontal scroll; `scroller` targets a custom scrollable container |
| `snap` | Number increment, array, function, `'labels'`, or `{ snapTo, duration, delay, ease }` |
| `once` | Kills trigger after reaching `end` once (ideal for one-shot reveals) |
| `id` / `toggleClass` | Lookup via `ScrollTrigger.getById(id)`; toggle active classes on target(s) |
| `invalidateOnRefresh` | Recalculates function-based tween values whenever viewport/layout refreshes |
| `callbacks` | `onEnter`, `onLeave`, `onEnterBack`, `onLeaveBack`, `onUpdate`, `onToggle`, `onRefresh`, `onScrubComplete` (receive the ScrollTrigger instance) |

Use `ScrollTrigger.create({ ... })` when observing scroll progress without attaching a tween or timeline.

## Batched Reveals (`ScrollTrigger.batch()`)

Coordinates staggered reveals for groups entering/leaving the viewport together without creating duplicate observers:

```js
ScrollTrigger.batch('.card', {
  start: 'top 85%',
  interval: 0.1,
  batchMax: 6,
  once: true,
  onEnter: (targets, triggers) => {
    gsap.fromTo(
      targets,
      { autoAlpha: 0, y: 18 },
      { autoAlpha: 1, y: 0, duration: 0.35, stagger: 0.06, ease: 'power2.out', clearProps: 'transform' },
    );
  },
});
```

- Do **not** pass `trigger`, `animation`, `scrub`, `snap`, `toggleActions`, `invalidateOnRefresh`, or `onScrubComplete` to `batch()`.
- Note callback arguments differ from normal triggers: `(targetsArray, scrollTriggersArray)`.

## Fake Horizontal Scroll (`containerAnimation`)

The driving horizontal tween **must** use `ease: 'none'` so vertical scroll maps linearly to horizontal offset:

```js
const track = document.querySelector<HTMLElement>('.h-track');
const wrapper = track?.parentElement;
if (track && wrapper) {
  const getScrollDistance = () => Math.max(0, track.scrollWidth - wrapper.clientWidth);
  const horizontalTween = gsap.to(track, {
    x: () => -getScrollDistance(),
    ease: 'none', // required for accurate containerAnimation mapping
    scrollTrigger: {
      trigger: wrapper,
      pin: true,
      scrub: true,
      start: 'top top',
      end: () => `+=${getScrollDistance()}`,
      invalidateOnRefresh: true,
    },
  });

  gsap.from('.h-panel-badge', {
    y: 20,
    autoAlpha: 0,
    scrollTrigger: {
      containerAnimation: horizontalTween,
      trigger: '.h-panel-2',
      start: 'left center',
      toggleActions: 'play none none reset',
    },
  });
}
```

Pinning and snapping are unsupported on nested triggers that reference `containerAnimation`.

## Custom Scrollers (`ScrollTrigger.scrollerProxy()`)

Use `scrollerProxy()` only for third-party smooth-scroll engines (built-in `ScrollSmoother` does not need it). Implement getter/setter signatures for `scrollTop`/`scrollLeft`, supply `getBoundingClientRect()` (and `scrollWidth`/`scrollHeight` if overridden), choose `pinType: 'fixed' | 'transform'` (and `fixedMarkers: true` if translated), and subscribe the scroller's update event to `ScrollTrigger.update`.

## Refresh, Passive Safety & Reduced Motion

- Viewport resize auto-triggers debounced `ScrollTrigger.refresh()` (200ms). Call it manually (debounced) **only** after dynamic layout changes (fonts loaded, images decoded, accordions, async lists).
- Wrap scroll setups in `gsap.matchMedia()` so `(prefers-reduced-motion: reduce)` skips parallax, scrub lag, and pins (render final readable state via `gsap.set()`), and `.revert()` kills every ScrollTrigger and removes `.pin-spacer` wrappers on unmount.
- Never attach non-passive `wheel`/`touchmove` listeners just to poke ScrollTrigger; use `{ passive: true }` and never call `preventDefault()` on normal document scroll.
- On SPA route teardown, revert the active context/matchMedia (or kill specific instances with `ScrollTrigger.getById(id)?.kill()`; avoid nuking unrelated persistent triggers with global `getAll().forEach(t => t.kill())` unless exiting the entire view).

## Failure Handling & Capability Fallbacks

- **Triggers firing early/late:** Verify images/fonts have explicit dimensions (`aspect-ratio` / `width` + `height`) and call `ScrollTrigger.refresh()` after `document.fonts.ready`.
- **Jittery pin on mobile:** Check ancestor `overflow: hidden` / `transform` (which break `position: fixed`), move pinned wrapper up or switch to `pinType: 'transform'`.
- **Zero scroll distance in horizontal track:** Clamp distance with `Math.max(0, ...)` and bypass pinning if content already fits the viewport.
- **No JS / reduced motion:** Ensure critical content starts visible or settles via `gsap.set()` if ScrollTrigger fails to initialize or reduced motion is active.

## Verification Checklist

- `gsap.registerPlugin(ScrollTrigger)` called once before use; zero `markers: true` left in production code.
- No `scrollTrigger` nested on child tweens of a timeline; no trigger mixes `scrub` with `toggleActions`.
- Every `containerAnimation` driver uses `ease: 'none'` and dynamic `Math.max(0, ...)` bounds.
- Dynamic DOM updates call debounced `ScrollTrigger.refresh()`; teardown reverts context and removes `.pin-spacer` nodes.
- Reduced-motion preference disables aggressive parallax/scrub and keeps content readable.
