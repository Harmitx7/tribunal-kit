---
name: emil-design-eng
description: 'Applies pragmatic design-engineering judgment to interactive UI: frequency-gated animation decisions, custom easing curves, origin-aware popovers, tactile press states, and Before/After review tables.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - accessible-animation
  - motion-engineering
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'design-eng'
  - 'design-engineering'
  - 'emil'
  - 'interaction-polish'
  - 'popover-origin'
---

# Design Engineering — Precision Craft & Invisible Correctness

Focuses on the compounding micro-details that separate responsive, trustworthy interfaces from sluggish or brittle ones. Taste is treated as repeatable engineering judgment: frequency, physics, origin, and restraint.

## Precedence & Non-Activation

- **Precedence:** T2 (`prefers-reduced-motion: reduce`, visible `:focus-visible`, WCAG contrast) and T4 (keyboard-first operator speed) override animation craft.
- **Activate when:** Building or reviewing interactive components (buttons, popovers, dropdowns, drawers, toasts, tabs, lists) where perceived speed, easing, origin, or press feedback matters.
- **Do NOT activate when:** Writing static print/PDF layouts, backend services, or full WebGL/GSAP cinematic scroll narratives (use `gsap-timeline` / `webgpu-performance`).

## 1. The Animation Decision Framework (Ask in Order)

### Step 1: Should It Animate At All?
| Interaction Frequency | Decision |
| :--- | :--- |
| **100+ times/day** (keyboard shortcuts, command palette nav, table cell focus) | **Do not animate.** Instant feedback preserves flow. |
| **Tens of times/day** (row hovers, filter toggles, tab switches) | Remove or cap at `≤120–150ms` minimal opacity/color transition. |
| **Occasional** (modals, drawers, dropdowns, toasts) | Crisp `150–250ms` compositor-only transition. |
| **Rare / first-time** (onboarding milestones, empty-state reveal) | Moderate motion or tactile delight permitted. |

**Rule:** Never animate keyboard-initiated switching (arrow keys, shortcut focus moves).

### Step 2: What Functional Purpose Does It Serve?
Allowed purposes: **spatial continuity** (toast enters/exits same edge), **state indication** (morphing save icon), **feedback** (button press scale), **explanation** (interactive product walkthrough), or **preventing jarring cuts** (content disclosure). Skip motion justified only by "looks cool."

### Step 3: Which Easing Curve?
- **Entering / exiting view:** `cubic-bezier(0.23, 1, 0.32, 1)` (strong `ease-out` — starts brisk, lands softly).
- **Moving / morphing already on screen:** `cubic-bezier(0.77, 0, 0.175, 1)` (strong `ease-in-out`).
- **Hover / color shift:** `ease` (`120–160ms`).
- **Continuous constant motion (marquee/loader):** `linear`.
- **Avoid `ease-in` on UI chrome:** Delayed acceleration reads as sluggish input lag.

### Step 4: How Fast?
| Element | Target Duration |
| :--- | :--- |
| Button `:active` press | `100–160ms` |
| Tooltips & small popovers | `125–200ms` |
| Dropdowns, menus, selects | `150–220ms` |
| Modals, sheets, drawers | `200–300ms` (rarely up to `350ms` on large surfaces) |

Stay **under `300ms`** for standard interactive UI. Exit slightly faster than entrance (`~0.75×`).

## 2. Core Component Craft Rules

- **Press feedback:** Apply `transform: scale(0.97)` on `:active` (avoid shaking adjacent layout boxes; respect `prefers-reduced-motion`).
- **Never enter from `scale(0)`:** Start from `scale(0.95–0.97)` + `opacity: 0` so elements feel grounded rather than conjured from nothing.
- **Origin-aware floating surfaces:** Popovers, menus, and tooltips scale from their trigger anchor (e.g., `transform-origin: var(--radix-popover-content-transform-origin)` or explicit edge). Viewport-centered modals keep `center`.
- **Explicit properties only:** Never write `transition: all`; name exact compositor-safe properties (`transform`, `opacity`, `color`, `background-color`, `border-color`).
- **Interruptibility & hover flicker:** Let hover tooltips transition cleanly without blocking pointer events; add subtle open delay (`~150–300ms`) where accidental brushing causes noise.

## 3. Required UI Review Format

When reviewing component interaction code, output a **Markdown table** (never stacked Before/After lists):

| Before | After | Why |
| :--- | :--- | :--- |
| `transition: all 300ms` | `transition: transform 160ms cubic-bezier(0.23, 1, 0.32, 1)` | Avoids unintended layout/paint transitions; responsive ease-out. |
| `transform: scale(0)` | `transform: scale(0.95); opacity: 0` | Avoids jarring zero-point pop-in. |
| `ease-in` on dropdown | `cubic-bezier(0.23, 1, 0.32, 1)` (`180ms`) | Instant initial reaction without perceived lag. |
| No `:active` press state | `transform: scale(0.97)` on `:active` | Immediate tactile confirmation of click/tap. |
| `transform-origin: center` on popover | `transform-origin: var(--radix-popover-content-transform-origin)` | Anchors spatial motion to the trigger control. |

## Failure Handling & Verification

- **No Browser / Static Check:** Verify CSS properties, easing curves, `transform-origin`, `prefers-reduced-motion`, and zero `transition: all` declarations. Mark perceived responsiveness/frame smoothness `[UNVERIFIED — requires live interaction]`.
- **Missing Dependency:** Do not introduce `framer-motion`/`motion` unless verified in `package.json`; standard CSS transitions + `@starting-style` cover most component interactions cleanly.
- **Verify:** Review outputs use the Before/After/Why Markdown table, every animated property is compositor-friendly, and keyboard-frequent controls stay instant.
