---
name: extract-design-system
description: 'Extracts repeatable color, typography, spacing, radius, shadow, and motion patterns from existing UI codebases into semantic multi-tier CSS custom properties and Tailwind v4 @theme tokens, mapping legacy hardcoded styles without altering behavior.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - ui-design-system-engineer
  - tailwind-patterns
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
inputs:
  source_paths: 'array'
  output_format: 'string'
  min_occurrence_threshold: 'number'
outputs:
  token_inventory: 'object'
  extracted_css: 'string'
  extraction_report: 'string'
trigger:
  - 'extract-design-system'
  - 'extract tokens'
  - 'tokenize legacy css'
  - 'consolidate design tokens'
  - 'hardcoded styles to tokens'
---

# Extract Design System — Empirical Token Recovery

Audit an existing UI codebase to surface repeating visual primitives, cluster near-duplicate hardcoded values, and emit a clean, semantic token layer (CSS custom properties + optional Tailwind v4 `@theme` bindings) that matches the product's actual rendered identity rather than inventing a generic palette.

## Mandatory Pre-Flight Context Inspection

1. **Existing Token Files**: Check `globals.css`, `tokens.*`, `tailwind.config.*`, CSS Modules, or theme JSON before extracting so you extend or reconcile rather than duplicate.
2. **Styling Stack & Tailwind Version**: Confirm Tailwind v3 (`tailwind.config.js`) vs v4 (`@import "tailwindcss"` + `@theme`), CSS-in-JS, Sass, or plain CSS.
3. **Theme Modes**: Check whether light, dark, high-contrast, or brand sub-themes already exist (`[data-theme]`, `.dark`, `prefers-color-scheme`).
4. **Repository Scale**: Count component/stylesheet files to pick an accurate frequency threshold (default: promote values appearing 3+ times across distinct components).
5. **Contrast & Brand Truth**: Identify official brand colors or logo/accent variables that must remain unchanged during clustering.

## Activation & Non-Activation Boundaries

- **Activate when**: Pulling tokens out of brownfield CSS/JSX/Vue/HTML, auditing repeated magic values prior to design-system adoption, or reconciling scattered CSS variables.
- **Do NOT activate when**:
  - Inventing a brand-new visual identity from scratch with no existing codebase (use `ui-design-system-engineer` or `ui-creative-direction-engineer`).
  - Only migrating specific components to an already finalized token set (use `ui-design-system-migration-engineer`).
  - Purely auditing debt scores without extracting token artifacts (use `ui-design-debt-auditor`).

## Precedence (T1–T7)

Existing brand truth and brownfield conventions (**T3**) take precedence over generic color palettes or aesthetic preferences (**T6–T7**). Contrast remediation (**T2**) flags inaccessible pairs discovered during extraction rather than silently shifting brand hex values without approval.

## Extraction Workflow

### Step 1: Frequency Inventory & Near-Duplicate Clustering

Scan source files for colors (`#hex`, `rgb()`, `hsl()`, `oklch()`), font families/sizes/weights/line-heights, spacing (`padding`, `margin`, `gap`), border radii, shadows, z-index layers, and transition durations/easings.

- **Promote rule**: Only promote values appearing **3+ times across ≥2 components** (exception: explicit brand marks, focus rings, semantic error/success/warning colors even if used once in a shared primitive).
- **Cluster carefully**: Merge near-duplicates only when visually indistinguishable (e.g., `#f5f5f5` vs `#f6f6f6` or `15px` vs `16px`), and record every proposed merge in an explicit mapping table before rewriting call sites.

### Step 2: Semantic Naming (3-Tier Hierarchy)

Name extracted tokens by **role and surface relationship**, never by literal hue or pixel count:

```css
/* Tier 1: Primitive (anchored to discovered repo palette) */
:root {
  --raw-neutral-0: oklch(0.99 0.002 250);
  --raw-neutral-100: oklch(0.95 0.005 250);
  --raw-neutral-900: oklch(0.16 0.01 250);
  --raw-brand-500: oklch(0.56 0.21 28); /* preserved from #e23e2a */
}

/* Tier 2: Semantic (theme-switchable contract) */
:root,
[data-theme='light'] {
  --surface-canvas: var(--raw-neutral-0);
  --surface-muted: var(--raw-neutral-100);
  --text-primary: var(--raw-neutral-900);
  --brand-primary: var(--raw-brand-500);
  --radius-control: 0.375rem; /* 6px observed across inputs & buttons */
  --space-3: 0.75rem;         /* 12px observed across compact controls */
}

/* Tier 3: Tailwind v4 bridge (only when Tailwind v4 is installed) */
/* Use @theme inline when referencing CSS vars switched by [data-theme] */
@theme inline {
  --color-canvas: var(--surface-canvas);
  --color-muted: var(--surface-muted);
  --color-ink: var(--text-primary);
  --color-brand: var(--brand-primary);
  --radius-control: var(--radius-control);
}
```

> **Tailwind v4 Gotcha**: Reference `references/domains/frontend/tailwind-v4-tokens.md`. Use `@theme inline` (not plain `@theme`) when mapping dynamic runtime theme variables (`[data-theme='dark']`), or Tailwind may bake the initial static value into utility declarations. Never overwrite `--spacing` base scale unintentionally when exporting `--space-*`.

### Step 3: Variant Consolidation (Optional CVA / Data Attributes)

Where 4+ call sites duplicate long utility strings for buttons, badges, or cards, recommend extracting a typed variant helper (e.g., `cva` if already in `package.json`) with clean semantic intent names (`primary`, `secondary`, `destructive`, `ghost`) instead of ten competing boolean props.

### Step 4: Accessibility & Contrast Annotation

Report contrast ratios for every extracted foreground/background pair (4.5:1 normal text, 3:1 large text, 3:1 non-text UI boundaries per WCAG 2.2 AA). Flag failing pairs as `[NEEDS_DECISION]` with proposed compliant lightness adjustments rather than mutating brand tokens silently.

## Negative Constraints & Legitimate Exceptions

- **Never** invent placeholder tokens for unused hues or speculative dark themes the app does not have — mark absent dark-mode inverses as proposed rather than pretending they were extracted.
- **Never** tokenize one-off illustration coordinates, SVG logo paths, or data-viz chart-specific series geometry. *Exception*: categorical chart palettes shared across 2+ charts belong in a dedicated `--chart-*` namespace.
- **Never** strip alpha transparency or convert perceptual brand colors inaccurately; store the original literal in an extraction report comment for auditability.
- **Never** rewrite every component file automatically when only an extraction audit was requested.

## Failure Handling & Capability-Aware Fallbacks

- **Dynamic runtime styles (CSS-in-JS / inline JS math)**: Flag dynamic expressions explicitly as un-extractable static values and inspect their theme provider file instead.
- **Missing contrast tool or no browser**: Compute sRGB luminance contrast analytically in Node (or label unverified computed styles when cascade/inheritance cannot be resolved statically).
- **Large monorepo**: Scope extraction to the requested package/directory first and report excluded workspaces.
- **CLI / text-only mode**: Emit the frequency table, `tokens.css`, and proposed merge map as copyable artifacts without modifying existing stylesheets unless requested.

## Verification-Before-Completion

1. Every emitted token maps to concrete file:line evidence from the repo (count + sample occurrences).
2. Near-duplicate merges and failing contrast pairs are listed explicitly in the report.
3. No unverified Tailwind config directives or nonexistent packages (`cva`, `tailwind-merge`) are added without checking `package.json`.
4. If CSS was written to disk, run the project's CSS/build check (`npm run build` or linter) and confirm zero unknown-property or cascade errors.
