---
name: ui-shader-and-creative-canvas
version: 1.0.0
description: "Engineers procedural Canvas 2D textures, WebGL/GLSL fragment shaders, offscreen atlas caching, DPR scaling, context-loss recovery, and reduced-motion static fallbacks for interactive visual surfaces. Do not activate for standard DOM/CSS layouts, static icons, or quantitative data charts."
trigger: "When building custom WebGL/GLSL shaders, procedural Canvas 2D grain/noise/particle surfaces, generative interactive backgrounds, or GPU-accelerated creative visuals; do not activate for standard HTML/CSS components, static SVG icons, isometric technical diagrams, or quantitative charts."
---

# UI Shader & Creative Canvas Engineer

## Scope & Non-Activation Boundaries

- **Activate for:** Custom Canvas 2D procedural rendering, WebGL/WebGL2/GLSL shaders, generative noise/grain/dither fields, interactive particle/flow surfaces, offscreen texture atlases, and GPU context lifecycle management.
- **Do NOT activate for:**
  - Standard HTML/CSS layout, typography, or buttons (`ui-implementation-engineer`, `ui-layout-and-composition-engineer`).
  - Isometric/orthographic technical architecture diagrams (`ui-technical-illustration-engineer`).
  - Quantitative charts, histograms, or scatter plots (`ui-data-visualization-engineer`).
  - Simple static logos or SVG icons.

## Mandatory Pre-Flight Context Inspection

Before authoring procedural Canvas or WebGL code:
1. Check `package.json` for installed libraries (e.g., raw WebGL2 vs `three`, `regl`, `ogl`). Never invent unverified packages.
2. Check target device tier & accessibility policy (`prefers-reduced-motion: reduce`, `prefers-contrast: more`, low-power mobile fallback).
3. Verify readable foreground contrast requirements over any canvas backdrop (text layers must meet WCAG 2.2 AA `>= 4.5:1` / `>= 3:1` against worst-case luminance).
4. Inspect existing canvas sizing / `ResizeObserver` / cleanup lifecycle hooks.

## 7-Tier Contextual Precedence

- **T1 Safety:** Cap DPR (`Math.min(window.devicePixelRatio || 1, 2)`), handle `webglcontextlost`, pause rendering when hidden/offscreen (`IntersectionObserver` + `visibilitychange`), avoid flashing >3Hz (WCAG 2.3.1 photosensitive seizure safety).
- **T2 Accessibility:** Provide static fallback frame when `prefers-reduced-motion: reduce` is active; mark purely decorative canvases `aria-hidden="true"` with `pointer-events: none`; never trap keyboard focus inside an interactive canvas without a DOM escape control.
- **T3–T7:** Honor brand aesthetic direction (no unprompted purple/neon mesh gradients); defer CSS/layout to `ui-implementation-engineer`.

## Core Implementation Patterns

### 1. Canvas 2D Offscreen Noise Atlas (`getImageData` / `putImageData` Once)

Never call `getImageData` or per-pixel RNG inside a `requestAnimationFrame` loop. Precompute an offscreen **uncorrelated white-noise** grain tile once and composite it cheaply (note: white noise is statistically uncorrelated; if smooth periodic Perlin/simplex noise is required, wrap lattice coordinates modulo period so opposite edges match seamlessly):

```js
export function createNoiseTile(size = 128, alpha = 18) {
  const safeSize = Math.max(16, Math.min(512, Math.floor(Number(size) || 128)));
  const safeAlpha = Math.max(0, Math.min(255, Math.floor(Number(alpha) || 18)));
  const tile = document.createElement('canvas');
  tile.width = safeSize;
  tile.height = safeSize;
  const ctx = tile.getContext('2d');
  if (!ctx) return null;
  const img = ctx.createImageData(safeSize, safeSize);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const v = (Math.random() * 255) | 0;
    d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = safeAlpha;
  }
  ctx.putImageData(img, 0, 0);
  return tile;
}
```

### 2. Qualified WebGL Lifecycle Contract (Centralized Eligibility, Rebuild, Disposal & Pixel Budget)

```js
export function mountShaderCanvas(canvas, renderFrame, hooks = {}) {
  const {
    maxPixels = 4_194_304, // ~2048x2048 explicit framebuffer pixel cap
    maxDpr = 2,
    onInit = () => true,        // return false on unsupported WebGL / compile failure
    onRestore = () => true,     // rebuild GPU shaders/buffers/textures after context restoration
    onDispose = () => {},       // delete GPU resources (gl.deleteProgram/Buffer/Texture)
    onFallback = () => {},      // apply static CSS background fallback cleanly
  } = hooks;

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let rafId = null;
  let visible = true;
  let lost = false;
  let disposed = false;
  let ready = false;
  let lastTs = null;
  let elapsed = 0;

  // Single authoritative eligibility gate across ALL paths (init, tick, resize, visibility, restore)
  const canRender = () => !disposed && ready && !lost && visible && !document.hidden;

  const resize = () => {
    const dpr = Math.min(Math.max(1, window.devicePixelRatio || 1), maxDpr);
    let w = Math.max(1, Math.round((canvas.clientWidth || 1) * dpr));
    let h = Math.max(1, Math.round((canvas.clientHeight || 1) * dpr));
    const px = w * h;
    if (px > maxPixels) {
      const scale = Math.sqrt(maxPixels / px);
      w = Math.max(1, Math.floor(w * scale));
      h = Math.max(1, Math.floor(h * scale));
    }
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
  };

  const stop = () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    lastTs = null;
  };

  const renderStaticIfEligible = () => {
    if (!canRender()) return;
    renderFrame(elapsed, 0, canvas.width, canvas.height);
  };

  const tick = (ts) => {
    rafId = null;
    if (!canRender() || reduced.matches) return;
    const rawDt = lastTs === null ? 0 : (ts - lastTs) * 0.001;
    const dt = Math.max(0, Math.min(rawDt, 0.05)); // clamp dt <= 50ms
    lastTs = ts;
    elapsed += dt;
    renderFrame(elapsed, dt, canvas.width, canvas.height);
    if (canRender() && !reduced.matches) {
      rafId = requestAnimationFrame(tick);
    }
  };

  const sync = () => {
    if (!canRender()) { stop(); return; }
    resize();
    if (reduced.matches) {
      stop();
      renderStaticIfEligible();
      return;
    }
    if (rafId === null) {
      rafId = requestAnimationFrame(tick);
    }
  };

  // Safe initialization with graceful fallback (invoke onFallback at most once)
  let initError = null;
  try {
    resize();
    ready = Boolean(onInit(canvas));
  } catch (err) {
    ready = false;
    initError = err;
  }
  if (!ready) {
    onFallback(initError || new Error('SHADER_INIT_UNAVAILABLE'));
    return () => {
      if (disposed) return;
      disposed = true;
      stop();
    };
  }

  const onLost = (e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    lost = true;
    ready = false;
    stop();
  };
  const onRestored = () => {
    if (disposed) return;
    lost = false;
    try {
      ready = Boolean(onRestore(canvas));
    } catch (err) {
      ready = false;
      onFallback(err);
      return;
    }
    if (ready) sync();
    else onFallback(new Error('SHADER_RESTORE_FAILED'));
  };
  const onVis = () => sync();
  const onReducedChange = () => sync();
  const ro = new ResizeObserver(() => {
    if (disposed || lost) return;
    resize();
    if (reduced.matches) renderStaticIfEligible();
  });
  const io = new IntersectionObserver(([entry]) => {
    if (disposed) return;
    visible = Boolean(entry && entry.isIntersecting);
    sync();
  });

  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);
  document.addEventListener('visibilitychange', onVis);
  if (typeof reduced.addEventListener === 'function') {
    reduced.addEventListener('change', onReducedChange);
  }
  ro.observe(canvas);
  io.observe(canvas);
  sync();

  return () => {
    if (disposed) return;
    disposed = true;
    stop();
    ro.disconnect();
    io.disconnect();
    canvas.removeEventListener('webglcontextlost', onLost);
    canvas.removeEventListener('webglcontextrestored', onRestored);
    document.removeEventListener('visibilitychange', onVis);
    if (typeof reduced.removeEventListener === 'function') {
      reduced.removeEventListener('change', onReducedChange);
    }
    try { onDispose(canvas); } catch { /* swallow disposal errors safely */ }
  };
}
```

## Decision Heuristics & Frame Budgets

| Effect | Preferred Mechanism | Budget Note |
| :--- | :--- | :--- |
| Subtle film grain / paper texture | Offscreen `createNoiseTile` + CSS `background-image` repeat | Zero per-frame CPU |
| Smooth ambient gradient / caustic | Low-res WebGL2 fragment shader (`<= 0.5x–1.0x` DPR) | Single full-screen triangle |
| Dense particles (`> 1,000`) | GPU vertex buffer / instancing or Canvas 2D typed arrays | Avoid per-particle DOM nodes |
| Interactive pointer distortion | Clamp `dt <= 0.05s`, self-sleeping `rAF` once velocity settles | Pause when offscreen |

## Negative Constraints & Failure Fallbacks

- **Never** run an unbounded `requestAnimationFrame` loop when hidden, offscreen, or under `prefers-reduced-motion: reduce`.
- **Never** leak WebGL programs, shaders, buffers, or textures on unmount — explicitly call `gl.delete*()` on teardown.
- **Never** ship unreadable text over dynamic bright/dark shader peaks — enforce a calibrated solid/translucent scrim behind foreground copy.
- **No WebGL / Software GPU fallback:** Degrade gracefully to a static CSS background matching the palette without throwing runtime exceptions.
- **No browser:** Verify shader syntax, lifecycle cleanup, and fallback logic statically; mark FPS/visual smoothness as `UNVERIFIED_NO_BROWSER`.

## Verification-Before-Completion

1. Confirm `webglcontextlost` / `webglcontextrestored`, `IntersectionObserver`, `visibilitychange`, and cleanup teardown are wired.
2. Confirm `prefers-reduced-motion: reduce` renders a single crisp static frame with `0` active `rAF` loops.
3. Confirm DPR cap `<= 2`, zero per-frame `getImageData`, and WCAG `>= 4.5:1` scrim/backdrop contrast for overlaid text.
4. Report exact verification scope (`UNVERIFIED_NO_BROWSER` when rendered GPU output was not inspected).
