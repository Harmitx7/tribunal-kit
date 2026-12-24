---
name: create-design-md
description: 'Extracts an evidence-backed DESIGN.md specification from a real repository or live URL using verified tokens, typography, geometry, and 3-proof observations.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - baseline-ui
  - better-colors
  - extract-design-system
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'create-design-md'
  - 'design-md'
  - 'design-spec'
  - 'document-design-system'
---

# Create DESIGN.md — Evidence-Based Design System Specification

Produces a single authoritative, code-grounded `DESIGN.md` that records *observed* design contracts rather than aspirational boilerplate or guessed hex values.

## Precedence & Non-Activation

- **Truthfulness invariant (T1/T5):** Never invent token names, fonts, radii, or brand claims not present in source code or inspected styles. Label anything unconfirmed `[UNVERIFIED]`.
- **Activate when:** Bootstrapping or refreshing `DESIGN.md` from an existing codebase or auditing a live URL to capture its recurring system rules.
- **Do NOT activate when:** Inventing a brand-new visual direction from scratch (use `ui-design-director` or `ui-creative-direction-engineer`).

## 1. Operating Modes & Capability Fallbacks

### Repository Mode (Source Code Available)
Inspect in strict dependency order to separate systemic rules from one-off overrides:
1. **Token entry points:** `globals.css`, `index.css`, Tailwind config / `@theme` blocks, `theme.ts`, CSS custom properties (`--color-*`, `--font-*`, `--radius-*`, `--space-*`).
2. **Core reusable primitives:** `button`, `input`, `card`, `dialog`, `table`, `badge`, `nav`.
3. **Representative routes:** Highest-traffic pages confirming which tokens are actually used vs dead legacy variables.
- Record **exact file path and line/selector** for every documented value.

### URL Mode (Live Public Web Page)
- When browser/DevTools/Playwright tools are available: inspect computed styles, loaded `@font-face` / stylesheets, and DOM roles at both **Desktop (`1440px`)** and **Mobile (`375px`)** viewports.
- **No-browser / CLI-only fallback:** Fetch/inspect static HTML/CSS only if authorized; mark computed fonts, final cascade resolution, contrast, and responsive reflow as `[UNVERIFIED — requires live rendered inspection]`. Never fabricate rendered screenshots or computed styles.

## 2. Three-Proof Rule (Required Before Documenting Any Value)

Before promoting a style rule into `DESIGN.md`:
1. **Observation:** Directly read from source file or computed style (cite path/selector).
2. **Basis:** Recurs across ≥2 reusable primitives or pages (ignore one-off inline hacks).
3. **Consequence:** Governs future implementation decisions (what an engineer should reuse or avoid).

## 3. Canonical `DESIGN.md` Output Schema

Preserve existing sections if updating a brownfield `DESIGN.md`. For a new file, include:

```markdown
# DESIGN.md — [Product Name] Design System

## 1. Visual Identity & Brand Foundations
- **Core Philosophy:** [Observed tone and density, e.g., quiet editorial minimalism with dense tabular data]
- **Surface Polarity:** [Light / Dark / Dual theme mechanism, e.g., `[data-theme="dark"]` or `prefers-color-scheme`]
- **Evidence Scope:** [Commit/files inspected, or URL + viewports measured + date]

## 2. Color System & Semantic Tokens
- **Surfaces:** e.g., `--bg-surface` (`oklch(...)` / exact repo value), `--bg-surface-raised` (`...`) — cite source path
- **Foreground & Text:** `--text-main`, `--text-muted` — note contrast check status (`[OBSERVED]` or `[UNVERIFIED]`)
- **Accent & Semantics:** `--color-primary`, success/warn/error tokens (flag raw hex hacks vs canonical vars)
- **Borders & Dividers:** Exact width/opacity tokens (e.g., `1px solid ...`)

## 3. Typography & Scale
- **Display / Headings:** Family, weight range, tracking, `text-wrap: balance` (if used)
- **Body:** Family, size, `line-height`, max measure (`ch`)
- **Data / Monospace:** Family and `font-variant-numeric: tabular-nums` usage

## 4. Spacing, Geometry & Elevation
- **Grid Unit:** Observed base spacing increment (e.g., `4px`/`8px`) and container max-widths
- **Nested Radius Rule:** Record actual tokens and check `outer_radius = inner_radius + padding_inner`
- **Elevation & Layers:** Shadows, border highlights, z-index ladder (backdrop, popover, modal, toast)

## 5. Interaction States & Motion
- **Interactive Matrix:** Hover, `:focus-visible`, `:active`, disabled, loading, error patterns
- **Motion Curves & Durations:** Observed easing tokens, durations, and `prefers-reduced-motion` handling

## 6. Known Exceptions & Debt (Optional)
- Document legacy hex literals, deprecated classes, or T3 brand exceptions (e.g., deliberate purple primary) so audits do not churn intentionally shipped tokens.
```

## Anti-Hallucination & Failure Handling

- **Raw hex only repo:** Record exact hex values faithfully under `2. Color System`; suggest OKLCH migration separately under `6. Known Exceptions & Debt` rather than rewriting values silently.
- **Conflicting tokens:** Report both sources and mark `[CONFLICT]` with line references instead of picking one arbitrarily.
- **One-off pages:** Exclude page-specific promotional banners from core system primitives.

## Verification Criteria

- Every token listed in `DESIGN.md` maps verbatim to a real declaration in the repo or measured computed style (`0` invented `--var` names).
- Every unverified runtime value (live contrast, font fallback, mobile reflow) is explicitly labeled `[UNVERIFIED]`.
- Covers core primitives (surfaces, text, accents, type scale, spacing/radii, states/motion) without bloated narration.
