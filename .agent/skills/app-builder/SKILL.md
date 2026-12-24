---
name: app-builder
description: Orchestrate end-to-end greenfield application creation and multi-layer feature scaffolding across requirements clarification, stack selection, dependency-ordered architecture, integration verification, and preview launch.
version: 1.0.0
last-updated: 2026-12-21
skills:
  - nextjs-react-expert
  - react-specialist
  - project-idioms
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/auto_preview.js
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  task: 'string'
  target_file: 'string'
outputs:
  result: 'string'
  verification_status: 'boolean'
trigger:
  - 'build application'
  - 'scaffold app'
  - 'new fullstack app'
  - 'app-builder'
---

# App Builder — End-to-End Application Orchestrator

Coordinates full-stack greenfield application builds and major cross-layer features in strict dependency order, preventing one-shot code dumps, phantom packages, and mismatched API/DB contracts.

## Activation Boundaries

- **Activate when:** Creating a new application from scratch, bootstrapping a multi-layer project structure, or orchestrating a major feature spanning database, backend API, and frontend UI.
- **Do not activate when:** Making a targeted single-file bug fix, styling tweak, or adding a small localized component to an existing repo (use `/enhance` or specialist skills instead).

## Mandatory Pre-Flight Context Inspection

1. **Workspace state**: Check whether the target directory is empty or already contains a codebase; preserve existing routes, schemas, and conventions if extending a repo.
2. **Runtime & tooling**: Inspect `package.json`, `tsconfig.json`, `.env.example`, or Python/mobile manifests before choosing tools or commands.
3. **Clarification gate**: Confirm core purpose, primary users, target platform, auth/data needs, and hard constraints before picking a stack or scaffolding files.
4. **Template catalog**: Inspect available templates under `templates/` (e.g., `astro-static`, `chrome-extension`, `cli-tool`, `electron-desktop`, `express-api`, `flutter-app`, `monorepo-turborepo`, `nextjs-fullstack`, `nextjs-saas`, `nextjs-static`, `nuxt-app`, `python-fastapi`, `react-native-app`) instead of inventing paths.

## 6-Phase Build Pipeline

```
1. CLARIFY    -> Confirm purpose, audience, platform, auth, data, constraints
2. DECIDE     -> Select minimal fitting stack + matching template in templates/
3. PLAN       -> Write ordered dependency plan ({task-slug}.md / docs/PLAN-*.md) & get user sign-off
4. COORDINATE -> Build Schema/Contracts -> Backend API -> Frontend UI -> Tests (never out of order)
5. INTEGRATE  -> Verify cross-layer types, endpoints, env vars, and error boundaries
6. PREVIEW    -> Start dev server (auto_preview.js or framework CLI) & verify real output
```

### Phase 1 — Targeted Clarification (Ask Only What Is Missing)

Ask in one concise batch only for unknowns not already answered in the prompt or workspace:
1. Core user action (what the app does in one sentence)
2. Target platform and audience (web, mobile, API, CLI, desktop; internal vs. public)
3. Auth & data persistence requirements
4. Hard tech or deployment constraints

### Phase 2 — Stack Selection Matrix

| App Type | Frontend | Backend | Database | Reference Template |
| :--- | :--- | :--- | :--- | :--- |
| Marketing / Blog / Docs | Astro or Next.js static | Static / Edge | Optional | `templates/astro-static/` or `templates/nextjs-static/` |
| Full-Stack Web App / CRM | Next.js (App Router) | Next.js API / Server Actions | PostgreSQL (Prisma/Drizzle) | `templates/nextjs-fullstack/` |
| SaaS + Billing | Next.js + Stripe | Next.js API + Webhooks | PostgreSQL + Redis | `templates/nextjs-saas/` |
| Backend API (Node / Python) | — | Express/Hono or FastAPI | PostgreSQL | `templates/express-api/` or `templates/python-fastapi/` |
| Mobile App | React Native (Expo) or Flutter | REST / GraphQL API | PostgreSQL / Local SQLite | `templates/react-native-app/` or `templates/flutter-app/` |
| CLI / Extension / Desktop / Monorepo | Framework-specific | Local / Worker | Local / API | `templates/cli-tool/`, `chrome-extension/`, `electron-desktop/`, `monorepo-turborepo/` |

Never wire client components directly to third-party LLM keys or privileged DB credentials; proxy sensitive calls through server routes/actions and ship `.env.example` with placeholders from day one.

### Phase 3 — Dependency-Ordered Execution & AI-App Sequencing

1. **Plan checkpoint**: Verify the plan file exists and is approved before writing application code.
2. **Database & types first**: Define schema, migrations, and shared validation schemas (Zod/Pydantic).
3. **Backend second**: Build endpoints/actions against the verified schema. For AI/RAG apps, strictly sequence: (1) vector embedding schema & indexing -> (2) document ingest pipeline (`load -> chunk -> embed -> store`) -> (3) retrieval + SSE streaming API route (`/api/generate`) -> (4) `EventSource`/streaming frontend with explicit loading/error states.
4. **Frontend third**: Build UI components wired to the real API contracts and loading/empty/error states.
5. **Tests & security fourth**: Add unit/integration/E2E tests and run security/lint checks before preview.

Keep module boundaries decoupled in generated scaffolds (`src/app/` thin routes + `(auth)`/`(dashboard)` route groups, `src/features/<domain>/` actions/queries/components, `src/shared/components/ui/` primitives, `src/server/db/` server-only data access, and matching `@/*` path aliases in `tsconfig.json`).

### Phase 4 — Integration & Cross-Boundary Verification

Confirm before completion:
- Every frontend `fetch`/action URL matches an existing backend route and response schema.
- Every backend query matches real columns/tables in the schema.
- Every `process.env.*` / `os.environ[...]` key is documented in `.env.example`.
- Feature modules stay decoupled (thin route files, isolated domain modules, shared UI primitives).

### Phase 5 — Preview Launch

```bash
node .agent/scripts/auto_preview.js start
```

Or run the framework's native dev command if `auto_preview.js` is not applicable (e.g., FastAPI/Flutter/CLI).

## Capability-Aware Fallbacks & Failure Handling

- **Missing template match**: Scaffold cleanly module-by-module using `templates/SKILL.md` principles without copying mismatched files.
- **Install or build error**: Inspect Node/Python version, run `npx tsc --noEmit` or linter, fix concrete errors, and halt after 3 failed attempts with full error logs.
- **Browser unavailable**: Run unit/integration tests and build checks, then report `STATUS: UNVERIFIED_NO_BROWSER` for live UI rendering rather than assuming visual correctness.

## Verification-Before-Completion

1. Dependencies resolve cleanly (`npm install` / `pip install` / package manager check) with zero phantom imports.
2. Typechecking, lint, production build, and generated tests execute with observed exit code `0`.
3. Preview server readiness and any unverified browser/runtime checks are reported truthfully.
