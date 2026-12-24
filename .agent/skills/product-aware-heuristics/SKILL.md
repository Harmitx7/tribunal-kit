---
name: product-aware-heuristics
description: 'Supplies category-specific layout density, typography, interaction, and trust heuristics across SaaS/Enterprise, Developer Tools, Marketing/Landing, AI Interfaces, and Fintech/Dashboards.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - frontend-design
  - baseline-ui
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'product-aware'
  - 'product-heuristics'
  - 'domain-ui-patterns'
  - 'category-heuristics'
---

# Product-Aware Heuristics — Domain-Calibrated UI Decisions

Prevents category mismatches (such as applying spacious landing-page whitespace to an operations table, or rigid enterprise chrome to an editorial showcase) by binding concrete UI rules to the product's operational domain.

## Precedence & Non-Activation

- **Precedence:** T1 Safety > T2 Accessibility (`4.5:1` / `3:1`, keyboard nav, semantic controls, never color alone) > T3 Explicit Brand Brief > T4 Product Category & Density (this skill) > T5 Existing Repo Tokens > T6 Creative Direction > T7 Generic Defaults.
- **Do NOT activate when:** Working on pure backend services or native mobile navigation architecture (`expo-router-v4` / `swiftui-expert`).
- **Exception rule:** Never apply `Landing/Marketing` rules to authenticated enterprise admin screens, and never force `DevTools` ultra-high density onto casual consumer onboarding.

## 1. SaaS & Enterprise Workspaces
- **Goal:** Rapid scanning, multi-record triage, predictable muscle memory.
- **Heuristics:**
  - **Density:** `8–16px` cell/card rhythm, structured tables and scannable list-detail split views (`border: 1px solid var(--border-subtle)`).
  - **Batch & Filter Flow:** Global filter/search bar; reveal contextual batch action bar only when `selectedIds.length > 0`.
  - **Keyboard & Semantic Table Discipline:** Use real `<table>`, `<th scope="col">`, checkbox `aria-label`s, and separate row-detail buttons from nested checkboxes (`stopPropagation` or dedicated trigger `<button>` rather than clickable `<tr>` alone so keyboard users can open details cleanly).
  - **Responsive:** Support horizontal scroll with sticky primary column on narrow screens (`min-w-0` + `overflow-x-auto`).

## 2. Developer Tools & Observability Consoles
- **Goal:** Signal-over-chrome, copyable commands, instant diagnostic contrast.
- **Heuristics:**
  - **Typography:** Wrap logs, flags, hashes, and stack traces in `<code>`/`<pre>` with tabular monospace (`JetBrains Mono`, `Geist Mono`, `ui-monospace`).
  - **Copy & Stream Ergonomics:** One-click copy buttons with `aria-live="polite"` confirmation; preserve long lines via `overflow-x-auto` (or toggleable soft-wrap) instead of destructive truncation.
  - **Status Semantics:** Pair color cues (`ERROR`, `WARN`, `OK`) with explicit text labels or distinct icons — never color alone (WCAG 1.4.1).
  - **Density:** High. Strip decorative padding and nested card wrappers.

## 3. Consumer Marketing & Landing Pages
- **Goal:** Clear value proposition in `<3s`, narrative pacing, authentic conversion paths.
- **Heuristics:**
  - **Hero Composition:** Favor an asymmetric 7/5 (or 60/40) layout or bold editorial stack over generic 50/50 template splits; keep primary headline + CTA comfortably above the fold.
  - **Typographic Pacing:** Expressive display headlines (`text-wrap: balance`) paired with `55–65ch` body prose (`text-wrap: pretty`).
  - **Proof Integrity (T1):** Never invent user counts, star ratings, or fake customer logos. Use supplied metrics or clearly marked `[SAMPLE]` placeholders.
  - **Motion:** Trigger subtle scroll reveals once (`prefers-reduced-motion` compliant); avoid infinite distracting loops.

## 4. AI & Conversational Interfaces
- **Goal:** Clear turn attribution, streaming stability, user control over generation.
- **Heuristics:**
  - **Streaming & CLS Prevention:** Stream tokens inside pre-allocated/stable message containers with explicit `Stop generating` control and clear status indicators (`Thinking` / `Streaming`).
  - **Trust & Attribution Boundaries:** Visually separate user prompts, assistant output, tool-call/system notices, and cited sources; sanitize rendered markdown/URLs (`https://`/`http://` only, block `javascript:`/`data:`).
  - **Smart Scroll Lock:** Auto-scroll during active streaming *unless* the user scrolls up to read history — release lock immediately on user scroll and offer a `"Jump to latest"` button.
  - **Empty State Prompts:** Offer 2–4 concise starter chips mapped to real capabilities.

## 5. Fintech, Billing & Analytical Dashboards
- **Goal:** Numerical precision, calm hierarchy, verifiable trust.
- **Heuristics:**
  - **Tabular Precision:** Enforce `font-variant-numeric: tabular-nums` on every currency, percentage, delta, and timestamp; right-align numeric table columns.
  - **Calm Semantics:** Reserve bright red strictly for real errors/losses/destructive alerts; use measured muted positive/negative tones paired with `+`/`−` signs or directional arrows (never color alone).
  - **Chart Clarity:** Visible axis labels/units, subtle gridlines, accessible summary/table fallback, and crisp pointer/keyboard-accessible tooltips showing exact values.

## Verification Criteria

- Chosen layout density, typography, and motion match the product category (T4) without importing marketing tropes into dense apps or vice versa.
- **Breadboarding & default-over-settings (`EXT-SKIL-0071`):** Map core places, affordances, and connections before picking visual styling (lightweight UI breadboarding). Favor sensible, reversible defaults over exposing configuration knobs for rare edge cases — surface advanced controls behind progressive disclosure only when user frequency warrants them.
- Interactive tables/rows, copy buttons, chat inputs, and charts expose real `<button>`/`<label>`/`aria-live` semantics (never clickable `<div>`/`<tr>` without keyboard access).
- All icons/packages referenced (e.g. `lucide-react`) are verified in `package.json` before emitting imports.

See `references/domains/frontend/creative-direction-systems.md` for full category-to-visual-preset mappings.
