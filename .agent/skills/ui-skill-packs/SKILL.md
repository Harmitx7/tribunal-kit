---
name: ui-skill-packs
description: 'Selects and sequences the appropriate Tribunal frontend skill bundle (core primitives, interactive apps, or public showcase pages) based on product context.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - taste-skill
  - better-colors
  - impeccable
  - micro-interaction
  - gpt-taste
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  surface_type: 'string'
  target_file: 'string'
outputs:
  selected_pack: 'string'
  loaded_skills: 'array'
trigger:
  - 'ui skill packs'
  - 'frontend skill bundle'
  - 'choose ui skills'
  - 'design pack routing'
---

# UI Skill Packs — Context-Aware Bundle Routing

Match frontend tasks to the leanest coherent set of UI skills so dense product apps do not get marketing-hero bloat and simple forms do not load unnecessary animation frameworks.

## Activation Boundaries

- **Activate for:** Starting multi-component frontend work or orchestrating UI polish when several complementary design, color, typography, or interaction skills need to be coordinated without conflicts.
- **DO NOT activate for:** Single-line bug fixes, backend/API routes, pure test authoring (`component-test-strategy`, `playwright-best-practices`), or tasks where a specific single skill is already named.

## Pack Selection Matrix

Inspect the repository's `package.json`, existing tokens, and target route before choosing one primary pack:

### Pack 1: Core Product Primitives & Forms
- **Use for:** Enterprise dashboards, settings pages, CRUD tables, forms, modals, and data-dense internal tools.
- **Core Skills:** `taste-skill`, `better-ui`, `better-colors`, `typeset`, `build-primitive`, `ui-content-and-microcopy-designer`.
- **Priorities:** Semantic HTML, keyboard accessibility (`references/domains/frontend/accessibility-apg.md`), crisp data density, tabular numerals, explicit loading/empty/error states, restrained motion.
- **Excludes:** Marketing hero layouts (`landing-page`), decorative marquee loops, ambient grain backdrops.

### Pack 2: Interactive Web Apps & Flows
- **Use for:** Multi-step wizards, collaborative canvases, rich client editors, command palettes, and state-heavy SaaS workflows.
- **Core Skills:** `impeccable`, `micro-interaction`, `framer-motion-expert` (only if `framer-motion` / `motion` is in `package.json`), `transitions-dev`, `delight`.
- **Priorities:** Smooth state transitions under `300ms`, tactile focus/active states, optimistic UI error recovery, `prefers-reduced-motion` fallbacks.
- **Excludes:** Unverified third-party animation dependencies not declared in `package.json`.

### Pack 3: Public Marketing & Launch Surfaces
- **Use for:** Product homepages, compact waitlists, pricing pages, documentation portals, and showcase pages.
- **Core Skills:** `landing-page` or `compact-landing`, `pricing-page`, `company-logos`, `gpt-taste`, `swiss-design`, `geo-fundamentals` (only when AI/search discoverability is requested).
- **Priorities:** Above-the-fold clarity, LCP/CLS budget (`web-quality-audit`), transparent pricing without dark patterns, social proof truthfulness.
- **Excludes:** Dense enterprise CRUD scaffolding.

## Precedence & Conflict Resolution

1. **Repo reality wins:** Existing design tokens, Tailwind version, component library, and `package.json` dependencies override generic pack preferences.
2. **Verify installed skills:** Only load skills that actually exist under `.agent/skills/<name>/SKILL.md`; skip missing entries cleanly rather than inventing rules.
3. **One pack per surface:** Do not stack Pack 3 marketing visuals onto Pack 1 authenticated admin screens.

## Failure Handling & Honest Fallbacks

- **Mixed surface request (e.g., landing page + authenticated dashboard):** Split execution cleanly by route—apply Pack 3 to public marketing routes and Pack 1 to authenticated app routes.
- **Missing library dependency (e.g., `framer-motion` absent):** Fall back to CSS transitions and `@keyframes` with `prefers-reduced-motion` instead of installing unrequested packages.
- **No browser verification:** Verify pack outputs via lint, typecheck, and build; mark visual composition and motion smoothness as `STATUS: UNVERIFIED_NO_BROWSER`.

## Verification Checklist

- Declared pack matches the target route's actual user workflow (public marketing vs dense authenticated app).
- Every referenced skill and package exists in `.agent/skills/` and `package.json`.
- Output compiles cleanly via `.agent/scripts/lint_runner.js` or repo build scripts with concrete terminal proof.
