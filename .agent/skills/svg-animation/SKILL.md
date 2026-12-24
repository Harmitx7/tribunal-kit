---
name: svg-animation
description: 'Implements and optimizes vector SVG animations including viewBox scaling, transform-box origin calibration, stroke-dashoffset path draw-on, path morphing, CSS offset-path trajectories, SVG filter budgets, and WCAG vector accessibility.'
version: 1.0.0
last-updated: 2026-12-21
trigger:
  - 'svg animation'
  - 'stroke-dashoffset'
  - 'svg morph'
  - 'getTotalLength'
  - 'offset-path'
  - 'transform-box'
references:
  - references/domains/motion/motion-performance.md
---

# SVG Vector Animation & Geometry Trade-offs

Precision guide for animating SVGs with crisp subpixel rendering, accurate transform origins, calibrated stroke draw-ons, path morphing rules, and explicit CSS vs SMIL vs JS library trade-offs.

## Scope & Activation Boundaries

- **Activate when:** Animating SVG icons, stroke illustrations, path morphs, vector trajectories (`offset-path`), or auditing SVG rendering performance and vector accessibility.
- **Do NOT activate when:** Rendering >100 dynamic procedural curves/particles per frame (switch to Canvas 2D / WebGL / `webgpu-performance`), or building standard HTML box transitions (`transitions-dev`).

## Technique Selection: CSS/WAAPI vs SMIL vs JS Libraries

| Goal | Recommended Mechanism | Trade-off / Caveat |
| :--- | :--- | :--- |
| Icon hover/rotate/scale & simple draw-on | Pure CSS / WAAPI (`transform`, `opacity`, `stroke-dashoffset`) | Zero bundle cost, compositor-friendly for transforms; normalize `pathLength="1"` for zero-JS draw-on |
| Unaligned path morphing (different point counts) | GSAP `MorphSVGPlugin` (`gsap-plugins`) or Flubber | CSS `d: path(...)` only interpolates identical command signatures and anchor counts |
| Timeline-synced multi-stroke schematics | Motion `pathLength` or GSAP `DrawSVGPlugin` / `timeline` | Use only if Motion or GSAP is already in `package.json` |
| Declarative `<animate>` / `<animateTransform>` (SMIL) | Standalone static `.svg` files where JS is stripped (`<img>`) | Avoid inside interactive app components: awkward interruptibility, poor reduced-motion scripting, weak devtools |

## Coordinate System & Transform Origin Rules

1. **Always declare `viewBox`:** Never hardcode fixed `width`/`height` without a `viewBox="0 0 W H"`. Add `preserveAspectRatio="xMidYMid meet"` when responsive scaling must stay proportional.
2. **Preserve stroke thickness on scale:** Apply `vector-effect="non-scaling-stroke"` when lines should stay crisp across container breakpoints.
3. **Fix SVG transform pivots:** SVG child nodes default to the SVG root `(0, 0)` origin rather than their own bounding box. Always declare:
   ```css
   .svg-icon-part {
     transform-box: fill-box;
     transform-origin: center;
   }
   ```
   (Or use GSAP `svgOrigin` when orbiting multiple shapes around a shared canvas point.)

## Stroke Draw-On Patterns

### Zero-JS Normalized Draw-On (`pathLength="1"`)
When animating simple marks/checkmarks without measuring pixels in JS, normalize the path length directly in SVG:

```html
<svg viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
  <path
    class="draw-check"
    d="M5 12.5l4.2 4.2L19 7"
    pathLength="1"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
  />
</svg>
```
```css
.draw-check {
  stroke-dasharray: 1;
  stroke-dashoffset: 1;
  transition: stroke-dashoffset 260ms cubic-bezier(0.22, 1, 0.36, 1);
}
.is-complete .draw-check {
  stroke-dashoffset: 0;
}
```

### Dynamic JS Calibration (`getTotalLength()`)
For dashed or variable-length paths where `pathLength="1"` is unsuitable, measure `pathRef.current.getTotalLength()` once inside `useLayoutEffect` / `onMounted` (never inside a scroll/frame loop) and store the result before transitioning `stroke-dashoffset`.

## Path Morphing & `offset-path` Trajectories

- **Native CSS `d: path(...)` morphing:** Requires exact parity in command count, command types (`C`, `Q`, `L`), and winding direction (both clockwise or both counter-clockwise) between start and end states; mismatched paths snap abruptly without interpolation.
- **Unequal path morphing:** Delegate to GSAP `MorphSVGPlugin` (`type: 'rotational'`, calibrated `shapeIndex`) when installed, or normalize paths offline during asset prep.
- **Path trajectories:** Prefer CSS `offset-path: path('...')` with `offset-rotate: auto` and animating `offset-distance: 0%` → `100%` rather than computing tangent angles in JS every frame.

## SVG Performance & GPU Layer Discipline

- **Never animate SVG filter primitives frame-by-frame:** Animating `<feGaussianBlur stdDeviation>`, `<feTurbulence baseFrequency>`, or `<feDisplacementMap>` triggers heavy CPU/GPU rasterization every frame. Bake static glow/shadow layers once and animate `opacity` or `transform` on a wrapper instead.
- **Never mutate raw `d` strings in 60fps JS loops** across dozens of elements (forces DOM path re-parsing).
- **Avoid animating `height`/`width` on HTML bars** for SVG visualizers; scale composited `transform: scaleY(...)` with `transform-origin: bottom` instead.
- **Scope GPU promotion:** Apply `will-change: transform` only to actively animating vector containers and clean it up after one-shot entrances.

## Accessibility & Reduced Motion

- **Decorative SVGs:** `aria-hidden="true"` and `focusable="false"`.
- **Informational SVGs (charts, diagrams, status icons without visible label):** `role="img"` with `<title id="...">` + `<desc id="...">` linked via `aria-labelledby`.
- **Unique `<defs>` IDs:** Generate unique gradient/clipPath IDs (`useId()` in React) so duplicate SVG instances never break when one unmounts.
- **Reduced motion:**
  ```css
  @media (prefers-reduced-motion: reduce) {
    .draw-check,
    .svg-orbit {
      transition-duration: 0.01ms !important;
      animation: none !important;
      stroke-dashoffset: 0 !important;
    }
  }
  ```

## Failure Handling & Capability Fallbacks

- **`getTotalLength()` in SSR/tests:** Guard `typeof pathEl.getTotalLength === 'function'` (JSDOM and SSR lack SVG geometry engines) and fall back to `pathLength="1"`.
- **Clipped glow/drop-shadow filters:** Expand `<filter x="-25%" y="-25%" width="150%" height="150%">` or add `overflow-visible` when strokes extend past the `viewBox`.
- **Unsupported CSS `d: path()`:** Check browser support or keep states toggleable via crisp opacity crossfade if path interpolation fails.

## Verification Checklist

- Every `<svg>` declares `viewBox`, proper `aria-hidden` or `role="img"` semantics, and unique `<defs>` IDs.
- Rotating/scaling sub-elements set `transform-box: fill-box; transform-origin: center;`.
- Zero frame-by-frame mutations of `<feGaussianBlur>`/`<feTurbulence>` attributes or raw `d` strings in hot loops.
- Draw-on strokes render completed (`stroke-dashoffset: 0`) under `@media (prefers-reduced-motion: reduce)` and survive SSR/test environments lacking `getTotalLength()`.
