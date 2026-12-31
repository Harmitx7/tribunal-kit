---
name: ui-design-director
description: 'Formulates bespoke art direction, visual theme presets, and authoritative Design Decision Records (DDR) prior to frontend implementation. Translates product category, user persona, and brand attributes into structured OKLCH palettes, spatial formulas, typography hierarchies, and strict anti-slop exclusions.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - frontend-design
  - better-colors
  - better-ui
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  productCategory: 'string'
  brandAttributes: 'array'
  targetAudience: 'string'
outputs:
  designDecisionRecord: 'object'
  artDirectionSpecs: 'object'
  antiSlopExclusions: 'array'
trigger:
  - 'design-director'
  - 'art-direction'
  - 'visual-direction'
  - 'formulate-ddr'
---

# UI Design Director — Bespoke Art Direction & DDR Formulation

Establishes an enforceable Design Decision Record (DDR) before UI engineering begins so downstream builders align on archetype, tokens, geometry, typography, and explicit exclusions.

## Mandatory Pre-Flight Context Inspection

Before issuing art direction or formulating a Design Decision Record, inspect these 5 critical parameters under **T1 Safety > T2 Accessibility > T3 Brand Brief > T4 Functional Scope > T5 Repo Tokens > T6 Art Direction**:

1. **Product Category & Archetype (T4):** Map product domain (`DEV_TOOL`, `B2B_SAAS`, `FINTECH`, `CONSUMER_MOBILE`, `DATA_DENSE`, `EDITORIAL`) to an appropriate visual preset (`TECHNICAL_UTILITARIAN`, `MODERN_PRODUCT_CRAFT`, `DENSE_ANALYTICAL`, `MINIMAL_EDITORIAL`, `SOFT_APPROACHABLE`).
2. **Audience Cognitive Load:** Calibrate information density, scan speed, keyboard reliance, and visual contrast to actual operator/consumer expertise.
3. **Contrast & Compliance Floor (T2):** Enforce WCAG 2.2 AA (`≥4.5:1` text, `≥3:1` UI controls, `ΔL ≥ 0.45` OKLCH heuristic check) and `prefers-reduced-motion` before aesthetic flourishes.
4. **Brand Truth vs Anti-Slop Boundaries (T3 vs T6):** Honor explicit user/brand colors (T3); otherwise ban default AI clichés (unmotivated purple mesh gradients, non-concentric radii, empty centered cards, floating blobs).
5. **Architectural Target (T5):** Inspect the repository first (`package.json`, `globals.css`, Tailwind v4 `@theme` / CSS variables) so the DDR targets the real styling architecture.

## Activation Boundaries

- **Activate when:** Starting a new frontend product/feature, redesigning major UI flows, or locking visual tokens and constraints in a DDR before implementation.
- **DO NOT activate when:** Fixing isolated CSS alignment bugs, editing microcopy typos, or running headless browser test suites (`playwright-best-practices` / `ui-browser-verification-engineer`).

## Multi-Pass Art Direction Protocol

| Pass | Phase | Core Action | Observable Target |
| :--- | :--- | :--- | :--- |
| **Pass 1** | **Category & Repo Mapping** | Inspect existing repo tokens (if brownfield) and select visual archetype + polarity. | Visual Preset Key |
| **Pass 2** | **OKLCH Palette Strategy** | Derive surface ladder (`surface-0..3`), text hierarchy, semantic states, and primary accent. | OKLCH Color Tokens |
| **Pass 3** | **Spatial & Radius Geometry** | Lock `8px` base grid, concentric radii (`R_o = R_i + P`), and dark/light elevation rules. | Spatial Geometry Spec |
| **Pass 4** | **Anti-Slop Vetting** | Cross-check decisions against AI tropes and T3/T4 exceptions. | Anti-Slop Exclusion List |
| **Pass 5** | **DDR Synthesis & Seal** | Emit concise, implementable Design Decision Record (markdown or JSON). | Authoritative DDR Artifact |

## Technical Architecture & Direction Recipes

### 1. Art Direction Engine Lookup (Capability-Aware)

Check whether `src/design_intelligence/art_direction_engine.js` exists in the active workspace before requiring it; otherwise apply the preset table below directly:

| Category | Preset Key | Surface-0 (Dark / Light) | Primary Accent Example |
| :--- | :--- | :--- | :--- |
| `DEV_TOOL` | `TECHNICAL_UTILITARIAN` | `oklch(0.12 0.01 260)` / `oklch(0.98 0.004 250)` | Emerald `oklch(0.72 0.16 150)` |
| `DATA_DENSE` / `FINTECH` | `DENSE_ANALYTICAL` | `oklch(0.14 0.01 250)` / `oklch(0.99 0.002 250)` | Cerulean `oklch(0.58 0.17 240)` |
| `B2B_SAAS` | `MODERN_PRODUCT_CRAFT` | `oklch(0.15 0.012 255)` / `oklch(0.985 0.004 250)` | Cobalt `oklch(0.56 0.19 255)` |
| `CONSUMER_MOBILE` / `EDITORIAL` | `MINIMAL_EDITORIAL` / `SOFT_APPROACHABLE` | `oklch(0.16 0.01 50)` / `oklch(0.975 0.006 80)` | Terracotta `oklch(0.62 0.18 35)` |

See `references/domains/frontend/creative-direction-systems.md` for full preset rules and density/typography pairings.

### 2. Design Decision Record (DDR) Schema

```markdown
# Design Decision Record (DDR): [Feature / Product Name]

- **Visual Direction:** TECHNICAL_UTILITARIAN | MODERN_PRODUCT_CRAFT | DENSE_ANALYTICAL | MINIMAL_EDITORIAL | SOFT_APPROACHABLE
- **Creative Mode & Divergence:** `open|constrained / deep|compact` | **Conventional First Choice:** [default named] | **Challenge / Retention Rationale:** [why diverged or retained]
- **6-Axis Fingerprint:** `Heading | Body | Dividers | Focal Medium | Nav Posture | Elevation`
- **Core Intent:** [e.g., High scannability, keyboard speed, zero cognitive fatigue]
- **Color Architecture (OKLCH):**
  - `--surface-0`: `oklch(...)` (base canvas)
  - `--surface-1`: `oklch(...)` (card/panel; `ΔL ~0.03–0.04`)
  - `--text-primary`: `oklch(...)` (`ΔL ≥ 0.45`, WCAG `≥4.5:1`)
  - `--accent-primary`: `oklch(...)` (single domain-grounded accent or T3 brand color)
- **Spatial Geometry:**
  - Base Unit: `8px` (`4px` micro-step)
  - Container Radius ($R_o$): `16px`, Child Padding ($P$): `12px`, Inner Radius ($R_i$): `max(0, R_o - P) = 4px`
- **Anti-Slop Exclusions (Unless T3-Mandated):**
  - BANNED: Unprompted purple/violet primary brand accents or mesh blobs.
  - BANNED: `transition: all` or `scale(0)` entrances.
  - BANNED: Unbordered dark-mode elevated cards without `1px` surface hairlines.
```

## Failure Handling & Verification

- **Missing Engine Script / Static CLI Mode:** Formulate the DDR directly from inspected repo tokens and the preset table; never fabricate script outputs.
- **Brownfield Repo:** Reconcile new DDR tokens with existing `@theme` / CSS variables so migration does not break existing screens.

## Tribunal Verification & Guardrails

### Verification-Before-Completion

1. Confirm the DDR defines mathematical concentric radii ($R_o = R_i + P$).
2. Confirm primary text vs surface tokens clear `ΔL ≥ 0.45` and WCAG `≥4.5:1` (`[OBSERVED]` if computed, `[INFERRED]` if static OKLCH estimation).
3. Confirm at least 3 explicit, domain-relevant anti-slop exclusions (with T3 exceptions noted if applicable).
