---
name: component-test-strategy
description: 'Authors resilient unit and component tests with Testing Library and Vitest/Jest, prioritizing accessible role queries, realistic user-event flows, and service-level mocks.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - testing-patterns
  - webapp-testing
  - better-ui
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/test_runner.js
inputs:
  component_path: 'string'
  target_test_file: 'string'
outputs:
  test_code: 'string'
  verification_status: 'string'
trigger:
  - 'component test'
  - 'testing library'
  - 'vitest component'
  - 'user-event test'
  - 'react component test'
---

# Component Test Strategy — Behavioral UI Verification

Write maintainable UI component tests that verify observable user outcomes, accessible semantics, and edge-case state transitions without coupling to internal hooks or CSS class names.

## Activation Boundaries

- **Activate for:** Testing React/Vue/Svelte/DOM components in jsdom/happy-dom/browser component runners with Testing Library (`@testing-library/react`, `@testing-library/user-event`) and Vitest/Jest.
- **DO NOT activate for:** Multi-page browser E2E flows, network routing across real routes, or visual viewport overflow checks (use `playwright-best-practices` or `playwright-ai-e2e`).

## Pre-Flight Dependency Check

Inspect `package.json` and existing test configs (`vitest.config.*`, `jest.config.*`, test setup files) before writing imports. Match the repo's exact test runner (`vitest` vs `jest`), assertion matchers (`@testing-library/jest-dom`), and cleanup setup.

## Query & Interaction Rules

### 1. Accessible Query Priority

Choose queries in strict user-visibility order:

1. `getByRole('button', { name: /save changes/i })` — verifies role, accessible name, and interactivity simultaneously.
2. `getByLabelText` / `getByPlaceholderText` — for labeled form controls when role alone is ambiguous.
3. `getByText` — for non-interactive status, headings, or helper copy.
4. `getByTestId` — last resort only for elements without meaningful accessible text/roles (never as the default).
5. **Avoid** `container.querySelector('.class')`, `.state()`, or internal component instance assertions.

### 2. Realistic Events with `userEvent.setup()`

- Always instantiate `const user = userEvent.setup()` inside each test (or helper) before `render(...)`.
- Prefer `await user.click(...)`, `await user.type(...)`, and `await user.keyboard('{Escape}')` over `fireEvent.*`. `userEvent` respects `disabled`, focus transitions, pointer/key sequences, and `aria-disabled` behaviors that `fireEvent` bypasses.

### 3. Deterministic Async Assertions

- Use `await screen.findByRole('alert')` for elements expected to appear asynchronously.
- Keep `waitFor` callbacks strictly free of side effects (assertions only, no `user.click` inside `waitFor`).
- Mock at the network/service boundary (`msw` or injected props/fetch mocks), not internal state hooks, so child composition stays verified.

## Reference Component Test Pattern

```tsx
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi, describe, it, expect } from 'vitest';
import { InviteForm } from './InviteForm';

describe('InviteForm', () => {
  it('validates email, disables repeat submits, and announces confirmation', async () => {
    const user = userEvent.setup();
    const onInvite = vi.fn().mockResolvedValue({ ok: true });

    render(<InviteForm onInvite={onInvite} />);

    const email = screen.getByRole('textbox', { name: /work email/i });
    const submit = screen.getByRole('button', { name: /send invite/i });

    await user.click(submit);
    expect(await screen.findByRole('alert')).toHaveTextContent(/enter a valid email/i);
    expect(onInvite).not.toHaveBeenCalled();

    await user.type(email, 'ada@example.org');
    await user.click(submit);

    expect(onInvite).toHaveBeenCalledWith({ email: 'ada@example.org' });
    expect(await screen.findByRole('status')).toHaveTextContent(/invitation sent/i);
  });
});
```

## Edge-Case Coverage Matrix

Every logic-bearing UI component test suite should cover:

- **Happy path + disabled/pending state** during async submission.
- **Validation & API rejection path** (inline `role="alert"` copy, input preserved for correction).
- **Empty/null props & boundary inputs** (0 items, long labels, keyboard-only `Enter`/`Escape`).
- **Cleanup & isolation** (reset `vi.restoreAllMocks()` / `cleanup()` between tests so timers and DOM nodes never leak).

## Failure Handling & Honest Fallbacks

- **Missing `@testing-library/user-event` or jsdom environment:** Check `package.json`; do not invent imports. Use the repo's installed test utilities or note the missing devDependency explicitly.
- **JSDOM limitations (layout geometry, `getBoundingClientRect`, CSS hover/media queries):** Never assert layout overflow or computed visual contrast in JSDOM—flag those as requiring Playwright (`playwright-best-practices`).

## Verification Checklist

- Zero `fireEvent` where `userEvent` is available; zero CSS-class `querySelector` locators unless strictly justified.
- Tests exercise loading, empty, error, and keyboard interaction paths.
- Run the actual test file (`npx vitest run <file>` or `.agent/scripts/test_runner.js`) and report the exact pass/fail counts observed.
