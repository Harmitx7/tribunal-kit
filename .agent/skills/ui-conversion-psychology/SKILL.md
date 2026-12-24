---
name: ui-conversion-psychology
description: 'Designs and audits transparent pricing surfaces, low-friction checkout and onboarding flows, and statistically sound A/B experiments while enforcing hard bans against dark patterns, confirmshaming, pre-checked consent, and fake urgency.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - pricing-page
  - ui-content-and-microcopy-designer
  - ui-accessibility-engineer
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'conversion-optimization'
  - 'pricing-transparency'
  - 'checkout-friction'
  - 'dark-pattern-audit'
  - 'ab-experiment-design'
  - 'NOT generic-crud-forms'
  - 'NOT deceptive-growth-hacks'
---

# UI Conversion Psychology

## Mandatory Pre-Flight Context Inspection

Inspect these 5 parameters before designing or auditing a pricing, signup, consent, or checkout surface:

1. **Cost & Renewal Clarity**: Confirm total recurring/one-time price, billing cadence (`monthly` vs `annual` totals), scaling units, tax/fee rules, and honest plan comparisons (no crippled decoy tiers) appear prior to payment entry, alongside advance trial/renewal reminder terms.
2. **Consent, Withdrawal & Opt-Out Symmetry**: Verify cookie banners, trial toggles, marketing boxes, and cancellation flows give equal visual prominence with zero pre-checked add-ons, and provide **consent withdrawal** as easily as granting consent (GDPR Art. 7(3) persistent privacy/preference control).
3. **Checkout Ergonomics & Error Recovery**: Audit guest checkout availability, semantic `autocomplete` tokens, inline on-blur validation, form draft persistence, preservation of user-entered data on error (`role="alert"` / `aria-describedby`), and idempotent payment retry locks to prevent double charges.
4. **Claim Veracity**: Confirm urgency timers, remaining-stock notices, and social proof trace to real backend state or documented permission.
5. **Experiment Rigor**: Check any A/B test spec for one primary metric (OEC), guardrail metrics, MDE sample horizon, `user_id`/`account_id` randomization, and SRM validation.

## Scope & Non-Activation

- **Activate for:** SaaS pricing pages, subscription/checkout flows, onboarding funnels, cookie/consent dialogs, cancellation UX, and A/B test specifications.
- **Do NOT activate for:** Internal admin CRUD tables, backend payment webhooks, or requests to implement manipulative timers, drip fees, or forced opt-ins (refuse dark patterns and substitute ethical patterns).

## Contextual Precedence (T1–T7)

**T1 Safety & Legal Compliance** (FTC click-to-cancel/negative-option transparency, GDPR Art. 7 affirmative consent, EU DSA manipulative-UI bans) > **T2 Accessibility** (keyboard disclosures, clear error recovery, footnote contrast) > **T3 Brand/User Brief** (verified promotions, documented testimonials) > **T4 Functional Scope** > **T5 Design System Tokens** > **T6 Creative Direction** > **T7 Anti-Slop Defaults**.

## Decision Heuristics

- **Annual pricing toggle:** Show both monthly equivalent and total annual charge (`"$24/mo billed annually ($288/year)"`) at `>= 12px` and `>= 4.5:1` contrast.
- **Checkout drop-off:** Enable guest checkout first, fold optional fields (VAT ID, promo code) inside `aria-expanded` disclosures, and label submit buttons explicitly (`"Pay $288.00"`).
- **Decline & cancellation UX:** Enforce **confirmshaming ban** (`"No thanks"` / `"Stay on Free"`, never guilt copy) and **click-depth parity** (cancellation requires no more clicks than signup).
- **A/B readout guard:** Run a 1-df chi-square SRM check (`chiSquare > 10.8276`, `p < 0.001`) before reading conversion lift, and ban early peeking before MDE completion.

## Conditional Techniques

Use explicit HTML `autocomplete` attributes and unchecked-by-default optional consents:

```html
<form method="post" action="/checkout" novalidate>
  <label for="buyer-email">Work email</label>
  <input id="buyer-email" name="email" type="email" autocomplete="email" required />
  <label for="postal">Postal code</label>
  <input id="postal" name="postal" type="text" autocomplete="postal-code" required />
  <label><input type="checkbox" name="marketing_opt_in" value="1" /> Send release notes (optional)</label>
  <button type="submit">Pay $288.00 today</button>
</form>
```

Gate every A/B evaluation with an automated Sample Ratio Mismatch check:

```ts
export function checkSRM(controlN: number, variantN: number, expectedShare = 0.5) {
  const total = controlN + variantN;
  if (total <= 0) return { chiSquare: 0, invalid: false };
  const expC = total * expectedShare, expV = total * (1 - expectedShare);
  const chiSquare = ((controlN - expC) ** 2) / expC + ((variantN - expV) ** 2) / expV;
  return { chiSquare, invalid: chiSquare > 10.8276 };
}
```

## Negative Constraints & Exceptions

- **Hard Ban (Zero Exceptions):** Pre-checked consent/add-on boxes, confirmshaming copy, drip fees on the final step, asymmetric `"Accept All"` vs buried `"Reject"`, missing/buried consent withdrawal, hardcoded fake countdowns, synthetic `"12 people viewing"` social proof, manipulative persuasion, and **guaranteed conversion/lift claims** (e.g., never promise `"guaranteed +25% conversion"` — treat UI changes as falsifiable A/B hypotheses).
- **Exceptions:** Live DB scarcity (`stockCount <= 5`) or server-enforced promo deadlines may be shown factually; reversible ergonomic defaults (detected locale/currency) may be pre-selected when visibly switchable.

## Failure-Handling & Capability Fallbacks

- **Dark-Pattern Request:** Refuse the deceptive mechanism, cite regulatory/churn impact, and supply the transparent ethical alternative (clear trial reminder + symmetric cancel path).
- **No Telemetry / Static CLI Mode:** Audit pricing disclosures, `autocomplete` coverage, and consent symmetry statically; mark lift estimates and live SRM checks `[UNVERIFIED — requires production telemetry]`.

## Verification-Before-Completion

1. Confirm zero dark patterns (no pre-checked boxes, no confirmshaming, symmetric opt-out/cancel/consent-withdrawal, no fake urgency/proof, no guaranteed conversion claims).
2. Confirm full price, cadence, unit scaling, honest plan comparison, and renewal/trial terms appear before commit.
3. Confirm semantic `autocomplete` tokens, preserved user inputs on error, idempotent retry guards, and inline validation on checkout/signup forms.
4. Confirm A/B specs include primary OEC, guardrails, MDE/duration, randomization unit, and SRM check per `references/domains/frontend/conversion-ethics-and-experiments.md`.
