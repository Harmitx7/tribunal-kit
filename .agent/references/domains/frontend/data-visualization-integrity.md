# Data Visualization Integrity — L3 Engineering Reference

> **Scope**: Task-driven chart selection, axis honesty, dual-axis hazards, CVD-safe palettes, direct labeling, uncertainty/missing data, responsive reflow, accessibility, and rendering scale thresholds.  
> **Status**: Original MIT Tribunal-Kit Reference  
> **Companion Skill**: `ui-data-visualization-engineer`

---

## 1. Task-Driven Chart Selection Matrix

Select encoding purely from the **analytical question** and **variable types**—never for visual novelty.

| Analytical Task | Variable Types | Primary Chart | Avoid |
| :--- | :--- | :--- | :--- |
| **Magnitude comparison** (categorical) | 1 nominal + 1 quantitative | Horizontal bar chart (sorted) | Pie/donut (`> 4` slices), radial bar, bubble area for precise comparison |
| **Ranking / top-N** | 1 ordinal/nominal + 1 quantitative | Sorted horizontal bar or lollipop | Unsorted vertical bars with rotated labels |
| **Change over time** (trend) | 1 temporal + 1–4 quantitative | Line chart (area only if additive to zero) | Smoothed splines that fabricate peaks/valleys between sparse samples |
| **Distribution** (shape, outliers) | 1 quantitative (+ optional group) | Histogram, density/violin, box + jittered strip | Mean-only bar chart (hides skew & bimodality) |
| **Correlation / relationship** | 2 quantitative (+ optional 3rd size/hue) | Scatter plot (hexbin/heatmap when `n > 2,000`) | Dual-axis overlapping lines claiming visual causation |
| **Part-to-whole** | 1 nominal (`<= 5` parts) + share | Stacked 100% horizontal bar; pie/donut only for 2–4 clean shares | 3D pie, donut with `> 6` unlabeled slices |
| **Deviation / variance** | 1 categorical + signed delta | Diverging bar centered at `0` | Unsigned bar masking direction of change |
| **Flow / transition** | Source -> target + magnitude | Sankey (sparse stages) or matrix heatmap | Hairball force-directed graphs without filtering |
| **Geospatial** | Region/coord + quantitative | Choropleth (normalized rates **only**) or proportional symbol map | Raw count choropleth (distorts by population density) |

---

## 2. Axis Integrity: Zero-Baseline, Negatives, Symlog & Truncation Rules

Visual area and bar length encode magnitude proportionally to length from the baseline.

- **Bar & Filled Area Charts**: **MUST anchor at zero (`0`).** Truncating a bar chart from `92` to `100` makes `99` appear `7×` larger than `93`—a textbook visual distortion.
- **Negative & Mixed-Sign Values**: For signed bars or areas, `0` remains the fixed reference baseline (positive extends up/right, negative extends down/left). Never anchor signed bars at the negative minimum, and for mixed-sign stacked bars use **diverging stacks** (`d3.stackOffsetDiverging`) so negative values stack below `0` instead of offsetting positives.
- **When Non-Zero Baselines Are Acceptable**: **Line, slope, delta, stock-price, and scatter charts** may zoom onto a narrow operational domain (e.g., server uptime `99.1%–99.99%`, intraday equity price `$142–$149`, core temperature `36°C–41°C`), **provided** the y-axis ticks are clearly labeled and a visible axis-break mark (`//` zigzag) or subtitle note (`"Y-axis starts at 99.0%"`) discloses the truncated range.
- **Logarithmic & `symlog` Scales**: Use log scales only when positive data spans `>= 2` orders of magnitude or tracks exponential growth. **NEVER** feed `0` or negative values into a raw `log` scale (`Math.log(<=0)` yields `-Infinity`/`NaN`, silently dropping marks or crashing). When data spans orders of magnitude AND includes `0` or negatives, use a bi-symmetric **`symlog`** transform (`d3.scaleSymlog().constant(c)` with a documented linear threshold around `0`), display power-of-10 ticks, and label `"Symlog scale"` or `"Log₁₀ scale"` in the axis title. Never use log scales on bar charts.
- **Consistent Multiples**: When displaying small multiples for comparison, lock all panels to a shared axis scale unless explicitly labeled `"Independent y-axes"` with distinct tick cues.

---

## 3. Dual-Axis Hazards & Safer Alternatives

Dual y-axis charts allow arbitrary relative scaling: adjusting the right axis min/max can force two unrelated series to cross or track tightly, implying false correlation.

### Safer Alternatives (Prefer in Order)

1. **Stacked Small Multiples**: Two aligned charts sharing the exact same horizontal time axis, each with its own truthful, unambiguous y-axis.
2. **Indexed Baseline Chart**: Rebase both metrics to `100` at `t = 0` (`value / value_0 * 100`) so relative % growth is directly comparable on one shared axis.
3. **Connected Scatterplot**: Plot metric A on X and metric B on Y with chronological line segments and timestamp labels to reveal true co-movement or lag.
4. **If Strictly Required**: Label each axis with the **exact same color and direct curve tag** as its series, use a solid vs. dashed line encoding, and add an explicit subtitle noting `"Dual scale — slopes are not directly comparable"`.

---

## 4. CVD-Safe Color Palettes (Okabe-Ito & Perceptual Scales)

Approximately 8% of males and 0.5% of females experience color vision deficiency (CVD), most commonly deuteranopia/protanopia (red–green confusion). Never encode meaning with red/green alone.

### Categorical — Okabe-Ito Palette (8 Distinguishable Hues)

| Role / Slot | Hex | Safe Pairing Notes |
| :--- | :--- | :--- |
| Blue | `#0072B2` | Strong anchor for primary series |
| Vermilion | `#D55E00` | CVD-safe alternative to pure red |
| Bluish Green | `#009E73` | Distinct from vermilion under deuteranopia |
| Orange | `#E69F00` | High visibility on dark surfaces; check light-bg contrast |
| Sky Blue | `#56B4E9` | Secondary companion; add border on white backgrounds |
| Reddish Purple | `#CC79A7` | Distinct categorical slot |
| Yellow | `#F0E442` | Low contrast on white — pair with dark stroke (`#1F2937`) or dark theme |
| Black / Slate | `#111827` | Baseline / reference series |

- Cap categorical series at `<= 6–7` distinct hues. Aggregate remaining long-tail categories into `"Other"` or switch to small multiples / interactive highlighting.
- Pair color with a **redundant channel** (marker shape, stroke dash pattern, or direct end-of-line label) for critical comparisons.

### Continuous & Diverging Rules

- **Sequential (ordered low -> high)**: Single-hue or perceptually uniform luminance ramps (e.g., Viridis, Cividis, or calibrated OKLCH lightness progression). Never use rainbow/jet colormaps—they introduce false perceptual boundaries.
- **Diverging (centered on meaningful midpoint `0` or target)**: Symmetric perceptual intensity radiating from neutral gray/off-white to two CVD-safe extremes (e.g., blue `#0072B2` <-> neutral `#F3F4F6` <-> vermilion `#D55E00`).

---

## 5. Direct Labeling vs. Legend Fatigue

Forcing readers to bounce back and forth between a 6-color legend box and a crowded line plot slows comprehension sharply.

- **Line Charts (`<= 6` series)**: Label series names (and latest values) directly at the right terminal edge, using 1D vertical collision relaxation (`minGap = 14px`).
- **Bar Charts (`<= 12` bars)**: Place formatted numeric values directly outside the bar end (or inside when high-contrast), removing redundant gridlines and even the quantitative axis if values carry full context.
- **Scatter / Dense Plots**: Label only notable outliers, benchmarks, or active selections; keep full details in keyboard-accessible tooltips.
- **When to Keep a Legend**: High-cardinality interactive filters, multi-panel dashboards sharing one consistent color mapping across charts, or small-viewport mobile cards where right-margin labels would squeeze the plot below `200px`.

---

## 6. Uncertainty, Confidence Bands & Missing Data

Honest visualization communicates what is **unknown** alongside what is measured.

1. **Confidence / Prediction Intervals**: Render uncertainty as a translucent shaded band (`opacity: 0.14–0.22`) behind the point estimate line, or crisp whiskers/error bars explicitly labeled (`"95% CI"`, `"±1 SD"`, `"p10–p90"`). Never leave shaded envelopes unlabeled.
2. **Missing Data (`null` / `NaN`)**:
   - **NEVER** coerce missing readings to `0` silently (`value ?? 0` fabricates outages or zero sales).
   - Break line paths explicitly at gaps (`defined(d => d.value !== null)` in D3 / `connectNulls: false` in ECharts) and optionally span the gap with a distinct thin dashed bridge or subtle hatched background band tagged `"No telemetry"`.
3. **Partial / In-Progress Buckets**: Render the current incomplete time bucket (e.g., today's unclosed revenue day) with a dashed stroke or hatched bar fill labeled `"Partial (through 14:00 UTC)"` so readers do not mistake an ongoing period for a sudden crash.
4. **Precision Rounding**: Format tooltips and labels to significant digits matching measurement precision (`23.4%`, not `23.4192837%`). Use `tabular-nums` inside axis ticks, tooltips, and summary tables.
5. **Time Zone & Calendar Integrity**:
   - Parse, aggregate, and render timestamps in an explicit timezone (`UTC` or named IANA zone via `Intl.DateTimeFormat`)—never mix server UTC bucket boundaries with browser local time.
   - Guard against Daylight Saving Time (23h/25h days) and uneven month lengths (`28–31` days) by displaying the active timezone (`UTC`, `America/New_York`) in axis/tooltip metadata and normalizing uneven periods to daily rates when comparing totals.
6. **Aggregation & Outlier Preservation**:
   - **Never average pre-aggregated percentiles or rates** (`avg(p95)` across shards is mathematically invalid; merge raw counts/histograms or weighted denominators).
   - **Preserve extreme outliers & incident spikes**: Downsample dense time series with **LTTB** or **Min-Max-LTTB / M4**, never naive `nth`-point sampling or moving-average smoothing that erases peak latency spikes. If an extreme outlier compresses the remaining series, pair a clipped/zoomed main panel with an inset or explicit outlier callout rather than silent truncation.

---

## 7. Responsive Reflow & Mobile Small Multiples

Shrinking a desktop 10-series chart linearly to `360px` creates illegible micro-text and overlapping labels.

- **Switch Orientation**: Convert wide vertical-column bar charts with long category names into horizontal bar charts on `< 640px`.
- **Thin Tick Density**: Dynamically cap tick count from container pixel width (`ticks = clamp(Math.floor(width / 90), 3, 10)`).
- **Collapse Annotations**: Move inline right-edge labels into a clean stacked inline key beneath the title on narrow viewports, keeping direct value callout on the primary/latest datum.
- **Small Multiples Reflow**: Wrap `3-column` desktop comparison grids into `1-column` stacked strips on mobile with consistent axis bounds and compact `140px–180px` panel heights.

---

## 8. Keyboard Navigation & Accessible Data-Table Alternatives

Screen readers and keyboard-only users cannot inspect Canvas hover tooltips or unannotated SVG paths.

- Provide `role="img"` + concise `<title>` and `<desc>` stating the **chart type, metric, time span, and key takeaway** (not just `"Line chart"`).
- Offer a toggleable or visually hidden (`sr-only`) semantic HTML `<table>` containing the exact underlying series values (`<th scope="col">`, `<th scope="row">`, formatted units).
- For interactive charts, enable `ArrowLeft` / `ArrowRight` scrubbing through data points and `Enter`/`Space` to pin/drill down, announcing the focused datum via a polite `aria-live="polite"` status node (throttled to prevent speech spam).

```html
<figure class="chart-panel">
  <figcaption id="rev-caption">
    <h3>Monthly Active Workspaces (Jan–Jun 2026)</h3>
    <p>Steady growth from 1,420 to 2,180; April includes 2-day telemetry gap.</p>
  </figcaption>
  <div class="chart-canvas" role="img" aria-labelledby="rev-caption">
    <!-- SVG / Canvas chart mounts here -->
  </div>
  <div class="sr-only" aria-live="polite" id="chart-live-readout"></div>
  <table class="sr-only">
    <caption>Monthly Active Workspaces data table</caption>
    <thead>
      <tr><th scope="col">Month</th><th scope="col">Active Workspaces</th><th scope="col">Notes</th></tr>
    </thead>
    <tbody>
      <tr><th scope="row">Jan 2026</th><td>1,420</td><td>Complete</td></tr>
      <tr><th scope="row">Apr 2026</th><td>No data</td><td>2-day outage</td></tr>
      <tr><th scope="row">Jun 2026</th><td>2,180</td><td>Complete</td></tr>
    </tbody>
  </table>
</figure>
```

---

## 9. Rendering Engine & Scale Thresholds + Spatial Picking

| Data Volume | Recommended Stack / Mode | Picking / Interaction Strategy |
| :--- | :--- | :--- |
| `< 500` marks | Inline SVG (or Vega-Lite SVG) | Direct DOM hover/focus listeners with enlarged invisible hit-target overlays (`>= 24px` touch/pointer padding) |
| `500` – `5,000` marks | Canvas 2D (ECharts canvas / Vega-Lite canvas / D3 Canvas) | Bisector binary search on sorted X (for time-series) or Voronoi/Delaunay lookup |
| `5,000` – `50,000` marks | Canvas 2D + **aggregation or spatial hashing** | Uniform 2D grid hash (`cellSize = pickRadius`) or quadtree O(log n) nearest-neighbor search |
| `> 50,000` marks | WebGL / GPU instancing or server-side binning (hexbin/heatmap/LTTB downsampling) | Server aggregation + viewport-clipped rendering + color-buffer/KD-tree picking |

### Simple 2D Spatial Grid Hash for Fast Canvas Point Picking

```ts
export interface DataPoint { id: string; x: number; y: number }

export class SpatialGrid {
  private readonly cells = new Map<string, DataPoint[]>();
  constructor(private readonly cellSize: number) {}

  private key(cx: number, cy: number): string { return `${cx}:${cy}`; }

  insertAll(points: DataPoint[]): void {
    this.cells.clear();
    for (const p of points) {
      const k = this.key(Math.floor(p.x / this.cellSize), Math.floor(p.y / this.cellSize));
      const bucket = this.cells.get(k);
      if (bucket) bucket.push(p);
      else this.cells.set(k, [p]);
    }
  }

  nearest(qx: number, qy: number, maxRadius: number): DataPoint | null {
    const cx = Math.floor(qx / this.cellSize);
    const cy = Math.floor(qy / this.cellSize);
    const span = Math.ceil(maxRadius / this.cellSize);
    let best: DataPoint | null = null;
    let bestD2 = maxRadius * maxRadius;

    for (let dx = -span; dx <= span; dx++) {
      for (let dy = -span; dy <= span; dy++) {
        const bucket = this.cells.get(this.key(cx + dx, cy + dy));
        if (!bucket) continue;
        for (const p of bucket) {
          const d2 = (p.x - qx) ** 2 + (p.y - qy) ** 2;
          if (d2 <= bestD2) { bestD2 = d2; best = p; }
        }
      }
    }
    return best;
  }
}
```

### Accessible `<details>` Fallback & Uniform-Grid Spatial Hash Supersession Note

- **Sighted keyboard data-table fallback (`EXT-SKIL-0039`):** Pair every complex chart with a native `<details><summary>View data table</summary>...</details>` disclosure (in addition to `sr-only` live readouts) so keyboard, zoom, and cognitive-accessibility users can inspect exact values with zero JavaScript required.
- **Uniform-grid spatial hash SVG-aligned picking (`EXT-ASTR-0016`):** The `SpatialHashPicker` above supersedes the retired Phase 2 stub path `references/data-visualization-and-webgl`; align grid `cellSize` with the rendered SVG/Canvas CSS-pixel `viewBox` pick radius so pointer hit-testing stays $O(1)$ amortized across `> 5,000` points.
- **On-demand pick indices & Vega-Lite spacing (`P5B_06#07`):** Construct spatial pick indices lazily (only on first hover/focus or interactive tooltip activation — not during static SSR/initial paint). Apply a fast bounding-box/GPU prefilter before exact distance checks; for Vega-Lite bar/dot marks, tune per-mark `bandPaddingInner` instead of one global padding so narrow categories stay clickable and uncluttered.
- **Neutral-ink label invariant (`P5B_06#10`):** Axis ticks, gridlines, value labels, and baseline series titles stay in neutral UI ink ("text never wears the data color") so saturated hues remain reserved strictly for data marks and contrast remains WCAG AA readable; prefer a single-accent lightness ramp for ordered sequential magnitude bands when multiple hues add no semantic distinction.
