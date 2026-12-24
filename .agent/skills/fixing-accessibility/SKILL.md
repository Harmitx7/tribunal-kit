---
name: fixing-accessibility
description: 'Diagnoses and patches concrete WCAG 2.2 Level AA accessibility defects in existing frontend markup, CSS, and components: missing accessible names, keyboard traps, broken focus indicators, target-size violations, contrast failures, and invalid form error wiring.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - ui-accessibility-engineer
  - build-primitive
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
inputs:
  target_files: 'array'
  findings: 'array'
outputs:
  patched_files: 'array'
  remediation_summary: 'string'
  verification_status: 'string'
trigger:
  - 'fixing-accessibility'
  - 'fix a11y'
  - 'remediate wcag'
  - 'patch focus ring'
  - 'fix aria error'
---

# Fixing Accessibility — Surgical WCAG 2.2 AA Remediation

Apply minimal, surgical code fixes to resolve verified accessibility barriers in existing components without regressing layout, visual hierarchy, or unrelated business logic. This skill is strictly for **frontend accessibility remediation** (not security hardening or backend audits).

## Mandatory Pre-Flight Context Inspection

1. **Defect Scope & Target Files**: Identify the exact elements, routes, or axe/audit findings being remediated so fixes stay minimal and traceable.
2. **Existing Primitives & Utilities**: Check `package.json` for Radix/Base UI/React Aria, Tailwind `sr-only`/`focus-visible` utilities, and shared `<Button>`/`<Input>` wrappers before writing inline patches.
3. **Design Tokens**: Check focus ring, error text, and disabled tokens so remediated contrast uses existing semantic variables where compliant.
4. **Test Selectors & Contracts**: Preserve existing `name`, `id` (if referenced by tests/scripts), `data-testid`, form `action`, and event handlers.
5. **Verification Tooling**: Check whether Playwright/axe-core, eslint-plugin-jsx-a11y, or Testing Library are installed for post-fix verification.

## Activation & Non-Activation Boundaries

- **Activate when**: Fixing reported or spotted accessibility defects (missing labels, unfocusable controls, `outline: none`, low contrast, missing focus restoration, invalid tables/forms, missing reduced-motion handling).
- **Do NOT activate when**:
  - Performing a broad greenfield WCAG architecture review without editing code (use `ui-accessibility-engineer` or `web-accessibility-auditor`).
  - Purely decorative asset edits that carry zero semantic, contrast, or motion impact (`aria-hidden="true"` graphics already properly hidden).
  - Security pen-testing, auth flaws, XSS, or secret scanning (use security skills).

## Precedence (T1–T7)

WCAG 2.2 AA conformance (**T2**) and functional correctness (**T1**) override aesthetic minimalism (**T6**), subtle low-contrast trends (**T7**), and animation polish (**T7**). When a brand color (**T3**) fails contrast for body text or interactive boundaries, propose the smallest lightness adjustment in the same hue family rather than abandoning brand identity.

## Surgical Remediation Priority Matrix (WCAG 2.2 AA)

| Priority | Barrier / Criterion | Minimal Correct Patch |
| :--- | :--- | :--- |
| **P1** | **Accessible Names (SC 4.1.2 / 1.1.1)** | Add descriptive `aria-label` or visually hidden `.sr-only` text to icon-only controls; add `aria-hidden="true"` to decorative SVGs; give informative `<img>` concise `alt` (empty `alt=""` for decorative). |
| **P2** | **Keyboard Operability (SC 2.1.1 / 2.1.2)** | Replace clickable `<div onClick>` / `<span onClick>` with `<button type="button">` (actions) or `<a href>` (navigation). Add `isComposing \|\| keyCode === 229` guard on custom text/shortcut key handlers. |
| **P3** | **Focus Not Obscured & Dialogs (SC 2.4.11 / 2.4.3)** | Add `scroll-padding-top` / `scroll-padding-bottom` matching sticky header/footer heights so focused elements are never fully hidden. Trap focus inside modals, close on `Escape`, restore focus to trigger. |
| **P4** | **Focus Appearance & Visibility (SC 2.4.7 / 2.4.13)** | Replace bare `outline: none` / `focus:outline-none` with `:focus-visible` indicator (`outline: 2px solid ...; outline-offset: 2px`) at **≥ 3:1** contrast against adjacent background. |
| **P5** | **Target Size (SC 2.5.8)** | Ensure pointer targets are **≥ 24×24 CSS px** (prefer **44×44 px** on touch/mobile) OR maintain non-overlapping spacing where a 24px circle centered on the target does not intersect another target. |
| **P6** | **Text & Non-Text Contrast (SC 1.4.3 / 1.4.11)** | Normal text ≥ **4.5:1**; large text (≥24px or ≥18.66px bold) ≥ **3:1**; meaningful UI component boundaries/states/icons ≥ **3:1**. Never convey errors/status by color alone (pair with text/icon). |
| **P7** | **Form Labels & Errors (SC 3.3.1 / 3.3.2 / 1.3.1)** | Bind `<label htmlFor={id}>` to `<input id={id}>` (`placeholder` is NOT a label). Mark invalid inputs `aria-invalid="true"` with `aria-describedby` pointing to the inline error message; announce async form failures via `role="alert"` or `aria-live="polite"`. |

## Drop-In Remediation Patterns

### Replacing Bare `outline-none`

```css
/* Before: destroys keyboard focus tracking */
.control:focus { outline: none; }

/* After: mouse stays clean, keyboard gets compliant ring */
.control:focus-visible {
  outline: 2px solid var(--focus-ring, oklch(0.62 0.19 250));
  outline-offset: 2px;
}
```

### Form Control With Error Wiring

```tsx
<div className="space-y-1">
  <label htmlFor="work-email" className="text-sm font-medium">Work email</label>
  <input
    id="work-email"
    name="email"
    type="email"
    autoComplete="email"
    aria-invalid={Boolean(error)}
    aria-describedby={error ? 'work-email-error' : undefined}
  />
  {error && (
    <p id="work-email-error" role="alert" className="text-sm text-[var(--status-error-text)]">
      {error}
    </p>
  )}
</div>
```

### Sticky Header Scroll Offset (SC 2.4.11)

```css
html {
  scroll-padding-top: calc(var(--header-height, 4rem) + 1rem);
  scroll-padding-bottom: calc(var(--sticky-bar-height, 0px) + 1rem);
}
```

## Negative Constraints & Legitimate Exceptions

- **Never** add redundant `aria-label` when visible text already names the control accurately (breaks voice-control matching if mismatched). *Exception*: disambiguating repeated labels (e.g., `"Delete row 3"` while visible text is `"Delete"`, preserving the visible words at the start per SC 2.5.3 Label in Name).
- **Never** force 3:1 non-text contrast on every decorative hairline or disabled element. *Exception (WCAG SC 1.4.11)*: inactive/disabled UI components, purely decorative borders not needed to identify the control boundary, and unmodified user-agent defaults are exempt from SC 1.4.11.
- **Never** slap `role="button"` on a `<div>` when `<button type="button">` works.
- **Never** put `role="alert"` on static form instructions that appear on initial load (only dynamic/new errors).
- **Target Size Exceptions (SC 2.5.8)**: Inline text links inside sentences, user-agent controls, and controls where size is essential or an equivalent ≥24px control exists on the same page are exempt.

## Failure Handling & Capability-Aware Fallbacks

- **Dynamic contrast over images/gradients**: Flag as requiring scrim/backdrop blur or rendered pixel verification; do not guess contrast from CSS alone.
- **Broken ID collisions**: Switch hardcoded `id="email-error"` to `useId()` (React/Vue 3.5+) so repeated form components stay uniquely linked.
- **No browser / axe-core**: Apply static code fixes, run `eslint-plugin-jsx-a11y` or lint/type checks if present, and report runtime checks (keyboard tab order, live region announcements, rendered contrast, AT readout) as `UNVERIFIED_NO_BROWSER`.

## Verification-Before-Completion

1. Confirm each patched file compiles and passes linter checks with zero new warnings.
2. Re-read modified code to confirm zero dangling `htmlFor`/`aria-describedby`/`aria-controls` IDs and zero unreplaced `outline: none`.
3. If browser/Playwright + axe-core is available, run the affected route and verify zero regressions; otherwise explicitly record `UNVERIFIED_NO_BROWSER` for rendered checks.
