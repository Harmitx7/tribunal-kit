---
name: create
description: Create a new application from scratch using Socratic clarification, stack selection, scaffolding plan approval, module-by-module Tribunal review, and verified build/dev startup.
version: 1.0.0
last-updated: 2026-12-21
required-skills:
  - app-builder
  - architecture
  - codebase-design
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/auto_preview.js
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - '/create'
  - 'create new app'
  - 'bootstrap new project'
---

# /create — Greenfield Application Creation Pipeline

$ARGUMENTS

Scaffolds a new project from zero through structured requirements gathering, stack approval, dependency-ordered module generation, and real build/test verification. Operates identically in any standard CLI or editor without host-specific runtime dependencies.

## Activation Boundaries

- **Activate when:** Starting a brand-new application or service from an empty or newly initialized directory.
- **Do not activate when:** Adding features to an existing codebase (`/enhance`), generating one isolated module (`/generate`), or planning without writing files (`/plan`).

## Mandatory Pre-Flight Context Inspection

1. **Target directory state**: List workspace files first; never overwrite existing application files without explicit user confirmation.
2. **Toolchain versions**: Check installed runtimes (`node -v`, `python --version`, package manager) before picking framework versions or scaffold commands.
3. **Human Gate enforcement**: Present requirements summary, chosen stack, and file plan for user sign-off before writing application code.

## 5-Phase Creation Flow

### Phase 1 — Targeted Clarification (Skip Already-Answered Items)

Ask concisely in one batch only what cannot be inferred from `$ARGUMENTS`:
1. Core purpose (one sentence) and target users
2. Target platform (web, API, mobile, CLI, desktop) and runtime constraints
3. Persistence & auth requirements (DB engine, session/OAuth/API key)
4. External integrations (payments, LLM APIs, storage, email)

### Phase 2 — Stack Selection & Approval

Select the simplest stack that fits the requirements and present it for sign-off:

| Target | Default Stack |
| :--- | :--- |
| Full-stack web app | Next.js App Router, TypeScript, Tailwind v4, PostgreSQL (Prisma/Drizzle) |
| HTTP API service | Hono/Fastify on Node.js (or FastAPI on Python), Zod/Pydantic, PostgreSQL |
| Cross-platform mobile | Expo + React Native + Expo Router |
| CLI tool | TypeScript + Node.js (`commander` or native `util.parseArgs`) |

### Phase 3 — Scaffolding Plan (Human Gate)

Present the planned directory layout (core config, `.env.example`, schema, auth, routes/actions, UI primitives, initial tests) and wait for approval before writing files.

### Phase 4 — Module-by-Module Generation & Tribunal Review

Build sequentially rather than dumping an entire app in one shot:
1. Project config & `.env.example` (never hardcode secrets; never import packages not added to `package.json` / manifest).
2. Schema & validation contracts.
3. Backend endpoints / Server Actions.
4. UI components & error/empty/loading states.
5. Tests (`unit` + `integration`).

Run `logic-reviewer` + `security-auditor` plus domain reviewers (`frontend-reviewer`, `sql-reviewer`, `mobile-reviewer`) per module group before final write/commit gates.

### Phase 5 — Verification & Preview

Run real workspace checks and report actual observed exit codes:
- Dependency install completes cleanly
- `npx tsc --noEmit` (or language typecheck) passes
- Linter and generated tests pass
- Dev server boots (`node .agent/scripts/auto_preview.js start` or native command)

## Capability-Aware Fallbacks & Error Recovery

- **Install failure**: Check Node/Python version compatibility, inspect lockfile/registry error, retry up to 3 times; halt and escalate on the 4th failure.
- **Scaffold CLI unavailable/offline**: Fall back to deterministic minimal file creation after verifying exact package versions in local cache or asking the user.
- **No browser available**: Run typecheck, lint, unit/integration tests, and server HTTP probe; mark live browser rendering `STATUS: UNVERIFIED_NO_BROWSER`.

## Verification-Before-Completion

1. Every package imported in generated source exists in `package.json` / `requirements.txt`.
2. Typecheck, lint, and tests ran after the final edit with observed exit code `0` (or explicit failure report if blocked).
3. No secrets or `.env` credentials were committed or hardcoded.
