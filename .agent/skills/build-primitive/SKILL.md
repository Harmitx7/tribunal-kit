---
name: build-primitive
description: 'Builds headless, unstyled, accessible UI primitives (dialogs, popovers, comboboxes, listboxes, menus, tabs, accordions, disclosures) adhering to W3C WAI-ARIA APG keyboard contracts, focus trapping/restoration, IME composition guards, and data-attribute state hooks.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - ui-accessibility-engineer
  - ui-component-state-engineer
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
inputs:
  primitive: 'string'
  framework: 'string'
  existing_headless_lib: 'string'
outputs:
  primitive_code: 'string'
  aria_contract_notes: 'string'
  verification_status: 'string'
trigger:
  - 'build-primitive'
  - 'headless primitive'
  - 'aria widget'
  - 'roving tabindex'
  - 'focus trap'
  - 'combobox primitive'
---

# Build Primitive — Headless Accessible Widget Engineering

Design and implement reusable headless UI primitives whose accessibility, keyboard mechanics, and state contracts hold before any visual theme is attached. Prefer adopting an audited primitive library already in `package.json` (Radix UI, Base UI, React Aria, Ark UI, Headless UI) over hand-rolling complex widgets like comboboxes or nested menus; build from scratch only when the repo has no suitable dependency or requires custom behavior.

## Mandatory Pre-Flight Context Inspection

Before writing primitive code, inspect these 5 boundary facts in the repository:

1. **Existing Headless Libraries**: Read `package.json` to detect Radix, Base UI, React Aria, Ark UI, or Headless UI before creating a custom primitive.
2. **Framework & React Version**: Confirm React 18 (`forwardRef`) vs React 19 (direct `ref` prop), Vue 3 (`<script setup>`), or vanilla Web Components.
3. **Overlay & Portal Context**: Check root portal mount nodes, CSS stacking contexts, `inert` support, and existing scroll-lock utilities.
4. **Controlled / Uncontrolled API**: Decide whether consumers pass `open`/`onOpenChange`, `defaultOpen`, or both, and guard against mode switching warnings.
5. **Test Runner Availability**: Check whether Testing Library, Vitest/Jest, or Playwright exist so keyboard and ARIA contracts can be verified empirically.

## Activation & Non-Activation Boundaries

- **Activate when**: Creating or refactoring low-level interactive widgets (Dialog, AlertDialog, Popover, Menu, Listbox, Combobox, Tabs, Accordion, Toast, Tooltip) or headless state/focus utilities.
- **Do NOT activate when**:
  - Styling an existing Radix/shadcn/Base UI wrapper with Tailwind classes only (use `shadcn-ui-expert` or `tailwind-patterns`).
  - Making purely decorative layout or visual token changes.
  - Implementing backend APIs or static marketing sections with native links/buttons only.

## Precedence (T1–T7)

Accessibility semantics and focus safety (**T2**) and correctness/data safety (**T1**) outrank styling preferences (**T5–T7**). Never sacrifice keyboard operability, `Escape` dismissal, or accessible naming to satisfy an aesthetic spec (**T6**) or animation request (**T7**). Match existing repository API conventions (**T3**) when wrapping existing primitives.

## Core APG & Interaction Contracts

### Native First (First Rule of ARIA)

Use `<button>`, `<a href>`, `<dialog>`, `<details>`/`<summary>`, `<input>`, and `<select>` whenever native semantics cover the behavior. Add ARIA widget roles only when native controls cannot deliver the required pattern (see `references/domains/frontend/accessibility-apg.md`).

### Widget State & Keyboard Matrix

| Primitive | Required Roles / Attributes | Keyboard Contract |
| :--- | :--- | :--- |
| **Dialog / AlertDialog** | `role="dialog"` (or `"alertdialog"`), `aria-modal="true"`, `aria-labelledby`, optional `aria-describedby` | Initial focus inside (`initialFocus` or close button for destructive alert); `Tab`/`Shift+Tab` cycle inside; `Escape` closes (except blocking confirm); restore focus to trigger on close. |
| **Combobox** | `role="combobox"`, `aria-expanded`, `aria-controls="{listboxId}"`, `aria-activedescendant`, `aria-autocomplete` | `ArrowDown`/`ArrowUp` move active option (wrap optional); `Enter` selects; `Escape` closes without clearing committed value; `Home`/`End` jump ends. |
| **Listbox / Menu** | `role="listbox"`/`role="option"` (`aria-selected`) or `role="menu"`/`role="menuitem"` | Roving `tabindex` (`0` on active, `-1` on others) or `aria-activedescendant`; `ArrowDown`/`ArrowUp`, `Home`/`End`, typeahead character jump, `Enter`/`Space` activate. |
| **Tabs** | `role="tablist"`, `role="tab"` (`aria-selected`, `aria-controls`), `role="tabpanel"` (`aria-labelledby`) | Horizontal: `ArrowLeft`/`ArrowRight` (reversed in RTL); vertical: `ArrowUp`/`ArrowDown`; `Home`/`End`; support automatic or manual activation mode. |
| **Disclosure / Accordion** | Trigger `<button aria-expanded aria-controls>` pointing to `role="region"` (when labeled) or `hidden` panel | `Enter`/`Space` toggle; in accordions, optional `ArrowDown`/`ArrowUp`/`Home`/`End` across headers. |

### IME Composition Guard (Non-Negotiable for Text Inputs & Typeahead)

Never trigger submit, item selection, `Escape` close, or global shortcuts while an Input Method Editor (CJK, Hangul, Kana) is composing text:

```ts
export function isImeComposing(event: KeyboardEvent | React.KeyboardEvent): boolean {
  const native = 'nativeEvent' in event ? event.nativeEvent : event;
  return native.isComposing || native.keyCode === 229;
}

function onComboboxKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
  if (isImeComposing(event)) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    commitActiveOption();
  } else if (event.key === 'Escape') {
    event.stopPropagation();
    closePopup();
  }
}
```

### Focus Trap, Background Inert & Restoration

- Prefer native `<dialog>.showModal()` when browser baseline allows; otherwise use a deterministic focus trap stack supporting nested overlays so closing an inner popover restores focus to the inner trigger, not the outer page.
- Mark sibling application roots `inert` (fallback `aria-hidden="true"` if polyfill/older target) only for the topmost modal, and clean up reliably on unmount/exception.
- On close, check `triggerRef.current?.isConnected` before calling `.focus()` so deleted triggers fall back to a logical container (e.g., list heading or `main`) rather than losing focus to `document.body`.

### Unstyled Data-Attribute Surface

Expose predictable styling hooks instead of baking colors or margins:

- `data-state="open" | "closed" | "checked" | "unchecked"`
- `data-disabled=""` (use `aria-disabled="true"` when disabled items must stay focusable for discovery inside menus/toolbars)
- `data-highlighted=""` / `data-orientation="horizontal" | "vertical"` / `data-side="top" | "bottom" | "left" | "right"`
- Pass `className` and `ref` cleanly so consumers attach Tailwind v4, CSS Modules, or vanilla styles without wrapper overrides.

## Negative Constraints & Legitimate Exceptions

- **Never** use `<div onClick>` without `role`, `tabIndex`, and `Enter`/`Space` handling. *Exception*: none for interactive controls; backdrop click-to-dismiss overlays are pointer conveniences paired with `Escape` and an explicit close `<button>`.
- **Never** swallow `Escape` silently when a nested widget is open — call `event.stopPropagation()` only after the inner layer consumes it.
- **Never** hide focusable elements with `aria-hidden="true"`. *Exception*: while a modal is active and focus is trapped inside the modal, background containers may carry `inert` (preferred) or `aria-hidden="true"`.
- **Never** auto-focus the destructive confirm button inside an `AlertDialog`. *Exception*: default focus goes to `Cancel` or the least destructive safe action.

## Failure Handling & Capability-Aware Fallbacks

- **Trigger unmounted before close**: Restore focus to the nearest surviving container or parent landmark and log a non-fatal warning in dev.
- **Duplicate IDs across multiple instances**: Generate stable IDs (`useId()` in React, `useId()` in Vue 3.5+) rather than hardcoded strings.
- **No browser / headless Playwright available**: Deliver static ARIA/keyboard contract analysis plus unit tests using Testing Library or JS DOM simulation, and explicitly mark real screen-reader and rendered focus-order checks as `UNVERIFIED_NO_BROWSER`.
- **Text-only / CLI mode**: Output complete typed primitive code and a concise keyboard test script the user can execute locally.

## Verification-Before-Completion

Before marking a primitive complete, produce concrete evidence from available tools:

1. Type check passes (`tsc --noEmit` or equivalent) with strict prop and ref types (no unexplained `any`).
2. Keyboard interaction tests confirm `Tab`/`Shift+Tab` trapping, arrow navigation, `Home`/`End`, `Escape` close + focus return, and IME `keyCode === 229` guard.
3. Verify ARIA ID references (`aria-labelledby`, `aria-describedby`, `aria-controls`, `aria-activedescendant`) resolve to unique rendered nodes with zero dangling IDs.
4. State clearly which checks ran against a real browser/screen reader vs static/jsdom checks.

## Portal vs Native Top-Layer Promotion (Phase 6B Expansion — `P5B_06#04`)

Distinguish **DOM portaling** from **browser top-layer promotion**:
- A React `createPortal()` moves nodes out of ancestor `overflow: hidden` / CSS stacking contexts, **not** above browser-native modals or popovers — it still competes with `z-index`.
- Native `<dialog>.showModal()` and `[popover]` promote elements into the browser **top layer** (above every `z-index`), give native `Escape`/backdrop handling, and avoid `z-index` escalation wars.
- Never stack a portaled dropdown/tooltip behind a `<dialog>.showModal()` — either render it inside the open top-layer `<dialog>` or use the Popover API (`popover="auto"`).
