---
name: lottie-animation
description: 'Integrate, theme, lazy-load, and clean up Lottie JSON and dotLottie (.lottie) players with verified package APIs, offscreen pausing, reduced-motion static frames, and poster fallbacks.'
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
  - 'lottie'
  - 'dotlottie'
  - '.lottie'
  - 'lottie-web'
---

# Lottie Animation — dotLottie & Runtime Lifecycle Control

Check `package.json` before coding to match the installed player (`@lottiefiles/dotlottie-react`, `@dotlottie/react-player`, `lottie-react`, or `lottie-web`)—ref/callback APIs differ significantly across packages.

## Activation Boundaries

- **Activate when:** Embedding, controlling, theming, lazy-loading, or cleaning up Lottie `.json` or dotLottie `.lottie` animations.
- **DO NOT activate when:** Simple icon swaps, spinners, or geometric transitions fit pure CSS/SVG (`morphing-icons`, `svg-animation`), or no Lottie asset is involved.

## Format & Performance Rules

1. **Prefer `.lottie` containers over raw `.json`**: Compressed `.lottie` archives typically cut payload sizes by 50–80% while bundling fonts/images.
2. **Choose renderer deliberately**: Use `canvas` for multi-layer/masked illustrations on long pages; reserve SVG renderer for small crisp icons.
3. **Code-split & lazy-load**: Dynamically `import()` the player and defer fetching offscreen assets until `IntersectionObserver` proximity (`rootMargin: '200px'`).
4. **Pause offscreen & clean up**: Call `pause()` outside the viewport and remove event listeners / call `destroy()` on unmount.

## React Pattern (`@lottiefiles/dotlottie-react` — verify installed version)

```tsx
'use client';
import { useEffect, useState } from 'react';
import type { DotLottie } from '@lottiefiles/dotlottie-react';
import { DotLottieReact } from '@lottiefiles/dotlottie-react';

export function ControlledLottie({
  src,
  label,
  fallback,
}: {
  src: string;
  label: string;
  fallback: React.ReactNode;
}) {
  const [dotLottie, setDotLottie] = useState<DotLottie | null>(null);
  const [failed, setFailed] = useState(false);
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (mq) setReduced(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq?.addEventListener('change', onChange);
    return () => mq?.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (!dotLottie) return;
    const onError = () => setFailed(true);
    dotLottie.addEventListener('loadError', onError);
    if (reduced) dotLottie.pause();
    return () => dotLottie.removeEventListener('loadError', onError);
  }, [dotLottie, reduced]);

  if (failed) return <>{fallback}</>;

  return (
    <div
      role="img"
      aria-label={label}
      onMouseEnter={() => !reduced && dotLottie?.play()}
      onMouseLeave={() => dotLottie?.stop()}
      className="h-12 w-12"
    >
      <DotLottieReact src={src} autoplay={false} loop={false} dotLottieRefCallback={setDotLottie} />
    </div>
  );
}
```

## Decisions & Negative Constraints

- **Verify** actual player API before writing refs (`// VERIFY:` if API version is uncertain); never type player refs as `any`.
- **Avoid** unconditional `autoplay` + `loop` under `prefers-reduced-motion: reduce`; pause on a clear resting frame or render the static fallback, and expose a Pause button for loops >5s.
- **Avoid** bundling multi-hundred-KB Lottie JSON directly into JS chunks—serve from `public/` or CDN with immutable cache headers.
- **Legitimate exceptions:** User-triggered confirmation animations (`loop={false}`) may play once on completion when reduced motion is off.

## Failure Handling & Fallbacks

- **Asset 404 / corrupt file / WASM failure:** Catch `loadError` (and React error boundary around WASM players) and render a fixed-dimension static SVG/PNG fallback to prevent CLS.
- **Dynamic theming:** Use dotLottie themes or named slot colors only if supported by the asset; CSS variables do not recolor canvas pixels.

## Verification Criteria

- Player import matches `package.json` with typed ref/callback and listener cleanup on unmount.
- Fixed-size static fallback renders on `loadError`; `prefers-reduced-motion: reduce` halts looping/autoplay.
- Offscreen animations pause or defer loading via `IntersectionObserver`.
