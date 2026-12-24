---
name: gsap-plugins
description: 'Registers and configures official GSAP v3 plugins including Flip, Draggable, InertiaPlugin, Observer, ScrollToPlugin, ScrollSmoother, SplitText, ScrambleText, DrawSVG, MorphSVG, MotionPath, CustomEase, Physics2D, and GSDevTools.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - gsap-core
trigger:
  - 'gsap plugin'
  - 'Flip'
  - 'Draggable'
  - 'SplitText'
  - 'DrawSVG'
  - 'MorphSVG'
  - 'MotionPath'
  - 'ScrollToPlugin'
  - 'Observer'
references:
  - references/domains/motion/gsap-v3-lifecycle.md
  - references/domains/motion/motion-performance.md
---

# GSAP v3 Plugins Reference & Registration

Practical integration guide for registering, configuring, and safely reverting GSAP v3 plugins. (ScrollTrigger has its own dedicated skill: `gsap-scrolltrigger`.)

## Scope & Activation Boundaries

- **Activate when:** `gsap` is installed or explicitly requested and the task uses any GSAP plugin (`ScrollToPlugin`, `ScrollSmoother`, `Flip`, `Draggable`, `InertiaPlugin`, `Observer`, `SplitText`, `ScrambleTextPlugin`, `DrawSVGPlugin`, `MorphSVGPlugin`, `MotionPathPlugin`, `MotionPathHelper`, `CustomEase`, `EasePack`, `CustomWiggle`, `CustomBounce`, `Physics2DPlugin`, `PhysicsPropsPlugin`, `PixiPlugin`, or dev-only `GSDevTools`).
- **Do NOT activate when:** Core tweens suffice without plugins, or the project does not use GSAP. Verify plugin availability in the installed `gsap` package (note: GSAP 3.13+ bundled formerly Club plugins under standard `gsap` distribution; older versions require verifying `node_modules/gsap/<Plugin>.js` exists before importing).

## Registration Rule

Register every plugin once at app boot before first use so tree-shaking retains it:

```js
import gsap from 'gsap';
import { Flip } from 'gsap/Flip';
import { Draggable } from 'gsap/Draggable';
import { ScrollToPlugin } from 'gsap/ScrollToPlugin';

gsap.registerPlugin(Flip, Draggable, ScrollToPlugin);
```

- Never call `gsap.registerPlugin()` inside hot render loops or SSR execution.
- Never bundle `GSDevTools` or `MotionPathHelper` into production builds.

## Scroll Plugins

### `ScrollToPlugin`
Animates window or container scroll offset without ScrollTrigger:
```js
gsap.to(window, { duration: 0.7, scrollTo: { y: '#pricing', offsetY: 64 }, ease: 'power2.inOut' });
gsap.to(scrollEl, { duration: 0.5, scrollTo: { x: 'max' } });
```
Key config: `x`, `y` (number or `'max'`), `element`, `offsetX`, `offsetY`. Respect `prefers-reduced-motion` by switching `duration: 0` (instant jump) and honor `autoKill: true` so user scroll interrupts cleanly.

### `ScrollSmoother`
Requires `ScrollTrigger` registered first and the fixed wrapper DOM structure: `#smooth-wrapper` > `#smooth-content` (keep `position: fixed` UI outside `#smooth-wrapper`). Always revert inside framework teardown; disable or soften on reduced-motion preferences so native scrolling stays predictable.

## Layout & Input Plugins

### `Flip` (First, Last, Invert, Play)
```js
const state = Flip.getState('.card');
// Perform DOM/class/grid mutation
Flip.from(state, { duration: 0.45, ease: 'power2.inOut', absolute: true, scale: true });
```
Options: `absolute` (prevents sibling flow jumps during transition), `nested` (measures only top-level children for nested transforms), `scale` (scales instead of animating width/height, default `true`), `simple` (position + scale only, faster).

### `Draggable` & `InertiaPlugin`
```js
gsap.registerPlugin(Draggable, InertiaPlugin);
const [drag] = Draggable.create('.handle', {
  type: 'x,y', // or 'x' | 'y' | 'rotation' | 'scroll'
  bounds: '#rail',
  edgeResistance: 0.65,
  inertia: true,
  onDragEnd() { /* commit snapped state */ },
});
// Teardown: drag.kill() or let gsap.context() revert it
```
Key options: `type`, `bounds` (element/selector/`{ minX, maxX, minY, maxY }`), `edgeResistance` (0–1), `inertia`, `cursor`, `onDragStart`, `onDrag`, `onDragEnd`, `onThrowUpdate`, `onThrowComplete`. For standalone momentum tracking: `InertiaPlugin.track('.card', 'x')` then `gsap.to(obj, { inertia: { x: 'auto' } })`.

### `Observer`
Normalizes wheel, touch, and pointer gestures without coupling directly to scrollbar position:
```js
const obs = Observer.create({
  target: '#deck',
  type: 'touch,pointer,wheel',
  tolerance: 10,
  onUp: () => showNext(),
  onDown: () => showPrev(),
  // Keep preventDefault false unless building a dedicated full-screen gesture canvas!
});
```
**Passive safety:** Do NOT set `preventDefault: true` on `wheel`/`touch` observers attached to normal scrollable documents — it breaks native scrolling and triggers browser passive-listener violations. Call `obs.kill()` on teardown.

## Text Plugins

### `SplitText`
Splits HTML text into `chars`, `words`, and/or `lines` (plus `masks` when `mask` is enabled). Does not support SVG `<text>`.
```js
SplitText.create('.headline', {
  type: 'lines,words',
  mask: 'lines',
  aria: 'auto', // adds aria-label on root and aria-hidden on split spans
  autoSplit: true, // v3.13+: re-splits on font load and container resize
  onSplit(self) {
    return gsap.from(self.lines, { yPercent: 100, autoAlpha: 0, stagger: 0.06, duration: 0.45 });
  },
});
```
Key options: `type`, `charsClass`/`wordsClass`/`linesClass` (append `'++'` for numeric suffixes), `aria` (`'auto'` default, `'hidden'`, or `'none'` with an sr-only duplicate for nested links), `autoSplit`, `onSplit(self)` (return the tween/timeline so GSAP cleans up & syncs on re-split), `mask` (`'lines' | 'words' | 'chars'`), `tag` (`'div'` or `'span'`), `deepSlice`, `ignore`, `smartWrap`, `wordDelimiter`, `prepareText`, `propIndex`, `reduceWhiteSpace`, `onRevert`. CSS tip: `font-kerning: none; text-rendering: optimizeSpeed;` prevents kerning pops; avoid `text-wrap: balance`. Always `.revert()` on unmount (or rely on `gsap.context()`).

### `ScrambleTextPlugin`
`gsap.to('.label', { duration: 0.8, scrambleText: { text: 'Verified', chars: '01', revealDelay: 0.25 } })`. Use sparingly; provide static readable final text when `prefers-reduced-motion: reduce`.

## SVG Plugins

### `DrawSVGPlugin`
Animates visible stroke segment (`"start end"` percentage or length) on `<path>`, `<line>`, `<polyline>`, `<polygon>`, `<rect>`, `<ellipse>`. Requires non-zero `stroke` and `stroke-width`. Does not affect fills or `<use>` internals.
```js
gsap.fromTo('#route', { drawSVG: '0% 0%' }, { drawSVG: '0% 100%', duration: 0.9, ease: 'power2.out' });
```
Helpers: `DrawSVGPlugin.getLength(el)` and `DrawSVGPlugin.getPosition(el)`.

### `MorphSVGPlugin`
Morphs `d` attributes between shapes with differing point counts. Convert primitives first with `MorphSVGPlugin.convertToPath('circle, rect, ellipse, line')` (replaces DOM node with `<path>`).
```js
gsap.to('#icon-a', {
  duration: 0.45,
  morphSVG: { shape: '#icon-b', type: 'rotational', shapeIndex: 2 },
  ease: 'power2.inOut',
});
```
Key options: `shape` (required), `type` (`'linear' | 'rotational'`), `map` (`'size' | 'position' | 'complexity'`), `shapeIndex` (number or per-segment array; `'log'` logs calculated value), `smooth` (v3.14+: number/`'auto'`/`{ points, redraw, persist }`), `curveMode` (v3.14+: avoids mid-morph kinks), `origin`, `precision`, `precompile` (array or `'log'` to skip heavy startup math), `render(rawPath, target)` + `updateTarget: false` for Canvas rendering. Helpers: `rawPathToString`, `stringToRawPath`, `findShapeIndex`.

### `MotionPathPlugin` (& dev-only `MotionPathHelper`)
```js
gsap.to('#marker', {
  duration: 1.8,
  motionPath: { path: '#curve', align: '#curve', alignOrigin: [0.5, 0.5], autoRotate: true, curviness: 1 },
});
```
Use `MotionPathHelper.create(...)` only during local tuning and strip it from production code.

## Easing, Physics & Integrations

- **Easing plugins:** `CustomEase.create('name', '.2,.8,.2,1')`, `EasePack` (`SlowMo`, `RoughEase`, `ExpoScaleEase`), `CustomWiggle`, `CustomBounce`.
- **Physics plugins:** `Physics2DPlugin` (`velocity`, `angle`, `gravity`), `PhysicsPropsPlugin` (per-property `velocity`, `acceleration`, `end`).
- **Canvas bridge:** `PixiPlugin` animates Pixi display objects under the `pixi: { x, y, scale }` namespace.
- **Dev debugger:** `GSDevTools.create({ animation: tl })` — dev-only, never ship.

## Failure Handling & Capability Fallbacks

- **Plugin not found in installed `gsap` version:** Inspect `node_modules/gsap` before coding; fall back to core CSS transforms / WAAPI / native `scrollIntoView` rather than emitting broken imports.
- **Unregistered plugin error (`Invalid property ... set to ... Missing plugin?`):** Confirm `gsap.registerPlugin(...)` runs before any tween referencing that plugin key.
- **SplitText breaking links/accessibility:** Use `aria: 'none'` with a visually hidden accessible copy or skip splitting interactive inline anchors (`ignore: 'a'`).
- **MorphSVG kink/twist:** Switch `type: 'rotational'`, test `curveMode: true`, or inspect `shapeIndex: 'log'`.
- **Cleanup:** Kill/revert `Flip`, `Draggable`, `Observer`, `SplitText`, and `ScrollSmoother` instances on unmount (automatically tracked when created inside `gsap.context()` / `useGSAP()`).

## Verification Checklist

- Every imported plugin exists in the installed `gsap` package and is registered once before use.
- Zero dev-only plugins (`GSDevTools`, `MotionPathHelper`) remain in production entry points.
- `SplitText` preserves screen-reader semantics (`aria: 'auto'` or explicit accessible fallback) and reverts on unmount.
- `Observer`/`Draggable` do not block native page scrolling unless scoped to a dedicated gesture viewport.
- `prefers-reduced-motion` skips decorative morphs, scrambles, physics, and smooth-scroll inertia.
