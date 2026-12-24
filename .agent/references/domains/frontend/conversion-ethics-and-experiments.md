# Conversion Ethics & Experimentation — L3 Engineering Reference

> **Scope**: Transparent pricing anatomy, friction reduction, ethical persuasion boundaries, hard dark-pattern bans (FTC/GDPR alignment), and rigorous A/B experiment design.  
> **Status**: Original MIT Tribunal-Kit Reference  
> **Companion Skills**: `ui-conversion-psychology`, `pricing-page`, `ui-content-and-microcopy-designer`

---

## 1. Transparent Pricing Anatomy

Trust converts more sustainably than ambiguity. Users should understand the full commitment **before** entering payment credentials or creating an account.

### Required Disclosure Elements

| Component | Transparent Standard | Defect to Reject |
| :--- | :--- | :--- |
| **Total Cost Early** | Display final recurring or one-time total—including mandatory fees, taxes/VAT status, and per-seat minimums—on the plan card and before checkout submit | Drip pricing (adding setup fees, service surcharges, or minimum seat floors only on the final payment step) |
| **Billing Cadence Clarity** | Pair annualized savings honestly: `"$24/mo billed annually ($288/year)"` alongside monthly toggle price `"$30/mo billed monthly"` | Giant `"$24"` headline with faint `9px` `"billed annually"` footnote hidden in low-contrast gray |
| **Unit Economics** | State exactly what scales price (seat, active workspace, GB, API call) plus overage behavior (`hard cap` vs `metered rate`) | Undefined `"Fair usage"` limits that surprise teams with mid-cycle suspension or uncapped invoices |
| **Trial & Renewal Terms** | Specify exact trial length, whether a card is required upfront, renewal date/price, and cancellation path directly adjacent to the CTA | Auto-converting trial with buried opt-out clause or surprise full-year charge |
| **Plan Comparison Honesty** | Highlight genuine differences (SLA, SSO, retention, quotas) with equal-weight readable typography | Artificial crippled base tier designed solely to push users blindly to the middle decoy |

### Accessible Plan Summary Pattern

```html
<article class="plan-card" aria-labelledby="plan-team-title">
  <h3 id="plan-team-title">Team</h3>
  <p class="plan-price">
    <span class="tabular-nums">$24</span>
    <span class="plan-unit">per seat / month</span>
  </p>
  <p class="plan-billing-note">Billed annually ($288/seat/year). Cancel anytime before renewal.</p>
  <p class="plan-fees">Excludes applicable VAT/sales tax, calculated before final payment.</p>
  <a href="/signup?plan=team&cycle=annual" class="cta-primary">Start 14-day free trial</a>
  <p class="plan-card-meta">No credit card required · Converts only if you add billing.</p>
</article>
```

---

## 2. Friction Reduction (Legitimate Conversion Optimization)

Remove accidental effort without eroding informed consent.

1. **Guest Checkout & Deferred Account Creation**: Never force mandatory registration before a user can complete a single purchase or inspect shipping/tax totals. Offer optional post-purchase account saving.
2. **Inline Validation & Resilient Error Recovery**: Validate email, postal code, and card format after field blur or submit, showing actionable recovery copy (`"Enter a 5-digit ZIP code"` instead of `"Invalid input"`) linked via `aria-describedby` / `role="alert"`. **Always preserve user-entered values on validation or payment error**, and guard payment retries with idempotency keys and pending-submit locks to prevent duplicate charges.
3. **Standard HTML `autocomplete` Tokens**: Reduce mobile typing errors with explicit semantic tokens: `name`, `email`, `tel`, `street-address`, `address-level2`, `postal-code`, `country`, `cc-number`, `cc-exp`, `cc-csc`, `one-time-code`.
4. **Progressive Disclosure**: Show required checkout fields immediately; tuck optional company VAT ID, promo code, or secondary delivery instructions behind clean disclosure toggles (`aria-expanded`).
5. **Single Primary Action per Decision Point**: Keep form submit button labels specific and outcome-oriented (`"Pay $288.00"` or `"Create workspace"`), never vague (`"Continue"`, `"Submit"`).
6. **Cart / Draft State Persistence**: Preserve entered configuration when navigating back to adjust plan seats or billing cadence.

---

## 3. Hard Dark-Pattern Bans (FTC, EU DSA & GDPR Alignment)

Deceptive design exposes products to regulatory enforcement (e.g., FTC negative-option / click-to-cancel principles, GDPR Art. 7 freely given consent, EU Digital Services Act manipulative-interface bans) and long-term churn. These rules are **non-negotiable hard gates**.

| Banned Pattern | Description | Required Ethical Replacement |
| :--- | :--- | :--- |
| **Asymmetric Cancel / Opt-Out ("Roach Motel")** | Easy 1-click signup paired with phone-call/support-ticket-only cancellation, or giant bright `"Accept All"` beside hidden muted `"Manage"` | **Symmetric Prominence**: Cancellation and cookie-reject controls match the visibility, size, contrast, and click depth of signup/accept controls |
| **Pre-Checked Consent / Add-Ons ("Sneak into Basket")** | Pre-selecting marketing opt-in checkboxes, warranties, donations, or paid add-ons | All optional consents and add-ons default to **unchecked (`false`)**; affirmative opt-in required |
| **Confirmshaming** | Guilt-inducing decline labels (`"No thanks, I prefer losing revenue"`, `"I don't care about security"`) | Neutral, respectful decline labels (`"No thanks"`, `"Continue without add-on"`, `"Stay on Free plan"`) |
| **Fake Urgency / Scarcity / Social Proof** | Hardcoded countdown timers that reset on reload, fabricated `"Only 2 left!"` badges, synthetic `"47 people viewing now"` toasts | Show urgency/scarcity **exclusively** when backed by real, verifiable server inventory or genuine expiration timestamps |
| **Misdirection / Forced Continuity** | Styling a destructive or paid upsell button to mimic `"Next"` or `"Dismiss"`; silently raising renewal prices without advance notice | Visually distinct semantic styling, explicit price on commit button, and advance renewal reminders |
| **Obstruction of Privacy Settings & Withdrawal** | Deeply nested toggles requiring per-vendor opt-out clicks, no single `"Reject all"` action, or making consent withdrawal harder than opt-in | Equal-effort top-level `"Accept all"` / `"Reject non-essential"` / `"Customize"` actions plus a persistent, 1-click-accessible preference control for **consent withdrawal** (GDPR Art. 7(3)) |
| **Guaranteed Conversion Claims & Manipulative Persuasion** | Promising guaranteed lift percentages (`"guarantees +30% conversion"`) or exploiting cognitive biases with deceptive framing | Frame UX changes as testable hypotheses verified through guarded A/B experiments; persuade only via verifiable truth |

### Legitimate Ethical Persuasion Techniques

Persuasion is ethical when it **reduces uncertainty using verifiable truth**:
- Real customer logos/quotes used with documented permission and accurate attribution.
- Transparent money-back guarantees, SLA commitments, or security audit summaries linked to verifiable documentation.
- Clear defaults **only** for reversible, non-financial ergonomic preferences (e.g., user's detected timezone or currency display, easily changeable).
- Honest progress indicators (`"Step 2 of 3: Shipping"`) that reduce abandonment anxiety without fabricating skipped steps.

---

## 4. A/B Experiment Design & Statistical Rigor

Never ship persuasion or pricing hypotheses on anecdote alone, and never trust an unguarded conversion lift.

### Pre-Registration Checklist

Before launching an experiment, write down five fixed parameters:

1. **Primary Metric (Single OEC)**: One unambiguous Overall Evaluation Criterion tied to business value (e.g., `paid_activation_within_14d`, *not* vanity button click rate).
2. **Guardrail Metrics (Do-No-Harm Floors)**: Track downstream quality and trust signals that must not regress:
   - Cancellation / refund rate (30-day)
   - Support ticket volume per 1,000 signups
   - Checkout error rate & Core Web Vitals (`INP`, `LCP`)
   - Unsubscribe / spam-report rate
3. **Minimum Detectable Effect (MDE) & Sample Size**: Calculate required sample size `n` per variant *before* launch from baseline conversion `p0`, significance level (`α = 0.05` typical), power (`1 - β = 0.80` typical), and the smallest business-meaningful lift. Run at least 1–2 full weekly business cycles to capture weekday/weekend mix.
4. **Randomization Unit**: Match unit to exposure & interference (e.g., `user_id` or `account_id` for logged-in pricing/checkout—never individual pageview, which splits one buyer across two conflicting prices!).
5. **Kill Criteria**: Define hard abort thresholds (e.g., `> 1%` payment error spike or SRM failure) before traffic ramps.

### Sample Ratio Mismatch (SRM) Check

If traffic is allocated `50/50`, verify observed counts `(O_control, O_treatment)` against expected `(E_control, E_treatment)` using a chi-square goodness-of-fit test **before** reading conversion rates. An SRM (`p < 0.001`) proves broken bucketing, bot skew, redirect latency drops, or variant crashes—invalidate the experiment result until the root cause is fixed.

```ts
/** 1-df chi-square SRM check for 2-variant split (default 50/50). */
export function checkSampleRatioMismatch(
  controlUsers: number,
  treatmentUsers: number,
  expectedControlShare = 0.5,
): { chiSquare: number; srmDetected: boolean } {
  const total = controlUsers + treatmentUsers;
  if (total <= 0) return { chiSquare: 0, srmDetected: false };
  const expC = total * expectedControlShare;
  const expT = total * (1 - expectedControlShare);
  const chiSquare =
    ((controlUsers - expC) ** 2) / expC +
    ((treatmentUsers - expT) ** 2) / expT;
  // Critical value for p = 0.001 with df = 1 is 10.8276
  return { chiSquare, srmDetected: chiSquare > 10.8276 };
}
```

### Novelty & Peeking Hazards

- **No Early Peeking**: Checking p-values daily and stopping the moment `p < 0.05` dramatically inflates false positive rates (`> 20%–30%` instead of `5%`). Wait until the pre-calculated sample horizon completes—or use valid sequential testing (e.g., always-valid confidence sequences / alpha-spending).
- **Novelty & Primacy Effects**: Existing users may click a shiny redesign out of curiosity (temporary lift) or stumble over moved controls (temporary drop). Segment results by **new vs. returning users** and watch stabilization after week 1.
- **Multiple Comparisons**: Testing 5 variants × 4 metrics produces spurious winners by chance. Apply Bonferroni/Benjamini-Hochberg correction or designate exactly one primary metric.

## Causal Optimization Order, Leverage Triage & Ethical Onboarding (Phase 6B Expansion — `P5B_06#16–#18`)

- **Causal Priority (`P5B_06#16`):** Fix conversion bottlenecks strictly in order **Message** (5-second clarity of who it is for and what it does) → **Offer** (transparent pricing, risk reversal, clear scope) → **Proof** (verifiable evidence, real demos, honest limits) → **Friction** (form fields, guest checkout, inline recovery). Place high-friction commitments *after* value clarity — never disguise missing value with urgency banners.
- **ICE + High-Leverage Experiment Screen (`P5B_06#17`):** Rank candidate experiments by Impact/Confidence/Ease while screening out low-signal cosmetic button-color tweaks. On low-traffic products lacking statistical power for rapid A/B splits, ship reversible small bets with qualitative observation and guardrail monitoring instead of running underpowered tests for months.
- **Value-Before-Commitment Onboarding (`P5B_06#18`):** Deliver the user's first core outcome before requesting invasive account permissions, billing cards, or social invites. Never build retention loops around artificial lock-in, obstructed data export, or streak guilt; keep unsubscribe, export, and cancel paths straightforward and reversible.
