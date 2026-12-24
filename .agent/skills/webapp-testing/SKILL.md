---
name: webapp-testing
description: Design and execute Testing Trophy test suites for web applications—static type/lint checks, pure Vitest/Jest unit tests, React Testing Library + MSW integration tests, and Playwright E2E critical-path specs.
version: 1.0.0
last-updated: 2026-12-21
skills:
  - testing-patterns
  - playwright-best-practices
  - tdd-workflow
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/test_runner.js
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  task: 'string'
  target_file: 'string'
outputs:
  result: 'string'
  verification_status: 'boolean'
trigger:
  - 'webapp testing'
  - 'testing trophy'
  - 'react testing library'
  - 'msw integration test'
  - 'fullstack web test'
---

# Webapp Testing — Testing Trophy Pipeline

Guides test architecture across the four layers of the Testing Trophy so web applications achieve high behavioral confidence without brittle implementation-coupled mocks.

## Activation Boundaries

- **Activate when:** Designing or implementing unit, component integration (RTL + MSW), or E2E test suites for web apps, or auditing existing test coverage and flakiness.
- **Do not activate when:** Performing pixel-diff screenshot comparisons (`visual-regression-testing`), pure backend SQL migration verification, or static security audits unrelated to tests.

## Mandatory Pre-Flight Context Inspection

1. **Installed test stack** (`package.json`): Verify whether the repo uses Vitest or Jest, `@testing-library/react`, `@testing-library/user-event`, `msw` (v1 vs. v2 APIs), or `@playwright/test` before importing any helper.
2. **Test runner script & config** (`vitest.config.*`, `jest.config.*`, `playwright.config.*`): Check JSDOM vs. happy-dom vs. browser environments and setup files.
3. **Brownfield test contracts**: Preserve existing `data-testid` attributes, accessible roles/labels, and fixture isolation rules.

## Testing Trophy Layer Allocation

1. **Static Analysis**: TypeScript (`tsc --noEmit`) + ESLint catch type/contract mismatches before runtime.
2. **Unit Tests (Vitest / Jest)**: Pure domain helpers (tax math, parsers, formatters, validators) extracted out of UI components. Cover happy path, zero/empty, negative/boundary, and invalid inputs.
3. **Integration Tests (RTL + MSW)**: Primary confidence layer for UI flows. Render real component trees, intercept HTTP at the network boundary with MSW (`msw/node`), and drive interactions via `userEvent.setup()`.
4. **End-to-End Tests (Playwright)**: Thin suite covering critical user journeys (auth, checkout, CRUD persistence) against real browser/server stacks (or quick URL smoke checks via `python .agent/skills/webapp-testing/scripts/playwright_runner.py <url>` when Playwright Python is installed).

## Core Patterns

### 1. Network-Boundary Mocking with MSW v2 (Avoid Mocking `axios`/`fetch` Internals)

```typescript
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { beforeAll, afterEach, afterAll, test, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const server = setupServer(
  http.get('/api/users', () => HttpResponse.json([{ id: 1, name: 'Ada Lovelace' }])),
  http.delete('/api/users/1', () => new HttpResponse(null, { status: 204 }))
);

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

test('loads and deletes a user via accessible controls', async () => {
  const user = userEvent.setup();
  render(<UserDashboard />);

  expect(screen.getByText('Loading...')).toBeInTheDocument();
  const userRow = await screen.findByText('Ada Lovelace');
  expect(userRow).toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: 'Delete Ada Lovelace' }));
  expect(userRow).not.toBeInTheDocument();
});
```

### 2. Accessible Query Priority

Query elements the way users and assistive tech find them: `getByRole` -> `getByLabelText` -> `getByPlaceholderText` -> `getByText` -> `getByTestId` (last resort for non-semantic containers).

### 3. Pure Logic Isolation

```typescript
export function calculateTax(subtotal: number, state: string): number {
  if (!Number.isFinite(subtotal) || subtotal < 0) {
    throw new Error('Subtotal must be a non-negative finite number');
  }
  return state === 'CA' ? Number((subtotal * 0.0825).toFixed(2)) : 0;
}
```

## Anti-Patterns & Failure Handling

- **Never assert `expect(true).toBe(true)` or snapshot entire bloated DOM trees** as substitutes for behavioral assertions.
- **Never share mutable state across E2E tests**: Each test must seed/isolate its own state and clean up on teardown.
- **Use `onUnhandledRequest: 'error'`** in MSW so unmocked accidental network calls fail loudly instead of hanging or passing silently.
- **Missing browser for E2E**: If Playwright/Chromium cannot launch, run unit + RTL/MSW suites, report their exact counts, and mark E2E as `STATUS: UNVERIFIED_NO_BROWSER` — never fake E2E passes.

## Verification-Before-Completion

1. Run `node .agent/scripts/test_runner.js` or the repo's exact test command (`npx vitest run` / `npm test`) after the final edit.
2. Report exact executed test counts (passed, failed, skipped) and distinguish mocked integration tests from real browser E2E runs.
3. Verify zero uncleaned MSW servers, timers, or unhandled promise rejections remain.
