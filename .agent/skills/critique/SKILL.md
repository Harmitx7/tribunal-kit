---
name: critique
description: 'Evaluates UI quality across hierarchy, layout rhythm, interaction mechanics, brand craft, accessibility, and edge-case resilience — strictly separating observed facts from unverified runtime checks.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - ui-ux-researcher
  - web-design-guidelines
  - baseline-ui
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/checklist.js
  - .agent/scripts/verify_all.js
  - .agent/scripts/lint_runner.js
trigger:
  - 'critique'
  - 'ux-review'
  - 'design-critique'
  - 'heuristic-evaluation'
---

# Critique — Evidence-Backed UX & Visual Evaluation

Produces structured, prioritized design critiques anchored to observable markup, CSS rules, or rendered viewports. **Never invents numeric scores or passes checks it did not actually observe.**

## Precedence & Non-Activation

- **Precedence:** Evaluate against **T1 Safety > T2 WCAG 2.2 AA > T3 Explicit Brand Brief > T4 Task Density/Scope > T5 Existing Design System > T6 Creative Direction > T7 Defaults.** Do not penalize dense enterprise tables for lacking marketing whitespace (T4), or brand-mandated purple for being purple (T3).
- **Activate when:** Auditing a screen, component, mockup, or PR for usability, hierarchy, visual craft, accessibility, or state-coverage gaps.
- **Do NOT activate when:** Writing backend APIs, implementing a feature from scratch (use `ui-reasoning-engine` + `frontend-design`), or running raw pixel-diff scripts (use `compare-web` / `ui-visual-regression-engineer`).

## Evidence Rule & Capability-Aware Scoring

| Available Evidence | Scoring Policy |
| :--- | :--- |
| **Rendered browser / screenshots + computed styles** | Score each heuristic domain `0–10` *only* for observed surfaces, citing selector/viewport and screenshot basis (`[OBSERVED]`). |
| **Source code / CSS only (no browser)** | Emit **qualitative ratings** (`Pass / Needs Work / Fail / Unverified`) or `N/A — static only` for rendered checks. **Do NOT fabricate `8.2 / 10` scores** for contrast, alignment, blur legibility, or visual polish. |
| **Text description / wireframe only** | Evaluate IA, task clarity, copy, and state completeness only (`[INFERRED]`); mark typography rendering, contrast, and target sizing `[UNVERIFIED]`. |

Tag every finding `[OBSERVED]` (directly in file/DOM/computed style), `[INFERRED]` (deduced from CSS/component logic), or `[UNVERIFIED]` (needs rendered check or user test).

## The 6 UX Critique Heuristics

1. **Clarity & Cognitive Load**
   - Is the primary user task unmistakable within ~3 seconds?
   - Is there clear separation across primary, secondary, and tertiary emphasis (size, weight, contrast, position)?
2. **Information Architecture & Pacing**
   - Are related controls grouped by Gestalt proximity/common region rather than nested card borders?
   - Does reading/scan order follow task flow (RTL-aware where applicable)?
3. **Interaction Mechanics & Tactility**
   - Are targets ≥`24×24px` CSS minimum (WCAG 2.2 SC 2.5.8) and ≥`44×44px` on touch surfaces?
   - Do interactive elements implement full states: default, hover, `:focus-visible`, `:active`, disabled, loading, error?
4. **Visual Craft & Brand Coherence**
   - Do palette, spacing, radii (`R_outer = R_inner + P_inner`), and typography reflect the declared product identity and tokens without unmotivated AI clichés?
   - Are updating/columnar numbers set with `font-variant-numeric: tabular-nums`?
5. **Accessibility & Inclusivity**
   - Text contrast `≥4.5:1` (`≥3:1` large text & UI boundaries SC 1.4.11, noting cue-suppression exceptions where controls use clear surrounding cues), semantic HTML (`<button>`, `<label>`, landmarks), visible keyboard focus, `prefers-reduced-motion`.
   - Zero meaning conveyed by color alone.
6. **Edge-Case & State Resilience**
   - Empty state, loading skeleton/indicator (preserving layout to prevent CLS), error state with recovery action, long/overflowing text (URLs, names, i18n growth), and narrow viewport reflow.

## Required Report Format

```markdown
# UX Critique Report — [Surface / Component]

- **Evidence Mode:** Rendered (viewports: 1440px, 375px) | Static Code Only | Wireframe/Text
- **Overall Assessment:** [Numeric X.X/10 ONLY if rendered evidence covers all scored domains; otherwise qualitative verdict e.g. "Needs Targeted Fixes — 3 High"]

| Heuristic Domain | Rating | Tag | Observation (file:line or selector) |
| :--- | :--- | :--- | :--- |
| Clarity & Cognitive Load | [X/10 or Pass/Needs Work/Unverified] | `[OBSERVED]` | ... |
| Information Architecture | ... | ... | ... |
| Interaction Mechanics | ... | ... | ... |
| Visual Craft & Brand | ... | ... | ... |
| Accessibility | ... | ... | ... |
| Edge-Case Resilience | ... | ... | ... |

### Prioritized Fixes
1. **[Critical/High]** `path:line` — Defect → Exact fix (CSS/markup/copy) → Verification check.
2. **[Medium]** ...
3. **[Low]** ...

### Unverified / Out-of-Scope Checks
- Explicitly list rendered checks not executed (e.g., live computed contrast over imagery, screen-reader traversal, touch ergonomics).
```

## Verification Criteria

- Every finding cites a specific file:line, class, selector, or screenshot region.
- Zero fabricated numeric scores when operating without rendered viewport evidence.
- Prioritized fixes include concrete replacement guidance and respect T3/T4 exceptions.
