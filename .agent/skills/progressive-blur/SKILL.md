---
name: progressive-blur
description: 'Build feathered multi-layer masked backdrop-filter blurs and frosted glass headers/footers using static GPU-safe layers, contrast checks, and reduced-transparency fallbacks.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - 60fps-animation
tools: Read, Grep, Glob, Edit, Write
inputs:
  task: 'string'
  target_file: 'string'
outputs:
  result: 'string'
  verification_status: 'boolean'
trigger:
  - 'progressive blur'
  - 'backdrop-filter'
  - 'glassmorphism'
  - 'frosted header'
---

# Progressive Blur — Multi-Step Masked Backdrop Layers

A single `backdrop-filter: blur(16px)` bar cuts off abruptly against scrolling content. Progressive blur stacks 3–4 static overlapping layers with stepped blur radii and `mask-image` gradients so content softens seamlessly at viewport edges. Defer text/surface contrast math to `better-colors`.

## Activation Boundaries

- **Activate when:** Implementing feathered sticky headers/footers, scroll edge softens, or frosted glass overlays with `backdrop-filter` and gradient masks.
- **DO NOT activate when:** Animating blur radius per scroll frame (anti-pattern—toggle `opacity` on static blurred layers instead) or styling opaque cards.

## Core Patterns

### 1. Three-Layer Progressive Blur Header
```css
.progressive-blur-bar {
  position: sticky; top: 0; z-index: 40; height: 72px; pointer-events: none;
}
.progressive-blur-bar > .blur-layer { position: absolute; inset: 0; }
.blur-layer-1 {
  backdrop-filter: blur(2px); -webkit-backdrop-filter: blur(2px);
  mask-image: linear-gradient(to top, transparent 0%, black 35%);
}
.blur-layer-2 {
  backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px);
  mask-image: linear-gradient(to top, transparent 25%, black 68%);
}
.blur-layer-3 {
  backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
  mask-image: linear-gradient(to top, transparent 55%, black 100%);
}
```
Keep interactive navigation controls in a sibling layer above (`pointer-events: auto`) so `pointer-events: none` on the blur backdrop never swallows clicks.

### 2. Glass Surface & Reduced-Transparency Fallback
```css
.glass-surface {
  background: rgb(255 255 255 / 0.72);
  backdrop-filter: blur(16px) saturate(160%);
  -webkit-backdrop-filter: blur(16px) saturate(160%);
  border: 1px solid rgb(255 255 255 / 0.3);
}
@media (prefers-color-scheme: dark) {
  .glass-surface { background: rgb(18 18 20 / 0.76); border-color: rgb(255 255 255 / 0.1); }
}
@media (prefers-reduced-transparency: reduce) {
  .glass-surface, .progressive-blur-bar > .blur-layer {
    backdrop-filter: none; -webkit-backdrop-filter: none;
  }
  .glass-surface { background: rgb(255 255 255 / 0.96); }
}
@media (prefers-reduced-transparency: reduce) and (prefers-color-scheme: dark) {
  .glass-surface { background: rgb(18 18 20 / 0.96); }
}
@supports not (backdrop-filter: blur(1px)) {
  .glass-surface { background: rgb(255 255 255 / 0.92); }
}
@supports not (backdrop-filter: blur(1px)) {
  @media (prefers-color-scheme: dark) {
    .glass-surface { background: rgb(18 18 20 / 0.92); }
  }
}
```

## Decisions & Negative Constraints

- **Never animate `backdrop-filter: blur(...)` radius** during scroll or hover—offscreen backdrop re-sampling saturates mobile GPUs. Pre-render static blur layers and transition only `opacity` (`<=200ms`).
- **Cap stacked edge layers at `3–4`** and avoid dozens of simultaneous `backdrop-filter` cards in scrolling feeds.
- **Avoid** placing body copy on `<0.6` alpha glass over busy photography without WCAG AA contrast verification (`>= 4.5:1`).
- **Legitimate exceptions:** Static modal scrims (`backdrop-filter: blur(8px)`) need only one unmasked layer while open.

## Failure Handling & Fallbacks

- **Missing `backdrop-filter` or `mask-image`:** Solid/gradient surface fallback (`linear-gradient(to bottom, var(--surface-bg) 40%, transparent)`) preserves header legibility.
- **Broken `position: sticky`:** Avoid `overflow: hidden` on ancestors (`overflow-x: clip` preserves sticky positioning).

## Verification Criteria

- Zero animations mutate `backdrop-filter` or `filter: blur()` values; only `opacity` transitions are permitted.
- Edge fade stacks `<=4` layers with `pointer-events: none` strictly on decorative blur layers.
- `@media (prefers-reduced-transparency: reduce)` and `@supports not (backdrop-filter: blur(1px))` fallbacks maintain readable contrast.
