---
name: clarify
description: 'Rewrites vague UI labels, passive system jargon, ambiguous errors, and risky confirmation dialogs into direct, actionable microcopy.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - baseline-ui
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'clarify'
  - 'ux-copy'
  - 'microcopy'
  - 'error-copy'
  - 'confirmation-dialog'
---

# Clarify — Actionable UX Microcopy & Error Clarity

Eliminates ambiguity in interface text so users understand what will happen *before* clicking and know how to recover *after* something fails.

## Precedence & Non-Activation

- **Respect T1/T3:** Legal disclosures, regulated consent wording, and explicit brand voice override brevity cuts — clarify around them without stripping required liability text.
- **Activate when:** Writing or auditing buttons, form labels, helper hints, empty states, errors, toasts, and destructive confirmation modals.
- **Do NOT activate when:** Editing long-form editorial articles, marketing brand stories, or backend log formats (except user-facing messages).

## 4 Core Microcopy Rules

1. **Specific Verb + Object on Actions**
   - Buttons describe the exact outcome, never generic mechanics.
   - `Submit` → `Save changes` | `Click here` → `Download CSV` | `OK` → `Delete project` | `Yes / No` → `Discard draft` / `Keep editing`.
   - Keep labels short (1–3 words) and front-load the verb for scannability and i18n growth (~30–40% expansion headroom for German/French).

2. **Three-Part Error Messages (What · Why · Fix)**
   - State what failed, the plain-language cause, and the immediate next step. Never blame the user or expose raw stack traces/codes alone.
   - `Invalid input.` → `Enter a valid email address, such as alex@company.com.`
   - `Error 403.` → `You don't have permission to edit this workspace. Ask an admin for Editor access.`
   - Preserve entered form values on failure so users only fix the broken field.

3. **Strip Passive System Jargon**
   - Write in active, concise voice referencing what the user cares about, not internal queues or microservices.
   - `Your request has been processed successfully by the system queue.` → `Settings saved.`
   - `Resource allocation failed.` → `Storage limit reached. Delete old exports or upgrade your plan.`

4. **Consequence-First Destructive Confirmations**
   - Title states the action as a question; body states the concrete, irreversible consequence (or retention window); primary button repeats the exact title verb.
   - Example:
     - Title: `Delete workspace "Northstar"?`
     - Body: `All 14 projects, API keys, and member access will be permanently deleted. This cannot be undone.`
     - Primary (destructive): `Delete workspace` | Secondary (safe default focus): `Cancel`
   - For high-blast-radius actions (billing, production orgs), require typed confirmation matching the resource name.

## Accessibility & Localization Checks

- Never rely solely on placeholder text for field labels — placeholders vanish on focus and break screen readers.
- Write gender-neutral, culturally clear phrasing; avoid idioms/slang in error and safety copy.
- Announce async validation and toast feedback via appropriate live regions (`role="alert"` for urgent errors, `role="status"` for non-blocking saves).

## Verification Criteria

- Zero generic `Submit`, `OK`, `Yes/No`, or `Click here` primary buttons remain in scope.
- Every error path tells the user what happened and what to try next without raw internal codes alone.
- Destructive dialog buttons mirror the modal heading verb and disclose irreversibility accurately (never invent fake retention windows).
