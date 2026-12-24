---
name: generate
description: Generate focused, grounded code modules through manifest/schema verification, 7-tier precedence alignment, parallel domain Tribunal review, bounded retry recovery, and Human Gate approval before disk write.
version: 1.0.0
last-updated: 2026-12-21
required-skills:
  - clean-code
  - codebase-design
  - lint-and-validate
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/security_scan.js
  - .agent/scripts/verify_all.js
trigger:
  - '/generate'
  - 'generate grounded module'
  - 'tribunal generate'
---

# /generate — Grounded Code Generation Pipeline

$ARGUMENTS

Produces single, focused code modules grounded in real repository manifests, schemas, and types, validated through automated checks and parallel Tribunal reviewers prior to Human Gate approval. Works across any standard CLI or editor without host-specific tooling.

## Activation Boundaries

- **Activate when:** Creating a focused new module, endpoint, hook, component, query, or validator grounded in existing repo conventions.
- **Do not activate when:** Modifying existing multi-caller code (`/enhance`), bootstrapping an entire project (`/create`), or planning architecture (`/plan`).

## 7-Tier Precedence Alignment

Generated code and reviewer resolutions obey strict precedence:
1. Security, Accessibility & Legal/Safety invariants
2. Explicit User Prompt & Repository Case Law
3. Active Design System & Brownfield Preservation
4. Measured Runtime/Test/Browser Evidence
5. Platform & Framework Semantics (verified versions in `package.json` / manifests)
6. Domain Skill Guidance
7. Stylistic Defaults

## Mandatory Pre-Flight Context Inspection

1. **Package manifest** (`package.json`, `requirements.txt`, `Cargo.toml`, etc.): Search for exact installed package names and versions — **never** import unverified packages.
2. **Compiler & path aliases** (`tsconfig.json`, `pyproject.toml`): Check strictness flags (`strict`, `noUncheckedIndexedAccess`) and `@/*` path aliases.
3. **Target schemas & env contract**: Read only the relevant schema/type excerpts and `.env.example` keys needed by the module; never dump entire unrelated files.

## Generation & Review Pipeline

```
1. Context Scan     -> Verify deps, TS/language config, target types/schema, env keys
2. Focused Drafting -> Generate one cohesive module at a time (tag uncertain calls with // VERIFY: [reason])
3. Deterministic    -> Run lint, typecheck, and security pattern checks first
4. Domain Reviewers -> Dispatch reviewers matched to file domain (with impact-tier scaling)
5. Human Gate       -> Present diff + verdicts + verification evidence for explicit Y/N/R approval
```

### Reviewer Routing by Code Domain

| Code Domain | Reviewers |
| :--- | :--- |
| API / Server Action / Handler | `precedence-reviewer`, `security-auditor`, `logic-reviewer`, `backend-specialist`, `type-safety-reviewer`, `schema-reviewer`, `resilience-reviewer` |
| React / Vue / UI Component | `precedence-reviewer`, `security-auditor`, `logic-reviewer`, `frontend-reviewer`, `accessibility-reviewer`, `type-safety-reviewer` |
| Database / ORM / SQL | `precedence-reviewer`, `security-auditor`, `logic-reviewer`, `sql-reviewer` |
| Mobile (RN / Expo / Flutter) | `precedence-reviewer`, `security-auditor`, `logic-reviewer`, `mobile-reviewer`, `type-safety-reviewer` |
| AI / LLM Integration | `precedence-reviewer`, `security-auditor`, `logic-reviewer`, `ai-code-reviewer`, `dependency-reviewer` |
| Performance-Critical / Tests | Add `performance-reviewer` or `test-coverage-reviewer` |

## Anti-Hallucination & Retry Guardrails

- Never generate an entire multi-layer application in one pass.
- Never fabricate database table/column names, API response fields, LLM model IDs, or deprecated framework hooks (e.g., check React 18 `useFormState` vs. React 19 `useActionState`, Next.js 15+ async `params`).
- **Retry cap**: Up to **3** revision attempts on `REJECTED` verdicts. After 3 failed attempts, halt and escalate to the user with the full failure history.
- **No fabricated approvals**: Never mark runtime, browser, or test checks `PASS` unless they actually ran after the final edit.

## Capability-Aware Fallbacks

- **`tk` CLI or `.agent/scripts/` unavailable**: Perform manual manifest/type inspection and run native project checks (`npx tsc --noEmit`, `npm run lint`, `npm test`), reporting exactly which checks ran.
- **Browser unavailable for generated UI**: Emit `STATUS: UNVERIFIED_NO_BROWSER` for live rendering alongside static verification results.

## Verification-Before-Completion

1. Every import verified in the workspace manifest or standard library.
2. Static lint, security scan, and typecheck results reported verbatim with `[OBSERVED]` / `[INFERRED]` / `[UNVERIFIED]` tags.
3. Explicit Human Gate confirmation obtained before final disk commit in gated workflows.
