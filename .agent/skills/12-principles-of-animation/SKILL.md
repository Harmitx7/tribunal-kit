---
name: 12-principles-of-animation
description: 'Adapt Disney''s 12 animation principles for responsive web UI—mapping squash-and-stretch, anticipation, staging, slow-in/out, arcs, and follow-through to tactile, non-sluggish interface feedback.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - motion-engineering
  - accessible-animation
tools: Read, Grep, Glob, Edit, Write
inputs:
  task: 'string'
  target_file: 'string'
outputs:
  result: 'string'
  verification_status: 'boolean'
trigger:
  - '12 principles'
  - 'animation principles'
  - 'motion principles'
  - 'squash and stretch'
  - 'follow through'
---

# 12 Principles of Animation — Web UI Adaptation

Character-animation principles make interfaces feel physical instead of mechanical, but applying them indiscriminately to productivity tools adds theater and latency. Defer duration/spring parameter selection to `motion-engineering` and `to-spring-or-not-to-spring`, and reduced-motion rules to `accessible-animation`.

## Activation Boundaries

- **Activate when:** Critiquing or choreographing UI motion craft—press feedback, entrances, spatial transitions, drag-release elasticity, or staggered reveals.
- **DO NOT activate when:** Profiling frame drops (`fixing-motion-performance`), setting compositor GPU budgets (`60fps-animation`), or building WebGL/Lottie assets (`cobejs`, `lottie-animation`).

## Six Essential Web Principles

| Principle | UI Translation | Concrete Constraint |
| :--- | :--- | :--- |
| **Squash & Stretch** | Tactile press (`scale(0.97)`) and subtle rebound (`scale(1.015)` -> `1`). | Conserve perceived mass (`scaleX * scaleY ≈ 1`); never deform text inputs or data cells. |
| **Anticipation** | Micro reverse cue (`2px` shift for `35–50ms`) before a major flight. | Never add anticipation before direct button clicks or keyboard shortcuts—reads as lag. |
| **Staging** | One focal transition per viewport moment; settle competing regions first. | Do not animate hero cards, toasts, and drawers simultaneously in competing corners. |
| **Slow In / Slow Out** | Ease-out (`cubic-bezier(0.16, 1, 0.3, 1)`) arrivals; ease-in exits. | Avoid linear easing for spatial UI travel (use linear only for progress/scrub/spinners). |
| **Arcs** | Curvilinear trajectories (`offset-path` or decoupled X/Y curves) in 2D space. | Reserve arcs for drag-to-target or floating badges; straight axes suit drawers/sheets. |
| **Follow-Through & Overlap** | Secondary children trail parent container by `25–50ms` stagger. | Cap total stagger so late items never block interaction readiness. |

## Supporting Six (Restraint Rules)

- **Timing & Exaggeration**: Keep exaggeration `<=4%` scale delta in productivity UI; reserve larger overshoot for brand onboarding.
- **Secondary Action**: Let shadows or status badges react subtly without stealing focus from the primary target.
- **Solid Drawing / Pose-to-Pose**: Match `transform-origin`, elevation direction, and axis across enter/exit pairs.
- **Straight-Ahead Action**: Gesture/pointer-tracking springs compute live frames rather than fixed keyframes.
- **Appeal**: Physical clarity beats decorative bounce.

## Decisions & Negative Constraints

- **Avoid** anticipation lag on interactive triggers (`:active`, menus, command palettes).
- **Avoid** animating layout properties (`width`, `height`, `top`, `left`); keep motion on `transform` and `opacity`.
- **Legitimate exceptions:** Instant `0ms` state cuts belong in high-density tables, terminals, and destructive confirmations where speed outweighs polish.

## Failure Handling & Fallbacks

- If unmounting cuts off follow-through, hold exit mounting until transition completion (CSS `@starting-style` / `allow-discrete`, WAAPI `finished`, or React `AnimatePresence`).
- Under `prefers-reduced-motion: reduce`, strip squash/stretch, anticipation, arcs, and spatial travel; fall back to `<=200ms` opacity cross-fade or instant snap preserving progress.

## Verification Criteria

- Each scene has one clear focal transition (staging) with matching enter/exit `transform-origin`.
- Interactive buttons react immediately without pre-click anticipation delays.
- Under `prefers-reduced-motion: reduce`, elasticity and spatial offsets are removed cleanly.
