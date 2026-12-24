---
name: company-logos
description: 'Builds balanced, monochromatic customer logo bars and trust rows with optical sizing, accessible SVG semantics, and reduced-motion-safe marquee looping.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - baseline-ui
  - marquee-loop
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  logos: 'array'
  layout_mode: 'string'
  target_file: 'string'
outputs:
  component_code: 'string'
  verification_status: 'string'
trigger:
  - 'logo bar'
  - 'logo cloud'
  - 'trust strip'
  - 'customer logos'
  - 'partner logos'
---

# Company Logos — Trust Rows & Optical Normalization

Display partner, customer, or integration marks cleanly without turning the section into a rainbow patchwork of mismatched bounding boxes.

## Activation Boundaries

- **Activate for:** Social-proof logo strips, partner grids, integration icon rows, and press-mention bars on public marketing, product, or documentation landing pages.
- **DO NOT activate for:** Authenticated dense enterprise data tables, user avatar stacks, brand identity design/logo creation, or primary navigation wordmarks.

## Core Layout & Optical Rules

### 1. Optical Area Normalization

Square marks (`1:1`) look far heavier than wide wordmarks (`5:1`) when given the same CSS `height`. Normalize by **perceived area**, not a single rigid height:

- Constrain marks inside a bounding slot (`max-width: 120px`, `max-height: 28px`) with `object-fit: contain`.
- Tune compact square or stacked marks slightly shorter (`22–24px`) and ultra-wide wordmarks slightly narrower (`max-width: 136px`, height `18–22px`) so visual weight feels even across the row.
- Reserve explicit dimensions or `aspect-ratio` on raster/SVG containers to prevent CLS while loading.

### 2. Monochromatic Harmonization

- Render SVGs using `fill="currentColor"` (or `filter: grayscale(100%) contrast(0.9) opacity(0.68)` for raster PNG/WebP logos that cannot be converted to monochrome vectors).
- Bind color to a semantic muted token (for example, `var(--text-muted)`) verified to maintain readable contrast against the page surface in both light and dark themes.
- If a partner brand license requires original color on hover or permanently, transition softly on hover (`opacity: 1; filter: none; transition: opacity 180ms ease, filter 180ms ease`) and verify dark-mode legibility first.

### 3. Static Responsive Grid (Default for ≤ 7 Logos)

Prefer a static centered flex/grid row over unnecessary motion:

```css
.logo-trust-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 1.75rem 3rem;
  list-style: none;
  padding: 0;
  margin: 0;
}

.logo-trust-item {
  display: grid;
  place-items: center;
  min-width: 5rem;
  max-width: 8.5rem;
  color: var(--text-muted);
}
```

### 4. Seamless Marquee (Optional for 8+ Logos)

Use continuous scrolling only when 8 or more marks exceed a balanced static grid:

- Duplicate the track once with `aria-hidden="true"` and `inert` on the cloned list so screen readers announce each company exactly once.
- Pause animation on hover and `:focus-within` (`animation-play-state: paused`).
- Under `@media (prefers-reduced-motion: reduce)`, disable scrolling completely and fall back to the wrapped static flex row above.
- Add subtle horizontal edge masks (`mask-image: linear-gradient(...)`) only when background polarity allows clean fade-out without clipping focus rings.

## Accessibility & Semantic Markup

- Wrap the list in a semantic `<section aria-labelledby="...">` with a quiet heading such as `Teams running in production` (avoid unverified superlatives).
- Render marks inside `<ul>` / `<li>`. Give each `<img>` concise `alt="Company Name"` (or `alt=""` if wrapped with visible text). For inline `<svg>` marks, include `role="img"` and `aria-label="Company Name"`.
- Do not make non-clickable logos look interactive with pointer cursors or hover lifts. When logos link to case studies, wrap in `<a href="..." class="focus-visible:outline-2">` with explicit accessible names.

## Trademark & Data Truthfulness

- Never fabricate customer names, invent SVG stand-ins pretending to be real brands, or claim endorsements not verified in the project repository/content source.
- If real brand assets are not yet supplied, render an explicit empty/placeholder configuration contract (`logos: []` returns `null` rather than fake brands) and document required SVG formats (`viewBox` set, no embedded `<script>` or external URLs).

## Failure Handling & Honest Fallbacks

- **Broken raster logo URL:** Provide an `onError` handler that hides the broken image frame or falls back to plain-text company name typography instead of showing a browser broken-image icon.
- **Third-party SVG sanitization:** Strip inline `<script>`, `onload`/`onerror` handlers, and `<foreignObject>` from externally supplied SVGs before inlining (`references/domains/security/owasp-top-10.md`).
- **No browser verification available:** Validate markup, SVG `viewBox`, reduced-motion CSS, and build output via CLI, and mark optical balance/wrapping as `STATUS: UNVERIFIED_NO_BROWSER` until inspected visually.

## Verification Checklist

- Each brand mark appears once in the accessibility tree (duplicated marquee clone is `aria-hidden="true"`).
- `prefers-reduced-motion: reduce` switches marquee to a wrapped static grid.
- No hardcoded rainbow colors, no missing `viewBox`, no broken image boxes on empty/failed assets.
- Contrast of muted monochrome marks checked against both light and dark surface tokens (`references/domains/frontend/accessibility-apg.md`).
