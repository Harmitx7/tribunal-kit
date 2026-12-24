---
name: tribunal-full
description: Full multi-wave Tribunal audit across core integrity, security/types/SQL, and domain/UI/performance lenses—enforcing 7-tier precedence, bounded retries, and UNVERIFIED_NO_BROWSER honesty when no browser runs.
version: 1.0.0
last-updated: 2026-12-21
required-skills:
  - clean-code
  - backend-security-expert
  - frontend-design
  - database-design
  - mobile-design
  - performance-profiling
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/security_scan.js
  - .agent/scripts/dependency_analyzer.js
  - .agent/scripts/lint_runner.js
  - .agent/scripts/schema_validator.js
  - .agent/scripts/test_runner.js
  - .agent/scripts/bundle_analyzer.js
  - .agent/scripts/verify_all.js
trigger:
  - '/tribunal-full'
  - 'full tribunal audit'
  - 'pre-merge full review'
---

# /tribunal-full — Full Multi-Wave Audit Gate

$ARGUMENTS

Executes comprehensive multi-domain review in partitioned waves before merges, auth/payment releases, or production deployments. Operates identically in any standard CLI or editor harness with zero host-specific runtime dependency.

## Activation Boundaries

- **Activate when:** Merging major AI-generated or multi-domain diffs, preparing production deploys, or auditing security-critical auth, payment, PII, schema, and UI code together.
- **Do not activate when:** Reviewing a tiny single-file typo or a narrow single-domain change better handled by `/tribunal-backend`, `/tribunal-frontend`, `/tribunal-database`, or `/tribunal-ui`.

## 7-Tier Precedence Hierarchy

Resolve conflicting reviewer outputs strictly in order:
1. Security, Accessibility & Legal/Safety
2. Explicit User Prompt & Repository Case Law
3. Active Design System & Brownfield Preservation
4. Measured Runtime, Test & Browser Evidence
5. Platform & Framework Semantics
6. Domain Skill Guidance
7. Stylistic Preference

## Mandatory Pre-Flight Context Inspection

1. **Diff & changed-file inventory**: Inspect `git diff` / modified file list and classify which domains are actually touched (API, DB, React/UI, mobile, AI/LLM, CI/CD, tests).
2. **Project contracts & manifests**: Read relevant parts of `package.json`, `tsconfig.json`, DB schema, and test configuration.
3. **Deterministic baseline scripts**: Run available `.agent/scripts/` (`security_scan.js`, `lint_runner.js`, `schema_validator.js`, `test_runner.js`, `dependency_analyzer.js`, `bundle_analyzer.js`) and project checks first so reviewers evaluate real diagnostics.

## 3-Wave Partitioned Execution

Split reviewers across 3 focused waves to avoid attention dilution; inactive domain reviewers record `N/A (not touched)` rather than inventing findings:

1. **Wave 1 — Core Integrity & Case Law**: `precedence-reviewer`, `logic-reviewer`, `schema-reviewer`, `resilience-reviewer`.
2. **Wave 2 — Security, Supply Chain & Data**: `security-auditor`, `dependency-reviewer`, `type-safety-reviewer`, `complexity-reviewer`, `sql-reviewer`.
3. **Wave 3 — Domain, UI, Performance & Tests**: `frontend-reviewer`, `performance-reviewer`, `vitals-reviewer`, `db-latency-auditor`, `throughput-optimizer`, `mobile-reviewer`, `ai-code-reviewer`, `test-coverage-reviewer`, `accessibility-reviewer`, `ui-ux-auditor`, `review-animations`, `ui-visual-auditor`.

## Truthful Verdict & No-Browser Invariant

| Global State | Rule |
| :--- | :--- |
| `REJECTED` | Any active reviewer reports a blocking security, logic, data-loss, or WCAG AA blocker; halt Human Gate |
| `WARNING` | Non-blocking issues reported with file:line and precedence tier |
| `APPROVED` | All active reviewers pass **and** all required runtime/browser checks ran cleanly |
| `STATUS: UNVERIFIED_NO_BROWSER` | Static checks and unit tests passed, **but** UI/visual/browser checks had no live Chromium/Playwright evidence — **never emit `PASS`** for rendered UI verification |

## Bounded Retry & Failure Handling

- **Retry limit**: Maximum **3** fix-and-reaudit cycles per `REJECTED` finding. On a 4th failure, halt and present full failure history to the user.
- **Security scan failure**: Immediately halt downstream deploy/approval steps until resolved.
- **Missing wrapper scripts**: Run native equivalents (`npm test`, `npx tsc --noEmit`, `npm run lint`) and explicitly report which wrapper scripts were unavailable.

## Verification-Before-Completion

1. Every active finding cites observed file:line or executed command output tagged `[OBSERVED]`, `[INFERRED]`, or `[UNVERIFIED]`.
2. Separate static audit passes from browser/runtime verification (`STATUS: UNVERIFIED_NO_BROWSER` whenever Chromium/Playwright did not run).
3. Present the aggregated verdict cleanly at the Human Gate before disk commit or merge.
