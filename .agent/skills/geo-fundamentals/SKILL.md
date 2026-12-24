---
name: geo-fundamentals
description: 'Optimizes public documentation and product pages for AI answer-engine citation and semantic extraction only when search or AI discoverability is explicitly requested.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - seo-fundamentals
  - browser-native-ai
  - readme-builder
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  target_routes: 'array'
  entity_facts: 'object'
outputs:
  geo_markup_or_endpoints: 'string'
  verification_status: 'string'
trigger:
  - 'geo fundamentals'
  - 'generative engine optimization'
  - 'ai search discoverability'
  - 'llm citation optimization'
  - 'llms.txt'
---

# GEO Fundamentals — AI Answer-Engine Discoverability

Structure public product pages and technical docs so search crawlers and AI answer engines extract accurate facts, specs, and citations without ambiguity.

## Activation Boundaries

- **Activate ONLY when:** The user explicitly requests search/AI-answer discoverability, Generative Engine Optimization (`GEO`), `llms.txt`, structured JSON-LD fact mapping, or machine-readable markdown documentation endpoints for public pages.
- **DO NOT activate for:** General UI styling, authenticated enterprise dashboards, internal admin apps, standard component development, or general meta-tag fixes (`fixing-metadata`). Do not inject AI crawler middleware or `/api/geo-export` endpoints unrequested.

## Core Principles

### 1. High-Density Factual Structure Over Fluff

AI retrieval pipelines work on chunked context windows. Pages buried in vague marketing slogans get skipped or misquoted:

- Lead public feature/pricing/API pages with concrete facts: supported runtimes, rate limits, pricing units, SLAs, and version numbers.
- Use clean semantic HTML (`<main>`, `<article>`, `<section>`, logical `<h1>`–`<h3>`, `<dl>`/`<dt>`/`<dd>` for FAQs, or `<table>` for specs) rather than deeply nested `<div>` wrappers:

```html
<dl>
  <dt><h3>What is the Free Tier data retention limit?</h3></dt>
  <dd><p>Retention is limited to 14 rolling days.</p></dd>
</dl>
```

### 2. Verifiable Citations & Structured Data (`JSON-LD`)

- Anchor factual claims directly next to primary evidence or specification links rather than vague footers. Never fabricate benchmark numbers or unverified claims just to look authoritative.
- Pair visible HTML content with valid `schema.org` JSON-LD (`SoftwareApplication`, `FAQPage`, `TechArticle`, `Organization`) whose values strictly match what is rendered on the page (avoid cloaking or mismatched hidden claims).
- Serialize JSON-LD safely (`JSON.stringify(...).replace(/</g, '\\u003c')`) to prevent `</script>` injection (`frontend-security-expert`).

### 3. Machine-Readable Markdown & `llms.txt` (When Requested)

If the user requests dedicated AI-readable docs:

- Provide clean `/llms.txt` or `.md` routes (e.g., `/docs/<slug>.md`) serving canonical documentation facts with proper `Content-Type: text/markdown; charset=utf-8`.
- **Avoid User-Agent cloaking traps:** Serving radically different content to `ChatGPT-User` / `PerplexityBot` vs human visitors can violate search engine spam policies and drift out of sync. Prefer explicit public `.md` alternates (`<link rel="alternate" type="text/markdown" href="...">`) or `/llms.txt` over silent UA-based rewrites unless explicitly required.

### 4. Text-First Documentation & Examples

- Never lock system architectures or API flows solely inside PNG/SVG images—accompany diagrams with clear prose or Mermaid source blocks and tested, runnable `curl` / TypeScript / Python examples.

## Failure Handling & Honest Fallbacks

- **Missing product specs or benchmark sources:** Leave typed data fields or explicit `[NEEDS VERIFIED SOURCE]` markers rather than inventing latencies, customer counts, or compliance certifications.
- **Dynamic SPA without SSR:** Flag that client-only JS rendering limits crawler extraction and recommend static prerendering/SSR or markdown alternates for public docs routes.
- **No live crawler verification:** Validate JSON-LD syntax, semantic HTML, and markdown endpoints locally (including `python .agent/skills/geo-fundamentals/scripts/geo_checker.py <target_path>` when Python is available); mark live search/AI citation indexing as `STATUS: UNVERIFIED_EXTERNAL_CRAWLER`.

## Verification Checklist

- Activation was explicitly warranted by a search/AI-discoverability requirement.
- JSON-LD parses cleanly, escapes `<`, and matches visible page facts.
- Zero fabricated statistics, zero User-Agent cloaking mismatches, and lint/build checks pass.
