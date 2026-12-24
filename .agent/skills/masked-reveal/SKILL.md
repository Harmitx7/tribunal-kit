---
name: masked-reveal
description: 'Build editorial image wipes, split-line heading reveals, cursor spotlight masks, and iris portals using CSS clip-path, mask-image, view-timeline, and screen-reader-safe markup.'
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
  - 'masked reveal'
  - 'clip-path reveal'
  - 'text mask'
  - 'spotlight reveal'
  - 'iris reveal'
---

# Masked Reveal — Editorial Wipes, Split Lines & Spotlight Masks

Reserve geometric clipping and mask reveals for editorial heroes, media frames, and showcase headings—never dense data tables or every card in a feed.

## Activation Boundaries

- **Activate when:** Creating directional `clip-path` wipes (`inset`, `polygon`, `circle`), overflow-masked split-line headline reveals, or `mask-image` cursor spotlights.
- **DO NOT activate when:** Animating routine controls (`micro-interaction`) or standard scroll progress (`animation-on-scroll`).

## Method & Cost Selection

- **`clip-path: inset()` / `polygon()` / `circle()`:** Low–moderate cost; ideal for curtain wipes, slanted reveals, and radial iris portals.
- **`mask-image: radial-gradient(...)`:** Moderate raster cost; ideal for soft-feathered cursor spotlights.
- **SVG `<mask>` / `<clipPath>`:** High offscreen alpha buffer cost on `3x` mobile Retina screens—avoid running >2 full-viewport alpha masks concurrently.

## Core Patterns

### 1. Screen-Reader-Safe Split-Line Reveal
```tsx
export function SplitLineReveal({ lines }: { lines: string[] }) {
  return (
    <h2 className="tracking-tight">
      <span className="sr-only">{lines.join(' ')}</span>
      <span aria-hidden="true" className="block">
        {lines.map((line, i) => (
          <span key={`${line}-${i}`} className="block overflow-hidden pb-1">
            <span className="reveal-line block" style={{ animationDelay: `${i * 75}ms` }}>
              {line}
            </span>
          </span>
        ))}
      </span>
    </h2>
  );
}
```
```css
@media (prefers-reduced-motion: no-preference) {
  .reveal-line { animation: line-rise 520ms cubic-bezier(0.16, 1, 0.3, 1) both; }
}
@keyframes line-rise {
  from { transform: translate3d(0, 108%, 0); }
  to { transform: translate3d(0, 0, 0); }
}
```
Include `pb-1` (or `padding-bottom: 0.12em`) so descenders (`g`, `y`, `p`) never get clipped by `overflow: hidden`.

### 2. Zero-Re-Render Cursor Spotlight (`rAF` + CSS Variables)
Update `--mx` and `--my` inside `requestAnimationFrame` on `onPointerMove`—never call React `setState` on every pointer move, and cancel any pending `rAF` on unmount:
```css
.spotlight-overlay {
  pointer-events: none; opacity: 0; transition: opacity 200ms ease-out;
  background: radial-gradient(circle 260px at var(--mx, 50%) var(--my, 50%), rgb(255 255 255 / 0.08), transparent 75%);
  mask-image: radial-gradient(circle 220px at var(--mx, 50%) var(--my, 50%), black 20%, transparent 100%);
}
.spotlight-host:hover .spotlight-overlay { opacity: 1; }
@media (hover: none) { .spotlight-overlay { display: none; } }
```

### 3. Scroll-Driven Curtain Wipe (Visible Default)
Guard `clip-path: inset(0 0 100% 0)` inside both `@media (prefers-reduced-motion: no-preference)` and `@supports (animation-timeline: view())` so unsupported browsers and reduced-motion users always see the unclipped image.

## Decisions & Negative Constraints

- **Always pair** split-line visual spans (`aria-hidden="true"`) with intact `.sr-only` text for screen readers.
- **Avoid** permanent `will-change: clip-path` on large lists; scope only to active hero reveals.
- **Legitimate exceptions:** Hero image wipes paired with gentle counter-scale (`1.12 -> 1`) may run `700–900ms` once on reveal when reduced motion is off.

## Failure Handling & Fallbacks

- **Font-load reflow / descender clipping:** Use relative bottom padding (`0.12em`) and line-height `>= 1.15`.
- **Touch devices / reduced motion:** Disable cursor spotlight via `@media (hover: none)` and suppress clip/slide transforms under `prefers-reduced-motion: reduce` (`<=200ms` opacity fade or instant visible).

## Verification Criteria

- Headings expose unified `.sr-only` text with `aria-hidden="true"` visual lines and unclipped descenders.
- Cursor spotlights mutate CSS vars in `rAF` (no `setState` per mouse move) and hide on `@media (hover: none)`.
- Content remains visible when `animation-timeline` is unsupported or `prefers-reduced-motion: reduce` is enabled.
