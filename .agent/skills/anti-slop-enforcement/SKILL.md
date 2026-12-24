---
name: anti-slop-enforcement
description: 'Detects and blocks generic AI UI patterns using Liveliness Dials (Energy/Rhythm/Motion 1–3), Hard Gates, and Purpose-Gates governed by T1–T7 precedence.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - ui-reasoning-engine
  - better-colors
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'anti-slop'
  - 'slop-audit'
  - 'purpose-gates'
  - 'hard-gates'
  - 'liveliness-dials'
---

# Anti-Slop Enforcement — Intentionality Gates for UI Engineering

Rejects unmotivated visual defaults while protecting explicit brand truth, accessibility, and operational utility.

## Precedence (T1–T7) — When Exceptions Beat Defaults

Apply gates strictly *below* higher tiers:

- **T1 Safety > T2 Accessibility (WCAG 2.2 AA, reduced-motion, contrast) > T3 Explicit Brand/User Brief > T4 Functional Scope & Density > T5 Existing Design System Tokens > T6 Creative Direction > T7 Anti-Slop Defaults.**
- Example exceptions:
  - A purple/violet primary palette **passes** when explicitly specified by the user or existing brand identity (T3).
  - High visual density and uniform grids **pass** in enterprise tables, terminals, and trading dashboards (T4).
  - Opaque fallback surfaces **replace** translucent blur whenever contrast drops below `4.5:1` or `prefers-reduced-transparency: reduce` is active (T2).

## Activation Boundaries

- **Activate when:** Auditing UI code/designs for generic AI tropes, setting pre-generation intentionality dials, or gating visual flourishes (glass, gradients, bento layouts, heavy shadows).
- **Do NOT activate when:** Refactoring pure backend logic, database schemas, or non-UI CLI tooling; or overriding a verified T3 brand specification without asking.

## 1. Liveliness Dials (Declare Before Writing UI Code)

State all three dials explicitly in one line (e.g., `ENERGY=1 RHYTHM=1 MOTION=1` for an enterprise billing table; `ENERGY=2 RHYTHM=2 MOTION=2` for a developer tool launch page):

| Dial | `1` (Restrained) | `2` (Confident) | `3` (Expressive) |
| :--- | :--- | :--- | :--- |
| **ENERGY** | Calm, muted neutrals, hairline hierarchy (B2B SaaS, regulated dashboards, docs). | Focused single accent, clear value jumps (dev tools, modern product marketing). | High-contrast palette, oversized focal moments (editorial campaigns, consumer hype). |
| **RHYTHM** | Uniform alignment, predictable columns, scannable rows (forms, admin panels, data tables). | Syncopated cadence, asymmetric 7/5 or 8/4 splits, deliberate overlap (landing pages, showcases). | Broken grid, poster-like tension, brutalist offsets (art/event micros — never dense forms). |
| **MOTION** | Static or CSS hover/focus only (high-frequency tools, keyboard workflows). | Subtle state transitions and origin-aware popovers, ≤250 ms (product UI). | Scroll-linked choreography or spring physics with reduced-motion fallback (storytelling pages). |

**Misalignment check:** Reject `ENERGY=3` or `RHYTHM=3` on dense data workflows, and reject `MOTION=3` on controls triggered 100+ times/day (command palettes, table row focus).

## 2. Hard Gates (Block Unless T1–T5 Exception Cited)

1. **Default Purple/Violet Tech Cliché:** Unprompted `#8B5CF6`, `violet-500`, `indigo-500`, or purple-to-blue mesh gradients used solely to signal "AI/modern SaaS." Cite T3 brand brief if kept.
2. **Fabricated Proof & Fake Data:** Invented metrics (`"10,000+ teams"`, `"4.9★"`, synthetic testimonials, dummy revenue deltas) presented as real product facts. Use verified inputs, neutral placeholders clearly labeled `[SAMPLE]`, or omit the slot.
3. **Card-in-Card Mud:** Nesting bordered/filled cards inside identically tinted cards without lightness step (`ΔL ≥ 0.02–0.04` in OKLCH), hairline contrast, or spacing separation. Flatten inner groups with spacing or a single divider rule.
4. **Raw Hex Hacks:** Hardcoding arbitrary `#rrggbb` values when semantic CSS variables or Tailwind tokens (`var(--surface-1)`, `oklch(...)`) exist. Exception: external SVG brand marks or third-party chart palettes.
5. **Unrequested Truncation & Dead Chrome:** Empty decorative pills, non-interactive cards mimicking buttons, or `// TODO` stubs in shipped UI.

## 3. Purpose-Gates (Permit Only With a One-Line Functional Reason)

Write the reason *before* emitting CSS/markup. If you cannot justify it functionally, omit it.

1. **Glassmorphism (`backdrop-filter: blur`):** State *why* context beneath must remain legible (e.g., `"Sticky nav over scrolling media needs spatial continuity"`). Pair with an opaque fallback for contrast and `prefers-reduced-transparency`.
2. **Gradients:** State *why* a flat surface step is insufficient (e.g., `"Scrim darkens lower-third photography so white headline clears 4.5:1"`). Avoid decorative multi-stop blobs.
3. **Bento Grids:** State *why* items have unequal information weight requiring asymmetric spans (e.g., `"Live chart requires 2× width relative to scalar KPI tiles"`). Otherwise use an even grid or list.
4. **Heavy Shadows (`blur ≥ 20px`):** State the z-index elevation tier (e.g., `"Modal dialog at layer 4 over dimmed scrim"`). In dark mode, prefer `1px` surface hairlines + lightness stepping over wide dark shadows.
5. **Ambient Looping Motion:** State the active asynchronous condition communicated (e.g., `"Pulse marks active SSE stream"`). Static badges must not pulse.

## Failure Handling & Capability-Aware Fallbacks

- **No Browser / Text-Only / CLI Environment:** Run static token, class, and markup checks only. Mark rendered contrast, shadow perception, and visual crowding as `[UNVERIFIED — requires rendered viewport]` instead of claiming visual pass.
- **Ambiguous Brand Brief:** Default to `ENERGY=1–2, RHYTHM=1, MOTION=1` with a neutral tinted palette and single domain-appropriate accent; document the assumption so the user can override (T3).
- **Dense Brownfield Repo:** Preserve existing design tokens and layout contracts (T5); flag slop only in changed files or explicitly scoped surfaces.

## Verification Criteria

Before closing an anti-slop review or build:
- Confirm all three Liveliness Dials are declared and match the product category (T4).
- Confirm 0 unexcepted Hard Gate violations remain in modified files (cite T1–T5 tier for any intentional exception).
- Confirm every glass, gradient, bento, or `blur ≥ 20px` usage has an adjacent one-line functional purpose.
- Confirm any claim about contrast or visual balance states `[OBSERVED]` (computed/rendered) vs `[INFERRED]` (static CSS).

See `references/domains/frontend/creative-direction-systems.md` for deeper domain-preset pairings.

## Three-Mode Slop Severity Triage (Phase 6B Expansion — `P5B_06#22`)

Match intervention intensity to actual defect severity instead of blindly rewriting clean existing UIs:
- **Heavy Cliché / Generic:** Full directional reset — replace unmotivated gradients, template hero splits, and nested cards with a concrete domain macrostructure.
- **Moderate Clutter:** Targeted structural subtraction — trim duplicate chrome, collapse redundant borders/shadows, normalize spacing & type hierarchy.
- **Restraint / Polish:** Preserve working layout and brand truth; refine optical alignment, typographic color, focus states, and state feedback without churning stable code.
