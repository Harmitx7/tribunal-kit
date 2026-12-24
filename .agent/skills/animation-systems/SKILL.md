---
name: animation-systems
description: 'Define centralized motion design tokens—duration tiers, cubic-bezier easings, spring presets, and reduced-motion overrides—shared across CSS custom properties, Tailwind config, and TypeScript.'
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
  - 'animation system'
  - 'motion tokens'
  - 'duration tokens'
  - 'easing tokens'
  - 'design system motion'
---

# Animation Systems — Global Motion Tokens & Taxonomy

Scattered literal durations (`175ms`, `350ms`, `420ms`) break interface rhythm. Centralize durations and curves as design tokens shared across CSS custom properties, Tailwind config, and TypeScript dictionaries with a built-in reduced-motion collapse tier. Defer individual spring vs. easing selection to `to-spring-or-not-to-spring`.

## Activation Boundaries

- **Activate when:** Creating or refactoring design-system motion tokens (`tokens/motion.css`, Tailwind `transitionDuration`/`transitionTimingFunction`, `@theme`, or TS dictionaries).
- **DO NOT activate when:** Implementing a single widget transition (`micro-interaction`), profiling jank (`fixing-motion-performance`), or writing Framer/GSAP code (`framer-motion-expert`, `gsap-core`).

## Canonical Token Taxonomy

| Token | Value | Interaction Scope |
| :--- | :--- | :--- |
| `--duration-instant` | `80ms` | Active press, checkbox tick, immediate cue |
| `--duration-fast` | `150ms` | Hover states, tooltips, focus rings, badges |
| `--duration-normal` | `220ms` | Dropdowns, tabs, segmented switches, popovers |
| `--duration-deliberate` | `320ms` | Modals, drawers, accordions, section transitions |
| `--duration-celebrate` | `500ms` | Rare onboarding sweeps or completion states |
| `--ease-snappy` | `cubic-bezier(0.2, 0, 0, 1)` | Tactile press/release, direct pointer feedback |
| `--ease-out-ui` | `cubic-bezier(0.16, 1, 0.3, 1)` | Entrances, unfolds, arriving panels |
| `--ease-in-ui` | `cubic-bezier(0.7, 0, 0.84, 0)` | Exits, dismissals, unmount fades |
| `--ease-in-out` | `cubic-bezier(0.65, 0, 0.35, 1)` | Symmetrical shifts between resting spots |
| `--ease-spring` | `cubic-bezier(0.34, 1.56, 0.64, 1)` | Playful toggles and small badge pop-ins only |

## CSS Source of Truth & Mirrors

```css
:root {
  --duration-instant: 80ms;
  --duration-fast: 150ms;
  --duration-normal: 220ms;
  --duration-deliberate: 320ms;
  --duration-celebrate: 500ms;
  --ease-snappy: cubic-bezier(0.2, 0, 0, 1);
  --ease-out-ui: cubic-bezier(0.16, 1, 0.3, 1);
  --ease-in-ui: cubic-bezier(0.7, 0, 0.84, 0);
  --ease-in-out: cubic-bezier(0.65, 0, 0.35, 1);
  --ease-spring: cubic-bezier(0.34, 1.56, 0.64, 1);
  --transition-press: transform var(--duration-instant) var(--ease-snappy);
  --transition-fade: opacity var(--duration-fast) var(--ease-out-ui);
}

@media (prefers-reduced-motion: reduce) {
  :root {
    --duration-instant: 0.01ms;
    --duration-fast: 0.01ms;
    --duration-normal: 100ms;
    --duration-deliberate: 120ms;
    --duration-celebrate: 150ms;
    --ease-snappy: ease-out;
    --ease-out-ui: ease-out;
    --ease-spring: ease-out;
  }
}
```
Point Tailwind `transitionDuration` / `transitionTimingFunction` (or v4 `@theme`) at `var(--duration-*)` / `var(--ease-*)` so reduced-motion overrides propagate automatically. Mirror numeric seconds (`0.08`, `0.15`, `0.22`, `0.32`) and springs (`springSnappy: { type: 'spring', stiffness: 480, damping: 30, mass: 0.8 }`, `springBouncy: { type: 'spring', stiffness: 380, damping: 20, mass: 1 }`) in TS for Motion/Framer.

## Decisions & Negative Constraints

- **Avoid** `transition: all` in composite tokens; name `transform` and `opacity` explicitly.
- **Avoid** `--ease-spring` overshoot on exits or destructive dialogs—use `--ease-in-ui` or `--ease-out-ui`.
- **Legitimate exceptions:** Drag/scroll physics derive timing from input velocity rather than fixed duration tokens.

## Failure Handling & Fallbacks

- Import typed TS mirrors in canvas/WebGL code unable to read CSS vars, keeping `--duration-instant`/`fast` at `0.01ms` under reduced motion so `transitionend` resolves.

## Verification Criteria

- Motion durations and curves live in one authoritative token source with matching CSS/Tailwind/TS values, reduced-motion collapse `<=150ms`, and zero `transition: all` composites.
