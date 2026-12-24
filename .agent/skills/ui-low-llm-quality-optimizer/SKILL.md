---
name: ui-low-llm-quality-optimizer
description: 'Converts ambiguous UI requests into compact, deterministic 10-line Design Decision Records (DDR) and mathematical geometry/contrast constraints for smaller or constrained models, bounding iterative repair loops to at most 3 passes.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - ui-implementation-engineer
  - ui-component-state-engineer
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
inputs:
  user_request: 'string'
  target_file: 'string'
outputs:
  design_decision_record: 'object'
  scaffolded_steps: 'array'
  correction_plan: 'object'
trigger:
  - 'low-llm'
  - 'quality-optimizer'
  - 'scaffolding'
  - 'constrained-model'
  - 'small-model'
---

# UI Low-LLM Quality Optimizer — Deterministic Scaffolding & Bounded Repair

Constrain open-ended frontend generation so fast, smaller, or context-limited models execute concrete mathematical rules instead of drifting into generic gradients, mismatched corner radii, missing interactive states, or verbose rewrites.

## Mandatory Pre-Flight Context Inspection

Before guiding UI generation or recovery in the `ui-low-llm-quality-optimizer` domain, inspect these 5 critical parameters:

1. **Model & Context Budget**: Confirm whether context constraints require single-module decomposition and compact <=10-line DDR output instead of multi-file speculation.
2. **Existing Brand & Token Override (T3)**: Check `globals.css` / `tokens.*` first — never overwrite existing brand colors with a default cyan/emerald preset when brownfield tokens already exist.
3. **Product Archetype Classification**: Map the request deterministically to one concrete archetype (`DEV_TOOL`, `B2B_SAAS`, `ANALYTICS`, `CONSUMER_ECOMMERCE`, `EDITORIAL_PORTFOLIO`, or `CUSTOM`).
4. **Hard Mathematical Invariants**: Lock down exact numbers before writing markup: spacing grid (`4/8px`), nested radius (`R_outer = R_inner + Padding`), text contrast (`>= 4.5:1` sRGB luminance; quick OKLCH sanity check `|ΔL| >= 0.45`), and line measure (`45ch–75ch`).
5. **Bounded Verification Hooks**: Confirm available lint/type/defect scripts (`eslint`, `tsc`, or `runVal01AstTokenRtlLinter`) so repairs stay deterministic and capped.

## Activation & Non-Activation Boundaries

- **Activate when**: Scaffolding an ambiguous UI prompt for a constrained/fast model, locking numeric token decisions before code generation, or recovering broken/sloppy generated components with bounded surgical fixes.
- **Do NOT activate when**:
  - Applying a trivial 1-line copy, typo, or token fix where full DDR scaffolding adds overhead.
  - Authoring backend APIs, database migrations, or non-UI scripts.
  - Performing full multi-axis exploratory art direction from scratch (use `ui-creative-direction-engineer`).

## Precedence (T1–T7)

Correctness/types (**T1**), WCAG 2.2 AA contrast & focus safety (**T2**), and existing brand/brownfield truth (**T3**) outrank compact aesthetic defaults (**T6–T7**). Never force a generic preset palette over an explicit brand hex or existing theme stylesheet.

## Multi-Pass Bounded Scaffolding Protocol

| Pass | Phase | Core Action | Bounded Guard |
| :--- | :--- | :--- | :--- |
| **Pass 1** | **Classify Context** | Select product category + check existing repo tokens (`T3`) before choosing any palette. | Zero speculative imports or unverified icons |
| **Pass 2** | **Emit Compact DDR** | Output a <=10-line Design Decision Record locking surface, text, accent, radius, spacing, and 8-state rules. | Commit numbers BEFORE emitting JSX/HTML |
| **Pass 3** | **Single-Module Code Gen** | Implement one component/section with semantic HTML, `min-w-0` overflow guards, and realistic copy. | Zero `"Lorem ipsum"`, zero `transition-all` |
| **Pass 4** | **Deterministic Defect Scan** | Check AST/lint (`runVal01AstTokenRtlLinter`, `tsc`) for raw hex literals, bare `outline-none`, physical RTL bugs, and missing states. | Catch mechanical defects before handoff |
| **Pass 5** | **Surgical Repair (Max 3)** | Patch defects strictly in severity order (`P0/P1` accessibility & layout collapse -> `P3` states -> `P5/P6` polish). | Hard stop after 3 repair iterations; escalate if unresolved |

## Concrete Constraints & Compact DDR Recipe

### Hard Rules That Replace Vague Prompting

1. **No Vague Adjectives**: Replace `"modern/sleek/clean"` with exact values (surface lightness, border opacity, font pairing, spacing multiple).
2. **Nested Radius Equation**: `R_outer = R_inner + Padding` (or concentric visual match when `R_inner` is `4px` and padding is `12px` -> `R_outer = 16px`).
3. **3 Anti-Slop Gates (With Contextual Exceptions)**:
   - Reject unrequested purple-pink mesh gradients (*Exception*: explicit brand identity **T3**).
   - Avoid bordered cards nested inside bordered cards (*Exception*: distinct selectable items inside a minimal borderless grid/group).
   - Every `<button>` requires `:hover`, `:focus-visible`, `:active` (`scale-[0.98]` + `motion-reduce:active:scale-100`), and `:disabled`.

### Compact 10-Line DDR Example

```markdown
- Category: DEV_TOOL | Direction: TECHNICAL_UTILITARIAN (only if no T3 brand theme exists)
- Surfaces: canvas oklch(0.14 0.01 255) | raised oklch(0.18 0.012 255) | border oklch(1 0 0 / 0.10)
- Ink: primary oklch(0.96 0.005 255) | muted oklch(0.70 0.01 255) (>= 4.5:1 AA verified)
- Accent: oklch(0.68 0.16 210) | contrast ink oklch(0.14 0.01 255)
- Type: system/repo sans + mono (`tabular-nums`), body measure <= 68ch, `text-wrap: balance` on headings
- Grid: 8px base (4px tight badge gap), container padding 16px
- Radii: inner 4px | outer 20px (R_inner + padding)
- States: hover (subtle shift) | focus-visible (2px outline, 2px offset) | active (scale 0.98) | disabled (opacity 0.45)
- Resilience: skeleton + empty + retry error + min-w-0 truncation guards, real domain copy
```

## Negative Constraints & Legitimate Exceptions

- **Never** dump whole repository files into context when scaffolding a single component — attach only the target file, token stylesheet, and immediate props interface.
- **Never** loop beyond **3 repair attempts** on the same defect; report the exact remaining blocker and stop.
- **Never** treat `|ΔL| >= 0.45` alone as proof of WCAG compliance for saturated colors; verify exact sRGB relative luminance (`>= 4.5:1` / `>= 3.0:1`).

## Failure Handling & Capability-Aware Fallbacks

- **Missing defect/lint tools**: Run manual static checklist pass (raw hex, `outline-none`, `transition-all`, missing `:focus-visible`, missing empty/error states, `"Lorem ipsum"`) and mark automated AST/browser checks `UNVERIFIED`.
- **Text-only / CLI mode**: Output the 10-line DDR first, then the single-file implementation, keeping total output concise so context limits are never exceeded.

## Verification-Before-Completion

1. Confirm the emitted code matches every value committed in the compact DDR.
2. Confirm zero raw hexes (outside token definitions), zero bare `outline-none`, zero placeholder strings, and complete interactive/async states.
3. Run available linter/typecheck (`tsc --noEmit`) and report exact exit status within <= 3 repair cycles.
