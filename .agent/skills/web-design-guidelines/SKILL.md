---
name: web-design-guidelines
description: 'Evaluates web interfaces against empirical web engineering standards: Core Web Vitals budgets (LCP, INP, CLS), compositor-only animation performance, asset and font delivery hygiene, APCA/WCAG perceptual contrast, and responsive mobile-viewport discipline.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - ui-performance-engineer
  - ui-accessibility-engineer
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
inputs:
  task: 'string'
  target_file: 'string'
outputs:
  result: 'string'
  verification_status: 'string'
trigger:
  - 'web-design-guidelines'
  - 'core web vitals'
  - 'lcp inp cls'
  - 'web ui guidelines'
  - 'asset delivery'
---

# Web Design Guidelines — Performance, Perception & Delivery Standards

Evaluate and refine web pages against measurable web engineering baselines: Core Web Vitals (LCP, INP, CLS), perceptual contrast, compositor-friendly transitions, responsive typography/viewports, and lean font/image delivery.

## Mandatory Pre-Flight Context Inspection

1. **App & Delivery Framework**: Check `package.json` and build config (Next.js `<Image>`, Vite static assets, plain HTML, CDN headers) before recommending framework-specific loaders.
2. **Above-the-Fold Critical Path**: Identify hero images, web fonts, blocking scripts, and CSS imports affecting initial paint.
3. **Interactive Event Handlers**: Locate heavy synchronous work in input, scroll, resize, or click handlers impacting INP.
4. **Media & Layout Geometry**: Inspect `<img>`, `<video>`, embeds, and async slots for explicit `width`/`height` or `aspect-ratio` dimensions.
5. **Contrast & Motion Tokens**: Check text/UI contrast across themes and verify `prefers-reduced-motion` handling.

## Activation & Non-Activation Boundaries

- **Activate when**: Auditing or hardening web pages against Core Web Vitals (LCP, INP, CLS), asset/font loading best practices, sustainable compositor animations, or high-level web UI engineering baselines.
- **Do NOT activate when**:
  - Performing a deep accessibility/APG/ARIA audit (use `web-accessibility-auditor` or `ui-accessibility-engineer`).
  - Conducting security penetration tests, auth checks, or XSS/injection audits (use security skills).
  - Running deep Lighthouse/CDP trace profiling on live servers (pair with `ui-performance-engineer`).

## Precedence (T1–T7)

Functional correctness and safety (**T1**) plus WCAG 2.2 AA accessibility (**T2**) outrank aggressive asset optimization or visual styling (**T5–T7**). Never sacrifice `alt` attributes, focus rings, or readable contrast for aesthetic minimalism or micro-KB savings.

## Core Web Engineering Standards

### 1. Core Web Vitals Budgets (Field & Lab Thresholds)

- **LCP (Largest Contentful Paint — Good `<= 2.5s`, stretch target `< 1.5s`)**:
  - Above-the-fold hero images should set `fetchpriority="high"` and eager loading (`loading="eager"` — NEVER `loading="lazy"` on the LCP image!).
  - Avoid client-side JS waterfalls blocking initial hero text/media rendering.
- **INP (Interaction to Next Paint — Good `<= 200ms`, stretch target `< 100ms`)**:
  - Keep click/input handlers light; defer expensive filtering/re-rendering with `startTransition`/`useDeferredValue` (React) or chunked tasks.
  - Mark non-blocking scroll/touch listeners `{ passive: true }` (never call `preventDefault()` inside a passive listener).
- **CLS (Cumulative Layout Shift — Good `<= 0.1`, target `0.00`)**:
  - Declare explicit `width`/`height` or `aspect-ratio` on images, videos, and embeds.
  - Match loading skeleton heights to rendered cards; reserve space for dynamic banners/toasts outside document flow (`fixed`/`sticky` overlay rather than pushing content down).

### 2. Perceptual Contrast & Theme Ergonomics

- Meet WCAG 2.2 AA relative luminance (`>= 4.5:1` normal text, `>= 3.0:1` large text & UI controls) and verify perceptual readability with APCA targets where helpful (`Lc >= 75` body text, `Lc >= 60` headings, `Lc >= 45` borders/UI cues).
- Respect `prefers-color-scheme`; avoid pure `#000000` / `#FFFFFF` harsh glare on standard productivity reading surfaces unless OLED dark styling is explicitly chosen (**T3**).

### 3. Compositor Efficiency & Lean Asset Delivery

- **Animate compositor properties only**: `transform`, `opacity`, `clip-path` (avoid animating `width`, `height`, `top`, `left`, `margin`, or heavy `filter: blur()` on large layers).
- **Reduced motion**: Always wrap non-essential animations in `@media (prefers-reduced-motion: no-preference)` or Tailwind `motion-safe:` / `motion-reduce:`.
- **Fonts**: Use variable WOFF2 fonts with `font-display: swap` (or `optional` for non-essential display faces) and metric overrides (`size-adjust`, `ascent-override`, `descent-override`) to avoid font-swap CLS; subset unused glyph ranges when self-hosting.
- **Images**: Serve AVIF/WebP with responsive `srcset`/`sizes` (preserve PNG/SVG where crisp vector/pixel UI art requires it).
- **Viewport ergonomics**: Use `svh`/`dvh` instead of `100vh` on mobile full-height sections, and verify zero horizontal overflow down to `320px`.

## Negative Constraints & Legitimate Exceptions

- **Never** put `loading="lazy"` on above-the-fold LCP hero media.
- **Never** report Core Web Vitals numbers (`LCP = 1.2s`, `CLS = 0.00`) as observed measurements unless actually measured via Lighthouse/Playwright/CrUX in this session!
- **Never** ship security audit boilerplate inside a web design guidelines review.
- **Above-the-fold font exception**: Do not use `font-display: optional` if custom brand typography is strictly required on first paint and fast-preloaded from the same origin.

## Failure Handling & Capability-Aware Fallbacks

- **No running server / headless Chromium / Lighthouse**: Audit source code statically for LCP anti-patterns (`loading="lazy"` on hero, render-blocking scripts), CLS risks (unsized images/dynamic injections), main-thread blockers, and uncomposited CSS transitions; tag actual LCP/INP/CLS timings as `UNVERIFIED_NO_BROWSER`.

## Verification-Before-Completion

1. Confirm every finding maps to concrete `file:line` evidence (missing image dimensions, `loading="lazy"` on hero, layout-property transitions, passive listener hazards).
2. Confirm any CSS/markup changes build cleanly and preserve WCAG 2.2 AA contrast and `prefers-reduced-motion`.
3. Separate static observations from runtime browser metrics (`UNVERIFIED_NO_BROWSER` when Lighthouse/Chromium did not run).
