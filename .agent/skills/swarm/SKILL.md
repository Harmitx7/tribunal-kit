---
name: swarm
description: Multi-Agent Swarm Orchestration. Supervisor decomposes a complex goal into sub-tasks, dispatches to specialist Workers via structured JSON contracts, collects results via allSettled fan-in, and synthesizes a unified deliverable. Validates payloads via swarm_dispatcher.js before dispatch.
tools: Read, Grep, Glob, Bash, Edit, Write
version: 3.0.0
last-updated: 2026-12-31
required-skills:
  - parallel-agents
  - agent-organizer
  - agentic-workflows-2026
scripts-binding:
  - .agent/scripts/swarm_dispatcher.js
  - .agent/scripts/verify_all.js
---

# /swarm — Multi-Agent Swarm Execution

$ARGUMENTS

---

## Mandatory Pre-Flight Context Inspection

Before decomposing goals into worker sub-tasks or triggering swarm execution, you MUST inspect:

1. Swarm Dispatcher Validator (`.agent/scripts/swarm_dispatcher.js`) → Run payload validation script to ensure valid worker JSON payloads
2. Non-Overlapping File Boundary Rule → Verify worker tasks target disjoint file sets to prevent git write conflicts during parallel execution
3. `Promise.allSettled()` Fan-In Protocol → Collect all worker status reports and synthesize final deliverable before Human Gate confirmation

4. Required Skills → Before executing, load and follow procedural rules from:
   - `parallel-agents` (the parallel-agents skill): Parallel agent dispatch patterns and fan-in synthesis
   - `agent-organizer` (.agent/skills/agent-organizer/SKILL.md): Multi-agent coordination and task decomposition
   - `agentic-workflows-2026` (.agent/skills/agentic-workflows-2026/SKILL.md): Advanced agent loops, ReAct planning, and structured tool calling

---

## When to Use /swarm Over /orchestrate

| Use `/swarm` when...                                | Use `/orchestrate` when...        |
| :-------------------------------------------------- | :-------------------------------- |
| 5+ workers needed simultaneously                    | 2-4 workers in a review           |
| Tasks are explicitly JSON-contracted                | Tasks can be described informally |
| Supervisor/Worker role separation matters           | Simple coordination needed        |
| Wave execution needs session persisting across time | Single-session orchestration      |

---

## Phase 1 — Swarm Initialization

The Supervisor agent activates and:

1. Reads the goal and identifies all atomic sub-tasks
2. Validates that sub-tasks don't share output files
3. Estimates context budget per worker
4. Writes initial state to task.md

---

## Phase 2 — Worker Dispatch Contracts

Every worker receives a structured JSON contract (not natural language). The dispatcher accepts exactly this form:

```json
{
  "dispatch_micro_workers": [
    {
      "target_agent": "database-architect",
      "task_description": "Add a nullable phone column to the users table, with a migration.",
      "context_summary": "PostgreSQL 16, Prisma 6. Constraints: existing rows stay valid; phone numbers never appear in logs; change only prisma/.",
      "files_attached": ["prisma/schema.prisma"],
      "skills_required": [],
      "confidence_score": 90
    },
    {
      "target_agent": "security-auditor",
      "task_description": "Check who can read the new phone field through the users API.",
      "context_summary": "Express 5, session cookies. Constraints: report findings only; change no file.",
      "files_attached": ["src/api/users.js", "src/middleware/auth.js"],
      "skills_required": [],
      "confidence_score": 85
    }
  ]
}
```

- `target_agent` is the name of a file in `.agent/agents/`, without `.md`. Look it up, do not guess it. A skill is not an agent.
- `context_summary` is the only place where the worker sees constraints. Copy each one that touches its part, and name the files that it may change.
- `skills_required` lists folders of `.agent/skills/`. Leave it empty if none is needed.
- `confidence_score` below 70 means: settle the open question first, then dispatch.

---

## Phase 3 — Payload Validation

Before dispatching, validate all worker contracts:

```bash
node .agent/scripts/swarm_dispatcher.js --file payload.json
```

The command also prints the prompt for each worker. Do not use `--mode swarm` here: it runs the registered reviewers and ignores all other agents.

If validation passes → dispatch workers in parallel.
If validation fails → fix payload before dispatch.

---

## Phase 4 — Fan-Out Execution

```
Wave dispatch: POST all contracts simultaneously
               ↓
               Wait for completion via allSettled (not Promise.all)
               ↓
               Collect ALL results — COMPLETE + BLOCKED + ERROR
               ↓
Fan-In:        Supervisor aggregates, resolves conflicts
               ↓
               Human Gate before writing anything to disk
```

**allSettled vs Promise.all:** A single failed worker must NOT cancel all sibling workers. Collect all results, then handle failures.

---

## Phase 5 — Status Protocol

Workers report exactly one of three terminal statuses:

```
COMPLETE: Work done. Include a summary, the files changed, and the checks that ran with their results.

BLOCKED: Cannot proceed without missing prerequisite.
  blocked_by: [specific missing information]
  unblocked_by: [what must happen first]
  → Supervisor: provide missing input or escalate to human

ERROR: Unrecoverable after 3 attempts.
  error: [specific message]
  attempts: 3
  → Supervisor: report to human with ⚠️ Agent Failure Report
```

---

## Phase 6 — Session Persistence

Supervisor writes task.md after each wave:

```markdown
# Swarm Session: [goal-slug]

## Wave 1 — [timestamp]

- [task-id]: COMPLETE — [2-line summary]
- [task-id]: BLOCKED — [reason] → redispatched with [context added]

## Issues Carrying Forward

- [cross-task issue affecting Wave 2]

## Human Gate Status

- [ ] Pending review
```

---

## Phase 7 — Human Gate

```
━━━ Swarm Complete ━━━━━━━━━━━━━━━━━━━━━░░░

Workers: [N dispatched / N complete / N blocked / N error]

━━━ Synthesized Results ━━━━━━━━━━━━━━━━━━
[Findings by severity — critical → high → medium → low]

━━━ Files to Write ━━━━━━━━━━━━━━━━━━━━━━
[List all files with change summaries]

━━━ Human Gate ━━━━━━━━━━━━━━━━━━━━━━━━━
Approve?  Y = write to disk | N = discard | R = revise
```

---

## Failure Report Format

```
⚠️ Agent Failure Report
━━━━━━━━━━━━━━━━━━━━━
Agent:       backend-specialist (Worker A)
Task:        audit-auth-routes
Attempts:    3 of 3
Last Error:  Could not resolve auth.ts import path — tsconfig paths not in scope
Context:     Files provided: src/app/api/auth/*.ts — missing: tsconfig.json
Suggestion:  Include tsconfig.json in files_attached for next dispatch
```

---

## Usage Examples

```
/swarm comprehensive pre-launch audit: security + tests + performance + accessibility
/swarm analyze all API routes for OWASP vulnerabilities simultaneously
/swarm generate full test suite for auth, checkout, and user management
/swarm review and optimize all N+1 query patterns across the codebase
```

---

## After /swarm — Next Steps

| Outcome                    | Next Command                                    |
| :------------------------- | :---------------------------------------------- |
| Findings generated         | → Route to specific `/tribunal-*` to fix issues |
| Architecture tasks blocked | → `/plan` to resolve blocked items              |

---
