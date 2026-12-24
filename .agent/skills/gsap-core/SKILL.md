---
name: gsap-core
description: 'Authors and debugs GSAP v3 core tweens, transform aliases, easing curves, staggers, function-based/relative values, and gsap.matchMedia() reduced-motion rules when gsap is installed or requested.'
version: 1.0.0
last-updated: 2026-12-21
trigger:
  - 'gsap'
  - 'gsap core'
  - 'gsap tween'
  - 'matchMedia'
  - 'gsap.to'
  - 'gsap.from'
references:
  - references/domains/motion/gsap-v3-lifecycle.md
  - references/domains/motion/motion-performance.md
---

# GSAP Core Engine

Core authoring guide for GSAP v3 single tweens, transform aliases, easing, staggers, playback controls, and responsive reduced-motion orchestration.

## Scope & Activation Boundaries

- **Activate when:** `gsap` is verified in `package.json` (or explicitly selected by the user) and the task involves core tweening (`to`, `from`, `fromTo`, `set`), easing curves, staggers, `autoAlpha`, SVG origin rules, `gsap.defaults()`, or `gsap.matchMedia()`.
- **Do NOT activate when:** The project uses CSS-only transitions, Motion/Framer Motion, React Spring, or Web Animations API without GSAP requested. Do not introduce `gsap` as a dependency unprompted.
- **Delegate sibling tasks:** Sequencing belongs in `gsap-timeline`, scroll linkage in `gsap-scrolltrigger`, React lifecycle in `gsap-react`, Vue/Svelte lifecycle in `gsap-frameworks`, helper math in `gsap-utils`, plugin registration/usage in `gsap-plugins`, and compositor profiling in `gsap-performance`.

## Preflight Manifest Check

1. Confirm `gsap` is listed in `package.json` and check installed version (`3.11+` for `gsap.matchMedia()`).
2. Confirm browser-only execution; never execute tween creation during SSR or build-time evaluation.
3. Verify target selectors match existing nodes inside the component/section boundary to prevent silent no-ops or unintended global mutations.
4. Check whether `prefers-reduced-motion` handling is already centralized at the app root before layering per-tween rules.

## Tween Methods & Rendering Semantics

| Method | Start State | End State | Primary Use |
| :--- | :--- | :--- | :--- |
| `gsap.to(targets, vars)` | Current computed value | `vars` | State transitions, exits, interactive responses |
| `gsap.from(targets, vars)` | `vars` (applied immediately) | Current computed value | Entrance reveals anchored to CSS layout |
| `gsap.fromTo(targets, fromVars, toVars)` | Explicit `fromVars` | Explicit `toVars` | Deterministic start/end with no layout read |
| `gsap.set(targets, vars)` | — | `vars` (0s) | Initial positioning, reduced-motion snaps, instant resets |

Key `vars` semantics that prevent subtle bugs:

- **camelCase CSS properties:** Use `backgroundColor`, `borderRadius`, `marginTop`, `rotationX`.
- **`duration` / `delay`:** Measured in seconds (core default `duration: 0.5`). Prefer `gsap.timeline()` over stacking `delay` values across linked elements.
- **`overwrite`:** `false` (default), `true` (kills all active tweens on the same targets), or `'auto'` (kills only overlapping properties on active tweens when the new tween first renders). Use `'auto'` for interruptible hover/focus interactions.
- **`immediateRender`:** Defaults to `true` on `from()` and `fromTo()` to prevent flash of unstyled state. When stacking multiple `from()`/`fromTo()` tweens targeting the same property on one element, set `immediateRender: false` on later tweens so earlier end states are not clobbered before playback.
- **Function-based & relative values:** Pass `(index, target, targets) => value` to compute per-target values once on first render; use `'+=20'`, `'-=15'`, `'*=2'`, or `'/=2'` for relative offsets.
- **Playback handle:** Capture the returned `Tween` instance when controlling `.pause()`, `.play()`, `.reverse()`, `.progress(0.5)`, `.time(0.2)`, `.totalTime(1.5)`, or `.kill()`.
- **Global defaults:** `gsap.defaults({ duration: 0.35, ease: 'power2.out' })` keeps micro-interaction pacing consistent across a module; override per tween when needed.

## Transform Aliases, Visibility & Cleanup

Animate compositor-friendly transform aliases rather than raw `transform` strings or layout properties (`top`, `left`, `width`, `height`, `margin`):

- **Translation:** `x`, `y`, `z` (px default) and `xPercent`, `yPercent` (percentage-based, reliable on SVG and responsive cards).
- **Scale & rotation:** `scale`, `scaleX`, `scaleY`, `rotation` (deg default, or `'1.25rad'`), `rotationX`, `rotationY`, `skewX`, `skewY`.
- **Directional rotation suffixes:** Append `'_short'` (shortest arc), `'_cw'` (clockwise), or `'_ccw'` (counter-clockwise) to `rotation`, `rotationX`, or `rotationY` strings (e.g. `rotation: '-170_short'`).
- **Origins:** Use `transformOrigin` (`'left top'`, `'50% 50%'`) on HTML/SVG, or `svgOrigin` (`'100 100'`, global SVG coordinates, no percentages) when multiple SVG elements orbit a shared pivot. Never set both `svgOrigin` and `transformOrigin` on the same element.
- **Visibility:** Prefer `autoAlpha` over raw `opacity` when hidden nodes should stop receiving pointer events; at `0` it sets `visibility: hidden`, and above `0` it restores `visibility: inherit`.
- **Custom properties:** CSS variables animate directly (`'--accent-shift': 1`) where supported.
- **GPU & inline style cleanup:** Use `clearProps: 'visibility'` or `clearProps: 'transform'` (note: clearing any transform alias clears the full inline `transform`) when a CSS class should reclaim control after completion. Avoid permanent `will-change` across large node lists.

## Easing & Staggers

Built-in curve families accept `.in`, `.out` (default when omitted), and `.inOut` modifiers:

- Linear: `'none'`
- Power ramp (steepness 1–4): `'power1'`, `'power2'`, `'power3'`, `'power4'`
- Specialty: `'sine'`, `'circ'`, `'expo'`, `'back'` (overshoot, e.g. `'back.out(1.4)'`), `'elastic'` (e.g. `'elastic.out(1, 0.3)'`), `'bounce'`
- Custom curves: register `CustomEase` (from `gsap-plugins`) only when built-in curves cannot express a cubic-bezier or SVG path ease.

Stagger targets with a scalar (`stagger: 0.08`) or configuration object (`stagger: { amount: 0.35, from: 'center' }` / `{ each: 0.06, from: 'edges' | 'start' | 'end' | 'random' | index }`). Single staggered tweens avoid allocating redundant per-element instances.

## Accessibility & Responsive Rules (`gsap.matchMedia()`)

Use `gsap.matchMedia()` (GSAP 3.11+) so breakpoint changes and OS reduced-motion preferences automatically revert animations and inline styles:

```js
const mm = gsap.matchMedia();

mm.add(
  {
    isDesktop: '(min-width: 800px)',
    reduceMotion: '(prefers-reduced-motion: reduce)',
  },
  context => {
    const { isDesktop, reduceMotion } = context.conditions ?? {};
    if (reduceMotion) {
      gsap.set('.panel', { autoAlpha: 1, y: 0 });
      return;
    }
    gsap.from('.panel', {
      autoAlpha: 0,
      y: isDesktop ? 24 : 12,
      duration: 0.32,
      ease: 'power2.out',
      stagger: 0.06,
      clearProps: 'transform',
    });
  },
  containerEl,
);
// Call mm.revert() on teardown; use gsap.matchMediaRefresh() after a manual motion-toggle change.
```

Do not nest `gsap.context()` inside `mm.add()` — `matchMedia()` already manages its own context.

## Failure Handling & Capability Fallbacks

- **Missing target selector:** GSAP logs a console warning for unmatched selectors. Guard dynamic queries or verify container scope before creating tweens.
- **No `window.matchMedia` (legacy/SSR test env):** Guard before calling `gsap.matchMedia()`, or fall back to immediate `gsap.set()` final states when running outside a browser environment.
- **Event listener discipline:** When triggering tweens from `wheel` or `touchmove` observers, register listeners with `{ passive: true }` and never call `event.preventDefault()`.
- **Interrupted/conflicting tweens:** If rapid interaction leaves elements stuck mid-state, switch to `overwrite: 'auto'` or call `gsap.killTweensOf(target)` before re-tweening, and avoid stacking `from()` tweens on un-settled targets.
- **Cleanup contract:** Always revert contexts/matchMedia instances on component destroy or route exit so no orphaned ticker updates touch detached nodes.

## Verification Checklist

- Confirm `gsap` exists in `package.json` and version supports every API used (e.g., `matchMedia` requires 3.11+).
- Check that no tween animates layout-triggering properties when transform aliases suffice.
- Verify stacked `from()`/`fromTo()` tweens on identical properties set `immediateRender: false` on subsequent tweens.
- Confirm `prefers-reduced-motion: reduce` resolves cleanly to visible final states (`gsap.set` or `duration: 0`).
- Verify every `mm.add()` or standalone tween created in a view has a matching `mm.revert()` or `kill()` path.
- Run project typecheck/lint/test commands and inspect rendered browser frames or Playwright assertions when DOM behavior changes.
