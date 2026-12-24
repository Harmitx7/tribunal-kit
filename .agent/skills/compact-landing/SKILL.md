---
name: compact-landing
description: 'Designs restrained, single-screen-pitch landing pages limited to four focused sections for developer tools, CLI utilities, and lightweight product launches.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - quieter
  - baseline-ui
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  product_summary: 'string'
  target_file: 'string'
outputs:
  page_spec_or_code: 'string'
  verification_status: 'string'
trigger:
  - 'compact landing'
  - 'minimal landing page'
  - 'single-viewport pitch'
  - 'waitlist page'
  - 'launch microsite'
---

# Compact Landing — Restrained Launch Pages

Build quiet, fast-scanning launch pages that earn action within one screen height and stay within a strict four-section ceiling. Favor clear product evidence and sharp typography over spectacle.

## Activation Boundaries

- **Activate for:** Early-access waitlists, CLI/SDK launch sites, single-feature microsites, open-source project homepages, and focused announcement pages where the entire pitch fits cleanly in four sections.
- **DO NOT activate for:** Authenticated dense enterprise dashboards, multi-role admin consoles, CRUD workspaces, multi-product marketing hubs requiring 6+ sections (use `landing-page` instead), or pricing comparison matrices (use `pricing-page`).

## Design Rules

### 1. Single-Viewport Value Pitch

Within the initial desktop (`1440×900` / `1280×800`) and first mobile (`375×812`) fold, answer three questions without forcing a scroll:

1. **What is it?** Concrete headline (6–9 words) naming the category and outcome, paired with a 1–2 line subhead.
2. **What does it look like?** Real UI preview, terminal transcript, code snippet, or crisp screenshot with explicit `aspect-ratio` or `width`/`height` attributes to prevent CLS.
3. **How do I try it?** One unmistakable primary CTA (e.g., `Install CLI`, `Join Waitlist`, `Open Sandbox`) plus at most one quiet secondary link.

### 2. Quiet Typographic Hierarchy

- Use a calm monochrome or near-neutral palette (for example, `oklch(0.97 0.005 240)` light canvas with `oklch(0.20 0.01 240)` ink, or inverted dark neutrals). Ensure body text meets WCAG AA contrast (`>= 4.5:1`).
- Keep display sizing measured: `font-size: clamp(1.75rem, 3.6vw, 2.75rem)` with `text-wrap: balance` and tight tracking (`-0.025em`). Avoid oversized 5rem banners that push the preview below the fold.
- Limit body measure to `45ch–65ch` for fast vertical scanning.

### 3. Four-Section Ceiling

Do not add filler carousels, fake testimonial walls, or repeating CTA bands. Stop at four sections maximum:

| Slot | Section | Purpose |
| :--- | :--- | :--- |
| 1 | Hero + Preview + Primary CTA | Complete above-the-fold pitch and immediate action path. |
| 2 | Trust Strip (optional) | Quiet monochromatic logo bar or real install/star metric only if verified. |
| 3 | Core Capabilities (max 3) | Three scannable columns describing concrete behaviors, not adjectives. |
| 4 | Closing Action & Compact Footer | Repeated primary CTA with honest links (docs, source, license, status). |

### 4. Visual Restraint

Skip floating 3D blobs, mesh-gradient halos, infinite background particles, and speculative metrics. Depth comes from alignment, crisp 1px hairline borders (`color-mix` or low-opacity OKLCH), and balanced whitespace.

## Implementation Blueprint

```css
.compact-hero {
  display: grid;
  gap: 1.5rem;
  max-width: 64rem;
  margin-inline: auto;
  padding: clamp(2.5rem, 6vw, 4.5rem) 1.25rem 3rem;
}

.compact-hero h1 {
  font-size: clamp(1.75rem, 3.6vw, 2.75rem);
  line-height: 1.1;
  letter-spacing: -0.025em;
  text-wrap: balance;
  max-width: 22ch;
}

.compact-preview {
  aspect-ratio: 16 / 9;
  width: 100%;
  border-radius: 0.75rem;
  overflow: hidden;
}
```

## Form & Interaction Hygiene

If the compact landing includes an email waitlist or command-copy control:

- Validate email input on submit and display inline error copy via `aria-describedby` + `role="alert"`.
- Disable duplicate submits during in-flight requests and attach an `AbortController` timeout.
- Confirm copy-to-clipboard actions cleanly via `aria-live="polite"` text change rather than intrusive toast spam.
- Respect `prefers-reduced-motion: reduce` on any hover or reveal transitions.

## Failure Handling & Honest Fallbacks

- **Missing product screenshot or copy:** Do not invent fake customer counts, fabricated benchmarks, or Latin filler. Use explicit labelled preview frames describing the exact asset required and realistic domain sample data.
- **No browser/Playwright runtime available:** Run static checks (typecheck, lint, build) and inspect CSS/layout rules. Report `STATUS: UNVERIFIED_NO_BROWSER` for viewport fold checks rather than claiming pixel-level confirmation.
- **Overflow on narrow viewports (`375px`):** Convert horizontal preview/CTA rows to vertical stacks with `min-width: 0` on grid/flex children and `overflow-x: clip` only after fixing the overflowing element.

## Verification Checklist

- Confirm headline, preview frame, and primary CTA fit within the initial desktop fold when a browser is available.
- Verify section count is `<= 4` and zero placeholder copy or fabricated social proof remains.
- Verify accessible landmarks (`<header>`, `<main>`, `<footer>`), single `<h1>`, keyboard focus visibility, and contrast (`references/domains/frontend/accessibility-apg.md`).
- Run project lint/build scripts (`.agent/scripts/lint_runner.js` or repo equivalent) and cite actual output.
