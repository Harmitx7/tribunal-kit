---
name: antfu-conventions
description: Apply Anthony Fu's opinionated TypeScript/JS project conventions—ESM-first packages, unified @antfu/eslint-config flat ESLint setup, pnpm workspace catalogs, and explicit type imports.
version: 1.0.0
last-updated: 2026-12-21
skills:
  - clean-code
  - typescript-advanced
  - monorepo-management
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  task: 'string'
  target_file: 'string'
outputs:
  result: 'string'
  verification_status: 'boolean'
trigger:
  - 'antfu'
  - 'antfu eslint'
  - 'pnpm catalog'
  - 'esm conventions'
---

# Antfu Conventions — ESM-First Tooling & Workspace Discipline

Applies modern TypeScript/JavaScript conventions centered on native ES Modules, `@antfu/eslint-config`, pnpm workspace catalogs, and clean type-only imports without disrupting existing project style rules unless requested.

## Activation Boundaries

- **Activate when:** Setting up or refactoring packages using `@antfu/eslint-config`, migrating to pure ESM (`"type": "module"`), configuring `pnpm-workspace.yaml` catalogs, or applying Anthony Fu style conventions when requested.
- **Do not activate when:** Working in an existing brownfield repository that already enforces Prettier + standard ESLint or CommonJS (`require()`), unless the user explicitly asks to migrate tooling.

## Mandatory Pre-Flight Context Inspection

1. **`package.json` module & package manager**: Check `"type"`, `exports`, `engines`, and `packageManager` before rewriting imports or switching CJS to ESM.
2. **Existing lint/format configs**: Check for `eslint.config.*`, `.eslintrc*`, `.prettierrc*`, or `biome.json` — `@antfu/eslint-config` handles formatting itself and is typically used **without** Prettier.
3. **Workspace manifest** (`pnpm-workspace.yaml`): Check whether `catalog:` / `catalogs:` is supported by the installed pnpm version (`pnpm >= 9.5`).

## 4 Core Conventions

### 1. ESM-First Package Layout

- Declare `"type": "module"` in `package.json` and define explicit `"exports"` entries (`"."`, `"types"`, `"default"`).
- Avoid `require()`, `module.exports`, `__dirname`, and `__filename` in new ESM files (use `import.meta.dirname` / `import.meta.url` when targeting Node 20.11+ / Node 22+).
- When compiling with `tsc` under `NodeNext` / `Node16`, use explicit relative extensions matching TypeScript's resolution rules (`.js` or `rewriteRelativeImportExtensions` where configured).

### 2. Unified Flat ESLint (`eslint.config.mjs` / `eslint.config.js`)

Replace separate ESLint + Prettier stacks with one flat config powered by `@antfu/eslint-config` (only if `@antfu/eslint-config` is installed or approved for installation):

```javascript
// eslint.config.mjs
import antfu from '@antfu/eslint-config';

export default antfu({
  typescript: true,
  vue: true, // Enable only for frameworks present in the repo
  react: false,
  stylistic: {
    indent: 2,
    quotes: 'single',
    semi: false,
  },
});
```

### 3. PNPM Workspace Catalogs (`pnpm-workspace.yaml`)

Centralize shared dependency versions across monorepo packages using `catalog:` so versions do not drift:

```yaml
packages:
  - 'packages/*'
  - 'apps/*'

catalog:
  typescript: ^5.7.0
  vitest: ^3.0.0
```

Then reference `"typescript": "catalog:"` inside workspace `package.json` files.

### 4. Explicit Type-Only Imports & Tree-Shakeable Exports

Enforce `import type { User } from './types'` (or inline `import { type User, parseUser } from './types'`) so bundlers (`esbuild`, `tsdown`, `rolldown`, `tsup`) strip type edges cleanly without leaving runtime side-effect imports.

## Capability-Aware Fallbacks & Failure Handling

- **`@antfu/eslint-config` not installed**: Do not blindly rewrite `eslint.config.*` to import a missing package; either note the install prerequisite (`pnpm add -D -w @antfu/eslint-config eslint`) or follow the repo's existing linter.
- **Brownfield CJS dependencies**: When interoperating with legacy CommonJS packages in Node ESM, verify named vs. default export behavior in Node directly rather than guessing.
- **Mixed formatting conflict**: Remove conflicting Prettier plugins/configs only when the user approves migrating formatting to `@antfu/eslint-config`.

## Verification-Before-Completion

1. Run the project's lint and typecheck commands (`npx eslint .`, `npx tsc --noEmit`, or `node .agent/scripts/lint_runner.js .`) after edits.
2. Confirm `"exports"` and built entry points resolve cleanly in Node ESM (`node -e "import('./dist/index.js')"` or project build/test).
3. Never report lint/type passes without observed terminal exit code `0`.
