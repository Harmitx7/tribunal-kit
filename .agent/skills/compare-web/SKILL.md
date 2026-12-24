---
name: compare-web
description: 'Runs pixel-diff visual regression comparisons between staging/local and baseline URLs, gating releases on configurable mismatch thresholds.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - browser-audit
  - web-quality-audit
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - src/commands/compare-web.js
inputs:
  baseline_url: 'string'
  candidate_url: 'string'
  max_diff: 'number'
outputs:
  mismatch_percent: 'number'
  gate_result: 'string'
trigger:
  - '/compare-web'
  - 'visual diff urls'
  - 'staging vs prod comparison'
---

# /compare-web — URL Visual Regression Comparison

Compare a local or staging render against a baseline production URL at synchronized viewports and gate release on an explicit pixel mismatch budget.

## Activation Boundaries

- **Activate for:** Side-by-side visual screenshot diffing between two live URLs (e.g., `http://localhost:3000` vs `https://prod.example.com`) using `tk compare-web` or `src/commands/compare-web.js`.
- **DO NOT activate for:** Single-URL accessibility/console auditing (`audit-live`, `browser-audit`), Playwright component test assertions (`playwright-best-practices`), or static CSS code review when neither URL can be rendered.

## Execution Workflow

1. **Verify Both Targets**: Ensure both baseline and candidate URLs are reachable and render comparable routes (mask or stabilize dynamic clocks, ads, or random feeds where supported to prevent false diffs).
2. **Run Visual Diff Command**:
   ```bash
   tk compare-web http://localhost:3000 https://prod.example.com --max-diff 1.0
   ```
3. **Evaluate Output**:
   - Captures synchronized screenshots (default desktop `1280×800`; repeat at mobile `375×812` if responsive risk is high).
   - Computes actual pixel mismatch percentage against `--max-diff` (default `1.0%`).
   - Passes only when observed diff is `<= --max-diff`; otherwise surfaces diff artifacts and requests human review to distinguish intended design changes from unintended layout regressions.

## Failure Handling & Honest Fallbacks

- **Playwright, pixelmatch, or browser binary unavailable:** Never fabricate a `0.0%` or `PASS` mismatch percentage. Emit `STATUS: UNVERIFIED_NO_BROWSER` and report the exact missing tool/runtime error.
- **One URL unreachable or returns 4xx/5xx:** Abort comparison and report the HTTP/network failure on the failing URL rather than comparing an error page against production.
- **False-positive diff from dynamic data/animations:** Document the dynamic region causing noise (timestamps, live counters, non-reduced-motion loops) before adjusting thresholds or mocking deterministic fixtures.

## Verification Checklist

- Exact `mismatch_percent` and `--max-diff` threshold come directly from command output.
- Diff artifacts inspected before approving or rejecting regressions.
- Unexecuted visual comparisons are explicitly reported as `STATUS: UNVERIFIED_NO_BROWSER`.
