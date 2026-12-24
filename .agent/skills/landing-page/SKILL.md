---
name: landing-page
description: 'Architects public marketing and product landing pages with clear hero variants, conversion pacing, social proof, and responsive layout hygiene.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - compact-landing
  - company-logos
  - pricing-page
  - baseline-ui
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  product_positioning: 'string'
  audience: 'string'
  target_file: 'string'
outputs:
  section_plan_or_code: 'string'
  verification_status: 'string'
trigger:
  - 'landing page'
  - 'marketing homepage'
  - 'product launch page'
  - 'hero section layout'
  - 'conversion page'
---

# Landing Page — Conversion Architecture & Pacing

Structure public product pages that guide visitors smoothly from problem clarity to product proof and a single unambiguous next action—without cookie-cutter hero templates or fabricated metrics.

## Activation Boundaries

- **Activate for:** Public SaaS homepages, product marketing pages, campaign landing pages, and launch showcases designed to explain a product and drive sign-up, download, or demo requests.
- **DO NOT activate for:** Authenticated dense enterprise applications, internal admin dashboards, analytics consoles, multi-tab settings screens, or CRUD forms. For ultra-minimal 4-section launches, prefer `compact-landing`; for standalone plan comparison matrices, prefer `pricing-page`.

## 6-Section Narrative Architecture

Adapt section order to audience maturity instead of forcing filler blocks:

1. **Navigation Header**: Sticky single-row bar with logo, 3–5 scannable links, and one primary action. Collapse cleanly into an accessible keyboard-operable drawer/menu on narrow viewports with `aria-expanded`.
2. **Hero (Above the Fold)**: Optional concise category label, crisp `<h1>` (max ~8 words, `text-wrap: balance`), 1–2 line value statement, dual CTAs (solid primary + quiet secondary), and an authentic product frame or interactive preview.
3. **Trust / Proof Band**: Monochromatic logo strip (`company-logos`) or verified adoption facts. Omit this section entirely if real proof does not exist yet—never fabricate counts or ratings.
4. **Core Capabilities (Alternating Rhythm)**: Pair concrete feature outcomes with real UI screenshots, code samples, or compact interactive demos. Avoid three identical icon-title-sentence boxes when deeper visual proof tells the story better.
5. **Customer Evidence / Case Studies**: Grounded quotes with real attribution and specific outcomes—or skip when pre-launch and show a live sandbox/architecture walkthrough instead.
6. **Closing Conversion Band & Footer**: Restate the primary action clearly and close with a well-organized footer map (Product, Docs, Company, Legal).

## Hero Layout Variance

Do not default blindly to left-text / right-image on every project. Select the structure that fits the product artifact:

| Model | Structure | Best Fit |
| :--- | :--- | :--- |
| Centered Stacked | Label → `<h1>` → subhead → CTA pair → full-width product frame below | Developer tools, SaaS apps with clean horizontal dashboards |
| Asymmetric Split | ~58% copy/actions + ~42% tall interactive preview or device frame | Mobile apps, API/CLI products, workflow-specific B2B |
| Full-Canvas Focal | Edge-to-edge live demo or media surface with calm, high-contrast prompt/CTA bar | Creative tools, visual editors, interactive AI utilities |

## Performance & Layout Stability

- **LCP (`<= 2.5s`)**: Mark the hero primary image `fetchpriority="high"` and `loading="eager"`; preload only the single critical display font or hero asset. Never lazy-load above-the-fold media.
- **CLS (`<= 0.1`)**: Set explicit `width`/`height` or `aspect-ratio` on every product screenshot, video poster, avatar, and dynamically loaded preview container.
- **Responsive Flow**: Test logic for `375px`, `768px`, and `1440px` viewports so dual CTAs wrap cleanly, nav links never collide, and typography scales fluidly with `clamp()`.
- **Accessibility**: Ensure a skip-to-content link, one logical `<h1>`, semantic `<main>`/`<nav>`/`<footer>` landmarks, visible `:focus-visible` outlines, and WCAG AA contrast (`references/domains/frontend/accessibility-apg.md`).

## Conversion Ethics & Copy Discipline

- Use specific action verbs on CTAs (`Start Free Trial`, `Book Architecture Review`, `Download CLI`) rather than vague labels (`Submit`, `Learn More`).
- Avoid dark patterns: no fake countdown timers, fabricated "3 spots left" banners, or deceptive pre-checked opt-ins.
- **Tiered imagery hierarchy & photo budget (`EXT-HALL-0065`):** Allocate high-resolution photography strictly to high-intent focal slots (hero anchor + 1–2 proof/story frames), avoid redundant stock imagery inside utility/FAQ/pricing bands, and set an explicit per-page photo budget (`<= 4–6` distinct photos on a typical landing page) so visual pacing stays intentional and LCP stays lean.
- Keep testimonials, pricing previews, and metrics strictly tied to verified project data. If missing, leave explicit typed data props or documented content slots—never invent quotes or customer logos.

## Failure Handling & Honest Fallbacks

- **Empty/missing media assets:** Render graceful aspect-locked container fallbacks without broken `<img>` frames, and flag missing assets clearly in the handoff summary.
- **Demo/waitlist form failure:** Preserve user input on error, show actionable `role="alert"` messages, and prevent double submission while awaiting network settlement.
- **No browser runtime available:** Run lint, typecheck, and production build checks. Report visual fold/spacing/contrast measurements as `STATUS: UNVERIFIED_NO_BROWSER` instead of asserting visual approval.

## Verification Checklist

- Single `<h1>`, logical heading progression (`h1` → `h2` → `h3`), accessible nav toggle and skip link.
- Above-the-fold hero media uses eager loading + `fetchpriority="high"` + explicit aspect ratio.
- Zero lorem ipsum, zero fabricated stats, zero broken links, zero console errors if inspected in browser.
- Lint/build passes cleanly with terminal evidence cited.
