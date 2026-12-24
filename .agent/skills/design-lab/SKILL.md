---
name: design-lab
description: 'Facilitates structured greenfield UI exploration by generating two genuinely distinct layout and aesthetic directions before converging on the final build.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - brainstorming
  - shape
  - frontend-design
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/auto_preview.js
  - .agent/scripts/verify_all.js
  - .agent/scripts/lint_runner.js
inputs:
  product_goal: 'string'
  constraints: 'string'
  target_file: 'string'
outputs:
  variant_comparison: 'object'
  final_component_or_page: 'string'
trigger:
  - 'design lab'
  - 'explore ui variants'
  - 'compare two layouts'
  - 'design exploration'
---

# Design Lab — Divergent Structural Exploration

Explore genuinely different structural solutions before committing to final production polish, avoiding premature convergence on the first generic layout.

## Activation Boundaries

- **Activate for:** Greenfield features, new landing/product surfaces, or ambiguous UI requests where comparing two concrete structural options helps the user choose the right workflow and visual tone.
- **DO NOT activate for:** Brownfield visual refreshes with fixed layout/selector contracts (`redesign-skill`), urgent single-file bug fixes, or backend architecture tasks.

## 3-Phase Exploration Workflow

### Phase 1: Context & Constraint Alignment

Inspect the existing repository (`package.json`, theme tokens, layout shell, routing) first so questions never repeat facts visible in code. Ask at most **2 targeted questions** if intent is genuinely ambiguous:

1. Which operator pace/tone fits best (e.g., high-density utility workspace vs calm editorial showcase)?
2. Which primary focal element should anchor the layout (e.g., live data grid, interactive canvas, or guided step flow)?

If the user already specified the direction or requested autonomous exploration (`--express` / direct prompt), proceed straight to Phase 2.

### Phase 2: Two Structurally Distinct Variants

Do not produce "Option A (blue button) vs Option B (green button)". The two variants must differ in **information architecture, spatial rhythm, and interaction model**:

- **Variant A (Focused / Linear):** e.g., single-column progressive flow, calm whitespace, inline contextual details.
- **Variant B (Split / High-Density):** e.g., asymmetric two-pane or grid layout with persistent summary/inspector rail and zero-scroll action access.

Requirements for both variants:
- Use realistic domain data and concrete action verbs (`ui-content-and-microcopy-designer`).
- Respect accessibility fundamentals (keyboard operability, contrast, semantic landmarks — `references/domains/frontend/accessibility-apg.md`).
- Reuse existing repo tokens and installed libraries—never add speculative packages just for a prototype.

### Phase 3: Synthesis & Production Hardening

Once the user selects a direction (or combines strengths from both):

1. Remove unused throwaway prototype branches/files so dead code does not linger.
2. Harden all 5 interactive states (default, hover, focus-visible, active, disabled), responsive breakpoints (`375px`, `768px`, `1440px`), and empty/loading/error handling.
3. Verify compilation, linting, and live preview if a local server is runnable.

## Failure Handling & Honest Fallbacks

- **Prototype preview server unavailable:** Output cleanly isolated variant components or route previews that compile under TypeScript/lint, and state `STATUS: UNVERIFIED_NO_BROWSER` for live rendering checks.
- **Scope creep during exploration:** Keep variants scoped strictly to the target component/page rather than rewriting shared app shells or global CSS prematurely.

## Verification Checklist

- Variants differ meaningfully in layout/hierarchy rather than superficial color swaps.
- Selected final implementation passes typecheck/lint (`.agent/scripts/lint_runner.js`) and strips any abandoned variant scaffolding.
- Zero lorem ipsum, zero fabricated telemetry, and honest browser verification status reported.

## 7-Item Direction Contract for Structural Exploration (Phase 6B Expansion — `P5B_06#15`)

When exploring alternatives, present **at least 3 named directions** that each differ across **>= 2 structural axes** (navigation posture, grid rhythm, media-to-copy ratio, interaction model — never palette-swapped clones). Document per variant:
1. Concept name & product fit.
2. Primary structural axis choices.
3. Typography & density posture.
4. Surface depth mechanism (tonal vs hairline vs calibrated shadow).
5. Key interaction & motion posture.
6. Accessibility / contrast risks & mitigations.
7. Responsive transformation risk at `320px–390px`.
