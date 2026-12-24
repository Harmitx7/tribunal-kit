---
name: ui-skills-root
description: 'Routes UI, UX, typography, color, layout, motion, browser-audit, and native-mobile tasks to the exact specialist skill while enforcing web vs native-mobile boundaries and avoiding circular dependencies.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - ui-skill-packs
  - ui-reasoning-engine
  - baseline-ui
  - better-ui
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  task: 'string'
  target_file: 'string'
outputs:
  result: 'string'
  verification_status: 'boolean'
trigger:
  - 'ui-skills-root'
  - 'ui-skill-router'
  - 'select-ui-skill'
---

# UI Skills Master Router

Dispatch UI/UX tasks to the narrowest authoritative specialist skill instead of loading overlapping skills blindly.

## Scope & Non-Activation

- **Use for:** Triaging ambiguous multi-domain frontend or mobile UI requests into an ordered bundle (1 primary skill + at most 1–2 complementary specialists).
- **Do NOT use for:** Direct implementation when the user already named a specific skill or domain (go straight to that skill), or pure backend/database/DevOps tasks.

## Platform Gate (Critical First Split)

Before matching any UI skill, classify the **target runtime** from manifests (`package.json`, `app.json`, `*.xcodeproj`, `Package.swift`, CSS/HTML files):
- **Web / Browser / Responsive Web CSS (`320px–2560px`):** Route responsive work to `adapt` / `ui-responsive-engineer`—**NEVER** trigger native mobile skills (`building-native-ui`, `expo-router-v4`, `mobile-design`, `swiftui-expert`, `tribunal-mobile`) for browser CSS viewports.
- **Native Mobile (`react-native`, `expo`, `SwiftUI`, iOS/Android):** Route to `building-native-ui`, `expo-router-v4`, `mobile-design`, `swiftui-expert`, or `tribunal-mobile`—never apply web CSS rules (`@container`, `clamp()`, `subgrid`) to native Views.
- **On-Device Native ML Inference (`CoreML`, `TFLite`, `ExecuTorch`):** Route strictly to `edge-ai-mobile`.

## Precedence (T1–T7)

When composing skills, conflicts resolve as:
**T1** Safety & security (`frontend-security-expert`) > **T2** Accessibility & WCAG 2.2 AA (`ui-accessibility-engineer`, `fixing-accessibility`) > **T3** Explicit user/brand specs > **T4** Functional scope & brownfield preservation (`redesign-skill`, `ui-component-state-engineer`) > **T5** Design system tokens (`ui-design-system-engineer`, `tailwind-patterns`) > **T6** Creative direction & polish (`ui-creative-direction-engineer`, `better-ui`) > **T7** Generic defaults.

## Intent-Based Skill Routing Matrix

| Intent / Goal | Primary Skill | Supporting Skills |
| :--- | :--- | :--- |
| Fast spacing/contrast/border cleanup | `baseline-ui` | `better-ui`, `polish` |
| Nested radii, layered shadows, tactile polish | `better-ui` | `impeccable`, `frontend-design` |
| Extract design language & `DESIGN.md` | `create-design-md` | `extract-design-system`, `ui-reference-analyst` |
| Brownfield redesign preserving routes/contracts | `redesign-skill` | `improve-ui`, `ui-design-system-migration-engineer` |
| Creative direction, DDR & anti-slop gates | `ui-design-director` | `ui-creative-direction-engineer`, `anti-slop-enforcement` |
| Tone down noisy UI or add punch/delight | `quieter` / `bolder` | `distill`, `delight`, `whimsy-injector` |
| Apple springs, engineering craft & Swiss grids | `apple-design` / `emil-design-eng` | `swiss-design`, `soft-skill`, `taste-skill` |
| Pre-code flow diagrams & ASCII wireframes | `appflow-wireframe` | `shape`, `clarify` |
| Visual screenshot / URL token extraction | `ui-reference-analyst` | `extract-design-system`, `better-colors` |
| Macro page/bento/grid spatial geometry | `ui-layout-and-composition-engineer` | `adapt`, `better-ui` |
| Web responsive viewports & `@container` | `ui-responsive-engineer` | `adapt`, `tailwind-patterns` |
| OKLCH math, P3 gamut & WCAG contrast | `better-colors` | `colorize`, `ui-accessibility-engineer` |
| Web type scale, measure, `tabular-nums`, fonts | `ui-typography-specialist` | `better-typography`, `typeset` |
| RTL, Arabic, Hebrew, CJK, Indic typography | `ui-multilingual-typography` | `i18n-localization` |
| Charts, dashboards, uncertainty & data viz | `ui-data-visualization-engineer` | `better-colors` |
| Bespoke SVG/CSS technical diagrams & scenes | `ui-technical-illustration-engineer` | `svg-animation` |
| Ethical conversion, pricing & dark-pattern check | `ui-conversion-psychology` | `pricing-page`, `landing-page` |
| Accessible HTML, ARIA APG, keyboard & focus | `ui-accessibility-engineer` | `fixing-accessibility`, `automated-a11y-testing` |
| 11-state matrices, IME guards & async UI | `ui-component-state-engineer` | `harden`, `build-primitive` |
| Heuristic UX audit & optical defect review | `ui-ux-researcher` | `critique`, `ui-visual-critic`, `web-design-guidelines` |
| Motion systems, 60/120fps & reduced motion | `motion-engineering` | `accessible-animation`, `fixing-motion-performance` |
| SEO, metadata, Core Web Vitals & quality audit | `web-quality-audit` | `fixing-metadata`, `seo-fundamentals`, `geo-fundamentals` |
| Browser DOM/CSS/visual regression proof | `ui-browser-verification-engineer` | `ui-visual-regression-engineer`, `playwright-best-practices` |
| Multi-reviewer Web/Mobile Tribunal gate | `tribunal-ui` / `tribunal-frontend` | `tribunal-mobile`, `ui-quality-gate-auditor` |
| React Native / Expo UI & FlashList/Reanimated | `building-native-ui` | `mobile-design`, `expo-router-v4` |
| Native SwiftUI (`@Observable`, `NavigationStack`) | `swiftui-expert` | `mobile-design` |

## Capability-Aware Fallbacks & Failure Handling

- **Ambiguous request:** Check `package.json` and active files first; do not invoke multiple heavyweight audits when a single focused skill fits.
- **Unavailable verification tools:** Never route to a synthetic pass; if Playwright/browser is missing, use static skills (`ui-ux-researcher`, `ui-accessibility-engineer`) and mark runtime checks `UNVERIFIED_NO_BROWSER`.

## Verification Criteria

1. Selected bundle respects the Web vs Native-Mobile boundary without cross-contamination.
2. Every skill name in the routing table corresponds to an existing skill directory.
3. Conflicting recommendations resolve via T1–T7 precedence with zero circular skill loops.
