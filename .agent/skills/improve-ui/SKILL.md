---
name: improve-ui
description: 'Audits an existing web interface read-only and produces a proof-gated, token-faithful CSS/JSX remediation plan without modifying product source code during discovery.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - create-design-md
  - critique
  - baseline-ui
tools: Read, Grep, Glob, Bash
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'improve-ui'
  - 'ui-audit-plan'
  - 'visual-remediation-plan'
---

# Improve UI — Read-Only Audit & Proof-Gated Implementation Plan

Diagnoses concrete design-token, hierarchy, spacing, state, and accessibility defects on an existing codebase and emits a scoped implementation plan **without touching application source files during the audit pass.**

## Hard Operating Boundaries

1. **Read-Only on Product Source:** Do NOT modify `src/`, `components/`, `app/`, or `styles/` while executing `improve-ui`. Only write a plan artifact (e.g., `design-plans/<surface>-plan.md`) or return the plan directly.
2. **Preserve Product Identity & Contracts:** Keep existing routing, domain copy intent, form field names, and `data-testid` selectors intact (T3/T4/T5).
3. **Never Guess Tokens:** Cite exact CSS custom properties (`var(--...)`), Tailwind theme entries, or `DESIGN.md` lines observed in the repo.

## 4-Phase Proof-Gated Protocol

### Phase 1: Surface Scoping & Path Tracing
- Select **one** coherent surface family (e.g., `Settings / Billing` or `Orders Table`) per plan so diffs stay reviewable.
- Trace the full cascade: `root layout → page route → feature components → shared UI primitives → token stylesheet`.

### Phase 2: Design Language Reconstruction
- Read `DESIGN.md` (if present), `globals.css`/`index.css`, and Tailwind config (`@theme` / `theme.extend`).
- Record active surface tokens, foreground hierarchy, spacing increments, border/shadow rules, and any deliberate exceptions (T3/T4).

### Phase 3: 3-Proof Defect Verification
Every finding must supply all three proofs before entering the plan:
1. **Observation (`[OBSERVED]`):** Exact `file:line` (or rendered selector/screenshot region if a browser was run).
2. **Basis:** Specific rule violated (repo token mismatch, WCAG 2.2 AA failure, missing interactive state, 8px grid drift, concentric radius break).
3. **Consequence:** Concrete user or engineering impact (clipped focus ring, ambiguous primary CTA, CLS on load, unreadable contrast).

### Phase 4: Actionable Remediation Plan
Deliver a self-contained plan containing:
- **Files to Modify** (exact paths, ordered lowest-risk/shared-tokens first).
- **Exact CSS / JSX Diffs** (using existing repo tokens; mark any new token additions clearly).
- **Regression & Preservation Checklist** (routes, handlers, `data-testid`s, responsive breakpoints).
- **Verification Steps** (exact lint/build/test commands plus browser/viewport checks; if no browser is available, state which visual checks remain `[UNVERIFIED]`).

## Capability Fallbacks & Verification

- **No Browser Available:** Audit code/tokens/markup statically; explicitly exclude live computed contrast over images or runtime CLS from verified claims.
- **Verify:** Zero product source files modified during audit, every finding has all 3 proofs + `file:line`, and zero unverified token names appear in proposed diffs.
