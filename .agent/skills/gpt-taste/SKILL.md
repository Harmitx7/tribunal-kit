---
name: gpt-taste
description: 'Enforces high-agency layout variance, asymmetric composition, verified OKLCH palettes, optional GSAP/CSS choreography, and zero truncated placeholder UI code.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - taste-skill
  - better-colors
  - better-ui
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'gpt-taste'
  - 'layout-variance'
  - 'high-agency-ui'
  - 'zero-truncation-ui'
---

# GPT Taste — High-Agency Visual Variance & Complete Delivery

Applies decisive compositional structure, perceptual OKLCH contrast, purposeful motion, and complete non-truncated component implementations.

## Precedence & Non-Activation

- **Precedence:** T1 Safety > T2 Accessibility (`4.5:1` contrast, keyboard nav, `prefers-reduced-motion`) > T3 User Brand > T4 Functional Density (dense SaaS tables/consoles keep predictable alignment rather than forced marketing asymmetry) > T5 Repo Tokens > T6 Layout Variance.
- **Activate when:** Shaping landing pages, flagship product showcases, or marketing/feature sections prone to symmetrical template monotony.
- **Do NOT activate when:** Editing high-density admin tables, compliance forms, or strict Swiss grid views (`swiss-design`) where symmetry aids rapid comparison.

## 4 High-Agency Constraints

1. **Deliberate Structural Variance (Landing & Feature Surfaces)**
   - Vary section geometry across vertical flow rather than repeating identical centered 3-column card rows:
     - **Hero:** Asymmetric 7/5 (or 60/40) split pairing stacked display typography with an offset product preview frame, or editorial full-width headline above a crisp artifact strip.
     - **Features:** Alternate 2-column media/copy rhythm, interactive tab preview, or single strong comparison table.
     - **Closing CTA:** Focused single-action card anchored by contrast and typography rather than decorative glow blobs.

2. **Verified OKLCH Perceptual Palettes**
   - Define surface/ink/accent tokens in `oklch()` (with contrast `ΔL ≥ 0.45` for body copy):
     ```css
     :root {
       --bg-canvas: oklch(0.98 0.005 240);
       --text-ink: oklch(0.18 0.012 240);
       --accent-brand: oklch(0.55 0.2 250); /* verify ≥4.5:1 with white text, else darken L */
     }
     ```
   - Never apply unprompted purple/violet tech gradients; adapt hue to the product domain (T3/T4).

3. **Capability-Checked Motion (GSAP Only When Installed)**
   - Check `package.json` before importing `gsap`. If installed and motion is requested, use custom easing (`power3.out`, `expo.out`) inside a cleanup-safe `gsap.context()` / `useGSAP` scope with `prefers-reduced-motion` fallback.
   - If GSAP is **not** installed, use lightweight CSS compositor transitions (`transform`, `opacity`, `cubic-bezier(0.23, 1, 0.32, 1)`) — never add heavy animation libraries just for simple reveals.

4. **Zero Code Truncation or Stubbing**
   - Never ship `// TODO: add remaining cards`, `...more items`, or partial JSX shells. Emit complete, typed, accessible markup with realistic domain copy (labeling any demo dataset explicitly if data is not supplied).

## Verification Criteria

- Zero `TODO` / ellipsis code stubs in generated UI files.
- Every motion library imported exists in `package.json`, and `prefers-reduced-motion` disables non-essential displacement.
- Asymmetric layout decisions respect T4 density boundaries and reflow cleanly to single-column mobile (`375px`) without horizontal overflow.
