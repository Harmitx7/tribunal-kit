# Advanced Grid Architecture, Editorial Rhythm & OpenType Typography (L3 Reference)

> **Scope:** Deep on-demand reference for `ui-layout-and-composition-engineer`, `ui-typography-specialist`, `better-typography`, `typeset`, and `swiss-design`. Original Tribunal-kit technical prose (MIT).

## 1. Modular, Compound & Editorial Grid Systems

Choose grid architecture from content rhythm — never force every page into equal 3-column card rows:

- **12-Column Symmetric Grid:** General application shells and marketing layouts needing flexible `8+4`, `7+5`, or `4+4+4` spans.
- **Compound Grids (e.g., `3+4` overlaid or `12` with `2/3/4` internal beats):** Editorial magazines, portfolios, and long-form essays where asymmetric spans create visual tension while maintaining shared vertical baselines.
- **Intrinsic Auto-Fit Grids:** Catalogs, media walls, and dashboards where item count varies dynamically (`grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr))`).
- **Subgrid Alignment (`grid-template-rows: subgrid`):** Card matrices where titles, metadata, and CTA buttons must align horizontally across siblings regardless of headline length. Always keep `min-width: 0` on text-bearing grid/flex children to prevent overflow.

```css
.editorial-layout {
  display: grid;
  grid-template-columns: minmax(1rem, 1fr) minmax(0, 68ch) minmax(0, 18rem) minmax(1rem, 1fr);
  column-gap: clamp(1rem, 2.5vw, 2.5rem);
}
.editorial-main { grid-column: 2; }
.editorial-aside { grid-column: 3; }

@media (max-width: 60rem) {
  .editorial-layout { grid-template-columns: minmax(1rem, 1fr) minmax(0, 1fr) minmax(1rem, 1fr); }
  .editorial-main, .editorial-aside { grid-column: 2; }
}
```

## 2. Optical Balance, Negative Space & Intentional Asymmetry

- **Geometric center != optical center:** Triangles, play icons, and circular avatars inside square buttons often look shifted right/left; apply `1–2px` optical nudge when visually justified without altering layout boxes.
- **Vertical padding asymmetry:** Cards and pills frequently feel bottom-heavy when top and bottom padding are identical over lowercase-heavy type; verify against descender height.
- **Negative space as structural grouping (Gestalt proximity):** As a contextual design heuristic (not a rigid formula), external section spacing should perceptibly exceed internal element spacing (e.g., `sectionGap > cardGap > inlineGap`).
- **Controlled Density Tiers:**
  - *Sparse / Editorial:* Generous margins, `60–72ch` line measure, `1.55–1.7` line-height, 1.25–1.414 type ratio.
  - *Standard / SaaS:* Balanced whitespace, `1.20–1.25` type ratio, `1.45–1.55` body line-height.
  - *Dense / Enterprise Ops:* Tight `4px/8px` spacing beats, `1.125–1.2` type ratio, `1.3–1.4` table row line-height, `tabular-nums`, sticky headers, explicit horizontal scroll containers.

## 3. Variable Font Axes & Optical Sizing

When verified variable fonts are loaded (`font-weight: 100 900`), leverage functional axes instead of synthetic faux bold/italic:

- **`wght` (Weight):** Use small weight shifts (`+20` to `+40`) to equalize perceived stroke thickness between light and dark modes (white text on dark grounds blooms visually and benefits from slightly lighter weight, e.g., `380` vs `400`).
- **`opsz` (Optical Size):** Keep `font-optical-sizing: auto;` enabled so display sizes sharpen hairlines and tighten counters while small captions open apertures for legibility.
- **`GRAD` (Grade):** Prefer grade shifts on hover/active/selected states where available (e.g., `font-variation-settings: "GRAD" 50`) so glyph advance widths stay identical — eliminating horizontal text jitter during state transitions!
- **Disable synthetic styles carefully:** Apply `font-synthesis-weight: none; font-synthesis-style: none;` *only* when the exact required weight/italic font cuts are verified loaded; otherwise bold/italic emphasis can silently vanish when a fallback font lacks that weight.

## 4. Advanced OpenType Features & Typographic Color

"Typographic color" refers to the even gray density of a body paragraph (no awkward rivers, blotches, or abrupt hyphen stacks).

```css
.prose-body {
  font-kerning: normal; /* prefer high-level properties over font-feature-settings */
  font-variant-ligatures: common-ligatures contextual;
  max-inline-size: 65ch;
}
/* Progressive enhancements (check target engine support — limited/engine-dependent) */
@supports (text-wrap: pretty) {
  .prose-body { text-wrap: pretty; }
}
@supports (hanging-punctuation: first) {
  .prose-body { hanging-punctuation: first allow-end; } /* primarily Safari; graceful no-op elsewhere */
}

.heading-display {
  text-wrap: balance;
  letter-spacing: -0.025em;
  line-height: 1.1;
}

.data-numeric {
  font-variant-numeric: tabular-nums lining-nums slashed-zero;
}
```

> Avoid bare `font-feature-settings: "kern" 1, "liga" 1, "calt" 1` where high-level properties (`font-kerning`, `font-variant-ligatures`, `font-variant-numeric`) suffice, because `font-feature-settings` overrides inherited feature sets instead of composing cleanly.

- Use **oldstyle figures (`oldstyle-nums`)** selectively inside running editorial prose when the font includes them; always use **lining + tabular (`tabular-nums lining-nums`)** inside financial columns, KPIs, timers, and charts.
- **Avoid `letter-spacing` on Arabic/Persian/Urdu cursive scripts** — see `references/domains/frontend/typography-multilingual-deep.md`!

## 5. Responsive Composition Transformation

Do not merely shrink desktop screenshots proportionally at `375px`:

- **Sidebar + Canvas → Drawer / Bottom Sheet / Stacked Sections** preserving landmark order and keyboard Tab sequence.
- **Multi-column Comparison → Sticky-Header Matrix or Stacked Accordion Cards** keeping attribute labels next to every value.
- **Hero Split → Stacked Focal Order** ensuring primary headline, value proposition, and CTA remain legible above the fold without crushing media aspect ratio (`aspect-ratio` + `object-fit`).
- **Fluid `clamp()` & WCAG 2.2 SC 1.4.4 (200% Text Resize) Caveat:** Including a `rem` term inside `clamp()` does **NOT** by itself guarantee 200% text scaling! If `max` caps growth too low or the viewport-proportional `vw` term dominates, scaling drops well below `2x` (for example, `clamp(1.75rem, 1.2rem + 2.5vw, 3.5rem)` only yields `1.35x–1.96x` between `375px` and `1920px` when root font doubles from `16px` to `32px`). Always verify actual computed sizes at **200% text enlargement** (SC 1.4.4) and **400% zoom reflow at 320 CSS px** (SC 1.4.10) — prefer `max >= 2.5 * min` or disable tight upper caps when text must scale smoothly.

## 6. Verification Criteria

1. Confirm grid tracks preserve logical DOM-vs-visual Tab order across desktop, tablet, and `320px` mobile (subgrid items require explicit spanning matching parent track count).
2. Confirm `text-wrap: balance` on short headings (`<= 4` lines), `60–75ch` prose measure (contextual editorial heuristic), and `tabular-nums` on aligned numeric columns.
3. Verify **actual** computed font sizes at 200% root-text resize (WCAG 1.4.4) and 400% zoom / `320px` reflow (WCAG 1.4.10) — never assume a `rem` term in `clamp()` guarantees compliance.
4. Mark live visual rhythm, optical nudging, `text-wrap: pretty`, and `hanging-punctuation` rendering `[UNVERIFIED_NO_BROWSER]` when no rendered viewport exists.
