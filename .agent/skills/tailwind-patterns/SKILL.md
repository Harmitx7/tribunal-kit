---
name: tailwind-patterns
description: 'Implements CSS-first Tailwind CSS v4 (and migrates Tailwind v3) architectures using @import "tailwindcss", @theme / @theme inline / @theme static, 4-layer @layer cascade ordering, @utility, @variant, native @container queries, and namespace-collision safety.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - ui-accessibility-engineer
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
inputs:
  css_files: 'array'
  tailwind_version: 'string'
outputs:
  stylesheet_or_markup: 'string'
  cascade_notes: 'string'
  verification_status: 'string'
trigger:
  - 'tailwind-patterns'
  - 'tailwind v4'
  - '@theme'
  - '@utility'
  - '@container'
  - 'tailwind cascade'
---

# Tailwind CSS v4+ — CSS-First Architecture & Cascade Safety

Author and audit Tailwind CSS stylesheets and utility compositions using Tailwind v4's CSS-first engine while avoiding silent cascade overrides, `@theme` namespace collisions, and viewport-unit bugs. Always consult `references/domains/frontend/tailwind-v4-tokens.md` for token structure.

## Mandatory Pre-Flight Context Inspection

1. **Installed Tailwind Major Version**: Check `package.json` (`tailwindcss`, `@tailwindcss/vite`, `@tailwindcss/postcss`) before choosing v4 (`@import "tailwindcss"; @theme`) vs v3 (`tailwind.config.*` + `@tailwind base/components/utilities`).
2. **Entry CSS & Cascade Order**: Inspect `globals.css` / `app.css` for unlayered `* { margin: 0; }` resets or custom CSS rules outside `@layer`.
3. **Dynamic Runtime Themes**: Check whether themes swap CSS variables dynamically via `.dark`, `[data-theme]`, or tenant themes so `@theme inline` is used appropriately.
4. **Monorepo / Custom Sources**: Check if components live in sibling workspace packages requiring `@source "../packages/ui/src";`.
5. **Motion & Forced Colors**: Check existing `motion-safe:` / `motion-reduce:` and `forced-colors:` conventions.

## Activation & Non-Activation Boundaries

- **Activate when**: Configuring Tailwind v4 CSS-first themes (`@theme`, `@theme inline`, `@theme static`), writing `@utility` / `@variant` / `@source` rules, refactoring responsive `@container` queries, debugging CSS cascade specificity bugs in Tailwind, or structuring utility patterns.
- **Do NOT activate when**:
  - The project uses **CSS Modules, Vanilla Extract, Panda, or styled-components** without Tailwind installed.
  - Auditing raw design debt metrics across components without writing Tailwind CSS (use `ui-design-debt-auditor`).
  - Writing React/Vue component state logic unrelated to CSS/layout.

## Precedence (T1–T7)

Correct cascade semantics and accessible contrast/focus/motion utilities (**T1–T2**) outrank brevity (**T5**). Respect existing repo Tailwind v3 configs (**T3**) unless a v4 migration was explicitly requested.

## Critical Tailwind v4 Mechanics & Gotchas

### 1. `@theme` vs `@theme inline` vs `@theme static`

- **`@theme`**: Standard build-time tokens that generate both CSS custom properties on `:root` and utility classes (`bg-brand` -> `var(--color-brand)`).
- **`@theme inline`**: **Required** when a theme token references another CSS variable that changes at runtime (e.g., `--color-surface: var(--surface-0)` overridden inside `.dark` or `[data-theme='dark']`). Without `inline`, generated utilities can resolve against `:root` incorrectly in nested scopes.
- **`@theme static`**: Forces Tailwind v4 to emit CSS variables into `:root` even when no utility class in scanned files references them (essential when third-party charts, JS animations, or runtime themes read `getComputedStyle(...).getPropertyValue('--color-...')`).

### 2. Namespace Collision Guard (VAL-02 Hazard)

Defining `--spacing-*`, `--text-*`, or `--ease-*` inside `@theme` directly **extends or overwrites Tailwind v4's built-in utility namespaces** (`p-*`, `text-*`, `ease-*`):

- Overwriting `--spacing: 0.25rem` resets the entire multiplier; defining `--spacing-xs` collides awkwardly with numeric scale conventions.
- Defining `--text-sm` or `--text-muted` inside `@theme`: remember `text-*` handles **both** `font-size` (`--text-sm`) and `color` (`--color-muted`). Putting colors under `--text-*` instead of `--color-*` breaks `text-sm` vs `text-muted` utilities!
- **Rule**: Put colors under `--color-*`, font sizes under `--text-*` only when intentionally sizing type, and keep non-Tailwind custom tokens in `:root` (outside `@theme`) unless you specifically want Tailwind utility generation.

### 3. The 4-Layer Cascade (`theme` -> `base` -> `components` -> `utilities`)

Tailwind v4 outputs layers in strict order: `theme`, `base`, `components`, `utilities`.

- **CRITICAL**: Any **unlayered** CSS rule (e.g., `button { padding: 0; }` or `* { box-sizing: border-box; }` written outside `@layer`) has **higher cascade priority than `@layer utilities`**, silently breaking Tailwind utility overrides like `p-4`!
- Put element resets in `@layer base { ... }` and reusable multi-property classes in `@layer components { ... }` or `@utility name { ... }` (which participates in utilities and supports variants like `hover:` / `md:`).

### 4. Viewport Heights, Container Queries & Logical Spacing

- Prefer `min-h-svh` (small viewport height) or `min-h-dvh` over `min-h-screen` (`100vh`) on mobile so browser chrome never clips bottom CTAs.
- Distinguish **container queries** (`@container` parent + `@sm:`/`@md:`/`@lg:` children) from **viewport breakpoints** (`sm:`/`md:`/`lg:`).
- Prefer CSS logical utilities (`ps-4`, `pe-4`, `ms-auto`, `me-2`, `text-start`, `border-s`) over physical `pl-`/`pr-`/`ml-`/`mr-` in RTL-capable UIs.
- Use `size-5` instead of `w-5 h-5`, and `gap-*` instead of `space-x-*`/`space-y-*` where flex/grid wrapping occurs.

### 5. `@apply` Discipline & Bundle Hygiene

Use `@apply` sparingly (e.g., styling third-party Markdown prose or CMS HTML you cannot edit). For application UI, prefer component props/CVA or `@utility` so Tailwind avoids duplicating rule bodies across CSS modules.

## Negative Constraints & Legitimate Exceptions

- **Never** mix Tailwind v3 `tailwind.config.js` mental models (`purge: []`, `@tailwind base;`) into Tailwind v4 CSS files without verifying v3 is actually installed.
- **Never** leave unlayered CSS resets competing with `@layer utilities`.
- **Never** sprinkle arbitrary magic pixel classes (`mt-[13px]`, `p-[19px]`, `w-[347px]`) when design scale tokens fit. *Exception*: exact external layout constraints (e.g., matching a fixed 56px third-party iframe header or `grid-cols-[240px_1fr]`).
- **Never** use `transition-all` — specify properties (`transition-[color,background-color,transform]`) and pair animations with `motion-safe:` / `motion-reduce:`.

## Failure Handling & Capability-Aware Fallbacks

- **Styles missing from monorepo/shared package**: Add explicit `@source` directives relative to the CSS file and check Tailwind build output.
- **Tailwind CSS v3 repo**: Keep `tailwind.config.*` edits compatible with v3 (`theme.extend`) instead of forcing an unrequested v4 rewrite.
- **No build/CSS compiler available**: Validate `@layer`, `@theme` token prefixes, and logical classes statically, and mark compiled CSS output as `UNVERIFIED_NO_BUILD`.

## Verification-Before-Completion

1. Confirm `package.json` Tailwind major version matches every directive used (`@theme`, `@utility`, `@source`).
2. Verify zero `@theme` namespace collisions (`--text-*` colors, unintentional `--spacing-*` overwrites) and zero unlayered resets overriding utilities.
3. Run the CSS/app build (`npm run build` / `vite build` / lint) and report concrete pass/fail output.
