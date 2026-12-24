---
name: marquee-loop
description: 'Create seamless CSS-only infinite marquee strips for decorative logo walls using translate3d(-50%), WCAG 2.2.2 pause/play controls, aria-hidden cloned tracks, and reduced-motion wrapping.'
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
  - 'marquee'
  - 'ticker'
  - 'infinite loop'
  - 'logo scroll'
---

# Marquee Loop — Seamless Accessible Continuous Tickers

Infinite marquees animate a duplicated group by `-50%` (`translate3d(-50%, 0, 0)`) on the compositor thread. Because continuous motion interferes with reading and violates WCAG 2.2.2 without pause controls, restrict marquees to decorative strips (partner logos, ambient badges)—never critical reading text, alerts, or primary CTAs.

## Activation Boundaries

- **Activate when:** Building a continuous horizontal/vertical decorative ribbon (e.g., partner logos, ambient showcase strip) with pause controls.
- **DO NOT activate when:** Presenting critical prose, announcements, pricing, or primary navigation without pause controls. Pair with `company-logos` for brand mark normalization.

## Seamless Accessible Marquee Pattern

```html
<section class="marquee" aria-label="Partner logos">
  <button type="button" class="marquee-toggle" aria-pressed="false" aria-label="Pause partner logo animation">
    Pause
  </button>
  <div class="marquee-viewport">
    <div class="marquee-track">
      <ul class="marquee-group">
        <li>Partner A</li>
        <li>Partner B</li>
        <li>Partner C</li>
      </ul>
      <ul class="marquee-group" aria-hidden="true" inert>
        <li>Partner A</li>
        <li>Partner B</li>
        <li>Partner C</li>
      </ul>
    </div>
  </div>
</section>
```

```css
.marquee-viewport {
  overflow: hidden;
  user-select: none;
  mask-image: linear-gradient(to right, transparent, black 8%, black 92%, transparent);
}
.marquee-track {
  display: flex;
  width: max-content;
  animation: marquee-scroll 28s linear infinite;
}
.marquee-group {
  display: flex;
  flex-shrink: 0;
  gap: 2rem;
  padding-inline-end: 2rem; /* Must equal gap so -50% seam aligns cleanly */
  list-style: none;
  margin: 0;
}
.marquee[data-paused='true'] .marquee-track,
.marquee-viewport:hover .marquee-track,
.marquee-viewport:focus-within .marquee-track {
  animation-play-state: paused;
}
@keyframes marquee-scroll {
  from { transform: translate3d(0, 0, 0); }
  to { transform: translate3d(-50%, 0, 0); }
}
[dir='rtl'] .marquee-track { animation-direction: reverse; }

@media (prefers-reduced-motion: reduce) {
  .marquee-viewport { mask-image: none; }
  .marquee-track { animation: none; width: auto; }
  .marquee-group { flex-wrap: wrap; justify-content: center; padding-inline-end: 0; }
  .marquee-group[aria-hidden='true'], .marquee-toggle { display: none; }
}
```

## Decisions & Negative Constraints

- **Match `padding-inline-end` to `gap`:** Skipping the trailing gap causes a visible snap when `-50%` resets to `0%`.
- **Mark duplicated tracks `aria-hidden="true"` and `inert`** (or `tabindex="-1"` on interactive children) so screen readers and keyboard Tab users never traverse clones.
- **Provide hover, `:focus-within`, AND explicit Pause button** (`data-paused` + `aria-pressed`) for keyboard and touch users.
- **Avoid** fast distracting speeds (`<15s` on wide tracks) or JS `rAF` marquee loops when CSS keyframes work natively.

## Failure Handling & Fallbacks

- **Short item list narrower than viewport:** Repeat items inside each `.marquee-group` (or set `min-width: 100%` distribution) so the loop never exposes empty gaps.
- **Unsupported `mask-image`:** Content clips cleanly at `.marquee-viewport` without hiding logos.

## Verification Criteria

- `-50%` loop seam shows zero jump (`padding-inline-end === gap`).
- Duplicate track carries `aria-hidden="true"` and is non-focusable (`inert`).
- Pause button toggles `aria-pressed` and pauses animation; `prefers-reduced-motion: reduce` collapses cleanly to a static wrapped list.
