---
name: appflow-wireframe
description: 'Maps multi-screen user flows with Mermaid state diagrams, ASCII low-fidelity wireframes, complete non-happy-path screen states (loading/empty/error/offline), and event-to-handler interaction matrices prior to UI coding.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - shape
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  task: 'string'
  target_file: 'string'
outputs:
  result: 'string'
  verification_status: 'boolean'
trigger:
  - 'appflow'
  - 'wireframe'
  - 'user-flow'
  - 'interaction-matrix'
---

# Appflow & Wireframe — Pre-Code Flow & State Architecture

Produce testable interaction blueprints **before** writing component code. Adjusting an ASCII boundary or Mermaid transition costs seconds; unwinding nested layout JSX and orphaned state hooks costs far more.

## Scope & Non-Activation

- **Use for:** Defining screen topology, navigation transitions, form/checkout/onboarding flows, low-fidelity layout zones, and event-handler contracts before implementation.
- **Do NOT use for:** High-fidelity visual styling (`better-ui`, `colorize`), final CSS/Tailwind coding (`ui-implementation-engineer`), or backend database schema modeling.

## Precedence (T1–T7)

Flow decisions follow strict priority:
**T1** Safety & irreversible-action guards (confirm/undo, auth gates) > **T2** WCAG 2.2 AA (escape hatches, keyboard paths, clear error recovery) > **T3** Explicit user/product requirements > **T4** Complete functional scope (no dropped brownfield routes/actions) > **T5** Existing design-system shell & navigation patterns > **T6** Aesthetic polish > **T7** Generic templates.

## 4 Required Blueprint Artifacts

### 1. Deterministic Mermaid State & Flow Diagram

Map transitions explicitly—including rejection, retry, cancel, and auth redirects—rather than prose-only walkthroughs.

```mermaid
stateDiagram-v2
    [*] --> CartView
    state CartView {
        [*] --> Loading
        Loading --> Empty: 0 items
        Loading --> Populated: Items returned
        Loading --> Error: Network/5xx
        Error --> Loading: Retry
    }
    CartView --> CheckoutModal: Click Checkout
    state CheckoutModal {
        [*] --> AuthCheck
        AuthCheck --> GuestCheckout: Unauthenticated
        AuthCheck --> ProfilePreFill: Authenticated
        GuestCheckout --> Submitting: Valid form submit
        ProfilePreFill --> Submitting: Submit
        Submitting --> CheckoutModal: Validation / payment decline (preserve inputs)
    }
    Submitting --> Confirmed: 200 OK
    Confirmed --> [*]: Navigate to Order Detail
```

### 2. Low-Fidelity ASCII Wireframe

Fix macro regions, scroll boundaries, sticky chrome, and responsive collapse order before choosing CSS grid classes:

```text
+-------------------------------------------------------------------+
| HEADER: Brand (Left) | Global Search (Center, min-w-0) | Account  |
+------------------+------------------------------------------------+
| SIDEBAR (256px)  | PAGE HEADER: Title + 1 Primary CTA             |
| (Drawer < 768px) |------------------------------------------------|
| - Overview       | CONTENT ZONE (max 3 columns desktop, 1 mobile) |
| - Analytics      |   [Card A]     [Card B]     [Card C]           |
| - Settings       |                                                |
+------------------+------------------------------------------------+
```

Always annotate what collapses, stacks, or moves into a drawer/overflow menu at compact (`320px`) width.

### 3. Non-Happy-Path State Coverage

Every screen in the flow MUST declare all five states (never chart only the populated happy path):
1. **Loading:** Skeleton geometry matching final layout (avoid full-page spinner flashes for structured lists) or button-level pending state.
2. **Empty (Day 1 & Zero-Filter):** Distinguish *no data created yet* (onboarding CTA) from *no search/filter matches* (reset filters action).
3. **Error:** Specific, actionable message preserving user-entered form data, with retry or fallback route.
4. **Partial / Stale / Offline:** Clearly label stale cached data or disabled network-dependent actions.
5. **Destructive / Dirty Exit:** Guard unsaved form changes and require confirmation for irreversible deletes/submissions.

### 4. Interaction Matrix (Event -> State -> Edge Case)

| User Action | Trigger | State / Side-Effect Contract | Failure / Guard Case |
| :--- | :--- | :--- | :--- |
| Add item | `onClick` / `Enter` | Optimistic or pending cart update | Out-of-stock -> revert + inline/live-region alert |
| Load more | Scroll sentinel or button | `fetchNextPage()` with cursor | Dedupe in-flight request; show end-of-list marker |
| Dismiss modal | Close button, `Escape`, backdrop | Close dialog and restore trigger focus | Dirty form -> prompt confirm before discard |
| Submit action | Form `onSubmit` | Disable duplicate submit; idempotent request | 422 -> focus first invalid field with `aria-describedby` |

## Capability-Aware Fallbacks & Failure Handling

- **Plain-text / CLI outputs:** Keep ASCII wireframes <= 80 columns so they render cleanly in terminals and PR diffs without wrapping.
- **Brownfield projects:** Read existing route/component manifests first and mark retained vs modified routes explicitly; never invent missing handlers or backend endpoints (`[INFERRED]` vs `[OBSERVED]`).
- **Mermaid unavailable:** Fall back to indented transition lists (`State -> Event -> NextState`) rather than omitting error/retry paths.
- **Ambiguity gate:** If auth model, destructive confirmation rules, or multi-step vs single-page layout materially change scope, surface the 1–2 blocking questions before freezing the blueprint.

## Verification Criteria

1. Every Mermaid diagram has balanced code fences, reachable terminal states, and non-happy-path edges (error/cancel/empty).
2. Every mapped screen specifies Loading, Empty, Error, and Escape-hatch transitions.
3. Interaction matrix entries identify real triggers, focus/keyboard paths (`Escape`, `Enter`), and duplicate-submit prevention.
4. No fabricated API routes, store hooks, or backend capabilities are stated as existing facts.
