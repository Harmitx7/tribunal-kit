# Technical Illustration Geometry — L3 Engineering Reference

> **Scope**: Isometric/dimetric/orthographic projection math, inverse picking, topological depth sorting, renderer thresholds, interactive annotations, deterministic animation, and SVG accessibility.  
> **Status**: Original MIT Tribunal-Kit Reference  
> **Companion Skill**: `ui-technical-illustration-engineer`

---

## 1. Projection Math: Isometric, Dimetric, and Orthographic

Technical diagrams rely on parallel projection so parallel physical edges remain parallel on screen and dimensions stay comparable regardless of depth.

Let world coordinates be `(x, y, z)` where `x` points right-down, `y` points left-down (horizontal ground plane), and `z` points vertically up (elevation).

### Projection Constants

| Projection | Ground Angle | Screen Ratio (`W:H`) | Typical Use |
| :--- | :--- | :--- | :--- |
| **True Isometric** | `30°` (`π/6`) | `√3 : 1` (`≈ 1.732 : 1`) | Equal foreshortening on all three axes; CAD/mechanical rigor |
| **Pixel / 2:1 Dimetric** | `atan(0.5)` (`≈ 26.565°`) | `2 : 1` | Crisp diagonal lines, clean grid snapping, architectural/infra diagrams |
| **Orthographic Plan / Elevation** | `0°` / `90°` | `1 : 1` | Exact schematics, floorplans, tolerance callouts, wiring diagrams |

### Forward & Inverse Projection (`2:1 Dimetric` & `True Isometric`)

```ts
export type Vec2 = { x: number; y: number };
export type Vec3 = { x: number; y: number; z: number };

export interface IsoCamera {
  /** Half tile width in logical SVG/Canvas units */
  tileHalfW: number;
  /** Half tile height in logical units (tileHalfW / 2 for 2:1 dimetric) */
  tileHalfH: number;
  /** Vertical scale per world Z unit */
  zScale: number;
  /** Screen origin corresponding to world (0, 0, 0) */
  originX: number;
  originY: number;
}

/** World (x, y, z) -> Screen (sx, sy). Exact linear affine transform. */
export function worldToScreen(p: Vec3, cam: IsoCamera): Vec2 {
  return {
    x: cam.originX + (p.x - p.y) * cam.tileHalfW,
    y: cam.originY + (p.x + p.y) * cam.tileHalfH - p.z * cam.zScale,
  };
}

/**
 * Inverse projection on a known horizontal plane z = planeZ.
 * Essential for pointer hover, hit-testing, and drag placement.
 */
export function screenToWorld(sx: number, sy: number, cam: IsoCamera, planeZ = 0): Vec3 {
  const dx = (sx - cam.originX) / cam.tileHalfW;
  const dy = (sy - cam.originY + planeZ * cam.zScale) / cam.tileHalfH;
  return {
    x: (dx + dy) * 0.5,
    y: (dy - dx) * 0.5,
    z: planeZ,
  };
}

/** True 30° isometric camera factory (equal cos30/sin30 axis foreshortening). */
export function createTrueIsoCamera(scale: number, originX: number, originY: number): IsoCamera {
  const cos30 = Math.cos(Math.PI / 6);
  const sin30 = Math.sin(Math.PI / 6); // 0.5
  return {
    tileHalfW: scale * cos30,
    tileHalfH: scale * sin30,
    zScale: scale,
    originX,
    originY,
  };
}

/**
 * 2:1 Dimetric camera factory (atan(0.5) ≈ 26.565°, exact 2:1 W:H pixel grid).
 * Sets zScale = tileHalfW (2 * tileHalfH) for crisp integer-grid heights,
 * or pass custom zScale = tileHalfH * Math.SQRT5 for equal screen unit lengths.
 */
export function createDimetric21Camera(tileWidth: number, originX: number, originY: number, zScale = tileWidth / 2): IsoCamera {
  const tileHalfW = tileWidth * 0.5;
  return {
    tileHalfW,
    tileHalfH: tileHalfW * 0.5,
    zScale,
    originX,
    originY,
  };
}
```

> **Invertibility check**: `screenToWorld(worldToScreen({x, y, z}), cam, z)` must recover `{x, y, z}` within `1e-9`.

---

## 2. Depth Sorting: Painter's Algorithm vs. Topological Kahn Sort

Back-to-front draw order determines whether front assemblies cleanly occlude rear assemblies.

### When Simple Painter's Key Works vs. Fails

- **Works**: Uniform 1×1×1 unit tiles or non-overlapping point sprites sorted by `(x + y)` then `z`.
- **Fails**: Rectangular boxes of unequal size (e.g., a long pipe `(0..5, 2, 0)` crossing behind and in front of a rack `(2..3, 1..4, 0)`). Center-point distance or centroid `x + y + z` swaps occlusion order depending on bounding-box aspect ratio.

### Separating-Axis Precedence + Kahn's Topological Sort

For axis-aligned bounding boxes (AABBs) `[minX, maxX] × [minY, maxY] × [minZ, maxZ]` in a `+x, +y, +z` viewer octant:

Box `A` must be drawn **behind** box `B` (`A -> B`) if and only if they overlap in projected screen space AND along at least one axis `A.max <= B.min` (strictly behind on `x`, `y`, or `z`, with epsilon tolerance `1e-6`).

```ts
export interface Box3D {
  id: string;
  min: Vec3;
  max: Vec3;
}

const EPS = 1e-6;

/**
 * Returns true if box A is strictly behind box B in +x,+y,+z view order (draw A before B).
 * Handles multi-axis separation (e.g., behind on both X and Z while overlapping on Y)
 * without failing when A is behind B on two axes simultaneously.
 */
function isBehind(a: Box3D, b: Box3D): boolean {
  const behindOnAny =
    a.max.x <= b.min.x + EPS ||
    a.max.y <= b.min.y + EPS ||
    a.max.z <= b.min.z + EPS;
  const inFrontOnAny =
    b.max.x <= a.min.x + EPS ||
    b.max.y <= a.min.y + EPS ||
    b.max.z <= a.min.z + EPS;
  return behindOnAny && !inFrontOnAny;
}

/**
 * Kahn's topological sort with deterministic centroid tie-breaking
 * and explicit cycle detection (handles cyclic overlaps cleanly).
 */
export function sortBoxesBackToFront(boxes: Box3D[]): {
  ordered: Box3D[];
  cycles: string[];
} {
  const n = boxes.length;
  const inDegree = new Int32Array(n);
  const adj: number[][] = Array.from({ length: n }, () => []);

  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      if (isBehind(boxes[i], boxes[j]) && !isBehind(boxes[j], boxes[i])) {
        adj[i].push(j);
        inDegree[j]++;
      }
    }
  }

  const depthScore = (b: Box3D) =>
    (b.min.x + b.max.x) + (b.min.y + b.max.y) + (b.min.z + b.max.z);

  const ready: number[] = [];
  for (let i = 0; i < n; i++) {
    if (inDegree[i] === 0) ready.push(i);
  }

  const ordered: Box3D[] = [];
  const emitted = new Uint8Array(n);

  while (ready.length > 0) {
    // Deterministic tie-breaker: back-most centroid, then lexical id
    ready.sort((a, b) => depthScore(boxes[a]) - depthScore(boxes[b]) || boxes[a].id.localeCompare(boxes[b].id));
    const cur = ready.shift()!;
    ordered.push(boxes[cur]);
    emitted[cur] = 1;
    for (const next of adj[cur]) {
      inDegree[next]--;
      if (inDegree[next] === 0) ready.push(next);
    }
  }

  const cycles: string[] = [];
  if (ordered.length < n) {
    const remaining: number[] = [];
    for (let i = 0; i < n; i++) {
      if (!emitted[i]) {
        remaining.push(i);
        cycles.push(boxes[i].id);
      }
    }
    remaining.sort((a, b) => depthScore(boxes[a]) - depthScore(boxes[b]));
    for (const idx of remaining) ordered.push(boxes[idx]);
  }

  return { ordered, cycles };
}
```

### Handling Occlusion & Cycle Limits

- **Kahn / Painter Cycle Limits**: AABB topological sort fails on (1) three-body cyclic overlaps (`A -> B -> C -> A` of long pipes/rails), (2) interpenetrating geometry, and (3) concave L/U-shaped shells. Subdivide spanning beams/pipes at crossing planes, decompose concave shells into convex sub-boxes, or switch to WebGL with a hardware depth buffer (`depthTest: true`).
- **Exploded / Cutaway Mode**: When internal components sit hidden inside an opaque enclosure, render the outer shell as a ghosted stroke/translucent cut (`opacity: 0.12–0.22`) with optional dashed hidden-edge lines (`stroke-dasharray`) or support an exploded-view offset along the `z`-axis rather than hiding parts.
- **Face Culling & Shading**: On convex boxes, only the three camera-facing planes (top `+z`, left-front `+y`, right-front `+x`) are visible. Differentiate planes via deterministic luminance steps (e.g., top `+12% L`, left-front `0%`, right-front `-10% L`) so geometry reads cleanly without relying on heavy drop shadows.

---

## 3. Renderer Selection & Safety Thresholds

Choose the rendering engine by **scene primitive count**, **interaction rate**, and **sharpness/export requirements**.

| Renderer | Ideal Primitive Budget | Strengths | Safety Limits & Failure Modes |
| :--- | :--- | :--- | :--- |
| **Inline SVG** | `<= 600` vector nodes (hard ceiling `~1,500` animated) | Crisp resolution independence, direct DOM accessibility, CSS theming, copyable text labels | DOM layout/recalc stalls above `2,000+` nodes or frequent per-frame path mutations |
| **Canvas 2D** | `600` – `15,000` shapes / particles | Low memory overhead, demand-driven or frame-paced redraws, custom pixel-crisp DPR control | No built-in screen reader tree; requires paired HTML legend/table & manual hit-testing |
| **WebGL / WebGPU** | `> 15,000` instanced elements or true 3D shading | Hardware depth buffer (eliminates painter's cycles), GPU picking, smooth orbit | Context loss handling, shader fallback required, higher bundle & memory cost |

### DPR Scaling & Precision Guards

- Always size Canvas 2D backing buffers as `Math.round(cssWidth * dpr)` × `Math.round(cssHeight * dpr)` and clamp `dpr = Math.min(window.devicePixelRatio || 1, 2)` to cap GPU memory on 3x/4x mobile screens.
- Apply `ctx.setTransform(dpr, 0, 0, dpr, 0, 0)` so drawing coordinates stay in logical CSS pixels.
- Round integer-aligned orthogonal lines to `Math.floor(v) + 0.5` when drawing `1px` hairlines on Canvas 2D at `1x` DPR to prevent anti-aliased blur.

---

## 4. Responsive `viewBox`, Callouts & Label Legibility

Technical diagrams degrade quickly when SVG sizing clips geometry or callout labels shrink below readable thresholds.

1. **Responsive `viewBox`**: Omit fixed pixel `width`/`height` attributes on inline `<svg>` in favor of `viewBox="0 0 W H"`, `preserveAspectRatio="xMidYMid meet"`, and CSS `width: 100%; height: auto; max-height: ...` so diagrams scale cleanly across desktop and mobile without aspect distortion.
2. **Label Legibility Floor**: Calibrate `<text>` size in `viewBox` units so rendered text stays `>= 11–12px` at the smallest supported container width (`viewBoxFontSize >= minPx * (viewBoxW / minContainerW)`), enforce `>= 4.5:1` text contrast (`>= 3:1` for leader strokes), and use `vector-effect="non-scaling-stroke"` or zoom-compensated stroke widths only when zoomed diagrams require constant screen thickness.
3. **Leader Line Geometry**: Exit callout anchor perpendicular to the face or vertically upward, bend at a clean `45°` or `90°` elbow, and terminate horizontally at the label box. Never cross more than two leader lines over the same region.
4. **Label Placement Tiers**: Place text labels in outer margin gutters (left/right rails) with consistent alignment; keep only short numeric part indices (`01`, `02`, `A`, `B`) directly on dense hardware bodies.
5. **Interactive Highlight & Dimming**: Hovering or focusing callout `03` raises that assembly's opacity to `1.0`, applies a crisp stroke accent (`2px`), and dims non-related assemblies to `0.28–0.38` without shifting geometry.
6. **Zoom/Pan Bounds**: Constrain zoom to `[0.5, 4]` and clamp pan offsets so the diagram never vanishes off-viewport; always provide a one-click `Reset View` button.

---

## 5. Deterministic Virtual-Clock Animation & Reduced Motion

Animated assembly steps, cutaway sweeps, or packet-flow arrows must be reproducible for debugging, testing, and visual regression snapshots. Do **not** mandate an arbitrary fixed frame rate (e.g., constant 60fps/120fps `rAF` loop) when the diagram is static or idle—render on demand on state/pointer/resize updates and run `requestAnimationFrame` only during active transitions.

- **Pure Render Function `render(scene, t)`**: Drive animation from a normalized clock value `t` (e.g., seconds or `[0, 1]` phase) rather than incrementing mutable positions via `x += dx` each frame.
- **Virtual Clock Support**: Expose a deterministic tick/seek hook (or `?t=` / test harness parameter) so automated tests can freeze frame `t = 0.5` with zero flakiness.
- **Reduced-Motion Instant Snap**: Detect `window.matchMedia('(prefers-reduced-motion: reduce)').matches`. When active, snap transitions directly to their resting keyframe (`t = targetState`) and halt ambient packet loops; keep interactive highlight changes instantaneous.
- **Cleanup**: Cancel `requestAnimationFrame` handles and disconnect `ResizeObserver` on unmount.

---

## 6. Accessibility & Structured Alternatives

Vector geometry is opaque to assistive technology unless explicitly annotated.

```html
<figure class="diagram-frame">
  <svg
    viewBox="0 0 800 480"
    role="img"
    aria-labelledby="diag-title diag-desc"
    focusable="false"
  >
    <title id="diag-title">Redundant Ingress Architecture Diagram</title>
    <desc id="diag-desc">
      Isometric schematic showing external TLS traffic entering two load balancers,
      routing to three worker nodes, and writing to a primary-replica database pair.
    </desc>
    <!-- Geometric layers ordered back-to-front -->
    <g data-layer="chassis">...</g>
    <g data-layer="links">...</g>
    <g data-layer="callouts">...</g>
  </svg>

  <!-- Structured interactive legend doubles as keyboard + screen-reader index -->
  <figcaption>
    <ol class="diagram-legend" aria-label="Diagram components">
      <li><button type="button" data-focus-part="lb-pair">01. Edge Load Balancers (active-active)</button></li>
      <li><button type="button" data-focus-part="workers">02. Worker Pool (3 AZ-spread nodes)</button></li>
      <li><button type="button" data-focus-part="db">03. Primary / Replica Storage</button></li>
    </ol>
  </figcaption>
</figure>
```

- **No Dead Text-as-Path**: Render labels as real `<text>` elements (or HTML overlays) so they scale crisply, translate cleanly for i18n, and remain searchable.
- **Keyboard Parity**: Every part selectable by mouse hover/click must be reachable via focusable legend `<button>` controls with visible focus rings (`outline >= 2px`) and `aria-pressed` / `aria-current` state feedback.
- **Canvas Fallback**: For Canvas 2D or WebGL diagrams, keep an equivalent semantic HTML component list or `<table class="sr-only">` describing nodes, connections, and key specifications.

## Interactive Stability, Substepped Springs & Shadow DOM Scoping (Phase 6B Expansion — `P5B_06#11–#14`)

- **Rest-pose / spring-target hit testing (`P5B_06#11`):** Always test pointer `screenToWorld` coordinates against each part's **unanimated rest pose** (or settled target bounds) rather than its mid-spring animated position — eliminating hover oscillation/flicker loops at object edges.
- **Clamped `dt`, 240 Hz spring substepping & zero-length fillet guard (`P5B_06#12`):** Clamp frame delta `dt <= 0.05s` (`50ms`) after tab switches, substep stiff springs at `240 Hz` (`n = Math.max(1, Math.ceil(dt * 240))`) for numerical stability, and guard corner `fillet()` math against zero-length or collinear path segments to prevent `NaN` SVG coordinates.
- **Shadow DOM style scoping & tour `aria-live` restraint (`P5B_06#13`):** Inject scoped illustration styles into `el.getRootNode()` (supporting `ShadowRoot` hosts cleanly rather than mutating `document.head`), and suppress noisy `aria-live` announcements during automated guided-tour camera pans while keeping user-triggered selection announcements polite.
- **In-place DOM `<g>` reparenting & self-sleeping `rAF` (`P5B_06#14`):** When interactive rotation/exploding alters z-order, reorder SVG `<g>` nodes minimally with `a.after(b)` (instead of recreating DOM nodes and breaking focus/CSS transitions) and stop the shared `requestAnimationFrame` loop once all spring velocities and displacements fall below epsilon.
