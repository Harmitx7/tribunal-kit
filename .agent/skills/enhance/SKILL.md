---
name: enhance
description: Safely add or modify features in existing codebases via caller/importer blast-radius mapping, breaking-change detection, scoped enhancement plans, Tribunal review, and regression verification.
version: 1.0.0
last-updated: 2026-12-21
required-skills:
  - clean-code
  - codebase-design
  - testing-patterns
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/test_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - '/enhance'
  - 'add feature to existing app'
  - 'modify existing feature'
---

# /enhance — Brownfield Feature Addition & Safe Modification

$ARGUMENTS

Extends or updates existing codebases without breaking downstream callers, contracts, schemas, or test IDs. Works across any standard CLI or editor harness with zero host-specific runtime dependency.

## Activation Boundaries

- **Activate when:** Adding a feature to an existing project, extending an API/UI component, or modifying existing behavior safely.
- **Do not activate when:** Building a new app from scratch (`/create`), isolating a runtime bug (`/debug`), or executing a large structural rewrite (`/refactor`).

## Mandatory Pre-Flight Context Inspection

1. **Direct imports & callers**: Inspect the target file's imports and grep the repository for every importer, caller, type reference, route consumer, and test referencing the target symbol.
2. **Existing contracts & tests**: Read existing API schemas, database models, UI `data-testid` / accessible names, and unit/integration tests covering the target behavior.
3. **Brownfield preservation**: Confirm existing routes, component APIs, form actions (`action=` / Server Actions / `onSubmit`), auth/permission behavior, event handlers, state management, design tokens, app navigation, responsive breakpoints, user-entered data (drafts, filters, selections), accessibility semantics, and existing test selectors (`data-testid`) remain backward-compatible across high-risk surfaces (API key consoles, pricing pages, dashboard tables, account settings forms, webhooks, app nav) unless a breaking change is explicitly approved.

## 5-Phase Enhancement Pipeline

### Phase 1 — Blast-Radius & Impact Mapping

Search across the codebase before designing edits:
- List all callers/importers (`rg` / `Grep` on module path and exported symbol names).
- Classify scope:
  - **0–2 callers**: Low risk — direct scoped edit + targeted tests.
  - **3–5 callers**: Medium risk — document every dependent file in the plan.
  - **6+ callers or shared schema/API**: High risk — stage changes and update all dependents together.

### Phase 2 — Breaking-Change Classification

Flag explicitly before editing:
- **Breaking**: Removing/renaming exports, adding required parameters, tightening input types or narrowing return types, dropping/renaming DB columns or API fields.
- **Non-breaking**: Adding optional parameters with defaults, adding new exports, widening return types cautiously, adding nullable DB columns with expand-and-contract migrations.

### Phase 3 — Scoped Enhancement Plan (Human Gate)

Present a concise plan listing scope, exact impact zone (`N` files), breaking-change status, and planned test updates before applying multi-file edits. Never edit files outside the mapped impact zone without re-running impact analysis.

### Phase 4 — Tribunal-Reviewed Implementation

Apply minimal, idiomatic edits matching the repo's existing style:
- Run `logic-reviewer` + `security-auditor` plus domain reviewers (`frontend-reviewer`, `backend-specialist`, `sql-reviewer`, etc.) on the diff.
- Update all affected callers, types, and tests in the same cohesive change set.

### Phase 5 — Regression & Consistency Verification

Run real checks after the final edit:
- Typecheck (`npx tsc --noEmit` or project equivalent)
- Existing + newly added tests (`node .agent/scripts/test_runner.js` or repo test command)
- Linter (`node .agent/scripts/lint_runner.js` or repo lint command)

## Capability-Aware Fallbacks & Failure Handling

- **Script missing (`.agent/scripts/test_runner.js`)**: Run the project's native test/lint commands from `package.json` / `pyproject.toml` and note which wrapper script was absent.
- **Untested legacy target**: Add characterization tests locking current behavior before changing logic.
- **Scope creep discovered**: Do not silently refactor unrelated files; log follow-up items separately and ask the user.

## Verification-Before-Completion

1. Every modified export or contract has all discovered callers updated and verified.
2. New behavior has tests covering happy path and boundary/error cases.
3. Exact command outputs (exit codes, test counts) from post-edit runs are reported truthfully.
