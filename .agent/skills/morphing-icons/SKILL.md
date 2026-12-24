---
name: morphing-icons
description: 'Build optical-mass-balanced SVG state-morphing icons—Play/Pause dual-path Bézier morphs, tri-state menu/close/back lines, Sun/Moon masks, and Copy/Check transitions—with reduced-motion swaps.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - micro-interaction
  - accessible-animation
tools: Read, Grep, Glob, Edit, Write
inputs:
  task: 'string'
  target_file: 'string'
outputs:
  result: 'string'
  verification_status: 'boolean'
trigger:
  - 'morphing icon'
  - 'icon morph'
  - 'play pause morph'
  - 'hamburger to close'
  - 'sun moon toggle'
---

# Morphing Icons — Optical Balance & SVG State Transitions

Swapping `<PlayIcon />` for `<PauseIcon />` via unmounting creates harsh visual pops. Continuous SVG morphs preserve stroke weight and perceived mass across transitions (`160–240ms`), while compensating for optical center-of-mass offsets so icons stay anchored rather than drifting sideways.

## Activation Boundaries

- **Activate when:** Implementing two- or three-state interactive SVG icon morphs (Play/Pause, Menu/Close/Back, Sun/Moon, Copy/Check, chevron flips).
- **DO NOT activate when:** Embedding designer-authored character animations (`lottie-animation`), large non-icon SVG illustrations (`svg-animation`), or plain button press scale (`micro-interaction`).

## Optical Balance & Geometry Rules

1. **Play vs. Pause Optical Center Shift:** In a `24x24` viewBox, a Play triangle's visual center sits left of bounding center (`~x = 11.8` vs Pause bars at `12.0`). Split the triangle into two 4-vertex trapezoids to morph seamlessly into two Pause bars, shifting Play `+1px` horizontally when paused (Play icon visible).
2. **Matching Path Topology:** Interpolating SVG `d` strings requires identical command types and vertex counts in both states; otherwise decompose the icon into `<line>`/`<circle>` primitives.
3. **Instance-Unique `<mask>` IDs:** In Sun/Moon `<mask>` icons, generate IDs with `useId()` (never static `id="moon-mask"`) so multiple toggles on one page never collide.

## Core Patterns

### 1. Dual-Path Play / Pause Morph (`24x24`)
```tsx
// Uses framer-motion or motion/react (verify package.json)
const leftPath = isPlaying
  ? 'M 6 5 L 10 5 L 10 19 L 6 19 Z'
  : 'M 7 5 L 13 8.7 L 13 15.3 L 7 19 Z';
const rightPath = isPlaying
  ? 'M 14 5 L 18 5 L 18 19 L 14 19 Z'
  : 'M 13 8.7 L 19 12 L 19 12 L 13 15.3 Z';
```
Render inside `<button type="button" aria-label={isPlaying ? 'Pause' : 'Play'} aria-pressed={isPlaying}>` with a visible `:focus-visible` outline.

### 2. Tri-State Nav Icon & Copy/Check
- **Menu / Close / Back:** Animate three `<line>` primitives (`x1`, `y1`, `x2`, `y2`) over `200–220ms` (`cubic-bezier(0.16, 1, 0.3, 1)`), scaling/fading the middle bar only in `close`.
- **Copy / Check:** Cross-fade or draw-on (`pathLength: 0 -> 1` in `180ms`), catch `navigator.clipboard.writeText` errors cleanly, and expose status text (`aria-label` or `aria-live="polite"`).

## Decisions & Negative Constraints

- **Avoid** unguarded `navigator.clipboard.writeText` or `navigator.vibrate` calls; handle permission rejections and missing APIs gracefully.
- **Avoid** stretching stroke widths during transforms (`vector-effect="non-scaling-stroke"` or uniform coordinates).
- **Legitimate exceptions:** When JS bundle weight outweighs path morphing, cross-fading two static SVG icons with `rotate(45deg)` + `scale(0.85 -> 1)` in pure CSS (`160ms`) is preferable.

## Failure Handling & Fallbacks

- **Reduced motion:** Swap directly or cross-fade `<=150ms` opacity (`useReducedMotion()` / `@media (prefers-reduced-motion: reduce)`).
- **Cross-browser CSS `d: path()` differences:** Prefer SVG primitive attributes (`line`, `circle`, `transform`) or Motion path interpolation when targeting Safari/Firefox consistently.

## Verification Criteria

- Morphing `<path>` states have identical vertex counts; `<mask>` IDs use `useId()`.
- Controls use `<button type="button">` with dynamic `aria-label`, `aria-pressed`, and `:focus-visible` ring; clipboard failures are caught.
- `prefers-reduced-motion: reduce` resolves via instant swap or `<=150ms` fade.
