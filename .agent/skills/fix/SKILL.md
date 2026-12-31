---
name: fix
description: Auto-fix known issues with lint, formatting, imports, and TypeScript errors. Runs lint_runner.js and auto-fixers. Human approval required before applying any changes. Shows what will change before writing to disk.
tools: Read, Grep, Glob, Bash, Edit, Write
version: 3.0.0
last-updated: 2026-12-31
required-skills:
  - lint-and-validate
  - clean-code
  - typescript-advanced
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
---

# /fix — Automated Error Resolution

$ARGUMENTS

---

## Mandatory Pre-Flight Context Inspection

Before executing auto-fixers or modifying code files to resolve lint/type issues, you MUST inspect:

1. Workspace Linter & Compiler Settings (`tsconfig.json`, `.eslintrc`, `biome.json`) → Confirm rule strictness and formatting standards
2. Target File Lint Output → Execute `node .agent/scripts/lint_runner.js` to gather precise error line numbers and rule IDs
3. Preview Before Disk Write → Show which files the fixers would change and why, and wait for Human Gate approval before starting one

4. Required Skills → Before executing, load and follow procedural rules from:
   - `lint-and-validate` (.agent/skills/lint-and-validate/SKILL.md): ESLint, Prettier, and code quality enforcement rules
   - `clean-code` (.agent/skills/clean-code/SKILL.md): Self-documenting naming, no over-engineering, error handling patterns
   - `typescript-advanced` (.agent/skills/typescript-advanced/SKILL.md): TypeScript strict mode, generics, utility types, and type narrowing

---

## When to Use /fix

| Use `/fix` when...                              | Use something else when...                     |
| :---------------------------------------------- | :--------------------------------------------- |
| Lint errors blocking CI                         | Logic bugs → `/debug`                          |
| TypeScript type errors                          | Feature changes needed → `/enhance`            |
| Formatting inconsistencies                      | Security vulnerabilities → `/tribunal-backend` |
| Missing imports auto-detectable                 | Structural changes → `/refactor`               |
| After a dependency version upgrade breaks types |                                                |

---

## What /fix Handles (Auto-Fixable)

```
✅ AUTO-FIXABLE:
│ ESLint  → eslint --fix (formatting, unused imports, style)
│ Prettier → prettier --write (spacing, quotes, semicolons)
│ TypeScript → add missing required imports visible from types
│ Tailwind → class ordering (prettier-plugin-tailwindcss)
│ npm audit → npm audit fix (non-breaking dependency patches)

⚠️ REQUIRES HUMAN DECISION:
│ TypeScript strict mode errors (may require type narrowing by developer)
│ Breaking API changes after major version bump
│ Logic errors flagged by ESLint (not just style)
│ Security vulnerabilities (audit fix --force changes major versions)
```

---

## Phase 1 — Check (Writes Nothing)

```bash
# 1. Lint errors
node .agent/scripts/lint_runner.js .

# 2. TypeScript errors
npx tsc --noEmit

# 3. Files that Prettier would change
npx prettier --check "src/**/*.{ts,tsx,js,json,css}"

# 4. Vulnerable packages (report only)
npm audit --audit-level=high
```

Skip a tool that the project does not use, and say so.

---

## Human Gate — Review Before Applying

Show what the fixers would change. Then stop and wait for the answer:

```
━━━ Fix Preview ━━━━━━━━━━━━━━━━━━━━━━━━━━━

Files that will change:
  src/components/Button.tsx        (lint: 3 unused imports)
  src/lib/auth.ts                  (lint: missing semicolons, trailing whitespace)
  src/app/api/users/route.ts       (prettier: formatting)

━━━ Remaining Errors (Need Human Review) ━━━

  src/lib/payment.ts:34 — TS2345: Argument of type 'string | null' not assignable to 'string'
  → This requires deliberate type narrowing — cannot auto-fix safely

━━━ Human Gate ━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Apply auto-fixes?  Y = write to disk | N = discard | S = select specific files
```

**No files are written without explicit "Y" approval.** The request to run `/fix` is not that approval.

---

## Phase 2 — Apply (Only After "Y")

```bash
node .agent/scripts/lint_runner.js . --fix
npx prettier --write [approved files]
```

After "S", run the fixers of the project (for example `npx eslint --fix`) on the selected files only. Then show the diff.

---

## Fix Guard

```
❌ Never run --force on npm audit fix without human approval (can break major APIs)
❌ Never auto-fix TypeScript errors that require business logic decisions
❌ Never apply lint fixes to generated test files without human review
❌ Never "fix" ESLint disable comments — they may be intentional suppressions
❌ Never mix fix + refactoring in the same run
```

---

## After /fix — Verify

```bash
# Verify fixes didn't introduce new errors
npx tsc --noEmit    # Must be clean
npm test            # Must still all pass
npm run lint        # Must be zero errors
```

If any verification step fails after fixes → report it and undo the auto-fixes for that file. Undo only what the fixer changed: `git checkout` would also discard the user's uncommitted work.

---

## After /fix — Next Steps

| Outcome                     | Next Command                            |
| :-------------------------- | :-------------------------------------- |
| All fixed and clean         | → `/deploy` or commit code              |
| Manual fixes needed         | → Edit files manually or use `/enhance` |
| Fixes revealed logic errors | → `/debug` to investigate               |

---
