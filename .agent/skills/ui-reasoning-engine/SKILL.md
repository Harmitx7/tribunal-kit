---
name: ui-reasoning-engine
description: 'Executes a structured product-to-implementation reasoning loop across user intent, product archetype, information architecture, interaction model, T1–T7 precedence, accessibility, and motion before emitting UI code.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - product-aware-heuristics
  - frontend-design
  - ui-design-director
  - better-colors
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'ui-reasoning'
  - 'reasoning-engine'
  - 'design-reasoning'
  - 'pre-ui-pipeline'
---

# UI Reasoning Engine — Product-to-Code Cognitive Design Loop

Prevents premature code generation by forcing explicit product, user, IA, accessibility, and design-system decisions *before* writing JSX/CSS. Scales reasoning depth proportionally so simple edits stay fast while complex screens get full architectural rigor.

## Precedence & Adaptive Depth

- **7-Tier Precedence:** **T1 Safety** (XSS/URL sanitization, no fabricated proof) > **T2 Accessibility** (WCAG 2.2 AA, keyboard, reduced-motion) > **T3 User/Brand Brief** > **T4 Functional Scope & Density** > **T5 Repo Design System** > **T6 Creative Direction** > **T7 Defaults.**
- **Adaptive Scaling:**
  - **Single-component / simple edit:** Run a compact 5-point check (Intent, Tokens T5, States, A11y T2, Motion) — do not bloat trivial fixes with 16 paragraphs.
  - **New page / multi-panel screen / product flow:** Execute the full 4-stage (16-step) reasoning pipeline below.
- **Do NOT activate when:** Working exclusively on backend/infra tasks or running read-only visual pixel-diff checks (`ui-visual-critic`).

## The 16-Step Reasoning Pipeline (4 Stages)

```text
Stage A (Product & User): 1. Intent → 2. Product Class → 3. User Expertise → 4. Primary Goals → 5. Frequency/Pace
Stage B (Structure & Flow): 6. Info Architecture → 7. Interaction Model → 8. Content Hierarchy → 9. Platform Constraints
Stage C (System & Craft):   10. Visual Mood → 11. Token System → 12. Component Decomposition → 13. Responsive Plan
Stage D (Resilience):       14. A11y Strategy → 15. Motion Strategy → 16. Implementation & State Matrix
```

### Stage A — Product & User Grounding (Steps 1–5)
1. **User Intent:** Analytical (compare/filter), operational (create/edit/triage), navigational (route/find), or persuasive/brand (evaluate/convert).
2. **Product Classification:** Route to `product-aware-heuristics` (`SaaS/Enterprise`, `DevTool`, `Analytics/Fintech`, `Marketing/Landing`, `AI Interface`, `E-commerce`).
3. **User Expertise & Context:** Expert daily operator (keyboard shortcuts, compact density) vs first-time/occasional visitor (clear defaults, inline guidance) vs constrained/assistive users.
4. **Primary User Goals:** Name the top 1–3 actions and minimize Fitts's Law travel distance/clicks for the primary action.
5. **Task Frequency & Pace:** High-frequency (`100+/day` → zero blocking animation, instant keyboard paths) vs low-frequency (`checkout/onboarding` → guardrails, reversible steps, plain-language microcopy).

### Stage B — Structure & Interaction (Steps 6–9)
6. **Information Architecture (IA):** Group related fields by proximity/region rather than boxing every field in nested cards.
7. **Interaction Model:** Select modal vs drawer vs inline disclosure vs tabs vs split pane based on whether the user needs surrounding page context while editing.
8. **Content Hierarchy:** Rank focal weight (`1. Primary KPI/Action → 2. Supporting Context → 3. Muted Metadata`).
9. **Platform Constraints:** Desktop precision vs mobile coarse touch (`44×44px` targets, bottom thumb reach) vs narrow split-pane embeds.

### Stage C — System & Layout (Steps 10–13)
10. **Visual Direction (T3/T4/T6):** Align with `DESIGN.md` / brand brief or pick a domain-grounded preset (`references/domains/frontend/creative-direction-systems.md`). Never force marketing mood onto dense admin tables.
11. **Token Selection (T5):** Inspect existing repo CSS variables / Tailwind `@theme` first; use semantic OKLCH tokens rather than raw hex.
12. **Component Architecture:** Separate headless primitives, styled domain components, and page compositions; reuse repo primitives before creating duplicates.
13. **Responsive Strategy:** Reflow layouts structurally (`@container` queries, CSS Grid `minmax`, `clamp()`, sticky table columns) rather than shrinking desktop pixel widths.

### Stage D — Resilience & Execution (Steps 14–16)
14. **Accessibility Strategy (T2):** Semantic landmarks/controls (`<button>`, `<table>`, `<label>`), `≥4.5:1` text / `≥3:1` UI contrast, `≥24×24px` targets, visible `:focus-visible`, keyboard nav, and `dir="rtl"` logical properties when i18n applies.
15. **Motion Strategy:** Purpose-justified transitions (`≤250ms` UI chrome), compositor-only (`transform`, `opacity`), zero animation on keyboard repeats, and `prefers-reduced-motion: reduce`.
16. **Implementation:** Complete typed markup covering **default, hover, focus-visible, active, disabled, loading, empty, and error** states — zero `// TODO` stubs or fabricated metrics.

## Trace Output Protocol

For multi-component or full-screen UI builds, record a concise collapsed trace before emitting implementation code:

```markdown
<details>
<summary>UI Reasoning Engine Trace</summary>

- **Intent & Category:** [e.g., Operational / B2B SaaS] | **User & Pace:** [Expert operator / High-frequency]
- **IA & Interaction:** [Grouping + inline drawer/tabs/modal choice + why]
- **Hierarchy & Platform:** [Primary → Secondary → Muted; Desktop + 375px mobile reflow]
- **Mood & Tokens:** [Preset + verified repo tokens / T3 exceptions]
- **A11y & Motion:** [Contrast/target/focus plan; reduced-motion + compositor-only rules]
- **States Covered:** [Default, Empty, Loading, Error, Success]

</details>
```

## Failure Handling & Verification

- **Brownfield / Ambiguous Repo:** Inspect existing routes, `package.json`, and CSS tokens *before* filling Steps 10–12; mark unconfirmed backend fields `[UNVERIFIED]`.
- **No Browser Fallback:** Verify semantic HTML, state coverage, token usage, and reduced-motion rules statically; flag live layout, contrast, and focus rendering `[UNVERIFIED — requires browser check]`.
- **Verify:** Every design choice in code traces back to a stated user goal and T1–T7 tier, with zero ungrounded library imports or contradictory aesthetics.
