---
name: apple-design
description: 'Implements fluid physical UI inspired by Apple Human Interface craft: interruptible springs, translucent layered materials with contrast fallbacks, and optical SF-style tracking.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - emil-design-eng
  - accessible-animation
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'apple-design'
  - 'fluid-motion'
  - 'translucent-depth'
  - 'spring-physicality'
  - 'optical-tracking'
---

# Apple Design — Physicality, Translucent Depth & Optical Typography

Applies momentum-preserving interaction physics, light-sensitive layered materials, and optical typographic calibration to web and desktop-grade interfaces.

## Precedence & Non-Activation

- **Precedence:** Accessibility (T2: `prefers-reduced-motion`, `prefers-reduced-transparency`, WCAG `4.5:1` contrast) and explicit brand identity (T3) always override aesthetic translucency or bounce.
- **Activate when:** The brief calls for tactile, fluid, minimalist consumer/pro-tool polish, macOS/iOS-adjacent web ergonomics, or spring-driven sheet/drawer/toggle choreography.
- **Do NOT activate when:** Building native SwiftUI/iOS code (use `swiftui-expert`), brutalist/high-ink editorial sites, or dense ultra-low-latency trading grids where blur layers hurt frame pacing.

## 1. Interruptible Physics-Based Springs

Interactive controls respond to real-world momentum rather than fixed linear curves. When a user taps, presses Escape, or reverses a drag mid-flight, the animation **must preserve velocity** and redirect toward the new target without snapping to origin.

| Archetype | Use For | Mass | Stiffness | Damping | Feel |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **Overdamped (Restrained)** | Modals, sheets, drawers, panel resizes | `1.0` | `200` | `25` | Settles cleanly; minimal or zero overshoot. |
| **Snappy (Tactile)** | Switches, segmented pills, active indicators | `0.5` | `350` | `20` | Fast response; crisp stop. |
| **Bouncy (Micro-delight)** | Rare confirmations, checkmarks, badge pops | `0.8` | `400` | `15` | Controlled single rebound — never on frequent navigation. |

```ts
// Check package.json for motion / framer-motion before importing
export const appleSpring = {
  type: 'spring' as const,
  stiffness: 300,
  damping: 24,
  mass: 0.8,
};
```

**Fallback (no spring library):** Use CSS `transition: transform 220ms cubic-bezier(0.23, 1, 0.32, 1), opacity 180ms ease-out;` and avoid `linear` or `transition: all`. Always disable displacement under `@media (prefers-reduced-motion: reduce)` with an instant snap or `≤150ms` opacity cross-fade.

## 2. Layered Translucent Materials (With Contrast & Transparency Fallbacks)

Translucency preserves spatial context behind sticky headers, popovers, and command overlays. Never place glass on busy, high-contrast content without verifying legible foreground contrast (`≥4.5:1`).

```css
:root {
  --surface-overlay-solid: oklch(0.98 0.004 250);
}

.surface-glass {
  /* Opaque fallback first for unsupported engines or low-contrast contexts */
  background: var(--surface-overlay-solid);
  border: 1px solid oklch(0 0 0 / 0.08);
  box-shadow:
    0 1px 2px 0 oklch(0 0 0 / 0.05),
    0 8px 24px -4px oklch(0 0 0 / 0.08);
}

@supports (backdrop-filter: blur(20px)) {
  .surface-glass {
    background: oklch(0.99 0.002 250 / 0.72);
    backdrop-filter: blur(20px) saturate(180%);
    -webkit-backdrop-filter: blur(20px) saturate(180%);
    border-color: oklch(1 0 0 / 0.35);
  }
}

@media (prefers-color-scheme: dark) {
  :root {
    --surface-overlay-solid: oklch(0.18 0.012 255);
  }
  .surface-glass {
    background: oklch(0.18 0.012 255 / 0.78);
    border-color: oklch(1 0 0 / 0.1);
    box-shadow:
      inset 0 1px 0 0 oklch(1 0 0 / 0.08),
      0 1px 2px 0 oklch(0 0 0 / 0.28),
      0 12px 32px -8px oklch(0 0 0 / 0.45);
  }
}

@media (prefers-reduced-transparency: reduce) {
  .surface-glass {
    background: var(--surface-overlay-solid);
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
  }
}
```

**Performance guard:** Cap simultaneous large `backdrop-filter` layers (≤2 visible blurred surfaces per viewport on mobile). Never stack nested blurred elements.

## 3. Optical Typography & Continuous Corner Alignment

- **Optical tracking (SF-calibrated curve):**
  - Display titles (`≥32px`): `letter-spacing: -0.025em`, `line-height: 1.08–1.15`.
  - Body text (`15–17px`): `letter-spacing: -0.005em` to `0`, `line-height: 1.45–1.55`.
  - Captions/metadata (`11–12px`): `letter-spacing: +0.015em`, `line-height: 1.35`.
- **Nested radii:** Match inner and outer corner curvature using `outer_radius = inner_radius + padding_inner` so curves remain concentric.
- **Avoid system-font lock assumptions:** On non-Apple OSes, provide balanced fallback metrics (`system-ui, -apple-system, 'Inter', sans-serif`) and verify line heights across fonts.

## Failure Handling & Capability Fallbacks

- **No Browser / Static Review:** Verify `@media (prefers-reduced-motion)`, `@media (prefers-reduced-transparency)`, dark-mode rules, and solid fallback declarations in CSS. Mark live blur legibility and spring interruptibility `[UNVERIFIED — requires interactive viewport]`.
- **Low-contrast image behind translucent bar:** Increase alpha from `0.72` to `0.88–0.94` or switch to an opaque surface.

## Verification Criteria

- Every interactive spring either uses a verified physics dependency (`package.json`) or ships a clean CSS cubic-bezier fallback — zero unverified imports.
- Translucent panels include solid fallback, dark-mode surface border highlight, and `prefers-reduced-transparency: reduce`.
- Focus-visible rings remain unclipped and contrast passes `≥4.5:1` on worst-case underlying content.
