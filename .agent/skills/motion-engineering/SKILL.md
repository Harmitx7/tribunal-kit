---
name: motion-engineering
description: 'Canonical motion architecture owner: select CSS, WAAPI, Framer Motion/Motion, View Transitions, GSAP, or WebGL by interaction type and enforce compositor, timing, and cleanup invariants.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - 60fps-animation
  - accessible-animation
  - to-spring-or-not-to-spring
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
  - 'motion engineering'
  - 'motion architecture'
  - 'choose animation library'
  - 'web animations api'
  - 'waapi'
references:
  - references/domains/motion/motion-performance.md
  - references/domains/motion/gsap-v3-lifecycle.md
---

# Motion Engineering — Canonical Architecture & Stack Selection

This skill is the canonical owner for runtime selection and global motion invariants. Delegate spring vs. cubic-bezier physics to `to-spring-or-not-to-spring`, token definitions to `animation-systems`, and reduced-motion UX to `accessible-animation`. Read `references/domains/motion/motion-performance.md` and `references/domains/motion/gsap-v3-lifecycle.md` when auditing runtime behavior.

## Activation Boundaries

- **Activate when:** Architecting motion across an app, choosing CSS/WAAPI/Motion/GSAP/Lottie/WebGL, auditing mixed motion stacks, or enforcing core invariants.
- **DO NOT activate when:** Deep-diving into one library's syntax (`framer-motion-expert`, `gsap-core`, `cobejs`, `lottie-animation`) or WebGPU compute (`webgpu-performance`).

## Runtime Selection Matrix

| Interaction Type | Preferred Stack | Rationale |
| :--- | :--- | :--- |
| Hover, press, toggles, `@starting-style` dialogs | Pure CSS (`transform`, `opacity`) or WAAPI | 0 KB JS, compositor-ready, interruptible |
| React exits, `layoutId`, gesture drag | `framer-motion` / `motion/react` (`LazyMotion`) | Unmount lifecycle + `MotionValue` without re-renders |
| Simple scroll reveals & reading progress | CSS `animation-timeline: view()` / `scroll()` | Compositor thread, zero scroll listeners |
| Multi-stage pinned scrollytelling | GSAP v3 (`gsap.context()` / `useGSAP`) + optional Lenis | Pin calibration, timeline labels, `matchMedia()` |
| SPA/MPA route transitions | View Transitions API (+ Framer fallback) | Snapshot morphs without dual-mounted route trees |
| Designer vector illustrations | `.lottie` via `@lottiefiles/dotlottie-react` | Compressed playback, paused offscreen |
| Interactive 3D / globes | `cobe` (globes) or Three.js / R3F (scenes) | Dedicated GPU `<canvas>` with `destroy()` + fallback |

## Core Engineering Invariants

1. **Compositor first:** Animate `transform` (`translate3d`, `scale`, `rotate`) and `opacity`; forbid `width`, `height`, `top`, `left`, `margin`, `padding` on hot paths.
2. **Non-blocking responsiveness:** Entrances never block clicks or typing; cap micro-interactions `<=240ms` and panels `<=320ms`. Use `linear` only for scrubbed progress, tickers, and rotation loops.
3. **WAAPI commit safety:** With `element.animate(...)`, update final styles or call `anim.commitStyles()` after `await anim.finished.catch(() => {})` instead of leaving `fill: 'forwards'` overriding CSS specificity.
4. **Unique `view-transition-name`:** Every active `view-transition-name` in the DOM must be unique or the transition aborts.
5. **GSAP & Lenis lifecycle:** Sync Lenis only when smooth scrolling is desired (`lenis.on('scroll', ScrollTrigger.update)` + `gsap.ticker.add`), scope GSAP via `gsap.context()` / `useGSAP`, and revert/destroy on unmount.
6. **Reduced-motion parity:** Enforce `prefers-reduced-motion` via `<MotionConfig reducedMotion="user">`, `gsap.matchMedia()`, and CSS media queries (`<=200ms` cross-fade or instant snap preserving progress).

## Decisions & Negative Constraints

- **Verify** `package.json` before importing `framer-motion`, `motion`, `gsap`, `lenis`, or `@dotlottie/*`.
- **Avoid** running two general-purpose JS animation engines on one DOM subtree, and never write `transition: all`.
- **Legitimate exceptions:** Dense enterprise tools (IDEs, data grids, command palettes) may intentionally use `0ms` cuts except for deterministic progress indicators.

## Failure Handling & Fallbacks

- Author base CSS so elements remain visible and usable when `@starting-style`, `animation-timeline`, or `startViewTransition` is unsupported; always catch `AbortError` on `anim.finished`.

## Verification Criteria

- Chosen runtime matches `package.json` without redundant JS dependencies; WAAPI `finished`, GSAP contexts, `view-transition-name` uniqueness, and reduced-motion parity all hold cleanly.
