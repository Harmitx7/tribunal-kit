---
name: web-quality-audit
description: 'Audits web pages against Core Web Vitals (LCP, INP, CLS), WCAG accessibility, security headers, and HTML/SEO correctness using verifiable browser and static checks.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - web-design-guidelines
  - fixing-accessibility
  - fixing-metadata
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  target_url_or_path: 'string'
  audit_scope: 'string'
outputs:
  findings: 'array'
  verification_status: 'string'
trigger:
  - 'web quality audit'
  - 'core web vitals'
  - 'lighthouse audit'
  - 'lcp cls inp check'
  - 'site quality check'
---

# Web Quality Audit — Core Web Vitals, a11y & Hygiene

Diagnose performance bottlenecks, layout instability, accessibility barriers, and missing technical hygiene on web applications using real measurements and inspectable code findings.

## Activation Boundaries

- **Activate for:** Pre-release web audits, Core Web Vitals (`LCP`, `INP`, `CLS`) optimization, Lighthouse-style static + runtime checks, HTML document validity, and asset/header hygiene.
- **DO NOT activate for:** Deep penetration testing or auth/RBAC vulnerability audits (`frontend-security-expert`, `owasp-top-10`), E2E functional test suite authoring (`playwright-best-practices`), or non-web CLI/Python backends.

## Four Quality Pillars

### 1. Core Web Vitals (Performance & Stability)

| Metric | Target | Concrete Code & Runtime Checks |
| :--- | :--- | :--- |
| **LCP** | `<= 2.5s` | Ensure hero image is not `loading="lazy"`, uses `fetchpriority="high"` when appropriate, and avoids client-side fetch waterfalls before rendering primary content. |
| **INP** | `<= 200ms` | Audit heavy synchronous click/input handlers, large unvirtualized lists, and main-thread JSON/markdown parsing on interaction; yield or debounce where needed. |
| **CLS** | `<= 0.1` | Require explicit `width`/`height` or `aspect-ratio` on images, videos, embeds, and async banners; avoid inserting DOM nodes above already-rendered content. |

### 2. Accessibility Baseline

- Verify single `<h1>`, logical heading levels, semantic landmarks (`<main>`, `<nav>`, `<footer>`), visible `:focus-visible` states, programmatic form `<label>` bindings, and `>= 4.5:1` contrast (`references/domains/frontend/accessibility-apg.md`).
- Confirm icon-only `<button>` elements have `aria-label` or visually hidden text.

### 3. Runtime Hygiene & Security Headers

- Serve modern responsive media (`webp`/`avif`, `srcset`/`sizes`) without oversized unoptimized assets.
- Verify zero uncaught console errors or unhandled promise rejections during page load and key interactions.
- Check baseline HTTP response headers when auditing a live server (`Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Strict-Transport-Security` on HTTPS).

### 4. Crawlability & Metadata Integrity

- Verify `<html lang="...">`, `<meta name="viewport">`, unique `<title>` and `<meta name="description">`, canonical URLs, and valid `robots.txt` / `sitemap.xml` when public discoverability is intended (`fixing-metadata`).

## Audit Execution Flow

1. **Static Source Scan**: Inspect templates, layouts, image tags, script loading strategies, font declarations (`font-display: swap`), and header configs. Tag findings `[OBSERVED]` with file and line numbers.
2. **Live Measurement (If Available)**: Run Lighthouse, Playwright web-vitals scripts, or project audit tooling against a running URL to collect actual `LCP`, `CLS`, `INP`, console logs, and network errors.
3. **Prioritized Triage**:
   - **P0**: Broken renders, uncaught runtime exceptions, failing primary resources, blocking accessibility traps.
   - **P1**: Missing image dimensions causing CLS, un-preloaded lazy LCP hero media, missing form labels, contrast failures.
   - **P2**: Suboptimal caching/compression, missing secondary headers, redundant third-party scripts.

## Failure Handling & Honest Fallbacks

- **No running server or headless browser available:** Perform full static code audit on HTML/JSX/CSS/headers and bundle config, clearly labeling runtime CWV figures as `STATUS: UNVERIFIED_NO_BROWSER`—never invent Lighthouse `98/100` scores from static files.
- **Unreproducible third-party script lag:** Isolate first-party bundle vs third-party tag impact in findings and recommend `defer` / `async` or facade loading.

## Verification Checklist

- Every reported issue maps to an observed file/line or real browser/CLI output.
- Proposed fixes do not break existing tests, routes, or layouts.
- After applying fixes, re-run static checks (`.agent/scripts/lint_runner.js`, build) and live browser measurements if available; explicitly state what remains unmeasured if no browser ran.
