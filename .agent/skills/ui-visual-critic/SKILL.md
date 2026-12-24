---
name: ui-visual-critic
description: 'Evaluates rendered user interfaces and component source code for optical defects, spatial misalignments, density incongruities, and aesthetic clichés. Executes static AST and DOM pattern matching to flag nested radius violations, unconstrained line lengths, lack of interactive affordances, and ungrounded AI visual slop.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - critique
  - better-ui
  - better-colors
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  componentMarkup: 'string'
  visualBaseline: 'object'
outputs:
  critiqueScore: 'number'
  defects: 'array'
  remediationSuggestions: 'array'
trigger:
  - 'visual-critic'
  - 'ui-critique'
  - 'optical-inspection'
  - 'visual-quality-audit'
---

# UI Visual Critic — Optical Inspection & Defect Analysis

Audits markup, styles, and (when available) rendered DOM/screenshots for structural, geometric, accessibility, and aesthetic defects, emitting exact drop-in fixes grounded in observed evidence.

## Mandatory Pre-Flight Context Inspection

Before reviewing component markup or issuing visual critiques, inspect these 5 critical parameters under **T1 Safety > T2 Accessibility > T3 Brand Brief > T4 Task Density > T5 Repo Tokens > T6 Aesthetics**:

1. **Mathematical Geometry Invariants:** Check outer vs inner corner radii ($R_o = R_i + P$). Flag nested elements whose radius equals or exceeds their parent without sufficient padding separation.
2. **Optical Balance, Measure & Density:** Verify prose line lengths fit readable ergonomics (`45ch ≤ W ≤ 75ch`) and flex/grid containers prevent wrapping collisions (`min-w-0`), while exempting dense data tables/code blocks from prose measure limits (T4).
3. **AST / CSS Defect Signals:** Scan for un-tokenized raw hex codes (excluding SVG brand marks/charts), indiscriminate `transition: all`, zero-point `scale-0` pop-ins, and `outline-none` without a replacement `:focus-visible` ring.
4. **Anti-Slop Cliché Audit (Respecting T3):** Flag unprompted purple/violet tech gradients, empty decorative hero pills, and unbordered dark-mode elevated cards — unless backed by an explicit T3 brand specification.
5. **Capability Truth & Actionable Remediation:** Distinguish static code findings (`[OBSERVED]` in source) from live viewport findings (`[UNVERIFIED]` when no browser was run). Never invent a numeric `critiqueScore` for rendered optics without rendered inspection or an executed analyzer output.

## Activation Boundaries

- **Activate when:** Reviewing UI PRs, running visual defect scans, verifying concentric geometry/contrast/focus rules, or diagnosing layout/aesthetic regressions.
- **DO NOT activate when:** Writing backend/DB migrations, designing brand strategy from scratch (`ui-design-director`), or inventing visual pass scores when source/viewport evidence is missing.

## Multi-Pass Visual Critique Protocol

| Pass | Phase | Core Action | Observable Target |
| :--- | :--- | :--- | :--- |
| **Pass 1** | **Static Defect Scan** | Run `analyzeVisualDefects()` if present in repo, or perform structured AST/regex class inspection. | Defect List (`file:line`) |
| **Pass 2** | **Geometric Inspection** | Check `8px` spacing grid adherence, concentric radii ($R_o = R_i + P$), and padding symmetry. | Geometry Conformance |
| **Pass 3** | **Contrast & Polarity Audit** | Check light/dark surface stepping (`ΔL ≥ 0.45` text heuristic, WCAG `4.5:1` / `3:1` UI). | Contrast Findings |
| **Pass 4** | **Typography & Affordances** | Check line lengths, heading ratios, `tabular-nums`, target sizes (`≥24×24px`), and `:focus-visible`. | Ergonomics Findings |
| **Pass 5** | **Remediation Report** | Output severity-ranked defects with exact CSS/Tailwind replacements and honest evidence status. | Critique Report |

## Technical Architecture & Critique Recipes

### 1. Programmatic Defect Analysis (Workspace-Verified)

Check that `src/design_intelligence/visual_defect_analyzer.js` exists before invoking it; otherwise execute Pass 1 statically against JSX/CSS:

```javascript
// Verify path exists in target workspace before requiring
const { analyzeVisualDefects } = require('../../src/design_intelligence/visual_defect_analyzer');

const markup = `
<div className="p-4 bg-[#111827] rounded-lg">
  <button className="transition-all outline-none bg-purple-600">Save</button>
</div>
`;

const defects = analyzeVisualDefects(markup);
// Expected flags: RAW_HEX_VALUE, INDISCRIMINATE_TRANSITION, OUTLINE_SUPPRESSED, PURPLE_SLOP_CLICHE (unless T3 brand)
```

### 2. Defect Severity & Remediation Matrix

| Defect Type | Severity | Failure Rationale | Approved Remediation |
| :--- | :---: | :--- | :--- |
| `OUTLINE_SUPPRESSED` | `CRITICAL` | `outline-none` without replacement hides keyboard focus (WCAG 2.4.7). | `focus-visible:outline-2 focus-visible:outline-offset-2` |
| `NESTED_RADIUS_MISMATCH` | `HIGH` | Inner radius `≥` parent minus padding creates pinched corners. | Set $R_i = \max(0, R_o - P)$ or increase padding |
| `INDISCRIMINATE_TRANSITION` | `MEDIUM` | `transition: all` can animate layout properties and hurt frame pacing. | `transition-[color,background-color,border-color,transform]` |
| `RAW_HEX_VALUE` | `MEDIUM` | Hardcoded hex drifts across light/dark themes. | Map to semantic token (`var(--surface-0)`) |
| `PURPLE_SLOP_CLICHE` | `LOW` | Unmotivated AI gradient trope dilutes domain identity (exempt if T3). | Use domain preset accent from DDR/brand brief |

## Failure Handling & Capability Fallbacks

- **Analyzer Module Absent:** Fall back to direct file inspection across CSS/TSX; note `"Static pattern audit (visual_defect_analyzer unavailable)"`.
- **No Browser / Screenshots:** Set `critiqueScore` to `null` / `N/A (static-only)` and mark live rendering checks (computed contrast over media, overlap, CLS) `[UNVERIFIED]`.

## Tribunal Verification & Guardrails

### Verification-Before-Completion

1. Confirm every reported defect cites exact `file:line`, class string/selector, severity, and concrete replacement code.
2. Confirm any programmatic score comes from an executed tool/rendered run (`[OBSERVED]`) — never fabricated.
3. Confirm no UI implementation is marked certified while unresolved `CRITICAL` or `HIGH` defects remain.
