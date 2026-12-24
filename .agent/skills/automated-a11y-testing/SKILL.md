---
name: automated-a11y-testing
description: 'Integrates axe-core with Playwright E2E suites to enforce WCAG 2.1/2.2 AA rules across open dialogs, forms, focus traps, and keyboard workflows.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - testing-patterns
  - webapp-testing
  - web-accessibility-auditor
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/test_runner.js
inputs:
  target_routes_or_components: 'array'
  wcag_level: 'string'
outputs:
  test_files: 'array'
  verification_status: 'string'
trigger:
  - 'automated a11y testing'
  - 'axe-core playwright'
  - 'wcag automated test'
  - 'keyboard focus test'
  - 'aria test suite'
---

# Automated Accessibility (a11y) Testing — Playwright & axe-core

Catch accessibility regressions automatically in CI by scanning real rendered DOM states—including modals, menus, error banners, and keyboard focus transitions—rather than relying only on static page loads.

## Activation Boundaries

- **Activate for:** Writing or maintaining Playwright + `@axe-core/playwright` (or Vitest + `vitest-axe`) test specs, asserting keyboard navigation (`Tab`, `Enter`, `Space`, `Escape`), verifying modal focus traps, and gating CI on WCAG 2.1/2.2 AA violations.
- **DO NOT activate for:** General component unit test setup without a11y assertions (`component-test-strategy`), static visual-only audits (`web-quality-audit`), or replacing manual screen-reader/keyboard exploratory checks entirely (automated rules detect ~40–50% of WCAG criteria).

## Dependency & Setup Check

Before writing imports, inspect `package.json` to confirm whether `@playwright/test` and `@axe-core/playwright` are installed. Never assume packages exist or invent custom wrapper APIs; check `references/shared/playwright-testing-guide.md` and `references/domains/frontend/accessibility-apg.md`.

## Core Testing Rules

1. **Wait for Settled Interactive State**: Hydration, skeleton replacement, and async data fetches must finish (`await expect(mainHeading).toBeVisible()`) before calling `new AxeBuilder({ page }).analyze()`. Avoid arbitrary `waitForTimeout()`.
2. **Scan Open Overlays & Error States**: Run `AxeBuilder` after opening dialogs (`role="dialog"`), expanding comboboxes/menus, and triggering form validation errors—that is where contrast, `aria-labelledby`, and focus regressions hide.
3. **Never Silently Disable Rules**: Do not call `.disableRules(['color-contrast'])` globally to force a green build. If a specific third-party widget has a tracked exception, scope `.exclude('#third-party-widget')` tightly with a comment linking the tracking issue.
4. **Pair axe Scans with Keyboard Assertions**: Assert real `Tab` / `Shift+Tab` / `Escape` behavior, focus return to the trigger button after closing a modal, and `aria-expanded` / `aria-invalid` attribute transitions.

## Reference Playwright + axe-core Pattern

```ts
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test.describe('WCAG 2.1/2.2 AA Critical Flows', () => {
  test('primary route has zero serious/critical axe violations', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('main')).toBeVisible();

    const scan = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();

    expect(scan.violations).toEqual([]);
  });

  test('dialog traps focus, passes axe scan, and restores trigger focus on Escape', async ({ page }) => {
    await page.goto('/settings');
    const openBtn = page.getByRole('button', { name: /delete workspace/i });
    await openBtn.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAccessibleName(/.+/);

    const dialogScan = await new AxeBuilder({ page })
      .include('[role="dialog"]')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
      .analyze();
    expect(dialogScan.violations).toEqual([]);

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(openBtn).toBeFocused();
  });
});
```

## Failure Handling & Honest Fallbacks

- **Playwright or Chromium unavailable in current environment:** Author clean, dependency-verified test specs, run static TypeScript/lint checks, and report `STATUS: UNVERIFIED_NO_BROWSER`—never claim zero axe violations without running the suite.
- **`@axe-core/playwright` not installed:** Check if `axe-core` or `jest-axe`/`vitest-axe` exists in `package.json`; otherwise state the missing package explicitly so the user can approve installation or use keyboard/ARIA Playwright assertions (`getByRole`, `toHaveAccessibleName`, `toBeFocused`) as an immediate partial gate.
- **Violation failures in CI:** Print concise rule `id`, `impact`, `helpUrl`, and `nodes[].target` summaries so developers can fix root tokens/components instead of suppressing checks.

## Verification Checklist

- Tests use ARIA role/label locators (`getByRole`, `getByLabel`) rather than fragile CSS paths.
- Scans cover both initial load and mutated/open states (modals, validation errors, menus).
- Suite passes deterministically via `npx playwright test` (or `.agent/scripts/test_runner.js`), with real terminal output cited—or `STATUS: UNVERIFIED_NO_BROWSER` stated honestly when browser binaries are absent.
