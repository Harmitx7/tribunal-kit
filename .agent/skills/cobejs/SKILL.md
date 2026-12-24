---
name: cobejs
description: 'Integrate and optimize lightweight 3D WebGL globes using the cobe library—scoped strictly to cobe canvas initialization, markers, DPR budgeting, destroy() cleanup, and static fallback.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - 60fps-animation
  - accessible-animation
tools: Read, Grep, Glob, Edit, Write
inputs:
  task: 'string'
  target_file: 'string'
outputs:
  result: 'string'
  verification_status: 'boolean'
trigger:
  - 'cobe'
  - 'cobejs'
  - 'webgl globe'
---

# Cobe JS — Lightweight Interactive WebGL Globes

`cobe` renders a dot-matrix 3D sphere on a WebGL `<canvas>` via `createGlobe(canvas, options)`. Because `onRender` runs continuously, setup must cap pixel fill cost, respect `prefers-reduced-motion`, handle `webglcontextlost`, and call `globe.destroy()` cleanly on unmount.

## Activation Boundaries

- **Activate when:** Adding, configuring, or debugging an interactive WebGL globe built with `cobe` (`createGlobe`).
- **DO NOT activate when:** Building general 3D scenes (Three.js/R3F), 2D SVG/choropleth maps (D3/Leaflet), or non-globe DOM animations. Verify `cobe` is in `package.json` before importing.

## React Setup Recipe

```tsx
'use client';
import { useEffect, useRef, useState } from 'react';
import createGlobe from 'cobe';

export interface GlobeMarker {
  location: [number, number]; // [lat, lng]
  size: number;
}

export function InteractiveGlobe({ markers }: { markers: GlobeMarker[] }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const size = Math.min(canvas.offsetWidth || 600, 600);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let phi = 0;
    let globe: ReturnType<typeof createGlobe> | null = null;

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setFallback(true);
    };
    canvas.addEventListener('webglcontextlost', onContextLost);

    try {
      globe = createGlobe(canvas, {
        devicePixelRatio: dpr,
        width: size * dpr,
        height: size * dpr,
        phi: 0,
        theta: 0.3,
        dark: 1,
        diffuse: 1.2,
        mapSamples: 12000,
        mapBrightness: 6,
        baseColor: [0.3, 0.3, 0.3],
        markerColor: [0.1, 0.8, 0.5],
        glowColor: [0.1, 0.1, 0.15],
        markers,
        onRender: state => {
          state.phi = phi;
          if (!reduced) phi += 0.004;
        },
      });
    } catch {
      setFallback(true);
    }

    return () => {
      canvas.removeEventListener('webglcontextlost', onContextLost);
      globe?.destroy();
    };
  }, [markers]);

  if (fallback) {
    return (
      <div
        role="img"
        aria-label="Global presence map"
        className="aspect-square w-full max-w-[600px] rounded-full border border-neutral-800 bg-neutral-950/60"
      />
    );
  }

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label="Interactive rotating globe showing global locations"
      style={{ width: '100%', maxWidth: 600, aspectRatio: '1 / 1' }}
    />
  );
}
```

## Decisions & Negative Constraints

- **Cap `devicePixelRatio` at `2`**: Avoids 9x pixel fill overhead on 3x mobile Retina screens.
- **Scale `mapSamples`**: Use `8000–12000` on compact cards/mobile and up to `16000` only on desktop hero canvases.
- **Always call `globe.destroy()`** in effect cleanup (prevents WebGL context exhaustion in SPAs and React StrictMode).
- **Pause auto-spin** when `prefers-reduced-motion: reduce` is active (keep static orientation; allow optional manual drag).
- **Store drag deltas in refs, not `useState`**, and memoize `markers` so parent re-renders do not tear down and recreate the WebGL context.

## Failure Handling & Fallbacks

- **WebGL disabled / headless / `webglcontextlost`:** Catch `createGlobe` exceptions and listen for `webglcontextlost` to render a static SVG/CSS sphere placeholder with identical `aspect-square` layout box (zero CLS).
- **Responsive resize:** Observe container width via debounced `ResizeObserver` to update `state.width`/`state.height` cleanly instead of stretching pixels.

## Verification Criteria

- `cobe` is verified in `package.json`; component uses `'use client'` in Next.js App Router.
- Cleanup calls `globe.destroy()` and removes `webglcontextlost` listener.
- `devicePixelRatio <= 2`, auto-rotation pauses under `prefers-reduced-motion: reduce`, and fallback renders when WebGL initialization throws.
