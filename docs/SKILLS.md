# Skills and references

`tk init` copies a library of instructions into `.agent/`. Your AI tool reads the parts that a task needs.

| Folder               | Content                                                                                         |
| :------------------- | :---------------------------------------------------------------------------------------------- |
| `.agent/agents/`     | 64 agent profiles: specialists that write code, and the [reviewers](REVIEW_SYSTEM.md#reviewers) |
| `.agent/skills/`     | 403 skills, each in a folder with a `SKILL.md`                                                  |
| `.agent/workflows/`  | 52 workflows that you start with a slash command, such as `/generate` or `/debug`               |
| `.agent/references/` | 46 short technical references                                                                   |
| `.agent/rules/`      | The rules that the editor files are made from                                                   |
| `.agent/scripts/`    | 107 scripts for checks and maintenance                                                          |

`tk update` replaces the files of the kit, and `tk uninstall` removes the whole folder. Keep a copy of skills that you write yourself.

## Find a skill

```bash
tk skill-intel "zero downtime database migration"
```

An AI tool can also search through the MCP server, with `list_tribunal_skills` and `get_tribunal_skill`.

## What a skill contains

A skill starts with metadata, and then gives instructions in Markdown:

```yaml
---
name: clean-code
description: 'When an agent should use this skill'
version: 6.0.0
tools: Read, Grep, Glob, Bash, Edit, Write
---
```

Skills differ in length and structure. These parts are common:

- **Pre-flight inspection:** the files and packages to look at before writing code
- **Activation boundaries:** when to use the skill, and when not
- **Verification before completion:** the command that must run before the agent may call the work done
- **Evidence tags:** many skills ask the agent to mark each claim

| Tag            | Meaning                                                |
| :------------- | :----------------------------------------------------- |
| `[OBSERVED]`   | Seen in a command output, in a query or in a file      |
| `[INFERRED]`   | A conclusion from the code, with its assumptions       |
| `[UNVERIFIED]` | A guess that needs a check before anybody relies on it |

The [authoring guide](AUTHORING_GUIDE.md) shows how to write a skill. The [skill intelligence engine](SKILL_INTELLIGENCE_ENGINE.md) describes how skills are found and checked.

## Technical references

References are compact, so that an agent can read one without filling its context. They are in `.agent/references/domains/` and `.agent/references/shared/`.

| Folder          | Files | Topics                                                                                                                                    |
| :-------------- | ----: | :---------------------------------------------------------------------------------------------------------------------------------------- |
| `system-design` |    16 | Estimation, architecture patterns, data, messaging, scaling, reliability, regions, migrations, threat modeling, blueprints                |
| `frontend`      |    10 | React 19 Server Components, Tailwind CSS v4, ARIA patterns, grids, typography, color, data visualization, creative direction, experiments |
| `backend`       |     3 | FastAPI with Pydantic v2, Node.js event loop and streams, Redis caching                                                                   |
| `database`      |     3 | PostgreSQL with pgvector, indexes, migrations without downtime                                                                            |
| `devops`        |     3 | GitHub Actions security, container hardening, OpenTofu                                                                                    |
| `ai-systems`    |     2 | Retrieval with hybrid search, Model Context Protocol                                                                                      |
| `mobile`        |     2 | Expo Router v4, mobile ergonomics                                                                                                         |
| `motion`        |     2 | GSAP v3, performance of animations                                                                                                        |
| `security`      |     2 | OWASP Top 10, WebAuthn and passkeys                                                                                                       |
| `observability` |     1 | OpenTelemetry conventions                                                                                                                 |
| `shared`        |     2 | HTTP semantics, Playwright tests                                                                                                          |
