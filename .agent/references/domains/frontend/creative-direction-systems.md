# Creative Direction Systems — L3 Engineering Reference

> **Scope**: Frontend UI/UX direction, visual posture, composition rhythm, anti-slop governance, and brownfield brand continuity.  
> **Status**: Original MIT Tribunal-Kit Reference  
> **Companion Skills**: `ui-creative-direction-engineer`, `ui-design-director`, `ui-reasoning-engine`

---

## 1. Genre, Posture, and Macrostructure Selection

Before selecting palettes, fonts, or card radii, fix three orthogonal structural coordinates. Treating these as explicit decisions prevents converging on a generic SaaS layout by default.

| Coordinate | Definition | Example Options | Measurable Consequence |
| :--- | :--- | :--- | :--- |
| **Genre** | Product category and user mental model | Editorial publication, operational console, commerce storefront, developer tool, scientific workspace, marketing showcase | Dictates acceptable information density, chrome weight, and navigation paradigm |
| **Posture** | Emotional temperature and voice under stress | Restrained/clinical, authoritative/archival, energetic/tactile, warm/humanist, industrial/precision | Dictates contrast ratio floor, typographic personality, corner geometry, and motion damping |
| **Macrostructure** | Page-level spatial skeleton | Asymmetric split rail, single-column reading canvas, dense master-detail workbench, bento telemetry grid, stepped ledger, full-bleed chaptered scroll | Dictates grid column count, fold composition, scroll rhythm, and mobile collapse order |

### Selection Heuristics

1. Match **genre** to primary user frequency: daily operational tools favor high-density scannable grids (`12px–14px` body, compact rows, low chrome); infrequent discovery surfaces favor editorial pacing (`16px–18px` body, generous vertical breathing room, clear focal anchor).
2. Lock **posture** to the worst-case user state: billing failure alerts, medical dosing forms, and incident consoles must never adopt playful bounce physics or celebratory microcopy.
3. Choose **macrostructure** by content cardinality: homogeneous items suit repeating grids or tables; heterogeneous narrative beats suit chaptered vertical rhythm with alternating column ratios.

---

## 2. The Direction Gate (Measurable Visual Decisions)

Vague aesthetic adjectives ("clean", "modern", "sleek", "premium", "minimal", "bold") cannot be implemented consistently or verified objectively. The Direction Gate blocks code generation until every adjective is translated into a concrete, falsifiable parameter.

| Rejected Vague Prompt | Required Measurable Replacement |
| :--- | :--- |
| "Make it clean and spacious" | 8px spatial base unit; section vertical padding `clamp(3rem, 6vw, 6rem)`; max prose width `64ch`; card border `1px solid var(--border-subtle)` with zero drop shadow. |
| "Give it a modern editorial feel" | Display serif (optical sizing enabled) paired with neutral humanist sans at `1.25` modular ratio; tight display tracking `-0.025em`, body `leading-[1.6]`; hairline `1px` rules separating columns instead of filled boxes. |
| "Use a bold, confident palette" | Surface `#F6F5F1` (warm paper), ink `#161614` (`contrast > 15:1`), single saturated accent `#B83A1D` restricted to primary actions and active state indicators (`<= 5%` viewport area). |
| "Make it feel fast and crisp" | Transitions limited to `transform`/`opacity`; micro-feedback `120ms–160ms` `cubic-bezier(0.2, 0, 0, 1)`; zero layout-shifting hover expansions; skeleton heights locked to final content boxes. |
| "Keep it technical and trustworthy" | `tabular-nums` on every metric and table column; monospace reserved for IDs, hashes, and CLI tokens; explicit status semantics (`neutral`, `info`, `warn`, `danger`) with paired text labels, never color alone. |

### Gate Output Format (Compact Design Decision Record)

```yaml
direction_record:
  genre: operational-workbench
  posture: industrial-precision
  macrostructure: collapsible-rail + master-detail-pane
  typography: { display: "Space Grotesk", body: "Inter", mono: "JetBrains Mono", ratio: 1.125 }
  surface_polarity: dark-first (canvas #0F1115, elevated #161920, border #262B36)
  accent_budget: "single accent (#2DD4BF) <= 6% surface area; semantic reds/ambers alert-only"
  density: compact (row height 36px, cell pad 8px 12px)
  motion: damped-utility (150ms cubic-bezier(0.2, 0, 0, 1), instant on reduced-motion)
  preserved_brand_tokens: ["--brand-accent", "--font-sans", "logo mark"]
```

---

## 3. Two-Axis Exploration Protocol

When a greenfield brief is genuinely open-ended, avoid presenting three near-identical variations that differ only in hue. Explore along **two orthogonal structural axes** to produce distinct, defensible candidates:

- **Axis A — Visual Register**: e.g., *High-Contrast Utilitarian* (hairline borders, flat planes, high density) vs. *Soft Editorial* (tonal surface elevation, serif hierarchy, wide margins).
- **Axis B — Spatial Architecture**: e.g., *Persistent Left Navigation + Table* vs. *Top-Bar Focused Canvas + Progressive Drawers*.

Plotting 3–4 corners across these axes lets stakeholders critique **structure and ergonomics** before debating accent colors. Discard any axis combination that fails primary task legibility, accessibility contrast, or viewport responsiveness.

---

## 4. Anti-Slop Guardrails & Legitimate Contextual Exceptions

Default generative habits produce recognizable clichés. Treat each rule as a strong default **with explicit exceptions** when the product domain, existing brand, or user request genuinely requires it.

| Default Guardrail | Why It Usually Fails | Legitimate Contextual Exception |
| :--- | :--- | :--- |
| Avoid purple/violet gradients as primary UI theme | Over-indexed default unrelated to brand identity; hurts dark-mode text legibility | Existing brand identity explicitly owns violet/indigo, or the domain is a verified creative/audio/media product with calibrated contrast |
| Avoid symmetric hero + stock-card trio everywhere | Masks real product workflow; wastes above-the-fold space on decorative filler | High-level comparison marketing pages with exactly three genuine pricing/service tiers or three core product pillars |
| Avoid mesh gradients and blurred glowing orbs behind text | Lowers foreground/background luminance predictability; triggers GPU paint overhead | Purely atmospheric brand splash canvas where overlaid copy sits on a solid or high-opacity scrim meeting WCAG AA (`>= 4.5:1`) |
| Avoid wrapping every metric inside a shadowed bordered card | Creates "box soup" that hides hierarchy and inflates chrome ratio | Distinct interactive tiles that drag/reorder, navigate to separate detail views, or aggregate unrelated external data sources |
| Avoid uniform rounded-2xl corners on dense data tables | Wastes horizontal cell area and blurs tabular scanning alignment | Touch-first consumer mobile apps where generous hit targets and friendly posture match brand guidelines |
| Avoid generic buzzword filler ("Supercharge", "Seamless", "Next-Gen") | Communicates zero concrete capability and undermines user trust | Never an exception for body/UI microcopy; keep direct verbatim quotes only when supplied by the user |

---

## 5. Brownfield Brand Preservation

Redesigning an existing application is fundamentally different from greenfield art direction. Before altering visual language in an established codebase, inventory and lock what must survive:

1. **Token Extraction**: Read CSS custom properties, Tailwind theme extensions, Figma/design-token JSON, and computed styles. Distinguish *intentional brand tokens* (brand primary, logo lockup, domain-specific status colors) from *accidental drift* (hardcoded one-off hex codes, conflicting spacing values).
2. **Structural Contracts**: Preserve existing route URLs, form field `name`/`id` attributes, keyboard shortcuts, `data-testid` selectors, and established navigation muscle memory unless the user explicitly approves a migration.
3. **Evolution vs. Overhaul**: Document three explicit lists before editing:
   - **Keep**: Verified brand tokens, accessible component primitives, high-traffic workflow layouts.
   - **Refine**: Contrast defects, inconsistent spacing rhythm, weak hierarchy, duplicated utility overrides.
   - **Replace**: Broken responsive grids, inaccessible custom controls, obsolete decorative chrome.
4. **Coexistence Strategy**: On incremental migrations, scope new tokens under a versioned prefix or semantic layer (`--surface-canvas`, `--ink-primary`) that maps onto legacy variables rather than executing an unverified global search-and-replace.

---

## 6. Visual Hierarchy & Composition Rhythm

Hierarchy is the deliberate rationing of visual attention. When everything is bold, elevated, or accented, nothing leads the eye.

### Three-Lever Priority Model

Control emphasis using three independent levers rather than stacking all three on every element:

1. **Scale & Weight**: One dominant focal anchor per viewport region. Pair a `24px–32px` semi-bold section title with `14px` regular body; avoid intermediate sizes separated by only `1px–2px` (`14px` vs `15px` fails to signal hierarchy).
2. **Contrast & Value**: Primary ink (`contrast >= 7:1` where possible), secondary metadata (`>= 4.5:1`), structural dividers (low-contrast `1px` hairlines), inactive/disabled states (clearly dimmed without confusing them with readable body copy).
3. **Spatial Isolation (Proximity)**: Internal spacing within a grouped unit must stay strictly smaller than external spacing between sibling units (`gap-internal <= 0.5 * gap-external`). For example, a label-to-input gap of `6px` sits inside a field-to-field gap of `20px` and a section-to-section gap of `48px`.

### Composition Rhythm Checklist

- **Vertical Cadence**: Alternate dense informational bands with open breathing zones to prevent scroll fatigue on long pages.
- **Horizontal Alignment Axes**: Limit each viewport band to `2–3` shared vertical alignment edges (e.g., rail edge, content spine, right metadata edge). Floating elements misaligned by `4px–12px` read as accidental clutter.
- **Figure-Ground Separation**: Choose **one** primary depth mechanism per elevation level—either tonal surface step, hairline border, *or* subtle calibrated shadow. Stacking heavy border + thick shadow + bright fill adds visual noise. Retain a `1px solid transparent` (or explicit border) fallback on tonal surface cards so Windows High Contrast (`forced-colors: active`) preserves boundaries, and verify interactive inputs/controls clear WCAG 1.4.11 (`>= 3:1`).
- **Fold Discipline**: Above `1280x720` (and `390x844` on mobile), expose the primary identity/title, current context or value proposition, and at least the start of the actionable workspace or primary control without forcing blind scrolling.

## 6-Axis Structural Fingerprint & Material Deletion Test (Phase 6B Expansion — `P5B_06#08, #09`)

- **6-Axis Structural Fingerprint (`P5B_06#08`):** Before generating a layout, record its fingerprint across six axes (`Heading placement | Body composition | Divider language | Primary focal medium | Navigation posture | Elevation mechanism`). Compare across sibling pages or variants so repeated layouts never silently collapse into identical templates.
- **Material Inventory & Deletion / Competitor-Swap Tests (`P5B_06#09`):** List every *real* fact, metric, image, and copy block available before choosing a layout (never pad empty grids with invented cards). Run two quick checks: (1) **Deletion test** — if removing a decorative block harms neither comprehension nor brand recognition, drop it; (2) **Competitor-swap test** — if replacing the logo and headline makes the design indistinguishable from an unrelated competitor, strengthen domain-specific visual motifs, typography, or content sequencing.
