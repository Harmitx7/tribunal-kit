---
name: to-spring-or-not-to-spring
description: 'Selects between spring physics (stiffness, damping, mass or duration/bounce) and cubic-bezier easing curves across gestures, toggles, overlays, presses, and route transitions with reduced-motion parity.'
version: 1.0.0
last-updated: 2026-12-21
trigger:
  - 'spring vs easing'
  - 'cubic-bezier'
  - 'stiffness damping'
  - 'spring physics'
  - 'to spring'
references:
  - references/domains/motion/motion-performance.md
---

# Spring Physics vs. Cubic-Bezier Easing

Decision framework for choosing between physics-based springs and duration-timed easing curves so UI motion feels responsive, interruptible, and physically coherent without unnecessary JS runtime weight.

## Scope & Activation Boundaries

- **Activate when:** Deciding whether an interaction needs spring physics vs. a CSS/WAAPI `cubic-bezier` curve, tuning `stiffness`/`damping`/`mass` (or `duration`/`bounce`), or matching transition curves to interaction frequency.
- **Do NOT activate when:** Profiling WebGPU compute passes (`webgpu-performance`), wiring GSAP plugin syntax (`gsap-plugins`), or performing a full diff audit (`review-animations`).

## Decision Matrix: Spring vs. Easing Curve

| Interaction Pattern | Choice | Rationale & Baseline Config |
| :--- | :--- | :--- |
| Drag, swipe, pull-to-refresh, bottom sheet flick | **Spring (Always)** | Inherits pointer release velocity (`velocity`) and retargets mid-flight cleanly (`stiffness: 320, damping: 32, mass: 1`) |
| Toggle switch thumb, shared-element tab pill (`layoutId`), reorderable list | **Spring (Crisp)** | Frequent state flips often get interrupted mid-transition (`stiffness: 480, damping: 36` or `duration: 0.28, bounce: 0`) |
| Tactile button press (`:active`) | **CSS Curve** | Instantaneous feedback; springs add unnecessary JS overhead (`transform 100ms cubic-bezier(0.2, 0, 0, 1)`) |
| Dropdown, tooltip, popover | **CSS Curve** | Predictable sub-200ms settle anchored to trigger (`150ms cubic-bezier(0.22, 1, 0.36, 1)`) |
| Modal / drawer entrance & exit | **CSS Curve** | Asymmetric timing: deliberate enter (`220ms cubic-bezier(0.16, 1, 0.3, 1)`), snappier exit (`160ms ease-out`) |
| Route / tab crossfade | **CSS Curve** | Clean opacity transition without spatial bounce (`180ms ease-out`) |
| Milestone badge / playful celebration | **Spring (Damped Bounce)** | Rare delight moment where subtle overshoot earns attention (`duration: 0.45, bounce: 0.25`) |
| 100+/day keyboard shortcuts, command palette selection | **Neither (0ms)** | Motion on high-frequency keyboard paths creates perceived input lag |

## Translating Spring Parameters

Two common representations exist across motion engines:

1. **Physical model (`stiffness`, `damping`, `mass`):**
   - **Stiffness (`150–550`):** Higher stiffness snaps faster (`450+` crisp UI, `180–260` larger sheets).
   - **Damping (`18–40`):** Controls friction. Under-damped (`12–18`) bounces visibly; critically damped (`30–38` at `stiffness: 350–450`) settles cleanly with zero wobble.
   - **Mass (`0.6–1.5`):** Scales perceived weight; keeping `mass: 1` (or `0.8` for micro-UI) avoids sluggish overshoot.
2. **Perceptual model (`duration` + `bounce`, Apple/Motion style):**
   - Easier to coordinate with surrounding UI timing: e.g. `{ type: 'spring', duration: 0.35, bounce: 0.15 }`.
   - Keep `bounce` in `0`–`0.25` for product UI; reserve `>0.3` strictly for rare playful moments.

## Standard Cubic-Bezier Palette

When CSS transitions or WAAPI suffice (no pointer velocity handoff needed):

- **Sharp UI entrance/exit (`ease-out`):** `cubic-bezier(0.22, 1, 0.36, 1)` or `cubic-bezier(0.16, 1, 0.3, 1)` — fast initial response, smooth deceleration.
- **On-screen repositioning (`ease-in-out`):** `cubic-bezier(0.65, 0, 0.35, 1)` — balanced acceleration and deceleration for elements already visible.
- **Avoid `ease-in` on UI:** Delays initial visual response while the user is waiting for confirmation.

## Capability & Reduced-Motion Fallbacks

- **CSS-only fallback:** If no spring library (Motion, React Spring, GSAP) is installed, do not add a runtime dependency solely for a toggle or modal — use a crisp `cubic-bezier` CSS transition (or CSS `linear(...)` timing function where supported, with `cubic-bezier` fallback).
- **Reduced-motion rule:** Under `prefers-reduced-motion: reduce`, replace bouncy/spatial springs and sliding curves with instant state transitions or short (`120ms`) opacity-only crossfades — zero overshoot, zero large translations.
- **Perpetual oscillation guard:** Never deploy springs with `damping <= 0` or sub-threshold `restDelta` that keep `requestAnimationFrame` spinning indefinitely.

## Verification Checklist

- Gestural/velocity-driven interactions use springs or interruptible velocity handoffs; static UI transitions stay lightweight CSS `cubic-bezier` curves.
- Product UI springs remain critically/near-critically damped (`bounce <= 0.25`) without distracting wobble.
- Micro-interaction curves finish within `100ms–250ms` and avoid `ease-in` for entrances.
- No spring library is installed unnecessarily when CSS transitions meet the requirement.
- `@media (prefers-reduced-motion: reduce)` eliminates overshoot and translation motion.
