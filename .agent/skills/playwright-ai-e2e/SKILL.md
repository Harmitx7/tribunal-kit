---
name: playwright-ai-e2e
description: 'Builds deterministic Playwright E2E suites for AI and streaming interfaces using route interception, SSE/chunked fixtures, web-first assertions, and zero-sleep synchronization.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - playwright-best-practices
  - webapp-testing
  - testing-patterns
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/test_runner.js
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  target_routes: 'array'
  streaming_endpoints: 'array'
outputs:
  e2e_test_files: 'array'
  verification_status: 'string'
trigger:
  - 'playwright ai e2e'
  - 'e2e streaming test'
  - 'mock llm api playwright'
  - 'ai chat e2e'
---

# Playwright AI E2E — Deterministic Testing for Streaming & AI Flows

Test AI-assisted workflows and live API-backed UIs without burning live LLM tokens, suffering upstream rate limits, or flaking on streaming timing.

## Activation Boundaries

- **Activate for:** Writing Playwright end-to-end tests covering AI chat/copilot routes, tool-call UI cards, streamed server responses, analytics/RAG endpoints, and deterministic `page.route` fixture mocking.
- **DO NOT activate for:** General non-AI unit/component tests in JSDOM (`component-test-strategy`) or baseline Playwright config/fixture setup unrelated to mocked/streaming AI flows (`playwright-best-practices`).

## Core Rules for Flake-Free AI E2E

1. **Intercept Model & External Endpoints via `page.route()`**: Never hit live paid LLM APIs in routine CI E2E suites—non-deterministic model wording and upstream latency create chronic flakiness. Replay deterministic JSON or SSE/chunked stream fixtures (`references/shared/playwright-testing-guide.md`).
2. **Use Accessible Role Locators, Never Brittle CSS Chains**: Target elements by `page.getByRole()`, `page.getByLabel()`, or `page.getByTestId()` for dynamic streaming regions (`aria-busy`, `role="status"`).
3. **Zero `waitForTimeout()` Calls**: Replace fixed delays with web-first assertions (`await expect(stopBtn).toBeHidden()`, `await expect(replyRegion).toContainText(...)`).
4. **Verify Abort, Error & Malformed-Payload Paths**: Test HTTP 429/500 responses, aborted streams (`Cancel` / `Stop generating`), and invalid tool payloads to verify error boundaries and input preservation.

## Reference Deterministic Route-Mock & Stream Pattern

```ts
import { test, expect } from '@playwright/test';

test.describe('Assistant Chat Workflow', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/chat', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/plain; charset=utf-8',
        body: 'Deployment health check passed with 0 errors.\n',
      });
    });
  });

  test('streams response, disables duplicate submit, and recovers on failure', async ({ page }) => {
    await page.goto('/assistant');

    const promptInput = page.getByRole('textbox', { name: /ask assistant/i });
    const sendBtn = page.getByRole('button', { name: /send/i });

    await promptInput.fill('Check staging status');
    await sendBtn.click();

    await expect(page.getByText('Deployment health check passed with 0 errors.')).toBeVisible();

    // Override route to test error recovery path cleanly
    await page.route('**/api/chat', async (route) => {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Model upstream unavailable' }),
      });
    });

    await promptInput.fill('Retry check');
    await sendBtn.click();
    await expect(page.getByRole('alert')).toBeVisible();
  });
});
```

## Failure Handling & Honest Fallbacks

- **Playwright or Chromium missing in sandbox/CI:** Validate TypeScript compilation and Playwright test discovery (`npx playwright test --list` if CLI exists), and report `STATUS: UNVERIFIED_NO_BROWSER` instead of claiming E2E tests passed.
- **Unmatched route glob causes live fallback request:** Assert inside `page.route('**/api/**', ...)` or fail unexpected external requests in test setup so missing mock patterns fail fast rather than silently hitting real APIs.
- **Flaky streaming race condition:** Inspect Playwright trace (`trace: 'on-first-retry'`) rather than padding timeouts.

## Verification Checklist

- All external LLM/third-party endpoints are deterministically mocked in test setup.
- Zero `page.waitForTimeout()` calls; all assertions use auto-waiting `expect(locator)`.
- Tests cover happy stream, error/rate-limit recovery, and clean ARIA locators.
- Suite ran via `npx playwright test` (or `.agent/scripts/test_runner.js`) with real counts reported, or `STATUS: UNVERIFIED_NO_BROWSER` when browser binaries are absent.
