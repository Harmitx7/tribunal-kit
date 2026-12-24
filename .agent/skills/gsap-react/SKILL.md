---
name: gsap-react
description: 'Implements GSAP v3 animations in React and Next.js using @gsap/react useGSAP(), scope refs, contextSafe() event wrappers, revertOnUpdate, SSR guards, and strict unmount cleanup.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - gsap-core
trigger:
  - 'useGSAP'
  - '@gsap/react'
  - 'gsap react'
  - 'gsap nextjs'
  - 'contextSafe'
references:
  - references/domains/motion/gsap-v3-lifecycle.md
  - references/domains/motion/motion-performance.md
---

# GSAP in React & Next.js

Lifecycle-safe React integration using `@gsap/react` (`useGSAP()`), scoped refs, `contextSafe()` wrappers, and Strict Mode / SSR guarantees.

## Scope & Activation Boundaries

- **Activate when:** `gsap` is installed or explicitly requested inside a React or Next.js codebase (React 18/19, Strict Mode, App Router/Pages Router, Vite SPA).
- **Do NOT activate when:** The project uses Motion (`framer-motion`) / React Spring without GSAP, or when targeting Vue/Svelte (use `gsap-frameworks`). Do not install `gsap` or `@gsap/react` unless the user requested GSAP.

## Preflight Manifest Check

1. Confirm both `gsap` and `@gsap/react` in `package.json`. If only `gsap` is installed, use the `gsap.context()` inside `useEffect()` fallback below and note `@gsap/react` as optional.
2. In Next.js App Router, verify the animated component declares `'use client'` at line 1.
3. Verify React 18/19 Strict Mode double-mount behavior will safely revert and re-create every tween and ScrollTrigger.

## Primary Pattern: `useGSAP()`

Register `useGSAP` once (with any GSAP plugins) at module/app scope before calling it:

```tsx
'use client';

import { useRef } from 'react';
import gsap from 'gsap';
import { useGSAP } from '@gsap/react';

gsap.registerPlugin(useGSAP);

export function FeatureDeck({ activeId }: { activeId: string }) {
  const containerRef = useRef<HTMLDivElement>(null);

  const { contextSafe } = useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add(
        { reduce: '(prefers-reduced-motion: reduce)' },
        context => {
          if (context.conditions?.reduce) {
            gsap.set('.card', { autoAlpha: 1, y: 0 });
            return;
          }
          gsap.from('.card', {
            autoAlpha: 0,
            y: 20,
            duration: 0.35,
            stagger: 0.06,
            ease: 'power2.out',
            clearProps: 'transform',
          });
        },
        containerRef.current ?? undefined,
      );
      return () => mm.revert();
    },
    { scope: containerRef, dependencies: [activeId], revertOnUpdate: true },
  );

  const handleNudge = contextSafe(() => {
    gsap.to('.card', { x: 8, duration: 0.16, yoyo: true, repeat: 1, overwrite: 'auto' });
  });

  return (
    <div ref={containerRef}>
      <button type="button" onClick={handleNudge}>Preview</button>
      <div className="card">Alpha</div>
      <div className="card">Beta</div>
    </div>
  );
}
```

Key `useGSAP` configuration details:

- **`scope`:** Ref or element limiting all selector strings (`.card`) inside the callback and `contextSafe` calls to that subtree.
- **`dependencies`:** Empty array by default (runs once on mount). Supply reactive deps when the animation must re-sync on prop/state changes.
- **`revertOnUpdate: true`:** Reverts previous tweens, ScrollTriggers, and inline styles before running the updated effect — critical when props change dynamically.
- **No double-wrapping:** Never call `gsap.context()` inside `useGSAP()` — the hook creates and manages its own context automatically.

## Event Handlers & Async Callbacks (`contextSafe`)

Tweens created *after* `useGSAP()` finishes (click handlers, timeouts, resolved fetches, `pointerenter`) are NOT automatically tracked in the context unless wrapped with `contextSafe()`:

```tsx
const { contextSafe } = useGSAP({ scope: containerRef });

const onHover = contextSafe((el: HTMLElement) => {
  gsap.to(el, { scale: 1.03, duration: 0.16, ease: 'power2.out', overwrite: 'auto' });
});
```

When manually attaching native DOM listeners inside `useGSAP`, always return a cleanup calling `removeEventListener`, and pass `{ passive: true }` for `wheel`/`touchstart`/`touchmove` listeners (never call `preventDefault()`).

## Fallback When `@gsap/react` Is Absent

```tsx
useEffect(() => {
  const root = containerRef.current;
  if (!root) return;
  const ctx = gsap.context(() => {
    gsap.from('.item', { autoAlpha: 0, y: 16, duration: 0.3, stagger: 0.05 });
  }, root);
  return () => ctx.revert();
}, []);
```

Use `useEffect` (not unguarded `useLayoutEffect`) if SSR warnings appear in Next.js, or guard client-only mounting.

## SSR & Hydration Safety

- Never execute `gsap.set()`, `ScrollTrigger.create()`, or plugin registration against `window` during server rendering.
- Keep initial markup readable and hydration-safe; avoid rendering mismatched inline styles on server vs client.
- If a third-party plugin breaks server bundling, load it via dynamic `import('gsap/ScrollTrigger')` inside `useGSAP()` / `useEffect()` and cancel with an `isMounted` flag if the component unmounts mid-import.

## Failure Handling & Capability Fallbacks

- **Strict Mode double invocation:** If an element briefly flashes invisible or gets stuck at `opacity: 0`, verify `from()`/`fromTo()` runs inside `useGSAP()` so unmount cleanly reverts inline styles before remount.
- **Stale closure / unmounted mutation:** Always wrap post-mount callbacks in `contextSafe()` and abort pending fetches/timers on cleanup so tweens never target unmounted refs.
- **Missing `containerRef.current`:** Conditional rendering can unmount the ref before an effect re-runs; guard `if (!containerRef.current) return;` before DOM operations.
- **Reduced motion:** Handle `(prefers-reduced-motion: reduce)` with `gsap.set()` instant reveals and return `mm.revert()` from the hook cleanup.

## Verification Checklist

- Confirm `'use client'` is present on Next.js App Router animated components.
- Verify `gsap.registerPlugin(useGSAP, ...)` runs once outside component render bodies.
- Confirm every selector string runs inside a `scope` ref (`useGSAP(..., { scope: containerRef })` or `gsap.context(..., root)`).
- Check that click/hover/async handlers creating tweens are wrapped in `contextSafe()`.
- Verify manual DOM listeners are removed in the returned cleanup and scroll/touch listeners use `{ passive: true }`.
- Confirm zero hydration warnings and clean teardown under React Strict Mode.
