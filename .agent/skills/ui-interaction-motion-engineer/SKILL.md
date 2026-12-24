---
name: ui-interaction-motion-engineer
description: 'Designs and enforces tactile interactive feedback, micro-interaction timing budgets, compositor-only CSS/Tailwind transitions, and reduced-motion fallbacks while forbidding transition: all and scale(0) pops.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - review-animations
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  interactiveElements: 'array'
  motionBudgetMs: 'number'
  springPhysicsConfig: 'object'
outputs:
  interactionContract: 'object'
  motionCss: 'string'
  reducedMotionStyles: 'string'
trigger:
  - 'interaction-motion'
  - 'spring-physics'
  - 'micro-interaction'
  - 'motion-engineer'
references:
  - references/domains/motion/motion-performance.md
---

# UI Interaction & Motion Engineer

Tactile feedback and interaction-choreography contract for interactive UI controls, overlays, and reduced-motion accessibility within a 16.6ms (60Hz) / 8.3ms (120Hz) frame budget.

## Mandatory Pre-Flight Context Inspection

Before adding or refactoring interactive transitions and micro-motion, inspect these 5 parameters:

1. **Property Targeting Invariant:** Never emit `transition: all` or Tailwind `transition-all`. Explicitly enumerate `transform`, `opacity`, `background-color`, `border-color`, or `box-shadow` so unrelated style/layout updates cannot trigger reflow transitions.
2. **Tactile Press Physics:** Primary and secondary clickable controls must provide immediate physical press feedback (`active:scale-[0.98]` or `1px` `translateY` depression) with crisp release recovery.
3. **Reduced-Motion Obligation:** Every transition and keyframe must respect `@media (prefers-reduced-motion: reduce)` (or Tailwind `motion-reduce:`) by eliminating spatial movement/bounce while keeping instant state clarity or subtle opacity cues.
4. **Timing & Asymmetry Budget:** Micro-interactions (buttons, switches, tooltips) complete in `100ms–220ms`; overlays and drawers complete in `180ms–280ms` with slightly faster exits than entrances. High-frequency keyboard navigation paths (`100+/day`) use `0ms`.
5. **Optical Continuity (No `scale(0)`):** Never collapse popovers, tooltips, or panels to `scale(0)`; anchor `transform-origin` to the trigger and transition from `scale(0.95)` + `opacity: 0`.

## Scope & Activation Boundaries

- **Activate when:** Designing or hardening button hover/press feedback, toggle controls, popover/dialog transitions, disclosure drawers, or reduced-motion interaction fallbacks.
- **Do NOT activate when:** Building non-interactive static markup, server data pipelines, or low-level WebGPU compute/shader loops (`webgpu-performance`).

## Multi-Pass Interaction Protocol

| Pass | Phase | Core Action | Observable Target |
| :--- | :--- | :--- | :--- |
| **1** | **Affordance Inventory** | Enumerate interactive targets (buttons, links, switches, menus, dialogs) and trigger frequency | Target list + frequency tier |
| **2** | **Tactile Injection** | Add `:active` press compression (`active:scale-[0.98]`), `hover:` pointer-gated cues, and trigger-anchored origins | Explicit press/focus/hover states |
| **3** | **Property Isolation** | Replace `transition-all` / layout properties with composite-safe `transform` + `opacity` | Zero layout-thrashing properties |
| **4** | **Frame & Layer Hygiene** | Verify `16.6ms` budget, avoid permanent `will-change` across lists, keep listeners passive | Clean DevTools / static check |
| **5** | **Reduced-Motion Parity** | Add `motion-reduce:` / `@media (prefers-reduced-motion: reduce)` overrides | WCAG 2.3.3 compliance |

## Production Recipes

### 1. Tactile Button Contract (Tailwind + Reduced-Motion Safe)

```tsx
<button
  type="button"
  className="
    inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium
    bg-[var(--accent-primary)] text-[var(--accent-contrast)]
    border border-[oklch(1_0_0/0.12)]
    transition-[transform,background-color,border-color,box-shadow]
    duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]
    [@media(hover:hover)_and_(pointer:fine)]:hover:opacity-90
    focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]
    active:scale-[0.98] active:duration-75
    motion-reduce:transition-none motion-reduce:active:scale-100
    disabled:opacity-40 disabled:pointer-events-none
  "
>
  Deploy Pipeline
</button>
```

### 2. Accessible Popover / Dialog Surface

```css
.ui-dialog-backdrop {
  background-color: oklch(0 0 0 / 0.6);
  transition: opacity 180ms ease-out;
}

.ui-dialog-surface {
  transform: scale(1) translateY(0);
  opacity: 1;
  transition:
    transform 220ms cubic-bezier(0.16, 1, 0.3, 1),
    opacity 180ms ease-out;
}

.ui-dialog-surface[data-state='closed'] {
  opacity: 0;
  transform: scale(0.95) translateY(6px);
}

@media (prefers-reduced-motion: reduce) {
  .ui-dialog-backdrop,
  .ui-dialog-surface {
    transition-duration: 0.01ms !important;
    transform: none !important;
    animation: none !important;
  }
}
```

## Failure Handling & Capability Fallbacks

- **Touch devices sticky hover:** Wrap hover elevations in `@media (hover: hover) and (pointer: fine)` so touch taps never freeze in a hover state.
- **Backdrop blur jank on low-power GPUs:** Keep `backdrop-filter: blur(...)` to small static overlays or drop it in favor of higher-opacity scrims if frame times spike.
- **Gesture / scroll listeners:** Any pointer or wheel tracking attached for interactive feedback must use `{ passive: true }` on `wheel`/`touchmove` and never call `preventDefault()` on normal scroll.
- **Disabled state clarity:** Pair `disabled` with `pointer-events-none` and `opacity-40` so disabled controls never fire `active:scale-[0.98]`.

## Verification-Before-Completion

1. Search modified files (`Grep` / `rg`) to confirm zero `transition-all` or `transition: all` occurrences remain.
2. Verify all interactive buttons/links implement tactile press feedback (`active:scale-[0.98]` or equivalent) and visible `:focus-visible` rings.
3. Verify every transition/keyframe includes `motion-reduce:` or `@media (prefers-reduced-motion: reduce)` handling, and zero `scale(0)` entry states remain.
4. Run project lint/typecheck scripts (e.g. `node .agent/scripts/lint_runner.js` or repo `npm run lint` / `tsc`) and verify clean exit status before reporting completion.

## Touch Scroll-Cancel Press & Hover Dwell (Phase 6B Expansion — `P5B_06#06`)

- **Scrollable-list touch presses:** On touch pointers inside scrolling lists, delay pressed highlight slightly (`~100–150ms`) and cancel immediately on `pointercancel` or vertical scroll delta (`> 8–10px`) so swiping never flashes every row as pressed.
- **Hover dwell for heavy previews/tooltips:** Apply a brief intent delay (`150–300ms`) before opening rich hovercards or lazy-building expensive spatial indices, canceling cleanly on `pointerleave` so sweeping the cursor across dense controls causes zero flicker or CPU spikes.
