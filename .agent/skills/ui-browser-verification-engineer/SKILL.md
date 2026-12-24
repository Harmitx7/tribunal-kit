---
name: ui-browser-verification-engineer
description: Run real headless Chromium CDP verification via src/design_intelligence/browser_verification_bridge.js to collect live DOM metrics, console/network errors, overflow checks, and honest UNVERIFIED_NO_BROWSER status when no browser exists.
version: 1.0.0
last-updated: 2026-12-21
skills:
  - browser-audit
  - playwright-ai-e2e
  - webapp-testing
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/auto_preview.js
  - .agent/scripts/browser_audit.js
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  targetUrl: 'string'
  options: 'object'
outputs:
  auditReport: 'object'
  status: 'string'
  evidenceMode: 'string'
trigger:
  - 'browser-verification'
  - 'cdp-audit'
  - 'live-render-check'
  - 'browser-inspection'
---

# UI Browser Verification Engineer — Live Chromium CDP Inspection

Verifies rendered pages in a real Chromium/Edge browser through `src/design_intelligence/browser_verification_bridge.js` (`verifyBrowserRendering`). Reports honest browser-unavailability statuses instead of synthetic scores or simulated `PASS` results.

## Activation Boundaries

- **Activate when:** Checking live rendered DOM layout, multi-viewport horizontal overflow, console/runtime exceptions, failed network requests, or screenshot evidence against a real URL.
- **Do not activate when:** Running purely static unit tests, offline schema checks, or linting config files with no browser target.

## Mandatory Pre-Flight Context Inspection

1. **Target URL & SSRF guard**: Verify the target URL exists and is reachable (e.g., started via `node .agent/scripts/auto_preview.js start`). Pass `allowLoopback: true` explicitly for `localhost` / `127.0.0.1`, because `validateBrowserUrl` blocks loopback and private-network targets by default.
2. **Browser binary availability**: Check whether Chromium/Edge is installed (or pass `options.chromePath` / `options.browserPath`). Never assume a browser is present in headless CI or restricted sandboxes.
3. **Viewport set selection**: Use `DEFAULT_VIEWPORTS` (`mobile: 375x667`, `tablet: 768x1024`, `desktop: 1440x900`) or enable `fullViewportSweep: true` for `EIGHT_WIDTH_SLOPLINT_SWEEP` (`320`, `375`, `414`, `768`, `1024`, `1280`, `1440`, `1920`).
4. **Console & network capture**: Ensure uncaught runtime exceptions and failed requests are recorded verbatim without suppression.
5. **Truthful evidence mode**: Inspect `result.status`, `result.isLiveBrowserAvailable`, and `result.evidenceMode` before writing any verification verdict.

## Multi-Pass Browser Verification Protocol

| Pass | Phase | Action | Output |
| :--- | :--- | :--- | :--- |
| **Pass 1** | URL & Browser Check | Validate URL policy and discover Chromium/Edge binary | Active target or `UNVERIFIED_NO_BROWSER` / `BLOCKED` |
| **Pass 2** | Navigation | Load `targetUrl` with bounded `timeoutMs` (default `8000`) | Loaded document metadata & HTML |
| **Pass 3** | Exception & Network Trap | Collect runtime JS errors and failed HTTP responses | `consoleErrors`, `networkFailures` |
| **Pass 4** | Viewport Geometry Sweep | Resize through `DEFAULT_VIEWPORTS` or `EIGHT_WIDTH_SLOPLINT_SWEEP` and inspect `window.innerWidth` / scroll overflow | `viewportsChecked` metrics |
| **Pass 5** | Verdict Synthesis | Emit exact status, evidence mode, and saved artifacts without fabricating scores | Structured audit report |

## Real Bridge API Usage

Use the actual exports of `src/design_intelligence/browser_verification_bridge.js` (`verifyBrowserRendering`, `DEFAULT_VIEWPORTS`, `EIGHT_WIDTH_SLOPLINT_SWEEP`):

```javascript
const {
  verifyBrowserRendering,
  DEFAULT_VIEWPORTS,
} = require('./src/design_intelligence/browser_verification_bridge');

async function runBrowserAudit(targetUrl) {
  const result = await verifyBrowserRendering(targetUrl, {
    allowLoopback: true, // Required for local dev server URLs
    fullViewportSweep: false, // true runs EIGHT_WIDTH_SLOPLINT_SWEEP
    timeoutMs: 8000,
  });

  if (!result.isLiveBrowserAvailable) {
    console.log(`STATUS: ${result.status} (${result.evidenceMode})`);
    // NEVER treat unavailable browser as PASS or assign a synthetic score
    return result;
  }

  console.log('Viewports checked:', result.viewportsChecked.length, 'of', DEFAULT_VIEWPORTS.length);
  console.log('Console errors:', result.consoleErrors.length);
  return result;
}
```

## No Synthetic Scores / No-Browser Truth Rule

- **Strictly forbidden:** Calling mock/regex HTML heuristics a browser verification `PASS`, returning fake scores (e.g., `0.92`), or hiding a missing browser binary behind `fallbackDOMCheck` (which does not exist in `browser_verification_bridge.js`).
- When Chromium/Edge is missing, blocked, crashed, or timed out, return **`STATUS: UNVERIFIED_NO_BROWSER`** with `auditScore: null` (never `PASS`).
- `options.simulateMock === true` is valid **only** inside automated unit tests when `process.env.NODE_ENV === 'test'`, returning `evidenceMode: 'MOCK_SIMULATED_TEST_ONLY'` — never use it for release certification.
- If `targetUrl` is absent, report `NOT_APPLICABLE` (`NO_TARGET_URL`); if blocked by SSRF policy, report `BLOCKED` (`URL_SSRF_BLOCKED`).

## Capability-Aware Fallbacks & Failure Handling

| Condition | Required Status | Fallback Action |
| :--- | :--- | :--- |
| No Chromium/Edge installed | `STATUS: UNVERIFIED_NO_BROWSER` | Run static HTML/JSX/CSS checks (`visual_audit.js`, tests) and report live checks as unverified |
| URL blocked by SSRF guard | `BLOCKED` (`URL_SSRF_BLOCKED`) | Do not bypass `validateBrowserUrl`; confirm intended origin and explicitly pass `allowLoopback: true` only for approved local preview servers |
| Navigation timeout | `UNVERIFIED_NO_BROWSER` / timeout failure | Confirm server readiness via `auto_preview.js status`, inspect server logs, retry at most 3 times |
| Server unreachable in sandbox | `STATUS: UNVERIFIED_NO_BROWSER` | Probe server inside the same command that launches it, or document external execution requirement |

## Verification-Before-Completion

1. Confirm `result.isLiveBrowserAvailable === true` before claiming any live-DOM, computed-geometry, or console-error pass.
2. Report exact `status`, `evidenceMode`, viewport list, and console/network error counts from the real run.
3. If no browser ran, emit **`STATUS: UNVERIFIED_NO_BROWSER`** clearly in the final summary — never `PASS`.
