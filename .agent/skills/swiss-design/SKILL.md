---
name: swiss-design
description: 'Builds International Typographic Style interfaces anchored by 12-column grids, 1px hairline rules, neo-grotesque typography, asymmetric left-aligned axes, and tabular section numbering.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - typeset
  - baseline-ui
  - better-ui
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'swiss-design'
  - 'international-typographic'
  - 'swiss-grid'
  - 'editorial-grid'
---

# Swiss Design — International Typographic Grid Precision

Translates Swiss Modernist discipline — mathematical grids, crisp hairline rules, strong grotesque typography, and objective clarity — into responsive, accessible web layouts.

## Precedence & Non-Activation

- **Precedence:** T2 Accessibility (`≥4.5:1` text contrast, visible focus rings, logical DOM/tab order matching visual columns, responsive single-column mobile reflow) and T3 Brand Identity override rigid grid orthodoxy.
- **Do NOT activate when:** The brief calls for soft rounded consumer luxury (`soft-skill`), Apple-like translucent depth (`apple-design`), or playful organic illustration systems.

## 4 Swiss Design Pillars

1. **Strict 12-Column Grid & 1px Hairline Architecture**
   - Anchor every section and module cleanly to explicit CSS Grid tracks (`grid-template-columns: repeat(12, minmax(0, 1fr))` on desktop, collapsing cleanly to 4/1 columns on smaller viewports).
   - Separate regions with crisp `1px solid` rules (`oklch(0 0 0 / 0.14)` light, `oklch(1 0 0 / 0.16)` dark) or collapsed `1px` grid gaps (`background: var(--border-rule); gap: 1px;`) instead of soft drop shadows.

2. **High-Contrast Neo-Grotesque Typography**
   - Pair neutral grotesque sans-serifs (`Inter`, `Geist`, `Helvetica Neue`, `Arial`, `system-ui`) across disciplined scale jumps: display headlines (`clamp(2.25rem, 5vw, 4.5rem)`, weight `700`, `letter-spacing: -0.03em`, `line-height: 0.98–1.05`) over flush-left, rag-right body copy (`text-align: left`, `55–65ch` max measure, `line-height: 1.5`).
   - Avoid justified web body prose (`text-align: justify`) which creates uneven rivers without hyphenation engines.

3. **Asymmetric Flush-Left Structural Axes**
   - Reject default centered marketing stacks; align headings, rules, and content to a commanding left vertical axis (e.g., 4-column index label rail + 8-column primary content track) with intentional negative space balancing visual weight.

4. **Mathematical Index & Tabular Metadata**
   - Use crisp uppercase metadata markers (`01 // ARCHITECTURE`, `SEC. 02`) with `letter-spacing: 0.08em`, `font-size: 0.75rem`, and `font-variant-numeric: tabular-nums` so columns and indices lock vertically.

## Failure Handling & Verification

- **Narrow Viewports (`≤640px`):** Collapse multi-column grid tracks gracefully (`grid-cols-1`) and remove rigid horizontal hairline dividers that trap text inside cramped cells.
- **No Browser Fallback:** Verify CSS grid tracks, `tabular-nums`, flush-left alignment, and contrast tokens statically; mark visual optical balance `[UNVERIFIED — requires rendered viewport]`.
- **Verify:** Logical DOM order matches reading flow across grid columns, hairline borders do not obscure `:focus-visible` outlines, and body prose stays legible (`≥4.5:1`).
