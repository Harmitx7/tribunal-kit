---
name: visual-regression-testing
description: Author and run deterministic Playwright screenshot regression tests with frozen clocks, font-readiness gates, dynamic masking, Dockerized Linux CI parity, and honest no-browser degradation.
version: 1.0.0
last-updated: 2026-12-21
skills:
  - testing-patterns
  - better-ui
  - review-animations
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/test_runner.js
inputs:
  task: 'string'
  target_file: 'string'
outputs:
  result: 'string'
  verification_status: 'boolean'
trigger:
  - 'visual regression testing'
  - 'screenshot comparison test'
  - 'pixelmatch test'
  - 'visual diff testing'
  - 'layout shift regression'
  - 'playwright visual testing'
---

# Visual Regression Testing — Deterministic Snapshot Suites

Builds maintainable Playwright visual test suites that catch real CSS/layout regressions without flaking on timestamps, blinking carets, webfont timing, or host OS font differences.

## Activation Boundaries

- **Activate when:** Writing or debugging Playwright `toHaveScreenshot()` specs, managing golden PNG baselines, configuring Dockerized visual CI, or diagnosing flaky visual diffs.
- **Do not activate when:** Writing pure unit tests, API contract tests, or running standalone static code audits with no snapshot suite.

## Mandatory Pre-Flight Context Inspection

1. **Playwright config & snapshot directory**: Check `playwright.config.*` for `expect.toHaveScreenshot` defaults, `snapshotPathTemplate`, and project viewports (`mobile`, `tablet`, `desktop`).
2. **Font & asset determinism**: Verify whether custom fonts load locally or via network, and gate capture on `document.fonts.ready`.
3. **CI vs. local OS parity**: Note whether baselines target Linux CI (recommended via official Playwright Docker image matching the installed `@playwright/test` version in `package.json`) so macOS/Windows font antialiasing does not cause false diffs.
4. **Dynamic regions**: Identify timestamps, avatars, live counters, and carets needing `page.clock` freezing or `mask: [...]`.

## Core Deterministic Snapshot Recipe

```typescript
import { test, expect } from '@playwright/test';

test.describe('Visual Regression - Dashboard', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-10-27T12:00:00Z'));
  });

  test('dashboard renders consistently at desktop viewport', async ({ page }) => {
    await page.goto('/dashboard');
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => document.fonts.ready);

    await expect(page).toHaveScreenshot('dashboard-desktop.png', {
      fullPage: true,
      animations: 'disabled',
      caret: 'hide',
      mask: [
        page.locator('[data-testid="user-avatar"]'),
        page.locator('[data-testid="timestamp-badge"]'),
      ],
      maxDiffPixelRatio: 0.005,
    });
  });

  test('billing summary card isolated component snapshot', async ({ page }) => {
    await page.goto('/settings/billing');
    const card = page.getByTestId('billing-summary-card');
    await expect(card).toBeVisible();
    await page.evaluate(() => document.fonts.ready);

    await expect(card).toHaveScreenshot('billing-summary-card.png', {
      animations: 'disabled',
      caret: 'hide',
      maxDiffPixelRatio: 0.01,
    });
  });
});
```

## Snapshot Hygiene & Anti-Flake Rules

- **Freeze time & mock volatile feeds**: Never snapshot live wall-clock dates or fluctuating API feeds.
- **Hide text carets & disable animations**: Always set `animations: 'disabled'` and `caret: 'hide'`.
- **Prefer component locators for component tests**: Use `await expect(card).toHaveScreenshot(...)` instead of `fullPage: true` when verifying a single widget so unrelated page changes do not break it.
- **Explicit multi-viewport coverage**: Run explicit projects/viewports (mobile `375px`, tablet `768px`, desktop `1280px+`) rather than assuming desktop implies mobile safety.
- **Brownfield selector & surface preservation**: Never rename or delete existing `data-testid`, form `name`, route, auth guard, or ARIA role hooks just to simplify snapshot locators. Prioritize coverage across high-risk brownfield surfaces (API key consoles, pricing pages, dashboard tables, account settings forms, webhooks, and app navigation) while keeping interactive state/nav behavior intact.
- **Keep thresholds tight**: Never mask layout breaks with `maxDiffPixelRatio: 0.1`. Keep tolerances tight (`<= 0.01`) and investigate unexpected diffs.
- **Match container version to `package.json`**: When running in Docker CI, pin `mcr.microsoft.com/playwright:v<installed-version>-noble` to match the repo's `@playwright/test` version.

## Baseline Management Commands

```bash
# Run visual tests
npx playwright test --grep @visual

# Update baselines ONLY after inspecting intentional UI changes
npx playwright test --update-snapshots

# Run inside Linux container matching installed Playwright version
docker run --rm -v "${PWD}:/work" -w /work mcr.microsoft.com/playwright:v1.48.0-noble npx playwright test
```

## Capability-Aware Fallbacks & Failure Handling

- **Chromium / Playwright binary not installed**: Do **not** fabricate snapshot pass results. Emit `STATUS: UNVERIFIED_NO_BROWSER`, keep assertions intact, and report the exact `npx playwright install` or Docker command required.
- **Cross-OS baseline mismatch**: Document that local baselines generated on Windows/macOS differ from Linux CI runners; never weaken `maxDiffPixelRatio` globally to compensate.
- **Timeout on `networkidle`**: For pages with persistent SSE/WebSocket streams, wait on specific visible landmarks (`expect(heading).toBeVisible()`) and `document.fonts.ready` instead of `networkidle`.

## Verification-Before-Completion

1. Executed `npx playwright test` (or `node .agent/scripts/test_runner.js`) and inspected real pass/fail output; if browser execution is unavailable, explicitly report `STATUS: UNVERIFIED_NO_BROWSER`.
2. Confirmed new/edited snapshots cover target viewports, mask dynamic elements, and disable animations/carets.
3. Never run `--update-snapshots` blindly on failing diffs without verifying the diff artifact represents an intentional change.
