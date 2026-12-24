---
name: micro-interaction
description: 'Craft sub-220ms tactile micro-interactions for buttons, toggles, checkboxes, toasts, and anchor-origin popovers with compositor transforms, aria-live semantics, and reduced-motion parity.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - 60fps-animation
  - accessible-animation
tools: Read, Grep, Glob, Edit, Write
inputs:
  task: 'string'
  target_file: 'string'
outputs:
  result: 'string'
  verification_status: 'boolean'
trigger:
  - 'micro-interaction'
  - 'micro interaction'
  - 'tactile button'
  - 'elastic toggle'
  - 'popover animation'
  - 'toast animation'
---

# Micro-Interaction — Tactile Component Feedback

Micro-interactions confirm user intent immediately without adding latency. Cap feedback under `220ms` (`80–120ms` for `:active` press), anchor popovers to their trigger origin, and pair visual transitions with real ARIA state (`role`, `aria-checked`, `aria-live`, `:focus-visible`). Defer global tokens to `animation-systems` and spring theory to `to-spring-or-not-to-spring`.

## Activation Boundaries

- **Activate when:** Polishing interactive controls—buttons, switches, checkboxes, tooltips, dropdowns, anchored popovers, and toast stacks.
- **DO NOT activate when:** Building route transitions (`page-transition-animation`), scroll storytelling (`animation-on-scroll`), or multi-path SVG icon morphs (`morphing-icons`).

## Component Timing Matrix

| Control | Duration | Curve / Physics | Behavior |
| :--- | :--- | :--- | :--- |
| Button press (`:active`) | `80–120ms` | `cubic-bezier(0.2, 0, 0, 1)` | Instant `scale(0.97)`, zero pre-click anticipation |
| Toggle switch | `160–200ms` | Spring (`stiffness: 480, damping: 30`) | Crisp slide with optional subtle thumb rebound |
| Checkbox tick | `140–180ms` | `stroke-dashoffset` ease-out | Fast draw-on; box fill `<=120ms` |
| Popover / Dropdown | `140–180ms` | `scale(0.95) -> 1` + `opacity` | Anchor `transform-origin` to trigger side |
| Toast enter / exit | `180–220ms` / `140ms` | `cubic-bezier(0.16, 1, 0.3, 1)` | Exit faster than enter; `role="status"` / `aria-live="polite"` |

## Core Patterns

### 1. Trigger-Anchored Popover (Zero JS)
```css
.popover-surface {
  transform-origin: var(--radix-popover-content-transform-origin, top center);
  animation: popover-in 160ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
}
@keyframes popover-in {
  from { opacity: 0; transform: scale(0.95) translateY(-4px); }
  to { opacity: 1; transform: scale(1) translateY(0); }
}
```
Match the CSS variable to your headless primitive (`--radix-popover-content-transform-origin`, `--transform-origin`, etc.).

### 2. SVG Draw-On Checkbox & Safe Optional Haptics
```css
.check-stroke {
  stroke-dasharray: 20; stroke-dashoffset: 20;
  transition: stroke-dashoffset 160ms cubic-bezier(0.16, 1, 0.3, 1);
}
[aria-checked='true'] .check-stroke { stroke-dashoffset: 0; }
```
If firing `navigator.vibrate(8)` on mobile touch clicks, guard `typeof navigator?.vibrate === 'function'`, skip when `prefers-reduced-motion: reduce`, and treat it strictly as non-essential enhancement (unsupported on iOS Safari).

### 3. Toast Stack Accessibility
Give toast containers `pointer-events: none` (with `pointer-events: auto` on cards), `role="status"` / `aria-live="polite"` (reserve `role="alert"` for urgent errors), and pause auto-dismiss timers on hover and focus.

## Decisions & Negative Constraints

- **Avoid** `>250ms` durations on frequent button presses, switches, or keyboard menus.
- **Avoid** hardcoding accent colors (e.g. `#6366f1` / indigo) in shared control templates—reference theme focus/accent tokens.
- **Avoid** removing `:focus-visible` outlines for visual minimalism.
- **Legitimate exceptions:** Celebratory completion checkmarks may run `240–300ms` when reduced motion is off.

## Failure Handling & Fallbacks

- **Reduced motion:** Replace squash/slide/scale with instant state swap or `<=150ms` opacity fade while keeping checked/tick state clear.
- **Rapid double-clicks:** Use interruptible CSS transitions or physics springs so mid-flight reversals never queue behind finished animations.

## Verification Criteria

- Interactive timings stay `<=240ms` (`<=120ms` press) on `transform`, `opacity`, or `stroke-dashoffset`.
- Popovers anchor `transform-origin` to their trigger; controls preserve `:focus-visible` and ARIA state (`role`, `aria-checked`, `aria-live`).
- Functions cleanly under `prefers-reduced-motion: reduce` and without `navigator.vibrate`.
