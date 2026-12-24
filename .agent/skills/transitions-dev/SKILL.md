---
name: transitions-dev
description: 'Writes zero-dependency production CSS transitions for cards, grid-template-rows accordions, @starting-style modal/popover entries, sliding indicators, hover-capability guards, and reduced-motion fallbacks.'
version: 1.0.0
last-updated: 2026-12-21
trigger:
  - 'css transition'
  - 'grid-template-rows'
  - '@starting-style'
  - 'accordion transition'
  - 'modal transition'
references:
  - references/domains/motion/motion-performance.md
---

# Production CSS Transitions

Zero-dependency, compositor-safe CSS transition patterns for interactive surfaces, height-agnostic accordions, entry/exit overlays, and indicator tracks.

## Scope & Activation Boundaries

- **Activate when:** Implementing standard UI state transitions (hover elevation, expandable disclosures, dialogs, tabs, drawers) in CSS or Tailwind without needing a JS animation runtime.
- **Do NOT activate when:** Building velocity-driven drag gestures (`to-spring-or-not-to-spring`), multi-step scroll timelines (`gsap-scrolltrigger`), or WebGPU/Canvas scenes (`webgpu-performance`).

## Core Property Rules

- **Never use `transition: all`:** Enumerate exact properties (`transform`, `opacity`, `background-color`, `border-color`, `box-shadow`) so unrelated layout or font changes never trigger unintended transitions.
- **Keep durations within UI budgets:** `100ms–160ms` for presses/toggles, `160ms–240ms` for cards/menus/modals, slightly faster exits than entrances.
- **Gate hover lift behind pointer capability:** Prevent sticky hover states on touch devices with `@media (hover: hover) and (pointer: fine)`.

## Production Patterns

### 1. Tactile Surface & Press State
Prefer animating `opacity` on a pre-rendered shadow pseudo-element when animating shadow heavily on large lists, or keep `box-shadow` short on isolated cards:

```css
.tx-card {
  transition:
    transform 180ms cubic-bezier(0.16, 1, 0.3, 1),
    border-color 150ms ease-out,
    box-shadow 180ms ease-out;
}

@media (hover: hover) and (pointer: fine) {
  .tx-card:hover {
    transform: translateY(-2px);
  }
}

.tx-card:active {
  transform: translateY(0) scale(0.99);
  transition-duration: 90ms;
}
```

### 2. Height-Agnostic Accordion (`grid-template-rows`)
Avoid `max-height: 999px` hacks (which break easing symmetry) and avoid animating `height: auto` unless targeting browsers with verified `interpolate-size: allow-keywords` support:

```css
.tx-accordion {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  transition:
    grid-template-rows 220ms cubic-bezier(0.16, 1, 0.3, 1),
    opacity 160ms ease-out;
}

.tx-accordion[data-open='true'] {
  grid-template-rows: 1fr;
  opacity: 1;
}

.tx-accordion-inner {
  min-height: 0;
  overflow: hidden;
}
```

Note: Include `min-height: 0` on `.tx-accordion-inner` so grid track shrinking never stalls on intrinsic child height.

### 3. Dialog / Popover Entry & Exit (`@starting-style` + `transition-behavior`)
Native `<dialog>` or `[popover]` elements switch `display: none` ↔ `block`. Combine `transition-behavior: allow-discrete` with `@starting-style` (progressive enhancement with instant-show fallback in older engines):

```css
.tx-dialog {
  opacity: 0;
  transform: scale(0.96) translateY(6px);
  transition:
    opacity 180ms ease-out,
    transform 220ms cubic-bezier(0.16, 1, 0.3, 1),
    display 220ms allow-discrete,
    overlay 220ms allow-discrete;
}

.tx-dialog[open] {
  opacity: 1;
  transform: scale(1) translateY(0);
}

@starting-style {
  .tx-dialog[open] {
    opacity: 0;
    transform: scale(0.96) translateY(6px);
  }
}
```

Never start overlays from `scale(0)`; `scale(0.95–0.97)` preserves optical continuity and origin alignment.

### 4. Composited Sliding Tab Indicator
Drive position and scale via CSS custom properties (`--tab-x`, `--tab-scale-x`) using `transform` rather than animating `left` and `width`:

```css
.tx-tab-indicator {
  transform-origin: left center;
  transform: translate3d(var(--tab-x, 0px), 0, 0) scaleX(var(--tab-scale-x, 1));
  transition: transform 200ms cubic-bezier(0.2, 0, 0, 1);
}
```

## Reduced-Motion Guardrail

Always include a dedicated reduced-motion block resetting spatial transforms and shrinking durations:

```css
@media (prefers-reduced-motion: reduce) {
  .tx-card,
  .tx-accordion,
  .tx-dialog,
  .tx-tab-indicator {
    transition-duration: 0.01ms !important;
  }
}
```

## Failure Handling & Capability Fallbacks

- **Browsers without `@starting-style` / `allow-discrete`:** Open/close still succeeds cleanly via `[open]` final styles (`opacity: 1; transform: scale(1)`) — only the entry/exit transition degrades to an instant swap.
- **Hidden closed accordions receiving keyboard focus:** Pair `data-open="false"` with the HTML `inert` attribute (or `visibility: hidden` after close) so tab focus never enters collapsed inner links.
- **Unintended initial page-load transition:** Ensure initial state classes render synchronously in SSR/HTML rather than toggling immediately after hydration without `@starting-style`.

## Verification Checklist

- Zero occurrences of `transition: all` or `transition-all`.
- Hover transitions are wrapped in `@media (hover: hover) and (pointer: fine)`.
- Collapsed accordions set `min-height: 0` and `inert` / non-focusable hidden states.
- Overlays scale from `0.95–0.97` (never `0`) and degrade cleanly if `@starting-style` is unsupported.
- `@media (prefers-reduced-motion: reduce)` neutralizes durations and spatial shifts.
