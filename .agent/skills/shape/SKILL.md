---
name: shape
description: 'Defines screen boundaries, interactive state inventories (default, empty, loading, error, success), and concise entry/exit flow contracts before frontend implementation begins.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - plan-writing
  - ui-reasoning-engine
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/checklist.js
  - .agent/scripts/verify_all.js
  - .agent/scripts/lint_runner.js
trigger:
  - 'shape'
  - 'ux-shaping'
  - 'screen-contract'
  - 'pre-code-ux'
---

# Shape — Pre-Code Screen Framing & State Contracts

Clarifies user intent, navigation boundaries, and full state coverage *before* writing components so engineers do not code themselves into missing empty/error states or wrong interaction models.

## Precedence & Non-Activation

- **Adaptive Socratic Gate:** Ask **0 questions** if the prompt/repo already resolves the screen's primary goal and entry/exit flow (or for small single-component edits). Ask **at most 1–2 high-leverage questions** only when genuine product ambiguity blocks the architecture.
- **Activate when:** Starting a new multi-state screen, feature flow, modal/wizard, or ambiguous product prompt before writing JSX/CSS.
- **Do NOT activate when:** Fixing a known single-file bug, tweaking spacing/tokens, or executing a read-only visual audit (`critique` / `improve-ui`).

## 3-Step Shaping Workflow

### Step 1: Resolve High-Ambiguity Decisions (Only If Unclear)
Confirm from existing routes/specs first; only ask the user if unresolved:
1. **Primary User Outcome:** What single job must succeed with minimum friction on this screen?
2. **Entry & Exit Flow:** How does the user arrive, and what state/route follows completion or cancellation?
3. **Density & Data Scale:** Typical item count (`0`, `5`, `5,000+` requiring pagination/virtualization)?

### Step 2: Mandatory State & Edge-Case Inventory
Every shaped screen/component contract must account for all relevant states upfront:
- **Populated / Default:** Happy-path hierarchy and primary/secondary action placement.
- **Empty (Zero-Data):** Distinguishes *first-run onboarding* (guided CTA) from *zero filter matches* (`Clear filters`).
- **Loading:** Dimensions-matched skeletons (zero CLS) or non-blocking inline progress; define timeout behavior.
- **Error:** Inline field errors + recoverable banner/retry path preserving user input.
- **Success / Confirmation:** Inline confirmation, toast (`role="status"`), or route transition — plus dirty-state guard on accidental close/cancel.
- **Disabled / Read-Only / Offline:** Explain *why* an action is unavailable via visible hint or `aria-describedby`.

### Step 3: Compact Screen Contract (Pre-Code Blueprint)

```text
[Screen / Feature Name]
  ├── Entry: [Source route / trigger]
  ├── Primary Action: [Main task + target endpoint/state]
  ├── Secondary / Destructive: [Overflow or confirmation rules]
  ├── States Covered: [Default | Empty | Loading | Error | Success]
  └── Exit / Next: [Post-success route / dirty-form guard]
```

## Failure Handling & Verification

- **Ambiguous Backend Contracts:** Check existing API types/schemas in the repo before inventing fields; mark unconfirmed API payloads `[UNVERIFIED — confirm schema]` in the contract.
- **Verify:** Screen contract explicitly lists entry, primary action, exit, and all 5+ states before implementation starts, with zero ungrounded API fields.
