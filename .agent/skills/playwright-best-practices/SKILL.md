---
name: playwright-best-practices
description: 'Establishes flake-free Playwright E2E test architecture using web-first assertions, accessible locator hierarchy, isolated auth fixtures, and CI trace configuration.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - testing-patterns
  - qa-automation-engineer
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/test_runner.js
  - .agent/scripts/verify_all.js
  - .agent/scripts/lint_runner.js
inputs:
  test_suite_path: 'string'
  base_url: 'string'
outputs:
  playwright_config_or_specs: 'string'
  verification_status: 'string'
trigger:
  - 'playwright'
  - 'playwright config'
  - 'e2e test suite'
  - 'fix flaky playwright'
  - 'playwright locators'
---

# Playwright Best Practices — Reliable E2E Architecture

Build fast, deterministic end-to-end suites that isolate test state, wait on real UI readiness, and produce actionable traces when CI fails.

## Activation Boundaries

- **Activate for:** Configuring `playwright.config.ts`, structuring isolated E2E test specs and auth fixtures (`storageState`), eliminating flaky waits/selectors, or auditing existing Playwright test suites.
- **DO NOT activate for:** JSDOM/Vitest unit-level component tests (`component-test-strategy`), axe-core compliance rule deep dives (`automated-a11y-testing`), or live URL pixel-diffing (`compare-web`).

## Core Rules

### 1. Locator Priority (Resilience + Built-in Accessibility Check)

Select elements from most user-centric to least:

1. `page.getByRole('button', { name: /save settings/i })` — preferred; asserts semantic role and accessible label together.
2. `page.getByLabel(/email/i)` / `page.getByPlaceholder(...)` — for form controls.
3. `page.getByText(...)` — for non-interactive status text or headings.
4. `page.getByTestId(...)` — stable escape hatch when text is localized or duplicated across repeated cards.
5. **Avoid** CSS/XPath selectors tied to layout classes (`.btn-primary > span`, `div:nth-child(3)`).

### 2. Web-First Auto-Waiting Over Manual Sleeps

- Never call `page.waitForTimeout(3000)` or `networkidle` as a crutch for UI transitions.
- Use Playwright's auto-retrying web-first assertions (`await expect(locator).toBeVisible()`, `toHaveText()`, `toBeEnabled()`, `toHaveURL()`), which poll cleanly up to the configured timeout.
- Keep locator actions atomic (`await page.getByRole('button', { name: 'Save' }).click()`—Playwright already checks visibility, stability, and enabled state before clicking).

### 3. Strict Test Isolation, Auth Seeding & Network Mocking

- Every `test(...)` receives an isolated `BrowserContext`; never write Test B assuming Test A left records or login cookies behind.
- Seed authentication once in a setup project (`storageState`) or via direct API login in `beforeEach` rather than repeating slow UI login forms in every test (`references/shared/playwright-testing-guide.md`).
- Scope mutable test data per worker/test (unique IDs or isolated DB/tenant fixtures) so `fullyParallel: true` remains safe.
- Intercept external 3rd-party APIs (Stripe, SendGrid, webhooks) deterministically with `page.route()`:

```ts
test('blocks declined card without calling live payment gateway', async ({ page }) => {
  await page.route('**/api/v1/charge*', async (route) => {
    await route.fulfill({
      status: 400,
      json: { status: 'declined', message: 'Insufficient funds' },
    });
  });

  await page.getByRole('button', { name: 'Purchase' }).click();
  await expect(page.getByRole('alert')).toHaveText(/insufficient funds/i);
});
```

### 4. Practical CI Configuration (`playwright.config.ts`)

```ts
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: [['html', { open: 'never' }], ['list']],
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-chrome', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: 'npm run start',
    url: 'http://localhost:3000',
    reuseExistingServer: !process.env.CI,
  },
});
```

Verify actual project scripts (`npm run start` vs `pnpm dev` / `next start`) in `package.json` before copying `webServer.command`.

## Failure Handling & Honest Fallbacks

- **Chromium / WebKit browsers not installed (`npx playwright install` needed):** Report the exact missing executable error, keep static TS/lint checks green, and state `STATUS: UNVERIFIED_NO_BROWSER`—never report E2E tests as passing without executing them.
- **Port conflict or `webServer` startup timeout:** Check `baseURL` port availability and server readiness logs rather than blindly raising global timeouts to minutes.
- **Diagnosing CI-only flakes:** Inspect the captured `trace.zip` timeline (`npx playwright show-trace ...`) to identify race conditions (hydration lag, shared DB state, missing `await`) and fix root causes instead of adding retries.

## Verification Checklist

- Zero `waitForTimeout`, zero `test.only`, and zero cascading cross-test state dependencies.
- `playwright.config.ts` commands and `baseURL` match `package.json`.
- Repeated runs (`--repeat-each=3` on changed specs when a browser is available) pass deterministically, or `STATUS: UNVERIFIED_NO_BROWSER` is reported honestly if browser execution is unavailable.
