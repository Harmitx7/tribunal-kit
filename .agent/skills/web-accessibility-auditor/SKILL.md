---
name: web-accessibility-auditor
description: 'Audits web pages and components for WCAG 2.2 AA accessibility compliance across semantic HTML landmarks, keyboard navigation and modal focus trapping, accessible form error associations, aria-live announcements, target sizing (SC 2.5.8), and alpha-composited contrast.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - ui-accessibility-engineer
  - fixing-accessibility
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
  - 'web-accessibility-auditor'
  - 'accessibility audit'
  - 'wcag check'
  - 'screen reader audit'
  - 'keyboard navigation audit'
---

# Web Accessibility Auditor — WCAG 2.2 AA Inspection

Perform thorough, evidence-backed accessibility audits of web templates, components, and routes against **WCAG 2.2 Level AA** and **WAI-ARIA APG** (`references/domains/frontend/accessibility-apg.md`). Strictly an **accessibility audit & guidance** skill — never inject unrelated security or backend checklists.

## Mandatory Pre-Flight Context Inspection

1. **Audit Surface & Stack**: Identify target HTML/JSX/Vue files, CSS theme sheets, and whether an existing component library (Radix, Base UI, Aria) already manages dialog/menu semantics.
2. **Interactive Control Inventory**: List buttons, links, inputs, tabs, menus, dialogs, and custom clickable elements (`onClick`, `@click`).
3. **Color & Surface Tokens**: Locate foreground/background pairs across light and dark modes, including semi-transparent overlays and disabled states.
4. **Sticky Chrome & Viewport Constraints**: Check sticky headers/footers (`position: sticky` / `fixed`) that could obscure focused elements (SC 2.4.11).
5. **Available Inspection Tools**: Check whether Playwright + `@axe-core/playwright`, `eslint-plugin-jsx-a11y`, or headless Chromium exist before promising runtime AT/browser findings.

## Activation & Non-Activation Boundaries

- **Activate when**: Reviewing a site, page, or component library for WCAG 2.2 AA defects, producing prioritized accessibility findings with code remedies, or auditing ARIA/keyboard/contrast compliance.
- **Do NOT activate when**:
  - Task is exclusively applying surgical patches to an already-known defect list (use `fixing-accessibility`).
  - Task is a pure security review (XSS, SQLi, auth, secrets) or backend optimization.
  - Task is a purely decorative motion/illustration tweak with zero interactive, text, or contrast impact.

## Precedence (T1–T7)

WCAG 2.2 AA barriers (**T2**) override visual styling preferences (**T6–T7**). Report findings honestly using tri-state certainty (`[OBSERVED]`, `[INFERRED]`, `[UNVERIFIED_NO_BROWSER]`), never claiming a page is "100% WCAG compliant" from static source reading alone.

## Five-Pillar Audit Rubric

### 1. Semantic Structure & Landmarks (SC 1.3.1 / 2.4.1 / 2.4.6)

- Verify one logical `<main>` landmark, labeled `<nav>` regions (`aria-label` when multiple navs exist), `<header>`/`<footer>`, and sequential heading levels (`<h1>` -> `<h2>` -> `<h3>`) without skipped tiers just for font sizing.
- Flag clickable `<div onClick>` or `<span onClick>` — require native `<button type="button">` or `<a href>`.
- Verify `<table>` data tables use `<th scope="col|row">` and `<caption>` (or `aria-label`), wrapped in an `overflow-x-auto` container with `tabindex="0"` when scrollable.

### 2. Keyboard Access, Focus Indicators & Non-Obscuration (SC 2.1.1 / 2.4.7 / 2.4.11 / 2.4.13)

- Flag every bare `outline: none` / `focus:outline-none` lacking a visible `:focus-visible` ring (`>= 3:1` adjacent contrast, `>= 2px` outline).
- Verify skip link (`Skip to main content`) on multi-section layouts.
- Verify modals (`<dialog>` or `role="dialog" aria-modal="true"`) trap `Tab`/`Shift+Tab`, dismiss on `Escape` (guarding IME composition `isComposing || keyCode === 229` on inputs), make background `inert`, and restore focus to the trigger.
- Check sticky header/footer overlap against `scroll-padding-top` / `scroll-padding-bottom` (SC 2.4.11).

### 3. Accessible Names, ARIA State & Redundancy (SC 4.1.2 / 2.5.3 / 1.1.1)

- Icon-only buttons require `aria-label` or `.sr-only` text; decorative icons require `aria-hidden="true"`.
- Avoid putting `aria-label` on buttons/links that already have clear visible text unless disambiguating, and when disambiguating, start `aria-label` with the exact visible label (SC 2.5.3 Label in Name).
- Verify `aria-controls`, `aria-labelledby`, `aria-describedby`, and `aria-expanded` resolve to valid, unique DOM IDs.

### 4. Forms, Labels & Dynamic Live Regions (SC 3.3.1 / 3.3.2 / 4.1.3)

- Require explicit `<label htmlFor>` (or wrapped `<label>`); `placeholder` is never a valid label.
- Invalid fields require `aria-invalid="true"` + `aria-describedby` pointing to error text, plus an icon/text cue rather than red border color alone.
- Dynamic toasts, filter counts (`"12 results"`), and form error summaries use pre-mounted `aria-live="polite"` / `role="status"` or `role="alert"` (`aria-live="assertive"` reserved for critical interruptions).

### 5. Contrast, Target Size & Motion Safety (SC 1.4.3 / 1.4.11 / 2.5.8 / 2.3.3)

- Text `>= 4.5:1` (`>= 3.0:1` large text >=24px or >=18.66px bold).
- Non-text UI controls/focus rings/icons `>= 3.0:1` — honoring **SC 1.4.11 exceptions** (disabled/inactive controls, purely decorative borders, or borders paired with an independent visual boundary/fill cue >= 3:1).
- Interactive targets `>= 24×24 CSS px` (`44×44 px` touch target recommended), honoring SC 2.5.8 inline-prose and spacing exemptions.
- Motion/autoplay animations respect `prefers-reduced-motion`.

## Negative Constraints & Legitimate Exceptions

- **Never** invent axe violation counts or pass rates when no browser or axe-core scan ran.
- **Never** emit security checklists (hardcoded API keys, SQLi, prompt injection) inside an accessibility report.
- **Never** require `alt` descriptions on purely decorative SVGs/images — require `alt=""` or `aria-hidden="true"` so screen readers stay noise-free.

## Failure Handling & Capability-Aware Fallbacks

- **No Playwright / Chromium / axe-core**: Deliver a structured static audit grouped by WCAG SC + severity (`CRITICAL`, `SERIOUS`, `MODERATE`) with exact `file:line` citations, and mark live DOM tab-order, focus-trap execution, AT readout, and gradient/image contrast as `UNVERIFIED_NO_BROWSER`.
- **Dynamic CSS variable themes**: Resolve light and dark values from CSS before flagging contrast; mark runtime-injected themes as `[UNVERIFIED]` if tokens are external.

## Verification-Before-Completion

1. Every reported defect includes exact `file:line`, impacted WCAG 2.2 SC, user impact, and minimal code remedy.
2. Static vs browser-executed checks are clearly separated (`[OBSERVED]` vs `UNVERIFIED_NO_BROWSER`).
3. If fixes were requested and applied, confirm lint/type/axe re-check output.
