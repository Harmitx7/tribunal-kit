---
name: gsap-utils
description: 'Uses built-in gsap.utils pure helpers (clamp, mapRange, normalize, interpolate, snap, random, shuffle, distribute, wrap, wrapYoyo, pipe, getUnit, unitize, splitColor, selector, toArray) safely.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - gsap-core
trigger:
  - 'gsap.utils'
  - 'mapRange'
  - 'distribute('
  - 'wrapYoyo'
  - 'splitColor'
  - 'unitize'
references:
  - references/domains/motion/gsap-v3-lifecycle.md
---

# GSAP Utility Methods (`gsap.utils`)

Pure helper catalog for numeric mapping, grid distribution, cyclic wrapping, unit normalization, color splitting, and scoped DOM collection handling without registering plugins.

## Scope & Activation Boundaries

- **Activate when:** `gsap` is installed or explicitly requested and animation code needs value clamping, range mapping, interpolation, snapping, randomization, distribution curves, unit parsing, color decomposition, or scoped selectors via `gsap.utils`.
- **Do NOT activate when:** The project does not use GSAP — standard JS `Math.min/max`, linear interpolation, or `Array.from(root.querySelectorAll(...))` avoid adding a dependency just for math helpers.

## Curried (Function-Form) Convention

Most `gsap.utils` methods accept the value as the **final argument**. Omitting it returns a reusable pre-configured function — ideal for `pointermove`, `onUpdate`, and `ScrollTrigger` callbacks to avoid reallocating config closures each frame:

```js
const toDegrees = gsap.utils.mapRange(0, 1, 0, 360);
const clampOpacity = gsap.utils.clamp(0, 1);
const transform = gsap.utils.pipe(
  gsap.utils.normalize(0, 100),
  clampOpacity,
  toDegrees,
);
transform(50); // 180
```

**Single exception — `random()`:** Pass `true` as the final argument to get a reusable generator function (omitting the value executes immediately instead).

## Ranges, Interpolation & Wrapping

| Helper | Signature | Notes |
| :--- | :--- | :--- |
| `clamp` | `clamp(min, max, value?)` | Bounds output inclusively to `[min, max]` |
| `normalize` | `normalize(min, max, value?)` | Maps `[min, max]` to `0..1` (guard `min === max` to avoid `NaN`) |
| `mapRange` | `mapRange(inMin, inMax, outMin, outMax, value?)` | Linear remap across numeric ranges (no unit parsing) |
| `interpolate` | `interpolate(start, end, progress?)` | Interpolates numbers, CSS colors, or objects with matching keys |
| `wrap` | `wrap(min, max, value?)` | Cyclic wrap `[min, max)` — ideal for infinite carousels/angles |
| `wrapYoyo` | `wrapYoyo(min, max, value?)` | Ping-pong wrap bouncing smoothly at range endpoints |
| `pipe` | `pipe(fn1, fn2, ...)` | Left-to-right composition passing return value forward |

## Randomness, Snapping & Grid Distribution

- **`random(min, max[, snapIncrement, returnFunction])` / `random(array[, returnFunction])`:**
  - Immediate: `gsap.utils.random(0, 100, 5)` or `gsap.utils.random(['a', 'b', 'c'])`.
  - Reusable function: `gsap.utils.random(-50, 50, 5, true)`.
  - Tween string syntax: `x: 'random(-40, 40, 5)'` (evaluated per target). Note: avoid `random` for deterministic layout/SSR hydration values unless seeded/client-only.
- **`snap(snapTo, value?)`:** Snaps to nearest multiple (`snap(16, 23)` → `16`) or nearest array value (`snap([0, 100, 200], 140)` → `100`). Works natively in tween `snap: { x: 20 }`.
- **`shuffle(array)`:** Returns a shuffled shallow copy (useful for randomized stagger order without mutating source state).
- **`distribute(config)`:** Returns `(index, target, targets) => value` for spreading values across flat lists or 2D grids:
  - `base` (default `0`), `amount` (total span split across targets) OR `each` (fixed step per target)
  - `from`: index, `'start'`, `'center'`, `'edges'`, `'random'`, `'end'`, or `[xRatio, yRatio]`
  - `grid`: `[rows, cols]` or `'auto'` (with optional `axis: 'x' | 'y'`)
  - `ease`: easing curve shaping the spread (default `'none'`)

```js
gsap.to('.grid-dot', {
  scale: gsap.utils.distribute({ base: 0.7, amount: 0.5, from: 'center', grid: 'auto', ease: 'power2.out' }),
  duration: 0.3,
});
```

## Units, Colors & DOM Collections

- **`getUnit(value)`:** Returns unit suffix (`'120px'` → `'px'`, `42` → `''`).
- **`unitize(value, unit)`:** Appends `unit` only if `value` is unitless (`unitize(16, 'px')` → `'16px'`, `unitize('2rem', 'px')` → `'2rem'`).
- **`splitColor(color, returnHSL?)`:** Parses hex, named colors, `rgb(a)`, and `hsl(a)` into `[r, g, b]` / `[r, g, b, a]` (or `[h, s, l]` / `[h, s, l, a]` when `returnHSL` is `true`).
- **`selector(scope)`:** Accepts a DOM element or React ref (handles `.current`) and returns a scoped query helper returning a real array.
- **`toArray(value, scope?)`:** Normalizes selectors, `NodeList`, `HTMLCollection`, single elements, or arrays into a standard array.

## Failure Handling & Edge Cases

- **Zero-width input ranges:** If `inMin === inMax` in `normalize()` or `mapRange()`, division by zero can yield `NaN` or `Infinity`. Guard dynamic DOM measurements (`if (max <= min) return 0;`).
- **Units in numeric helpers:** `mapRange`, `clamp`, `normalize`, and `snap` expect numbers — parse numeric values first (`parseFloat`) and re-apply via `unitize()` afterward.
- **SSR/Hydration mismatch:** `random()` and `shuffle()` produce different results server vs client; run strictly client-side inside mount hooks (`useGSAP`, `onMounted`, `onMount`).
- **Color parsing:** `splitColor()` only accepts classic color syntaxes (hex, named, rgb/hsl) — verify before passing modern `oklch()`/`color-mix()` strings.
- **Null scope in `selector()` / `toArray()`:** Check that container ref is non-null before querying so helpers never fall back to querying `document`.
- **Reduced motion (`prefers-reduced-motion`):** When driving dynamic scales/offsets with `mapRange()`, `distribute()`, or `random()`, bypass animated scatter/interpolation or snap to deterministic neutral values when `(prefers-reduced-motion: reduce)` matches.

## Verification Checklist

- Hot callbacks (`pointermove`, `onUpdate`, `ScrollTrigger`) reuse curried helper functions instead of recreating them each frame.
- `random()` reusable factories pass `true` as the final argument (not omitted value).
- Dynamic ranges guard against `min === max` and strip/re-apply CSS units via `getUnit()`/`unitize()`.
- `selector(scope)` and `toArray(sel, scope)` always receive a verified non-null container element or ref.
- `splitColor()` is never fed unsupported CSS color spaces without a fallback parser.
