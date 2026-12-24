---
name: accessible-animation
description: 'Implement tiered prefers-reduced-motion behavior and WCAG 2.2 AA vestibular-safe substitutions in CSS, SSR-safe React hooks, Framer Motion, and GSAP matchMedia while preserving progress cues.'
version: 1.0.0
last-updated: 2026-12-21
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
  - 'reduced motion'
  - 'prefers-reduced-motion'
  - 'accessible animation'
  - 'vestibular'
  - 'motion accessibility'
---

# Accessible Animation — Tiered Reduced-Motion Architecture

This skill is the canonical motion owner for `prefers-reduced-motion` and vestibular safety (defer broader ARIA/contrast/keyboard rules to `ui-accessibility-engineer`). Apply tiered reduction instead of deleting all feedback—remove spatial travel, zoom, parallax, and flashes while preserving clarity via `<=200ms` opacity cross-fades or instant snaps.

## Activation Boundaries

- **Activate when:** Auditing/implementing `prefers-reduced-motion`, replacing vestibular triggers, or enforcing WCAG 2.3.1 (flashes), 2.3.3 (interaction motion), and 2.2.2 (pause/stop/hide).
- **DO NOT activate when:** Auditing non-motion accessibility (`ui-accessibility-engineer`) or compositor budgets (`60fps-animation`).

## Vestibular Trigger Substitution Matrix

| Disorienting Trigger | Hazard | Reduced-Motion Alternative |
| :--- | :--- | :--- |
| Parallax / scroll shift | Nausea, imbalance | Static layout + `<=200ms` opacity fade or instant state |
| Multi-axis 3D flip | Visual vertigo | Instant swap or `150ms` opacity cross-fade |
| Zoom / scale (`> 1.05x`) | Depth distortion | `120–150ms` opacity dissolve at `scale: 1` |
| Infinite spinners | Cognitive fatigue | Slow opacity pulse or determinate text/progress bar |
| Off-canvas fly-in | Visual lurching | In-place `<=150ms` opacity dissolve keeping focus |
| Auto-playing marquee | Reading disruption | Paused by default + Play/Pause button (WCAG 2.2.2) |

## Implementation Patterns

### 1. Non-Destructive CSS Reset (`0.01ms` keeps JS events firing)
```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
  .accessible-fade { transition: opacity 150ms ease-out !important; }
}
```

### 2. SSR-Safe React Hook (`useAccessibleMotion`)
```tsx
import { useEffect, useState } from 'react';

export function useAccessibleMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-reduced-motion: reduce)') : undefined;
    if (!mq) return;
    setReduced(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return reduced;
}
```

### 3. Library Parity & Progress Preservation
- **Framer Motion / Motion:** Wrap root in `<MotionConfig reducedMotion="user">` (or use `useReducedMotion()` for custom SVG/canvas motion, keeping `duration <= 0.15` on opacity transitions).
- **GSAP v3:** Split timelines inside `gsap.matchMedia()` (`no-preference` vs `reduce`) and call `mm.revert()` on unmount (see `references/domains/motion/gsap-v3-lifecycle.md`).
- **Progress preservation:** Never freeze progress bars at `0%` or leave sections stuck at `opacity: 0`; snap to the authoritative value or cross-fade in `<=200ms`.

## Decisions & Negative Constraints

- **Avoid** `animation: none` / `transition: none` globally if JS awaits `transitionend`/`animationend`; `0.01ms` ensures completion events fire.
- **Avoid** reading `window.matchMedia` synchronously inside SSR `useState` initializers (causes hydration mismatch).
- **Avoid** >3 flashes/sec (WCAG 2.3.1) regardless of motion preference.
- **Legitimate exceptions:** Essential progress indicators (upload `%`, streaming cursor, calm skeleton pulse) may stay active under reduced motion once spatial motion is removed.

## Failure Handling & Fallbacks

- When `useReducedMotion()` is `null` during SSR hydration, keep initial HTML visible (`opacity: 1`) or apply calm opacity-only transitions until mounted.

## Verification Criteria

- Parallax, zoom, 3D flips, and spatial fly-ins degrade cleanly under `(prefers-reduced-motion: reduce)` with visible (`opacity: 1`) final states and preserved progress.
- Loops >5s expose a Pause control; verify under `reducedMotion: 'reduce'` when Playwright/browser tooling is available (`[UNVERIFIED]` otherwise).
