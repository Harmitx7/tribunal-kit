# Creative Direction Systems — L3 Engineering Reference

> **Scope**: Frontend posture, composition rhythm, Antialgorithm divergence, anti-slop governance, and brownfield brand continuity.  
> **Companion Skills**: `ui-creative-direction-engineer`, `ui-design-director`, `ui-reasoning-engine`

---

## 1. Genre, Posture, and Macrostructure Selection

Fix three structural coordinates before picking palettes, fonts, or radii so layouts never collapse into a generic SaaS template.

| Coordinate | Definition | Example Options | Consequence |
| :--- | :--- | :--- | :--- |
| **Genre** | Product category & mental model | Editorial, operational console, storefront, dev tool, scientific workspace, marketing | Sets density, chrome weight, nav model |
| **Posture** | Emotional tone under stress | Clinical, archival, tactile, warm/humanist, industrial/precision | Sets contrast floor, type tone, radii, motion damping |
| **Macrostructure** | Page-level spatial skeleton | Asymmetric split rail, reading canvas, master-detail workbench, bento telemetry, stepped ledger, chaptered scroll | Sets grid columns, fold composition, mobile collapse |

- Match **genre** to operator frequency (daily tools: `12–14px` compact; discovery: `16–18px` spacious).
- Lock **posture** to worst-case state (incident/billing/medical surfaces never use playful bounce physics).
- Pick **macrostructure** by content cardinality (homogeneous items → tables/grids; heterogeneous stories → alternating chaptered bands).

---

## 2. Antialgorithm Divergence Protocol

Apply strictly by `creativeDepth` under **T1 Safety > T2 Accessibility > T3 User/Brand Brief > T4 Functional Scope > T5 Repo Design System > T6 Creative Divergence > T7 Defaults**:

- **`none`** (bug/CSS fix, backend, logic-only, refactor, exact reference, DS maintenance): skip divergence.
- **`compact`** (open component or brand-constrained new surface): run steps 1–4 and 7–10 briefly.
- **`deep`** (new app, landing page, dashboard, workflow, major redesign): run all 10 steps:
  1. Detect genuinely open creative decisions.
  2. Extract explicit requirements and T1–T5 constraints.
  3. Name the **conventional first** design choice (e.g., centered hero + 3 cards, nested KPI boxes).
  4. Challenge generic or unsupported elements (do not discard patterns justified by usability).
  5. Explore ≥2 **structural alternatives** across hierarchy, navigation, spatial composition, interaction flow, or content presentation — color/font/shadow/radius swaps alone do not qualify.
  6. Ground every alternative in real product purpose, user pace, density, and content inventory.
  7. Select the strongest justified direction (retain conventional when best supported).
  8. Record key decisions in the DDR below.
  9. Implement via existing specialists (`ui-implementation-engineer`, `redesign-skill`, etc.).
  10. Validate rendered output when browser inspection is available (`[UNVERIFIED — requires browser check]` otherwise).

---

## 3. The Direction Gate (Measurable Visual Decisions)

Replace vague adjectives ("clean", "modern", "sleek", "premium", "bold") with falsifiable specs before coding:

| Rejected Prompt | Measurable Replacement |
| :--- | :--- |
| "Clean and spacious" | `8px` grid; `clamp(3rem,6vw,6rem)` padding; `64ch` prose; `1px solid var(--border-subtle)`, zero shadow |
| "Modern editorial" | Optical display serif + humanist sans (`1.25` ratio, `-0.025em` display, `1.6` body); `1px` hairlines |
| "Bold, confident palette" | Warm paper `#F6F5F1`, ink `#161614` (`>15:1`), single accent `#B83A1D` (`<=5%` viewport) |
| "Fast and crisp" | `transform`/`opacity` only; `120–160ms cubic-bezier(0.2,0,0,1)`; fixed skeleton heights |
| "Technical & trustworthy" | `tabular-nums` metrics; mono for IDs/hashes/CLI; status labels paired with color |

```yaml
direction_record:
  creative_mode: open/deep # or constrained/compact
  conventional_first: "sidebar + KPI card row + table"
  divergence_reason: "replaced box soup with split-rail triage queue + sticky detail drawer"
  genre: operational-workbench
  posture: industrial-precision
  macrostructure: collapsible-rail + master-detail-pane
  fingerprint: "left-title | master-detail | hairline | live-table | rail | tonal+1px"
  typography: { display: "Space Grotesk", body: "Inter", mono: "JetBrains Mono", ratio: 1.125 }
  surface_polarity: dark-first (#0F1115 / #161920 / #262B36)
  accent_budget: "single accent #2DD4BF <= 6%; semantic red/amber alert-only"
  density: compact (row 36px, pad 8px 12px)
  motion: damped-utility (150ms, instant on reduced-motion)
  preserved_brand_tokens: ["--brand-accent", "--font-sans", "logo mark"]
```

---

## 4. Two-Axis Exploration Protocol

For open greenfield briefs, plot candidates across two **orthogonal structural axes** instead of hue clones:

- **Axis A — Visual Register:** e.g., *High-Contrast Utilitarian* (hairlines, flat planes, high density) vs. *Soft Editorial* (tonal steps, serif hierarchy, wide margins).
- **Axis B — Spatial Architecture:** e.g., *Persistent Left Nav + Table* vs. *Top-Bar Focused Canvas + Drawers*.

Discard combinations that fail legibility, WCAG contrast, or responsive reflow.

---

## 5. Anti-Slop Guardrails & Contextual Exceptions

| Default Guardrail | Legitimate Contextual Exception |
| :--- | :--- |
| Avoid unmotivated purple/violet primary gradients | T3 explicit brand ownership, or calibrated creative/media domain (`allowBrandPurple`) |
| Avoid symmetric hero + stock-card trio | Comparison pages with exactly 3 genuine pricing tiers or pillars |
| Avoid blurred orbs/mesh gradients behind text | Atmospheric splash with solid/high-opacity scrim (`>=4.5:1`) |
| Avoid card-wrapping every metric ("box soup") | Distinct draggable, linked, or heterogeneous external tiles |
| Avoid `rounded-2xl` on dense data tables | Touch-first consumer mobile surfaces matching brand tone |
| Avoid buzzword filler ("Supercharge", "Seamless") | Never for UI copy; verbatim user-supplied quotes only |

---

## 6. Brownfield Brand Preservation

1. **Token Extraction:** Inspect CSS vars, Tailwind `@theme`, and design-token JSON; separate intentional brand tokens from one-off drift.
2. **Structural Contracts:** Preserve routes, form `name`/`id`, shortcuts, `data-testid`, and nav muscle memory unless approved to change.
3. **Keep / Refine / Replace:** List kept tokens/primitives, refined hierarchy/contrast defects, and replaced broken/inaccessible chrome before editing.
4. **Coexistence:** Map versioned semantic tokens (`--surface-canvas`, `--ink-primary`) onto legacy vars instead of risky global replace.

---

## 7. Hierarchy, Rhythm, Fingerprint & Deletion Tests

- **Three-Lever Emphasis:** (1) Scale/weight (one anchor per band; avoid `14px` vs `15px`); (2) Value/contrast (`>=7:1` primary, `>=4.5:1` meta, hairline dividers); (3) Proximity (`gap-internal <= 0.5 * gap-external`).
- **Rhythm & Fold:** Alternate dense/open bands; cap to `2–3` vertical alignment axes; pick one elevation lever per surface (keep `1px solid transparent` fallback for `forced-colors: active` and `>=3:1` control borders); show identity + primary control above `1280x720` and `390x844`.
- **6-Axis Structural Fingerprint (`P5B_06#08`):** Record `Heading | Body | Dividers | Focal Medium | Nav Posture | Elevation` to catch sibling template repetition.
- **Material Inventory, Deletion & Competitor-Swap Tests (`P5B_06#09`):** List only real content (never pad with invented cards). **Deletion test:** drop decorative blocks whose removal hurts neither clarity nor brand. **Competitor-swap test:** if swapping logo/headline makes the page generic, sharpen domain motifs, typography, or sequencing.
