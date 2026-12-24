---
name: page-transition-animation
description: 'Implement SPA and MPA route transitions using the native View Transitions API (@view-transition, startViewTransition, unique view-transition-name) or React AnimatePresence fallbacks.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - motion-engineering
  - accessible-animation
tools: Read, Grep, Glob, Edit, Write
inputs:
  task: 'string'
  target_file: 'string'
outputs:
  result: 'string'
  verification_status: 'boolean'
trigger:
  - 'page transition'
  - 'route transition'
  - 'view transition'
  - 'startViewTransition'
  - '@view-transition'
---

# Page Transition Animation — View Transitions & Route Motion

Route transitions should preserve spatial orientation without delaying navigation. Prefer the browser-native View Transitions API first (zero JS runtime, works for MPAs and SPAs), falling back cleanly when unsupported.

## Activation Boundaries

- **Activate when:** Implementing MPA cross-document transitions (`@view-transition`), SPA `document.startViewTransition()` wrappers, shared-element hero morphs (`view-transition-name`), or React route transition wrappers.
- **DO NOT activate when:** Animating in-page modals/popovers (`micro-interaction`) or single-view `layoutId` transitions (`framer-motion-expert`).

## Architecture Patterns

### 1. Native CSS View Transitions (`@view-transition`)
```css
@view-transition {
  navigation: auto;
}

@media (prefers-reduced-motion: no-preference) {
  ::view-transition-old(root) { animation: 180ms cubic-bezier(0.7, 0, 0.84, 0) both vt-fade-out; }
  ::view-transition-new(root) { animation: 220ms cubic-bezier(0.16, 1, 0.3, 1) both vt-fade-in; }
}

@media (prefers-reduced-motion: reduce) {
  ::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) {
    animation-duration: 120ms !important;
  }
}
```
**Uniqueness rule:** Never assign the same `view-transition-name` to multiple visible list cards simultaneously—apply it only to the clicked item right before navigation (or give each card a unique ID matching the target detail hero). Duplicate names abort the entire transition.

### 2. SPA `document.startViewTransition` Wrapper
```ts
export async function navigateWithViewTransition(performNavigation: () => void | Promise<void>) {
  if (
    typeof document === 'undefined' ||
    !('startViewTransition' in document) ||
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  ) {
    await performNavigation();
    return;
  }

  const transition = document.startViewTransition(async () => {
    await performNavigation();
  });
  try {
    await transition.finished;
  } catch {
    // Rapid double-navigation skips the prior transition; routing still succeeds
  }
}
```

### 3. Next.js App Router Caveat (`AnimatePresence`)
Wrapping App Router `{children}` directly in `<AnimatePresence mode="wait"><motion.div key={pathname}>` frequently cuts off exit animations because Next.js swaps `LayoutRouterContext` immediately upon navigation. Prefer native View Transitions (or React/Next ViewTransition support when enabled in the project's version) rather than blocking clicks behind `mode="wait"` timers.

## Decisions & Negative Constraints

- **Cap perceived route transition <=250–300ms** so navigation feels instantaneous.
- **Avoid** awaiting slow network fetches inside `startViewTransition(...)`'s callback—the browser freezes the old snapshot while awaiting, locking the UI. Preload or render skeletons immediately instead.
- **Legitimate exceptions:** Instant `0ms` navigation cuts are preferred in admin consoles and high-frequency search workflows.

## Failure Handling & Fallbacks

- **Unsupported browsers:** `if (!('startViewTransition' in document))` executes `performNavigation()` immediately.
- **Cancelled transitions (`AbortError`):** Catch `transition.ready` / `transition.finished` rejections cleanly and ensure focus/scroll restoration still runs.

## Verification Criteria

- Navigation works immediately when `startViewTransition` is absent or aborted by rapid re-clicks.
- Zero duplicate `view-transition-name` declarations exist in list/grid views.
- Slow data fetches execute outside the `startViewTransition` snapshot callback; reduced motion collapses to `<=150ms` cross-fade or instant cut.
