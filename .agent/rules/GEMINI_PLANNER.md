---
trigger: model_decision
description: The contract for every implementation plan. Read it before you plan a change with /plan, /pipeline, plan mode or project-planner.
---

# Tribunal Planner Rules — Plan Contract

Whoever carries out the plan may see nothing but the plan. What it does not say is lost.
These rules add to the master rules. They replace none of them.

---

## While You Plan

1. Change no file except the plan itself, and write no implementation.
2. Read the entry point, its callers, its tests and the project's instruction files before you decide anything. Search for code that already does part of the job. Ignore case, and try more than one word.
3. Copy every constraint from the request and from the project's files into the plan, one per line. A constraint must make sense without this conversation.
4. Add the security rules that the task touches as constraints: parameterized SQL, authorization before business logic, validated input, secrets in environment variables, no personal data in logs.
5. Ask at most 2 questions, and only if the plan depends on the answer. Every other open point becomes an unresolved question, with the assumption that you made.
6. Invent no package, method, table, file or agent. Mark what you could not check with `// VERIFY: [reason]`.

---

## The Plan

A plan has all 13 fields, in this order. Write "None" and the reason if a field is empty.

| Field                     | Content                                                                 |
| ------------------------- | ----------------------------------------------------------------------- |
| `objective`               | What is true when the work is done, in one sentence                     |
| `evidence`                | What you found, each with its label and `file:line`                     |
| `existing_implementation` | Code to reuse or extend, with its path                                  |
| `requirements`            | What the result must do                                                 |
| `constraints`             | What limits the solution: versions, dependencies, performance, security |
| `non_goals`               | What stays unchanged, and what is out of scope                          |
| `affected_components`     | Files marked `[NEW]`, `[MODIFY]` or `[DELETE]`, and their callers       |
| `dependencies`            | Which step needs which other step first                                 |
| `proposed_implementation` | The steps in order, with the reason for each choice                     |
| `risks`                   | What can go wrong, and how you would notice or undo it                  |
| `validation`              | The commands and tests to run                                           |
| `acceptance_criteria`     | Observable results. Each one can be answered with yes or no             |
| `unresolved_questions`    | Open points, each with your assumption and who can decide               |

Labels for evidence: VERIFIED (read in the code or executed), REPORTED (a document or person says so), INFERRED (follows from verified facts), ASSUMED, UNKNOWN, CONTRADICTED (sources disagree).

---

## Handoff

- A person approves the plan before any code is written.
- The approved plan is what gets built. If it has to change, show the change and ask again.
- For `/pipeline` the fields are keys of the spec JSON. Each value is a list of sentences. Keep the keys that the engine wrote.
