---
name: pricing-page
description: 'Builds transparent SaaS pricing pages, billing toggles, tier cards, and feature comparison tables with accessible semantics and zero dark patterns.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - baseline-ui
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  tiers: 'array'
  billing_cycles: 'array'
  target_file: 'string'
outputs:
  pricing_ui_code: 'string'
  verification_status: 'string'
trigger:
  - 'pricing page'
  - 'pricing table'
  - 'billing toggle'
  - 'subscription tiers'
  - 'plan comparison'
---

# Pricing Page — Transparent Tiers & Comparison Grids

Present subscription plans, usage allowances, and billing terms so buyers can compare honestly and choose without hidden fees or manipulative UI tricks.

## Activation Boundaries

- **Activate for:** Public SaaS pricing pages, in-app plan upgrade dialogs, monthly/annual billing toggles, usage-tier sliders, and structured feature comparison matrices.
- **DO NOT activate for:** Authenticated dense enterprise dashboards unrelated to billing, checkout payment-gateway backend webhooks, invoice PDF generators, or tax compliance engines.

## Core Design Rules

### 1. Transparent Billing Cycle Toggle

- Render Monthly / Annual controls using an accessible segmented control (`role="radiogroup"` or button group with `aria-pressed`) — never clickable `<div>` elements.
- If annual billing offers a discount, compute the percentage directly from the real tier prices (`Math.round((1 - annualMonthlyEquivalent / monthly) * 100)`) instead of hardcoding `"Save 20%"` when the math disagrees.
- Clarify exact charge cadence directly beneath the price numeral (for example, `$24/month billed annually ($288/year)` vs `$30/month billed monthly`).
- Apply `font-variant-numeric: tabular-nums` on every price figure so layout widths do not jitter when toggling cycles.

### 2. Clear Tier Hierarchy (3–4 Tiers Max)

- **Starter / Free**: Quiet bordered surface, ghost or neutral button (`Start free`). Explicitly display `$0` when a free tier exists.
- **Pro / Recommended Tier**: Crisp accent border and subtle elevation with an honest badge (e.g., `Most popular` only when backed by real product intent/usage, otherwise `Recommended for teams`). Avoid gaudy glow soup.
- **Enterprise / Custom**: Neutral/high-contrast card with clear scope summary and direct CTA (`Talk to sales` / `Request quote`).
- Keep CTA buttons horizontally aligned across cards on desktop (`display: flex; flex-direction: column;` + `margin-top: auto` on footer/button zone).

### 3. Honest Feature Lists & Comparison Tables

- Use clear included (`Check` + sr-only `Included`) and excluded (`Minus` + sr-only `Not included`) indicators—never rely on color alone.
- For detailed matrices below the tier cards, use real semantic `<table>`, `<thead>`, `<th scope="col">`, `<th scope="row">`, and `<tbody>` markup with horizontal scroll containment (`overflow-x: auto` + sticky first column label on narrow screens).
- Surface overages, seat minimums, storage limits, and cancellation terms in plain language next to the plans or inside a concise pricing FAQ.

### 4. Ethical Conversion (No Dark Patterns)

If `ui-conversion-psychology` is installed in the workspace, pair it alongside this skill for ethical framing reviews. Non-negotiable rules:

- No fake countdown timers, fabricated scarcity counters, or deceptive `"limited offer"` banners.
- No pre-checked add-ons, hidden setup fees, or buried billing terms in micro-gray low-contrast footers.
- No confirm-shaming cancel/downgrade links (`"No, I prefer wasting time"`). Use neutral, respectful wording.
- Make free-trial conversion terms explicit (card required vs no card required, auto-renewal date, cancellation path).

## Typed Pricing Model Example

```ts
export interface PricingTier {
  id: string;
  name: string;
  description: string;
  monthlyPriceUsd: number | null; // null indicates custom/enterprise quote
  annualMonthlyUsd: number | null;
  billingNote?: string;
  ctaLabel: string;
  ctaHref: string;
  highlighted?: boolean;
  features: Array<{ label: string; included: boolean }>;
}

export function formatCyclePrice(tier: PricingTier, cycle: 'monthly' | 'annual'): string {
  const amount = cycle === 'annual' ? tier.annualMonthlyUsd : tier.monthlyPriceUsd;
  if (amount === null) return 'Custom';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: amount % 1 === 0 ? 0 : 2,
  }).format(amount);
}
```

## Failure Handling & Honest Fallbacks

- **Missing or custom currency/locale:** Default to explicit locale + currency formatting (`Intl.NumberFormat`), never hardcoded `$` when multi-currency data is supplied.
- **Unreachable checkout/sales endpoint:** Disable repeated clicks during redirect/submission, show inline actionable error copy, and preserve selected plan/cycle in URL query params (`?plan=pro&cycle=annual`).
- **No browser/Playwright runtime available:** Run unit tests on discount/price formatting helpers plus lint/build checks; report visual card alignment and responsive comparison scrolling as `STATUS: UNVERIFIED_NO_BROWSER`.

## Verification Checklist

- Annual discount badge matches actual computed price delta across tiers.
- Toggle works via keyboard (`Tab`, `Enter`/`Space`, or Arrow keys for `radiogroup`) and updates prices with `aria-live="polite"` announcement.
- Comparison table uses proper `scope` attributes and scrolls cleanly at `375px` without page-level horizontal overflow (`references/domains/frontend/accessibility-apg.md`).
- Zero dark patterns, zero fabricated customer claims, zero color-only included/excluded cues.
