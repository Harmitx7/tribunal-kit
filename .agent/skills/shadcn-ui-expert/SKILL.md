---
name: shadcn-ui-expert
description: 'Builds, customizes, and themes shadcn/ui components copied into components/ui/*, preserving Radix UI or Base UI accessibility primitives, Tailwind CSS v4 @theme inline variables, CVA variants, cn() class merging, and Next.js Client Component boundaries.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - build-primitive
  - tailwind-patterns
  - ui-accessibility-engineer
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
inputs:
  component_name: 'string'
  components_json_path: 'string'
outputs:
  component_files: 'array'
  variant_notes: 'string'
  verification_status: 'string'
trigger:
  - 'shadcn-ui-expert'
  - 'shadcn'
  - 'components.json'
  - 'components/ui'
  - 'radix cva'
---

# shadcn/ui Expert — Owned Primitive & Variant Architecture

Customize and compose shadcn/ui components cleanly by respecting the boundary between the headless primitive layer (Radix UI or Base UI, depending on the project's `components.json` style) and the Tailwind + CVA styling layer you own inside `components/ui/*`.

## Mandatory Pre-Flight Context Inspection

1. **Read `components.json`**: Verify exact `style` (Radix vs Base UI / `new-york` / `default`), `tailwind.css` path, `rsc` flag, `tsx` flag, and path aliases (`@/components/ui`, `@/lib/utils`).
2. **Check Installed `components/ui/*` & `package.json`**: Never assume a component or `@radix-ui/*` / `@base-ui/*` package is installed; verify existing files before importing `@/components/ui/...`.
3. **Tailwind Version & Theme Variables**: Inspect `globals.css` / `app.css` to check Tailwind v3 `hsl(var(--primary))` vs Tailwind v4 `@theme inline` OKLCH tokens.
4. **React Version**: Check React 18 (`React.forwardRef`) vs React 19 (direct `ref` prop, `data-slot` conventions in newer shadcn templates).
5. **Icon Package**: Confirm `lucide-react` or another icon library in `package.json` before importing icons.

## Activation & Non-Activation Boundaries

- **Activate when**: Initializing or customizing shadcn/ui components, adding `cva` variants, mapping shadcn theme CSS variables (`--background`, `--foreground`, `--primary`, `--ring`), wrapping Radix/Base UI primitives in Next.js/React, or fixing `cn()` class merge conflicts.
- **Do NOT activate when**:
  - Working in **Vue / Nuxt** (unless the repo explicitly uses `shadcn-vue`, in which case defer to Vue patterns) or non-Tailwind styling systems.
  - Writing raw unstyled APG primitives from scratch with zero shadcn/Tailwind layer (use `build-primitive`).
  - Modifying backend routes or unrelated state stores.

## Precedence (T1–T7)

Accessibility props managed by the underlying Radix/Base UI primitive (**T2**) and existing project `components.json` / brand tokens (**T3**) outrank ad-hoc styling overrides (**T6–T7**). Never strip `DialogTitle`, `DialogDescription`, `SelectValue`, or `asChild` / `render` focus forwarding when restyling.

## Architectural Rules

### 1. Ownership Model (Copy, Don't Package-Import)

- shadcn/ui components live in your repository (`components/ui/*.tsx`), not in `node_modules`.
- Add missing official components via the project's package runner (`npx shadcn@latest add <name>` or `pnpm dlx shadcn@latest add <name>`) rather than inventing half-wired Radix wrappers when CLI access is available.

### 2. Extending Variants With `cva` & `cn`

- Use `class-variance-authority` (`cva`) to declare semantic `variant` and `size` axes instead of sprawling conditional ternaries.
- Always merge consumer `className` **last** with `cn(..., className)` (`twMerge(clsx(...))`) so caller overrides resolve Tailwind utility conflicts cleanly.
- Preserve `data-slot="..."` attributes if the repo's shadcn setup uses them for parent-child styling selectors.

### 3. Tailwind v4 Theme Mapping (`@theme inline`)

When `globals.css` uses Tailwind v4 (`@import 'tailwindcss';`) with `:root` and `.dark` CSS custom properties, bind semantic tokens with `@theme inline` so runtime `.dark` overrides propagate dynamically:

```css
:root {
  --background: oklch(1 0 0);
  --foreground: oklch(0.145 0 0);
  --primary: oklch(0.49 0.21 262);
  --primary-foreground: oklch(0.985 0 0);
  --ring: oklch(0.49 0.21 262);
  --radius: 0.5rem;
}

.dark {
  --background: oklch(0.145 0 0);
  --foreground: oklch(0.985 0 0);
  --primary: oklch(0.65 0.19 262);
  --primary-foreground: oklch(0.145 0 0);
  --ring: oklch(0.65 0.19 262);
}

@theme inline {
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  --color-primary: var(--primary);
  --color-primary-foreground: var(--primary-foreground);
  --color-ring: var(--ring);
  --radius-lg: var(--radius);
  --radius-md: calc(var(--radius) - 2px);
  --radius-sm: calc(var(--radius) - 4px);
}
```

### 4. Preserving Radix / Base UI Accessibility & Composition

- Keep `DialogTitle` (use `.sr-only` if visually hidden, never omit it) and `DialogDescription` so screen readers announce dialogs cleanly.
- Use `asChild` (Radix) or `render` prop (Base UI — verify which primitive library `components/ui/*` actually imports!) when composing triggers with `<Link>` or custom `<Button>` elements; **never nest `<button>` inside `<button>`**.
- In Next.js App Router, keep stateful shadcn widgets (`Dialog`, `DropdownMenu`, `Select`, `Popover`, `Tabs`) inside `'use client'` leaf components and pass serialized data down from Server Components.

## Negative Constraints & Legitimate Exceptions

- **Never** `import { Button } from 'shadcn-ui'` — that is a hallucinated package import.
- **Never** strip `:focus-visible` ring classes (`focus-visible:ring-2` / `focus-visible:outline-2`) or replace them with bare `outline-none`.
- **Never** hardcode `bg-white` / `text-black` in shared `components/ui/*` primitives when `--background` / `--foreground` / `--card` semantic tokens exist. *Exception*: high-contrast media overlays/badges with intentional scrims.
- **Never** overwrite custom edits inside `components/ui/*` blindly with `shadcn add --overwrite` without inspecting the diff.

## Failure Handling & Capability-Aware Fallbacks

- **Missing CLI/network in sandbox**: Inspect existing `components/ui/*` and installed `@radix-ui/*` or `@base-ui/*` packages in `package.json`; author only components whose underlying primitive dependency is already present, or state the exact `shadcn add` command needed.
- **Hydration mismatch in `Select` / `DropdownMenu`**: Defer client-only IDs or portal mounts carefully, and ensure Radix versions match React 19 peer deps.
- **No browser**: Verify TypeScript, `cn()` imports, Radix/Base UI slot nesting, and contrast on `:root`/`.dark` token pairs; mark rendered portal stacking and focus trapping as `UNVERIFIED_NO_BROWSER`.

## Verification-Before-Completion

1. Confirm every imported `@/components/ui/*` and `@radix-ui/*`/`@base-ui/*` module actually exists in the repo/`package.json`.
2. Verify `tsc --noEmit` and project lint/build pass without nested interactive elements or missing `DialogTitle`.
3. Confirm both `:root` and `.dark` token pairs preserve WCAG 2.2 AA contrast.
