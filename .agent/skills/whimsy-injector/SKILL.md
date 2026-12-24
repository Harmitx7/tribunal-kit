---
name: whimsy-injector
description: 'Injects disciplined, accessible micro-animations (entrances, hover lift, shimmer skeletons, feedback shakes, View Transitions) bounded by page quotas, GPU-only properties, and reduced-motion.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - delight
  - micro-interaction
  - 60fps-animation
  - accessible-animation
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'whimsy-injector'
  - 'add-delight-motion'
  - 'micro-animations'
  - 'ui-liveliness'
---

# Whimsy Injector — Quota-Bounded Micro-Animations

Adds purposeful motion polish that guides attention, confirms actions, and establishes spatial continuity **without violating frame budgets, layout stability, or vestibular safety.**

## Precedence & Non-Activation

- **Precedence:** T2 (`prefers-reduced-motion: reduce`, WCAG 2.3.3, zero CLS) and T4 (never delay high-frequency `100+/day` keyboard workflows) override motion flair.
- **Activate when:** Polishing finished components/pages that feel stiff or lifeless, implementing micro-feedback (copy, error shake, reveal), or pairing motion with a quiet design system.
- **Do NOT activate when:** Building static print views, dense low-latency operator tables where motion slows triage, or heavy WebGL/scroll-rigged storytelling (`gsap-scrolltrigger` / `webgpu-performance`).

## 1. Whimsy Philosophy & Page Quotas

Every animation must justify its existence by **guiding attention**, **confirming an action**, **showing spatial continuity**, or **expressing deliberate brand warmth**.

| Guardrail | Hard Limit | Rationale |
| :--- | :--- | :--- |
| **Distinct animation types per view** | `≤3` | Prevents chaotic carnival motion |
| **Simultaneous animating elements** | `≤5` (or single staggered group capped `≤300ms` total) | Protects mobile GPU & main-thread pacing |
| **Properties animated** | `transform`, `opacity`, `clip-path` (compositor-safe) | Zero layout/paint thrash (`width/height/top/left/margin` banned) |
| **CLS impact** | `0` | Explicit aspect ratios / reserved skeleton heights |
| **Reduced motion** | Mandatory `@media (prefers-reduced-motion: reduce)` | Instant snap or `≤150ms` gentle opacity cross-fade preserving state visibility |

## 2. Duration & Easing Calibration

- **Durations:** Hover/press `100–160ms`; feedback (`shake`/check) `180–300ms`; toast `250ms` in / `200ms` out; component entrances `200–350ms` (stagger `50ms × index`, capped at 5 items); page transitions `150–300ms`; loading shimmer `1200–1800ms`.
- **Pattern Vocabulary:**
  - *Entrances:* Fade-up (`translateY(12–20px)` + opacity), scale-in (`scale(0.95) -> 1`), bounded stagger cascade.
  - *Hover/Press:* Subtle card lift (`translateY(-2px)`), tactile button press (`scale(0.97)`), link underline draw (`background-size: 0% 2px -> 100% 2px`).
  - *Feedback & Transitions:* Checkmark morph, `3`-oscillation error shake, and View Transitions (`view-transition-name`). Reserve milestone confetti/particle bursts strictly for rare first-time completions—never on routine actions or errors.
- **Easing:**
  - Entrances (`decelerate`): `cubic-bezier(0, 0, 0.2, 1)` or `cubic-bezier(0.23, 1, 0.32, 1)`
  - Exits (`accelerate`): `cubic-bezier(0.4, 0, 1, 1)`
  - State shifts (`standard`): `cubic-bezier(0.4, 0, 0.2, 1)`
  - Playful bounce (`spring-like`, toggles/badges only): `cubic-bezier(0.34, 1.56, 0.64, 1)`
  - Avoid `linear` for UI state changes (reserve `linear` for continuous progress/spinners).

## 3. Core Recipes (Dependency-Verified)

Check `package.json` before choosing `framer-motion` or `@vueuse/motion`; default to standard CSS + lightweight `IntersectionObserver` (with `unobserve` + unmount cleanup) when no animation library is installed.

```css
/* Tactile button press + entrance reveal + reduced-motion safe defaults */
.interactive-btn {
  transition:
    transform 150ms cubic-bezier(0.23, 1, 0.32, 1),
    background-color 150ms ease;
}
.interactive-btn:active {
  transform: scale(0.97);
}
.reveal {
  opacity: 0;
  transform: translateY(16px);
  transition: opacity 260ms cubic-bezier(0.23, 1, 0.32, 1), transform 260ms cubic-bezier(0.23, 1, 0.32, 1);
}
.reveal.visible {
  opacity: 1;
  transform: translateY(0);
}

/* Validation error shake (pair with aria-invalid + visible error message) */
@keyframes shake-x {
  0%, 100% { transform: translateX(0); }
  25%, 75% { transform: translateX(-4px); }
  50% { transform: translateX(4px); }
}
.is-error-shake {
  animation: shake-x 260ms cubic-bezier(0.4, 0, 0.2, 1);
}

@media (prefers-reduced-motion: reduce) {
  .interactive-btn,
  .is-error-shake,
  .reveal,
  .skeleton-shimmer {
    animation: none !important;
    transition: opacity 120ms ease !important;
    transform: none !important;
  }
}
```

- **View Transitions API:** Guard calls with `if (document.startViewTransition)` and respect `prefers-reduced-motion` so unsupported browsers fall back to instant DOM updates cleanly.
- **`will-change` discipline:** Apply only dynamically during active gestures/transitions and remove after completion; never scatter `will-change: transform` globally.

## Failure Handling & Verification

- **No Browser / Static Pass:** Audit CSS/JS for compositor-only properties, `IntersectionObserver` cleanup on unmount, `prefers-reduced-motion` rules, and verified `package.json` imports. Mark 60fps smoothness and perceived timing `[UNVERIFIED — requires live browser]`.
- **Verify:** Page stays within `≤3` animation types, zero layout properties animated, zero uncleaned observers/timers, and reduced-motion cleanly preserves all state feedback without motion.
