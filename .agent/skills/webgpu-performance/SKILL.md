---
name: webgpu-performance
description: 'Optimizes WebGPU render and compute pipelines including WGSL struct alignment, GPU buffer lifecycle and destroy() cleanup, async readback, adapter/device loss recovery, and WebGL2/Canvas2D fallbacks.'
version: 1.0.0
last-updated: 2026-12-21
trigger:
  - 'webgpu'
  - 'wgsl'
  - 'GPUBuffer'
  - 'requestAdapter'
  - 'compute shader'
  - 'GPUDevice'
references:
  - references/domains/motion/motion-performance.md
---

# WebGPU Compute & Render Performance

Engineering guide for high-throughput WebGPU compute/render pipelines: memory-aligned WGSL layouts, explicit resource lifecycle (`destroy()`), non-blocking buffer readbacks, device-lost recovery, and WebGL2/Canvas2D capability fallbacks.

## Scope & Activation Boundaries

- **Activate when:** Building or optimizing WebGPU (`navigator.gpu`) shaders, WGSL compute/render passes, `GPUBuffer`/`GPUTexture` allocations, or high-volume particle/data visualizations (>1,000 dynamic entities).
- **Do NOT activate when:** Animating standard DOM elements, CSS transitions (`transitions-dev`), SVG icons (`svg-animation`), or GSAP timelines (`gsap-core`). Never introduce WebGPU for routine UI interactions.

## Core Pipeline & Memory Rules

1. **Strict WGSL alignment & padding:** Uniform buffers require 16-byte alignment for arrays/structs; `vec3<f32>` in storage/uniform arrays has 16-byte alignment (12-byte size + 4-byte padding). Prefer `vec4<f32>` or explicit `align(16)` / padding fields so CPU `Float32Array` byte offsets match WGSL memory layout 1:1.
2. **Pre-allocate and reuse GPU buffers:** Never call `device.createBuffer()` or `device.createBindGroup()` inside the `requestAnimationFrame` loop. Allocate persistent ping-pong/staging buffers once at init or resize, and update uniforms via `device.queue.writeBuffer()`.
3. **Explicit GPU memory cleanup:** WebGPU buffers, textures, and query sets hold native VRAM until GC or explicit release. Always invoke `.destroy()` on replaced swap textures, staging buffers, and stale resources on resize or component unmount, and cancel active `requestAnimationFrame` loops.
4. **Never block on GPU readback:** Use a dedicated `MAP_READ | COPY_DST` staging buffer, await `stagingBuffer.mapAsync(GPUMapMode.READ)`, copy out with `new Float32Array(stagingBuffer.getMappedRange()).slice()`, then call `stagingBuffer.unmap()` immediately. Skip unnecessary readbacks when results stay on GPU for rendering.
5. **Respect `prefers-reduced-motion`:** Pause continuous particle simulations or render a static initial frame when `(prefers-reduced-motion: reduce)` matches (or provide an explicit user play/pause control).

## WGSL Compute & Alignment Example

```wgsl
struct SimParams {
  deltaTime: f32,
  particleCount: u32,
  _pad0: u32,
  _pad1: u32, // 16-byte uniform struct alignment
}

@group(0) @binding(0) var<uniform> params: SimParams;
@group(0) @binding(1) var<storage, read_write> particles: array<vec4<f32>>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= params.particleCount) {
    return;
  }
  var p = particles[idx];
  p.y -= 9.8 * params.deltaTime;
  particles[idx] = p;
}
```

Dispatch with `pass.dispatchWorkgroups(Math.ceil(particleCount / 64))` inside a single `GPUCommandEncoder` per frame, batching compute and render passes into one `device.queue.submit([encoder.finish()])` when feasible.

## Initialization, Device-Lost Recovery & Fallback

Always feature-detect `navigator.gpu`, null-check both `requestAdapter()` and `requestDevice()`, validate `canvas.getContext('webgpu')`, handle `device.lost`, and degrade gracefully to WebGL2 / Canvas 2D / static fallback:

```ts
export interface GpuSession {
  device: GPUDevice;
  context: GPUCanvasContext;
  format: GPUTextureFormat;
  dispose: () => void;
}

export async function initWebGpu(canvas: HTMLCanvasElement, onFallback: () => void): Promise<GpuSession | null> {
  if (typeof navigator === 'undefined' || !('gpu' in navigator)) {
    onFallback();
    return null;
  }

  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) {
    onFallback();
    return null;
  }

  const device = await adapter.requestDevice();
  const context = canvas.getContext('webgpu');
  if (!context) {
    device.destroy();
    onFallback();
    return null;
  }

  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'premultiplied' });

  let disposed = false;
  device.lost.then(info => {
    if (!disposed && info.reason !== 'destroyed') {
      onFallback();
    }
  });

  device.addEventListener('uncapturederror', event => {
    // Surface validation/out-of-memory errors instead of silent black frames.
    console.error('WebGPU uncaptured error:', event.error.message);
  });

  return {
    device,
    context,
    format,
    dispose() {
      disposed = true;
      context.unconfigure();
      device.destroy();
    },
  };
}
```

## Canvas Sizing & Listener Safety

- Clamp `devicePixelRatio` (e.g., `Math.min(window.devicePixelRatio || 1, 2)`) and canvas dimensions against `device.limits.maxTextureDimension2D` before calling `context.configure()` or reallocating depth textures.
- Pause the render loop when `document.hidden` is `true` (`visibilitychange`) or when scrolled off-screen (`IntersectionObserver`).
- Keep `wheel` / `touchmove` camera listeners `{ passive: true }` unless inside an explicit pointer-locked / dedicated full-viewport 3D canvas where zoom capture is explicitly requested and keyboard navigation remains unobstructed.

## Failure Handling & Capability Fallbacks

- **Unsupported browser / disabled GPU / software blocklist:** `requestAdapter()` returns `null` cleanly — route immediately to WebGL2, Canvas 2D, or static poster artwork via `onFallback()`.
- **Validation error or OOM:** Catch via `device.pushErrorScope('validation')` during pipeline setup and listen to `uncapturederror` rather than failing silently.
- **Unmapped or mid-readback destroyed buffer:** Guard `mapAsync` promises against component unmount/disposal (`if (disposed) return;`) and unmap cleanly in `finally`.
- **Tab backgrounding / thermal throttling:** Cap `deltaTime` (e.g. `Math.min(rawDt, 0.05)`) so resuming a backgrounded tab never explodes physics integration.

## Verification Checklist

- `navigator.gpu`, `requestAdapter()`, `requestDevice()`, and `canvas.getContext('webgpu')` are all guarded with explicit WebGL2/Canvas2D/static fallbacks.
- WGSL uniform/storage structs use 16-byte aligned fields (`vec4<f32>` or explicit padding) matching JS typed-array offsets.
- Zero per-frame `createBuffer()` / `createBindGroup()` allocations inside `requestAnimationFrame`.
- Teardown cancels `requestAnimationFrame`, calls `buffer.destroy()` / `texture.destroy()`, `context.unconfigure()`, and `device.destroy()`.
- `device.lost` and `uncapturederror` are handled; `deltaTime` is clamped; `prefers-reduced-motion` pauses continuous animation.
