---
name: tribunal-ui
description: Dedicated UI/UX quality gate evaluating hierarchy, interactive states, product-category ergonomics, WCAG 2.2 AA accessibility, anti-slop discipline, and truthful browser-evidence status.
version: 1.0.0
last-updated: 2026-12-21
required-skills:
  - ui-reasoning-engine
  - product-aware-heuristics
  - ui-ux-pro-max
  - frontend-design
  - web-design-guidelines
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/visual_audit.js
  - .agent/scripts/verify_all.js
trigger:
  - '/tribunal-ui'
  - 'ui quality gate'
  - 'ux design audit'
  - 'audit ui hierarchy'
---

# /tribunal-ui — Dedicated UI/UX Quality Gate

$ARGUMENTS

Audits interface craft, ergonomics, accessibility, and anti-slop discipline across web and product UIs. Works host-agnostically in any standard CLI or editor environment with zero proprietary panel or runtime dependencies.

## Activation Boundaries

- **Activate when:** Auditing visual hierarchy, spacing rhythm, typography, interactive states, responsive behavior, WCAG 2.2 AA accessibility, product-type fit, or generic AI visual clichés.
- **Do not activate when:** Reviewing backend routes (`/tribunal-backend`), database transactions (`/tribunal-database`), or React/TypeScript hook and Server Component code correctness without design focus (`/tribunal-frontend`).

## 7-Tier Precedence Hierarchy

Resolve design/review disagreements strictly from top to bottom:

1. **Security, Accessibility & Safety** (WCAG 2.2 AA blockers, contrast, keyboard, focus, deceptive-pattern bans)
2. **Explicit User Prompt & Repository Case Law**
3. **Active Design System & Brownfield Preservation** (preserve existing routes, component APIs, form actions, auth behavior, event handlers, state management, design tokens, app navigation, responsive behavior, user-entered data, a11y semantics, and `data-testid` tests across high-risk surfaces such as API key consoles, pricing pages, dashboard tables, account settings forms, webhooks, and app nav)
4. **Measured Runtime & Browser Evidence** (real DOM, computed styles, screenshots over opinions)
5. **Platform & Framework Semantics** (APG/ARIA, semantic HTML, OS/mobile ergonomics)
6. **Domain Skill Guidance** (layout, hierarchy, product-aware heuristics, anti-slop rules)
7. **Aesthetic Defaults & Stylistic Preference**

## Mandatory Pre-Flight Context Inspection

1. **Design tokens & guidelines**: Inspect `DESIGN.md`, `globals.css`, CSS custom properties, or Tailwind config to verify existing typography, color, spacing, and radius tokens.
2. **Product category**: Classify the surface (SaaS dashboard, developer tool, AI workspace, fintech, e-commerce, landing page, mobile app) so heuristics fit the actual task density rather than imposing marketing layouts on dense apps.
3. **Runtime evidence availability**: Confirm whether Chromium/Playwright or a running preview URL is available before claiming any live-render audit results.

## 8 Specialized UI Review Lenses

| Lens | Audit Focus |
| :--- | :--- |
| `ux-reviewer` | Hick's Law, Fitts's Law, cognitive load, clear primary vs. destructive action separation, progressive disclosure |
| `visual-reviewer` | Typographic scale, line length (45–75ch prose), spacing grid consistency, alignment, `text-wrap: balance` on display headings |
| `interaction-reviewer` | Complete state coverage: default, hover, active/pressed, focus-visible, disabled, loading, empty, error |
| `anti-pattern-reviewer` | Flags unmotivated AI clichés: gratuitous purple/violet defaults, card-in-card clutter, fake metrics/testimonials, decorative mesh gradients |
| `product-reviewer` | Surface-fit ergonomics: `tabular-nums` for financial/metric columns, monospace code blocks for dev tools, clear streaming/citation states for AI UI |
| `accessibility-reviewer` | WCAG 2.2 AA: target sizes (`>=24x24px` AA minimum, `>=44x44px` touch comfort), semantic headings, accessible names, dialog focus trap/restore, keyboard reachability |
| `anti-slop-auditor` | Purpose-gate enforcement: gradients, blur/glassmorphism, shadows, and motion require explicit functional intent |
| `ui-visual-auditor` | Live DOM overflow, CLS, alignment shifts, and rendered contrast — **strictly gated by real browser evidence** |

## Truthful Verdict & No-Browser Invariant

Synthetic approval scores or fabricated visual pass verdicts are strictly forbidden.

| Verdict | Condition |
| :--- | :--- |
| `REJECTED` | Any Tier-1 accessibility/safety defect or blocking visual/ergonomic regression confirmed by evidence |
| `WARNING` | Non-blocking polish, hierarchy, or anti-slop defect with exact file/selector reference |
| `APPROVED` | All source checks pass **and** live browser/DOM verification actually executed with zero blocking defects |
| `STATUS: UNVERIFIED_NO_BROWSER` | Chromium/Playwright or target screenshot evidence is unavailable — **never emit `PASS` or synthetic scores** for layout shift, overflow, pixel clipping, or rendered contrast |

## Priority Ordering (P0–P7)

Report defects highest impact first: P0 security/crash/unreachable flow -> P1 accessibility blocker -> P2 broken responsive/overflow -> P3 missing interactive/error/empty states -> P4 layout/hierarchy defect -> P5 typography/token drift -> P6 motion/polish -> P7 optional refinement.

## Capability-Aware Fallbacks & Failure Handling

- **No browser engine**: Perform static JSX/HTML/CSS inspection and optionally `node .agent/scripts/visual_audit.js --file <target>`, explicitly emit `STATUS: UNVERIFIED_NO_BROWSER`, and list the exact live checks skipped.
- **No `DESIGN.md` found**: Audit against the repo's active CSS/Tailwind tokens and note the missing design spec as a recommendation, not a fabricated contract.
- **Missing audit scripts**: Proceed with manual source review and disclose which scripts were not executed.

## Verification-Before-Completion

1. Every defect lists location, impact, precedence tier, and concrete fix.
2. Evidence tags distinguish `[OBSERVED]` (verified file/browser output), `[INFERRED]` (static deduction), and `[UNVERIFIED]` (requires live browser/screen-reader testing).
3. Never report `PASS` for visual verification when `STATUS: UNVERIFIED_NO_BROWSER` applies.
