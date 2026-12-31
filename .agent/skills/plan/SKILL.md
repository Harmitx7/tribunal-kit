---
name: plan
description: 'Create project plan using project-planner agent. 4-phase approach: Analyze → Research → Plan Document → Human Gate. NO code writing — only plan file generation. Writing begins only after explicit human approval.'
tools: Read, Grep, Glob, Bash, Edit, Write
version: 3.0.0
last-updated: 2026-12-31
required-skills:
  - plan-writing
  - architecture
  - domain-modeling
scripts-binding:
  - .agent/scripts/verify_all.js
---

# /plan — Strategic Implementation Planning

$ARGUMENTS

---

## Mandatory Pre-Flight Context Inspection

Before drafting implementation plans or technical blueprints, you MUST inspect:

1. Plan Contract (`.agent/rules/GEMINI_PLANNER.md`) → The rules while planning, and the 13 fields that every plan has
2. Workspace Context & Dependencies (`package.json`, `tsconfig.json`) → Confirm current stack capabilities and path mappings
3. Existing Architecture & Directory Layout → Review current module boundaries to prevent redundant architectural patterns
4. Zero Code Modification Rule → Restrict outputs in `/plan` mode to research, architectural design, and plan artifact generation; ban code generation before Plan approval

5. Required Skills → Before executing, load and follow procedural rules from:
   - `plan-writing` (.agent/skills/plan-writing/SKILL.md): Implementation plan structure, phases, and approval gates
   - `architecture` (.agent/skills/architecture/SKILL.md): System architecture, module boundaries, and dependency management
   - `domain-modeling` (.agent/skills/domain-modeling/SKILL.md): Ubiquitous language, entity relationships, bounded contexts

---

## When to Use /plan

| Use `/plan` when...                       | Skip plan and go to...                            |
| :---------------------------------------- | :------------------------------------------------ |
| New feature with unclear scope            | Simple, well-defined single file edit → just edit |
| Multi-file change with dependencies       | Generating a snippet → `/generate`                |
| Architecture decisions to make            | Fixing a bug → `/debug`                           |
| Risk needs to be assessed first           | Adding to an existing feature → `/enhance`        |
| Stakeholder requirements → technical spec |                                                   |

---

## The Plan Contract: No Code Before Approval

```
The project-planner agent is the only agent active in /plan mode.
It does NOT write code.
It DOES read existing code to inform the plan.
No other agents activate, no code is generated.
```

---

## Phase 1 — Socratic Gate (5 Questions)

```
1. GOAL: What specific outcome defines success? (not "add a feature" — a measurable outcome)
2. USERS: Who exactly uses this? What do they currently do without this feature?
3. SCOPE: What is explicitly OUT of scope for this version/sprint?
4. RISK: What is the highest-risk assumption this plan rests on?
5. STACK: Is the technology stack decided? Any constraints?
```

Find the answers in the request and the repository first. **Ask at most 2 questions, and only if the plan depends on the answer.** Every other open point goes into the plan as an unresolved question, with your assumption.

---

## Phase 2 — Research (Read Before Planning)

```bash
# What currently exists?
ls -la src/      # Understand directory structure
cat package.json # Understand actual dependencies
cat tsconfig.json # Understand TypeScript config and path aliases
git log --oneline -5 # Recent work context

# Domain-specific reads:
cat prisma/schema.prisma    # If DB changes planned
cat src/middleware.ts        # If auth changes planned
cat src/lib/auth.ts          # If auth changes planned
```

---

## Phase 3 — Wave Decomposition

Plans execute in topological waves:

```
Wave 1 — Foundation (always first)
├── Database schema changes (must precede all code)
├── Shared types and Zod schemas (must precede callers)
└── Auth/middleware changes (must precede protected routes)

Wave 2 — Core Implementation
├── API routes / Server Actions (depends on Wave 1 schema)
├── Business logic layer
└── Unit tests for Wave 1

Wave 3 — Integration
├── Frontend components (depends on Wave 2 API)
├── Integration tests
└── E2E tests for critical paths

Wave 4 — Polish
├── Performance optimization
├── Accessibility audit
└── Deploy prep
```

---

## Phase 4 — Implementation Plan Document

Write it to `docs/PLAN-{slug}.md`. Fill in every section. Write "None" and the reason if a section is empty.

```markdown
# Implementation Plan: [Feature Name]

## User Review Required

> [!IMPORTANT]
> [Breaking changes, architectural choices needing approval]

## Objective

[Single sentence: what is true when this is complete]

## Evidence

- VERIFIED `src/file.ts:12` — [what it shows]

## Existing Implementation

- `src/lib/helper.ts` — [what it already does, and how the plan uses it]

## Requirements

- [what the result must do]

## Constraints

- [each limit from the request, the README and the instruction files]

## Non-Goals

- [what stays unchanged or is out of scope]

## Affected Components

- [MODIFY] prisma/schema.prisma — [what changes, and who uses it]
- [NEW] src/lib/validators/newFeature.ts — [what this creates]

## Dependencies

- Wave 2 needs the schema from Wave 1

## Proposed Implementation

### Wave 1 — Foundation

[Steps, with the reason for each choice]

### Wave 2 — Core

[Steps, with the reason for each choice]

## Risks

- [what can go wrong] → [how you notice it, how you undo it]

## Validation

- [ ] npx tsc --noEmit passes
- [ ] npm test passes

## Acceptance Criteria

- [ ] When [action] in [state], then [observable result]

## Unresolved Questions

- [question] — assumed: [assumption]. Decided by: [who]
```

---

## Human Gate — Mandatory Before Execution

After the plan document is written:

```
━━━ Plan Ready for Review ━━━━━━━━━━━━━━━━━

[summary of what will change across N files in N waves]

Approve?
Y = begin execution (proceed to /generate or /enhance)
N = discard plan
R = revise with feedback
```

**Zero code is written until "Y" is received.**

---

## Anti-Pattern Guard

```
❌ Never write code during /plan mode
❌ Never hide an assumption — write it under Unresolved Questions
❌ Never plan without reading the existing codebase first
❌ Never omit the Non-Goals (they prevent scope creep)
❌ Never omit the Acceptance Criteria (without them nobody can say when the work is done)
❌ Never write a plan that requires understanding unexplored files
```

---

## After /plan — Next Steps

| Outcome                              | Next Command                             |
| :----------------------------------- | :--------------------------------------- |
| Plan approved, new code needed       | → `/generate` for Tribunal-reviewed code |
| Plan approved, existing code changes | → `/enhance` with impact analysis        |
| Plan approved, full project build    | → `/create` for full scaffolding         |
| Plan needs more brainstorming        | → `/brainstorm` to explore options       |
