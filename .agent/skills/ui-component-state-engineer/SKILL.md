---
name: ui-component-state-engineer
description: 'Architects and verifies the 8-state interactive matrix (default, hover, focus-visible, active, disabled, loading, error, success) and 4-state async view matrix (skeleton, empty, error, full) across UI controls, guaranteeing accessible focus rings, tactile press feedback, and double-submit safety.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - ui-accessibility-engineer
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
inputs:
  componentTargets: 'array'
  stateDefinitions: 'object'
outputs:
  stateContractReport: 'object'
  stateClasses: 'string'
  missingStates: 'array'
trigger:
  - 'component-state-engineer'
  - 'interactive-states'
  - 'state-contract'
  - '5-state-audit'
  - '8-state-matrix'
---

# UI Component State Engineer — 8+4 Interactive & Async State Contracts

Eliminate dead, ambiguous, or flicker-prone UI controls by enforcing complete interactive state coverage (`Default`, `Hover`, `Focus-visible`, `Active`, `Disabled`, `Loading`, `Error`, `Success`) and async view coverage (`skeleton`, `empty`, `error`, `full`). Aligns directly with `auditInteractiveStates()` and `verifyComponent8Plus4States()` (`VAL-04`) in `src/design_intelligence/component_state_engine.js`.

## Mandatory Pre-Flight Context Inspection

Before signing off on interactive components or data views, inspect these 5 critical parameters:

1. **Core 5-State Floor + Extended 8-State Matrix**: Every clickable control must style `default`, `hover`, `focus-visible`, `active`, and `disabled`; mutation triggers and inputs must additionally handle `loading` (`aria-busy="true"` / spinner), `error` (`aria-invalid` / inline alert), and `success` (`aria-live` / visual confirmation).
2. **4-State Async View + Resilience Matrix (11 Lifecycle States)**: Interactive flows and async containers must explicitly cover all **11 operational states**: `loading` (`aria-busy="true"` + skeleton/reserved-width spinner), `empty` (first-run vs zero-filter-match), `error` (inline `aria-invalid`/alert), `success` (non-blocking `aria-live="polite"` confirmation), `offline` (network-loss banner + queued/disabled mutation guard), `disabled` (`disabled` or `aria-disabled="true"` with discovery reason), `permission denied` (RBAC 403 locked/read-only state with role guidance), `destructive action` (explicit confirmation/two-step guard + non-default focus on safe cancel), `retry` (bounded backoff / idempotent retry trigger), `undo` (timed toast/action reversal for soft-deletes & edits), and `interrupted workflow` (unsaved-draft recovery, `beforeunload` guard, and step-resume).
3. **Keyboard vs Pointer Distinction (`:focus-visible`)**: Bind high-contrast keyboard rings via `:focus-visible` rather than `:focus` so mouse/touch taps stay crisp while keyboard focus remains unmistakable.
4. **Compositor-Safe Transitions & Reduced Motion**: Animate only `transform`, `opacity`, `color`, `background-color`, and `border-color`; never use `transition-all` and always neutralize press scaling under `prefers-reduced-motion`.
5. **Input & Read-Only Variants**: Form controls (`<input>`, `<select>`, `<textarea>`) must cover `placeholder`, `read-only` (`readonly`), `disabled`, `invalid`/`error`, and `checked`/`indeterminate` states without relying on color alone.

## Activation & Non-Activation Boundaries

- **Activate when**: Authoring or auditing buttons, links, toggles, inputs, selects, tabs, menu items, or async data containers for state completeness and press/focus ergonomics.
- **Do NOT activate when**:
  - Styling purely static decorative text, dividers, or non-interactive layout wrappers.
  - Authoring backend API endpoints, database queries, or server-only utilities.
  - Writing low-level keyboard focus traps from scratch (use `build-primitive`).

## Precedence (T1–T7)

Preventing double-submit race conditions and exposing accurate `disabled`/`aria-busy`/`aria-invalid` semantics (**T1–T2**) outrank visual minimalism (**T6**) and tactile bounce/scale polish (**T7**).

## Multi-Pass Component State Protocol

| Pass | Phase | Core Action | Observable Target |
| :--- | :--- | :--- | :--- |
| **Pass 1** | **Target Inventory** | Catalog all interactive controls (`<button>`, `<a>`, `<input>`, custom ARIA widgets) and async views. | Control & View Inventory |
| **Pass 2** | **5-State Interactive Binding** | Implement `default`, `hover`, `focus-visible`, `active` (`scale-[0.98]`), and `disabled` styles. | Base 5-State Coverage |
| **Pass 3** | **Loading, Error, Success & Resilience** | Wire `aria-busy`, pending spinners (preserving width), `aria-invalid`, `aria-live` confirmations, `offline` guards, `permission denied`, `destructive action` confirmation, `retry`, `undo`, and `interrupted workflow` draft recovery. | Complete 11-State Matrix |
| **Pass 4** | **Async View Matrix** | Ensure data containers define `skeleton`, `empty` (first-run vs filtered), `error` (with `retry`), and `full` branches. | 4-State Async Coverage |
| **Pass 5** | **Programmatic Verification** | Run `verifyComponent8Plus4States()` / `auditInteractiveStates()` (when available) or component tests. | Verified State Report |

## Technical Architecture & State Recipes

### Complete Interactive Button Recipe (8-State Ready)

```tsx
<button
  type="button"
  disabled={disabled || isLoading}
  aria-busy={isLoading}
  data-state={isError ? 'error' : isSuccess ? 'success' : 'idle'}
  className="
    inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm font-medium
    bg-[var(--accent-primary)] text-[var(--accent-contrast)]
    border border-[var(--border-subtle)]
    transition-[transform,background-color,border-color,opacity] duration-150 ease-out
    hover:bg-[var(--accent-hover)]
    focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]
    active:scale-[0.98] motion-reduce:active:scale-100 active:duration-75
    disabled:opacity-45 disabled:cursor-not-allowed disabled:pointer-events-none disabled:active:scale-100
  "
>
  {isLoading ? 'Saving…' : label}
</button>
```

### Hover vs Touch Device Guard, Native Dialogs, Toasts & Loading Width Stability

- On touch devices, `:hover` can stick after tap; wrap non-essential hover effects in `@media (hover: hover)` or keep hover contrast subtle so sticky hover never mimics selected state.
- Reserve button width/height during `loading` (e.g., overlay spinner or keep label visible) so sibling controls do not jump horizontally.
- **Native modal dialogs (`EXT-ASTR-0058`):** Prefer `<dialog>.showModal()` with a connected top-layer blur-free scrim (`::backdrop` solid translucent tone rather than heavy full-viewport `backdrop-filter: blur()`) so GPU cost stays low and focus trapping/Escape dismissal remain native.
- **Toasts & ephemeral feedback (`EXT-ASTR-0059`):** Support pause-on-input/hover/focus so users can read messages, handoff cleanly when replacing duplicate notifications, respect `env(safe-area-inset-bottom)` on iOS, and keep undo actions visible long enough to activate.

## Negative Constraints & Legitimate Exceptions

- **Never** use `transition-all` or animate `width`/`height`/`padding` on hover/active states.
- **Never** allow `active:scale-[0.98]` on disabled controls (`disabled:active:scale-100`) or large full-card clickable wrappers where scaling blurs whole paragraphs of text (*Exception*: subtle border/shadow/surface shift on card links, no whole-card scale shrink).
- **Never** use `disabled` on a control that needs keyboard tooltip discovery when `aria-disabled="true"` + inert click handler is required for accessibility explanations.
- **Exception for text links**: Inline prose `<a href>` links do not require `active:scale-[0.98]` or `disabled` styling; they must still implement `default`, `hover`, `visited` (if appropriate), and `focus-visible`.

## Failure Handling & Capability-Aware Fallbacks

- **Missing `src/design_intelligence` runtime (`zod` absent)**: Inspect JSX/CSS statically against the 8+4 checklist (`:hover`, `:focus-visible`, `:active`, `:disabled`/`aria-disabled`, `aria-busy`/loading, `aria-invalid`/error, `aria-live`/success, skeleton/empty/error/full).
- **No browser / visual runner**: Verify state classes and disabled/loading DOM transitions in unit tests (`userEvent`), and flag visual hover/active rendering as `UNVERIFIED_NO_BROWSER`.

## Verification-Before-Completion

1. Confirm all interactive controls cover `default`, `hover`, `focus-visible`, `active` (where appropriate), and `disabled` without bare `outline: none`.
2. Confirm async mutation triggers and flows explicitly handle all 11 lifecycle states (`loading`, `empty`, `error`, `success`, `offline`, `disabled`, `permission denied`, `destructive action`, `retry`, `undo`, `interrupted workflow`).
3. Run project lint/typecheck/tests (and `verifyComponent8Plus4States` if runnable) and report exact pass/fail evidence.
