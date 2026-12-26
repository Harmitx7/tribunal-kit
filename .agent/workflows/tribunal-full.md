---
description: Runs ALL 28 parallel reviewers simultaneously. Maximum hallucination coverage. Use before merging any AI-generated code, before production deployments, or when maximum confidence is required.
tools: Read, Grep, Glob, Bash, Edit, Write
version: 3.0.0
last-updated: 2026-07-30
required-skills:
  - clean-code
  - backend-security-expert
  - frontend-design
  - database-design
  - mobile-design
  - performance-profiling
scripts-binding:
  - .agent/scripts/security_scan.js
  - .agent/scripts/dependency_analyzer.js
  - .agent/scripts/lint_runner.js
  - .agent/scripts/schema_validator.js
  - .agent/scripts/test_runner.js
  - .agent/scripts/bundle_analyzer.js
  - .agent/scripts/verify_all.js
---

# /tribunal-full — Complete 28-Reviewer Audit

$ARGUMENTS

---

## Mandatory Pre-Flight Context Inspection

Before launching the full 28-reviewer audit, you MUST inspect:

1. Pending Code Modifications (`git diff` / modified files) → Inspect diffs across all domains (frontend, backend, database, mobile)
2. Workspace Configuration Context (`package.json`, `tsconfig.json`, `tailwind.config`) → Verify project build contracts
3. 28-Reviewer Synthesis Gate → Execute all 28 specialized reviewers in parallel; halt on any security violation or critical bug before Human Gate approval

4. Required Skills → Before executing, load and follow procedural rules from:
   - `clean-code` (.agent/skills/clean-code/SKILL.md): Self-documenting naming, no over-engineering, error handling patterns
   - `backend-security-expert` (.agent/skills/backend-security-expert/SKILL.md): Server-side security, auth, JWT, ORM injection, RBAC
   - `frontend-design` (.agent/skills/frontend-design/SKILL.md): Design engineering with OKLCH color syntax, spatial grid math
   - `database-design` (.agent/skills/database-design/SKILL.md): Schema normalization, indexing, migration strategy
   - `mobile-design` (.agent/skills/mobile-design/SKILL.md): Mobile-first design for iOS, Android, touch, haptics, 120Hz
   - `performance-profiling` (.agent/skills/performance-profiling/SKILL.md): Performance measurement methodology and profiling tools

---

## When to Use /tribunal-full

| Use `/tribunal-full` when...         | Use targeted tribunal when...        |
| :----------------------------------- | :----------------------------------- |
| Before merging any AI-generated code | Backend only → `/tribunal-backend`   |
| Before production deployment         | Frontend only → `/tribunal-frontend` |
| Security-critical feature review     | DB only → `/tribunal-database`       |
| Code affects auth, payments, or PII  |                                      |
| Maximum confidence required          |                                      |

---

## 28 Reviewers — Stage-Partitioned Execution (3 Waves)

To eliminate context window saturation and reviewer attention dilution, all 28 canonical reviewers (26 active production + 2 deprecated aliases `ui-ux-auditor` and `ui-visual-auditor` redirecting to `frontend-reviewer` in `.agent/config/specialist-registry.json`) execute in 3 partitioned passes:

```
Wave 1: Core Integrity & Precedences (Pass 1)
├── precedence-reviewer    → Checks local repo Case Law for past rejections
├── logic-reviewer         → Hallucinated methods, impossible logic, undefined refs
├── schema-reviewer        → Missing input validation, loose schemas, raw req.body
├── resilience-reviewer    → Swallowed errors, unhandled rejections, missing retries
└── architecture-auditor   → Architectural invariants, module boundaries & drift

Wave 2: Security, Types & Code Quality (Pass 2)
├── security-auditor       → OWASP 2025, injection, JWT, SSRF, IDOR
├── agent-shield-auditor   → Prompt injection, MCP supply-chain & untrusted boundary defense
├── dependency-reviewer    → Fabricated packages, supply chain, version compatibility
├── type-safety-reviewer   → 'any' epidemic, Zod parse vs cast, unguarded access
├── complexity-reviewer    → Enforces the Dependency Ladder to prevent over-engineering
├── minimalist-reviewer    → YAGNI compliance and avoidance of speculative complexity
├── anti-pattern-reviewer  → Structural smells, god functions & tight coupling
└── sql-reviewer           → Injection, N+1, missing indexes, unscoped mutations

Wave 3: Domain, UI, UX & Performance (Pass 3)
├── frontend-reviewer      → React 19 APIs, RSC violations, hook rules, hydration (also supersedes ui-ux-auditor & ui-visual-auditor)
├── accessibility-reviewer → WCAG 2.2 AA, APCA contrast, focus management, ARIA
├── ux-reviewer            → Cognitive load, Fitts/Hick laws & flow ergonomics
├── visual-reviewer        → 8px grid alignment, optical balance & typography scales
├── interaction-reviewer   → State feedback, motion curves & micro-interactions
├── product-reviewer       → Domain/category product heuristics
├── anti-slop-auditor      → Purpose-gates & UI craft enforcement
├── vitals-reviewer        → Core Web Vitals (LCP, INP, CLS) & render waterfalls
├── performance-reviewer   → Memory leaks, O(n²) loops & algorithmic hot paths
├── mobile-reviewer        → Reanimated thread safety, FlashList, safe area insets
├── ai-code-reviewer       → Model name hallucinations, prompt injection, cost explosion
├── test-coverage-reviewer → Happy path only, brittle selectors, missing edge cases
└── pipeline-reviewer      → CI/CD workflows, GitHub Actions permissions & supply chain
```

Canonical 28-reviewer total: 26 active reviewers listed across Waves 1–3 above + 2 deprecated backward-compatibility reviewers (`ui-ux-auditor`, `ui-visual-auditor` → `frontend-reviewer`). Auxiliary runtime performance specialists (`db-latency-auditor`, `throughput-optimizer`) may also be summoned for database/load audits.

---

## Active Reviewers by Code Type

Not all 28 reviewers produce meaningful findings on all code types. Active reviewers detect their first finding immediately — inactive reviewers report `SKIPPED` with "N/A for this code type." A skipped reviewer is not a pass: count only reviewers that ran.

| Code Under Review   | Critical Reviewers                                                |
| :------------------ | :---------------------------------------------------------------- |
| REST API route      | logic, security, dependency, type-safety, sql, schema, resilience |
| React component     | logic, frontend, accessibility, type-safety, resilience, ui-ux    |
| Database query      | logic, security, sql, resilience                                  |
| AI LLM integration  | logic, security, ai-code, dependency                              |
| Test file           | test-coverage, logic                                              |
| React Native / Expo | mobile, logic, security, performance, ui-ux                       |
| Next.js page        | logic, frontend, performance, accessibility, ui-ux                |
| Auth/JWT code       | security, logic, type-safety                                      |

---

## Verdict Aggregation

```
The verdicts of all reviewers that ran are collected. Aggregated result, first match counts:

If ANY reviewer = ❌ REJECTED → Global verdict: ❌ REJECTED (must fix before Human Gate)
If an active reviewer gave no verdict (error, timeout, not started) → ❌ REJECTED (run it again)
If any reviewer = ⚠️ WARNING  → Global verdict: ⚠️ WARNINGS (proceed with attention)
If all reviewers that ran = ✅ APPROVED → Global verdict: ✅ APPROVED (proceed to Human Gate)
If no reviewer ran → no verdict

SKIPPED is not an approval. Always report it next to the verdict: "<n> of 28 ran, <n> SKIPPED".
```

---

## Retry Protocol

When code is rejected:

```
Attempt 1: Maker revises with reviewer feedback
Attempt 2: Maker revises with stricter constraints + full reviewer context
Attempt 3: Maker revises with maximum constraints + full context dump

After 3 failed attempts:
  → HALT
  → Report to human with full failure history
  → DO NOT retry silently
```

---

## Usage Examples

```
/tribunal-full audit all changes since last commit
```

---

## After /tribunal-full — Next Steps

| Outcome                    | Next Command                                   |
| :------------------------- | :--------------------------------------------- |
| All active ones approve    | → `/deploy` — highest confidence state         |
| Reject with multiple fixes | → `/fix` for simple issues, `/debug` for logic |
| Performance rejection      | → `/tribunal-speed` for granular profiling     |
| Security rejection         | → Immediate `/tribunal-backend` to resolve     |

---
