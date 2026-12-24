---
name: gsap-timeline
description: 'Orchestrates multi-step GSAP v3 timelines using position parameters (<, >, +=, -=), named labels, shared defaults, nested master timelines, tweenFromTo(), and reduced-motion completion.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - gsap-core
trigger:
  - 'gsap.timeline'
  - 'gsap timeline'
  - 'position parameter'
  - 'addLabel'
  - 'tweenFromTo'
references:
  - references/domains/motion/gsap-v3-lifecycle.md
  - references/domains/motion/motion-performance.md
---

# GSAP Timeline Choreography

Sequencing architecture for coordinating multi-element entrances, transitions, and interactive state machines with `gsap.timeline()`.

## Scope & Activation Boundaries

- **Activate when:** `gsap` is installed or explicitly chosen and two or more tweens must stay synchronized, overlap cleanly, pause/reverse/seek together, or compose into nested master timelines.
- **Do NOT activate when:** A single standalone tween suffices (`gsap-core`), or the project uses CSS keyframes / Motion variants without GSAP requested.

## Core Timeline Pattern & Defaults

Define shared `duration` and `ease` in `defaults` rather than repeating them on every child tween:

```js
const tl = gsap.timeline({
  paused: true,
  defaults: { duration: 0.35, ease: 'power2.out' },
  onComplete: () => emitReady(),
});

tl.addLabel('frame', 0)
  .from('.sheet', { autoAlpha: 0, y: 16 }, 'frame')
  .addLabel('content', '-=0.18')
  .from('.title', { autoAlpha: 0, y: 12 }, 'content')
  .from('.cta', { autoAlpha: 0, scale: 0.96 }, '<0.08');
```

Constructor options:
- `paused: true` — build before playing (essential for modals, drawers, and ScrollTrigger-free reveal controls).
- `repeat` / `yoyo` — applies across the full timeline span (use finite counts unless intentionally ambient and visibility-gated).
- `defaults` — merged into every child tween created on that timeline.
- `onStart`, `onUpdate`, `onComplete`, `onReverseComplete` — timeline-level lifecycle hooks.
- Note: Do **not** pass `duration` expecting to stretch the whole timeline; a timeline's duration derives from its children. Use `tl.totalDuration(seconds)` or `tl.timeScale(factor)` to retime uniformly.

## Position Parameter Cheatsheet

| Token | Meaning | Typical Use |
| :--- | :--- | :--- |
| `0` / `1.2` | Absolute timestamp (seconds) | Hard sync to timeline origin or audio cue |
| `'+=0.3'` | 0.3s gap after previous child end | Deliberate breathing beat |
| `'-=0.2'` | Overlap 0.2s before previous child end | Smooth overlapping entrances |
| `'<'` | Same start time as most recently added child | Simultaneous paired transitions |
| `'>'` | End of most recently added child (default) | Strict sequential step |
| `'<0.1'` / `'<-0.1'` | Offset relative to start of previous child | Tight choreography regardless of prior duration |
| `'intro'` / `'intro+=0.2'` | At named label (plus optional offset) | Maintainable multi-stage sequences |

## Labels, Sub-Timelines & Scrubbing Segments

- **Named labels:** `tl.addLabel('step2', '+=0.15')` keeps timing resilient when upstream durations change. Play from any milestone with `tl.play('step2')`.
- **Segment playback:** `tl.tweenFromTo('intro', 'outro')` pauses the timeline and returns a linear tween sweeping the playhead between two labels — useful for multi-state onboarding steps or tab wizards.
- **Nested composition:** Extract reusable section builders returning child timelines, then attach via `master.add(buildHeader(), 0).add(buildBody(), '-=0.25')`. Keep sub-timelines clean — never put `scrollTrigger` inside a nested child timeline or child tween.

## Playback Control & Interruptibility

Store the timeline reference for deterministic control:
- `tl.play()` / `tl.pause()` / `tl.reverse()` / `tl.restart()`
- `tl.time(seconds)` / `tl.progress(0.5)`
- `tl.timeScale(1.4)` — useful for making exit reversals snappier than entrances (e.g., faster dismiss than open).
- `tl.kill()` — kills timeline and child tweens cleanly.

## Reduced Motion & Cleanup

Inside `gsap.matchMedia()`, when `(prefers-reduced-motion: reduce)` matches, skip constructing staggered motion and snap directly to the end state (e.g. `gsap.set(['.sheet', '.title', '.cta'], { autoAlpha: 1, y: 0, scale: 1 })`) — or call `tl.progress(1, true)` if immediate callbacks/state must settle. Avoid leaving `onComplete`-gated interactivity locked when motion is reduced.

Always revert timelines created in components via `gsap.context()` / `useGSAP()` / `mm.revert()` so inline styles reset and callbacks cannot fire on unmounted nodes.

## Failure Handling & Capability Fallbacks

- **Overlapping `from()` clobbering:** If two `from()`/`fromTo()` children target the same element property at different times, pass `immediateRender: false` on the later child so it does not overwrite the earlier child's initial state at creation time.
- **Callbacks skipped on fast scrub/seek:** `tl.progress(1, true)` suppresses callbacks; pass `false` when downstream state transitions depend on `onComplete`, or decouple critical app state from animation callbacks altogether.
- **Repeated open/close race:** Do not reconstruct a fresh timeline on every click; reuse one paused timeline and call `.play()` / `.reverse()`, or kill/revert the prior timeline before creating a replacement.
- **Empty selector children:** Confirm targets exist before appending tweens so timelines do not reserve dead empty durations.

## Verification Checklist

- Multi-step choreography uses `gsap.timeline()` with `defaults` and position parameters rather than manual `delay` arithmetic.
- Zero `scrollTrigger` blocks placed on child tweens or nested sub-timelines.
- Subsequent `from()`/`fromTo()` children targeting the same property set `immediateRender: false`.
- Interactive state/navigation never permanently locks if reduced motion skips playback or a timeline is killed mid-flight.
- Timeline instances are reverted/killed on component unmount or route switch.
