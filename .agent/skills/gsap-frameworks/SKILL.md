---
name: gsap-frameworks
description: 'Integrates GSAP v3 into Vue, Nuxt, Svelte, SvelteKit, Astro, and vanilla component lifecycles with scoped gsap.context(), ScrollTrigger.refresh() timing, and clean unmount teardown.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - gsap-core
trigger:
  - 'gsap vue'
  - 'gsap svelte'
  - 'gsap nuxt'
  - 'gsap.context'
  - 'gsap astro'
references:
  - references/domains/motion/gsap-v3-lifecycle.md
  - references/domains/motion/motion-performance.md
---

# GSAP Framework Lifecycles (Vue, Svelte, Astro, Vanilla)

Lifecycle integration guide for mounting, scoping, refreshing, and tearing down GSAP v3 animations across non-React component frameworks.

## Scope & Activation Boundaries

- **Activate when:** `gsap` is installed or explicitly requested in Vue 3 / Nuxt, Svelte 4/5 / SvelteKit, Astro, Web Components, or modular vanilla JS views with mount/destroy lifecycles.
- **Do NOT activate when:** The project is React or Next.js (use `gsap-react` for `useGSAP()` and `contextSafe`), or when no GSAP dependency is present and framework-native transitions (Vue `<Transition>`, Svelte `transition:`) already satisfy the requirement.

## Core Lifecycle Contract

Every framework integration must uphold four invariants:

1. **Register plugins once at app boot** (e.g. `main.ts`, Nuxt client plugin, or app entry), never inside component render bodies.
2. **Initialize strictly after DOM mount** (`onMounted`, `onMount`, `connectedCallback`, or Astro client script after DOM ready) and guard that the container ref is non-null.
3. **Scope every selector** by passing the container element as the second argument to `gsap.context(fn, containerEl)` so `.card` never hits sibling instances.
4. **Revert on teardown** via `ctx?.revert()`, which kills active tweens, timelines, and ScrollTriggers created inside the callback and restores inline styles.

## Vue 3 (`<script setup>`) & Nuxt

Use a single-layer `gsap.matchMedia()` (which creates its own scoped context) or a plain `gsap.context()` — never create a `gsap.matchMedia()` inside `gsap.context()` without reverting `mm` explicitly, or `matchMedia` listeners will leak across unmounts:

```vue
<script setup lang="ts">
import { onMounted, onUnmounted, nextTick, ref } from 'vue';
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

const rootEl = ref<HTMLElement | null>(null);
let mm: gsap.MatchMedia | undefined;

onMounted(async () => {
  if (!rootEl.value || typeof window === 'undefined') return;
  await nextTick();
  mm = gsap.matchMedia();
  mm.add(
    { reduce: '(prefers-reduced-motion: reduce)' },
    context => {
      if (context.conditions?.reduce) {
        gsap.set('.tile', { autoAlpha: 1, y: 0 });
        return;
      }
      gsap.from('.tile', {
        autoAlpha: 0,
        y: 20,
        duration: 0.35,
        stagger: 0.06,
        ease: 'power2.out',
        clearProps: 'transform',
      });
    },
    rootEl.value,
  );
});

onUnmounted(() => {
  mm?.revert();
});
</script>
```

When reduced-motion branching isn't needed inside the component (e.g. handled globally), a plain `ctx = gsap.context(() => { ... }, rootEl.value)` reverted via `ctx?.revert()` in `onUnmounted` is equally clean.

- **Nuxt SSR:** Guard all GSAP calls inside `onMounted` or a `*.client.ts` plugin so server rendering never evaluates DOM/ScrollTrigger globals.
- **Dynamic lists / async data:** After data updates mutate heights, `await nextTick()` and call a debounced `ScrollTrigger.refresh()`.
- **KeepAlive:** When views are cached with `<KeepAlive>`, pause/revert in `onDeactivated` and rebuild/resume in `onActivated`.

## Svelte / SvelteKit

Use `onMount` with a returned cleanup function, binding the root node with `bind:this={rootEl}`:

```svelte
<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { gsap } from 'gsap';
  import { ScrollTrigger } from 'gsap/ScrollTrigger';

  let rootEl: HTMLElement | null = null;

  onMount(() => {
    if (!rootEl) return;
    const mm = gsap.matchMedia();
    mm.add(
      { reduce: '(prefers-reduced-motion: reduce)' },
      context => {
        if (context.conditions?.reduce) {
          gsap.set('.row', { autoAlpha: 1 });
          return;
        }
        gsap.from('.row', {
          autoAlpha: 0,
          y: 16,
          duration: 0.3,
          stagger: 0.05,
          scrollTrigger: { trigger: rootEl, start: 'top 85%', once: true },
        });
      },
      rootEl,
    );
    return () => mm.revert();
  });
</script>

<section bind:this={rootEl}>
  <div class="row">One</div>
  <div class="row">Two</div>
</section>
```

- In SvelteKit, guard plugin registration and ScrollTrigger calls behind `onMount` or `browser` from `$app/environment`.
- After asynchronous state changes affect layout, call `await tick()` before `ScrollTrigger.refresh()`.
- In Svelte 5 runes, `$effect(() => { ... return () => ctx.revert(); })` mirrors the same mount/cleanup contract.

## Astro View Transitions & Vanilla Modules

- When Astro view transitions are enabled, initialize inside `document.addEventListener('astro:page-load', setup)` and tear down inside `document.addEventListener('astro:before-swap', () => ctx?.revert())` to avoid duplicate listeners or stale ScrollTriggers across soft navigations.
- Any `wheel`/`touchstart`/`touchmove` listener attached alongside GSAP must pass `{ passive: true }` and never call `preventDefault()`.

## Failure Handling & Capability Fallbacks

- **Null container ref:** Always early-return when the bound ref is null (e.g., conditional `v-if` / `{#if}` render) rather than letting GSAP fall back to document-wide selectors.
- **SSR import hazards:** Some bundlers execute top-level plugin code during SSR. Dynamically import `gsap/ScrollTrigger` inside `onMounted`/`onMount` if server crashes occur.
- **Route transition leak:** Unreverted `ScrollTrigger` pins lock scroll positions or inject ghost pin-spacers on subsequent routes; verify teardown removes `.pin-spacer` wrappers.
- **No JS / reduced motion:** Keep content readable in base CSS (avoid leaving elements permanently at `opacity: 0` without a no-JS/error fallback or `from()` restoration).
- **Async handler safety:** Animations triggered inside later click handlers aren't tracked automatically — create them inside `ctx.add(() => { ... })` so unmount reverts them too.

## Verification Checklist

- Confirm plugins are registered once at app entry or client plugin rather than per render.
- Verify every component creates tweens/ScrollTriggers inside a scoped `gsap.context()` or `gsap.matchMedia()` bound to the component root ref.
- Verify teardown invokes `.revert()` in `onUnmounted`, `onMount` return, `$effect` return, or `astro:before-swap`.
- Check that async content updates invoke `ScrollTrigger.refresh()` after `nextTick()`/`tick()`.
- Ensure SSR builds succeed with zero `window`/`document is not defined` errors.
