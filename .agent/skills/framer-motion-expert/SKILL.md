---
name: framer-motion-expert
description: 'Implement React animations with framer-motion or motion/react v12+: motion primitives, AnimatePresence, layoutId/LayoutGroup, useScroll, useMotionValue, LazyMotion, and MotionConfig reducedMotion.'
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
  - 'framer-motion'
  - 'motion/react'
  - 'AnimatePresence'
  - 'layoutId'
  - 'useMotionValue'
  - 'LazyMotion'
---

# Framer Motion / Motion (React) — API & Performance Reference

Verify `package.json` first: projects import either `'framer-motion'` or v12+ `'motion/react'`. Match the installed package and never mix both. Defer timing/spring selection to `motion-engineering` / `to-spring-or-not-to-spring`.

## Activation Boundaries

- **Activate when:** Authoring or debugging React animations using `framer-motion` or `motion/react` (`motion.*`, `AnimatePresence`, `layout`/`layoutId`, `useScroll`, `useAnimate`, `useMotionValue`, `LazyMotion`).
- **DO NOT activate when:** No Motion package is installed and CSS/WAAPI suffices, or the project uses GSAP (`gsap-react`).

## High-Frequency API Traps

- Use lowercase `motion.div` (or `m.div` inside `<LazyMotion>`), never `<Motion>` or `motion()`.
- `exitBeforeEnter` was removed — use `<AnimatePresence mode="wait">`.
- `exit` runs only inside `<AnimatePresence>` with unique `key` props on direct children.
- Spring transitions take **either** `{ stiffness, damping, mass }` **or** `{ duration, bounce }`, never both.
- `viewport.once` defaults to `false` — pass `viewport={{ once: true, amount: 0.3 }}` for entrance reveals.
- `layout` and `drag` require `domMax` in `<LazyMotion features={domMax}>` (`domAnimation` omits them).
- Cross-tree `layoutId` morphs require a shared `<LayoutGroup>` ancestor.
- Rotation prop is `rotate` (not GSAP's `rotation`); `useAnimate()` returns `[scope, animate]`.
- Next.js App Router requires `'use client'` in files rendering `motion.*` or Motion hooks.

## Core Patterns

### 1. Presence & Staggered Variants
```tsx
'use client';
import { AnimatePresence, motion } from 'framer-motion'; // or 'motion/react'

const list = { hidden: {}, visible: { transition: { staggerChildren: 0.06, delayChildren: 0.08 } } };
const row = {
  hidden: { opacity: 0, y: 16 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.24, ease: [0.16, 1, 0.3, 1] } },
  exit: { opacity: 0, y: -12, transition: { duration: 0.16 } },
};

<motion.ul variants={list} initial="hidden" animate="visible">
  <AnimatePresence mode="popLayout" initial={false}>
    {items.map(item => (
      <motion.li key={item.id} layout="position" variants={row} exit="exit">{item.label}</motion.li>
    ))}
  </AnimatePresence>
</motion.ul>;
```

### 2. Zero-Re-Render MotionValues & LazyMotion
```tsx
const x = useMotionValue(0);
const smoothX = useSpring(x, { stiffness: 320, damping: 32 });
const skewX = useTransform(useVelocity(x), [-1000, 0, 1000], [-10, 0, 10]);
<motion.div drag="x" dragConstraints={{ left: -120, right: 120 }} dragElastic={0.2} style={{ x: smoothX, skewX }} />;
```
Wrap the app in `<MotionConfig reducedMotion="user"><LazyMotion features={domAnimation} strict>{children}</LazyMotion></MotionConfig>` and use `m.div` (or `domMax` for `layout`/`drag`).

## Decisions & Negative Constraints

- **Animate** `x`, `y`, `scale`, `rotate`, and `opacity`; avoid animating `width`, `height`, `top`, `left` on lists (`layout="position"` prevents font stretch).
- **Avoid** syncing `useMotionValue` into `useState` inside frame/drag callbacks or blurring dozens of staggered items at once.
- **Legitimate exceptions:** Single low-frequency `height: 'auto'` accordions inside `<AnimatePresence>` are acceptable when profiled smooth.

## Failure Handling & Fallbacks

- Pair `<MotionConfig reducedMotion="user">` with visible SSR HTML so server markup matches first client render; use `useReducedMotion()` for custom SVG/canvas values.

## Verification Criteria

- Imports match `package.json` (`framer-motion` OR `motion/react`) with `'use client'` in RSC trees.
- Every `exit` sits inside `<AnimatePresence>` with stable `key`s; no mixed `{ stiffness, duration }` springs; high-frequency values stay in `useMotionValue` with reduced-motion enabled.
