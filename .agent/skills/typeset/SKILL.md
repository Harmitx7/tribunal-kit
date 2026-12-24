---
name: typeset
description: 'Configures typographic hierarchy, modular scale ratios, logarithmic optical letter-spacing curves, balanced heading wraps, and tabular/lining OpenType figure styling for web content and data interfaces.'
version: 1.0.0
last-updated: 2026-12-21
skills: []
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
  - 'typeset'
  - 'optical-tracking'
  - 'typographic-cadence'
  - 'opentype-figures'
---

# Typeset — Optical Tracking, Cadence & Editorial Polish

Use `typeset` to tune typographic proportions—pairing size steps with inverse line-height, logarithmic tracking, measure limits, and OpenType figure rules so text looks intentionally set rather than browser-default.

## Scope & Non-Activation

- **Use for:** Setting modular typographic scales, display-to-caption tracking adjustments, `text-wrap: balance` / `pretty`, OpenType `font-variant-numeric` (`tabular-nums`, `lining-nums`, `oldstyle-nums`), and editorial/UI font pairing.
- **Do NOT use for:** Complex font-loading/subsetting pipelines (`better-typography`), RTL/CJK/Arabic/Hebrew script shaping (`ui-multilingual-typography`), or native SwiftUI typography (`swiftui-expert`).

## Precedence (T1–T7)

**T1** Safety > **T2** WCAG 2.2 AA (1.4.4 200% resize, 1.4.12 text-spacing overrides, readable size & contrast) > **T3** Explicit brand/user font families > **T4** Domain density (editorial prose vs compact financial grid) > **T5** Design system tokens (`@theme static`) > **T6** Aesthetic pairing defaults > **T7** Generic defaults.

## 1. Inverse Line-Height & Optical Tracking

As font size rises, inter-letter gaps and line boxes feel looser; tighten both progressively on large headings and open them slightly on small uppercase/caption text:

| Role | Size Range | Line-Height | Tracking | Wrap Policy |
| :--- | :--- | :--- | :--- | :--- |
| Display / Hero | `2.5rem–4rem` | `1.05–1.12` | `-0.03em` to `-0.025em` | `text-wrap: balance` |
| Section H1–H2 | `1.5rem–2.25rem` | `1.15–1.22` | `-0.02em` | `text-wrap: balance` |
| Card / Subhead H3–H4 | `1.125rem–1.375rem` | `1.25–1.35` | `-0.01em` to `0` | `text-wrap: balance` |
| Body Prose | `1rem` (`16px`) | `1.50–1.65` | `0` | `text-wrap: pretty`, `max-w: 65ch` |
| UI Control / Compact Table | `0.8125rem–0.875rem` | `1.35–1.45` | `0` | Truncate only with full accessible label |
| Micro Label / Eyebrow Caps | `0.75rem` (`12px`) | `1.35–1.4` | `+0.04em` to `+0.06em` (caps) | Avoid cramped wrapping |

- **Never apply negative tracking to:** Body paragraphs, monospace code, or cursive/connected scripts (Arabic, Devanagari, etc.—route script shaping to `ui-multilingual-typography`).

## 2. Measure & Orphan Control

- Constrain continuous reading columns to `45ch–75ch` (`60ch–68ch` sweet spot); wide `100%` text blocks force eye-tracking errors when jumping between lines.
- Use `text-wrap: balance` on headings (`<= ~6 lines`; browsers skip longer blocks) and `text-wrap: pretty` on paragraphs to eliminate dangling single-word last lines without manual `&nbsp;` hacks.

## 3. OpenType Numerical & Punctuation Precision

```css
/* Tables, tickers, timers, pricing columns, KPI badges */
.numeric-tabular {
  font-variant-numeric: tabular-nums lining-nums;
}

/* Optional explicit OpenType fallback for older font CSS engines */
.numeric-slashed-zero {
  font-variant-numeric: tabular-nums lining-nums slashed-zero;
}
```

- Use **lining + tabular** numerals in UI tables, dashboards, countdowns, and pricing comparisons so columns align cleanly and digits do not shift horizontally during updates.
- Reserve **proportional + oldstyle** (`proportional-nums oldstyle-nums`) strictly for long-form literary prose where numerals blend into lowercase text.
- Note: Prefer standard `font-variant-numeric` over raw `font-feature-settings` overrides so inheriting elements do not unintentionally wipe other OpenType features.

## 4. Font Pairing Discipline

- Match **x-height and stroke contrast** when pairing a display face with a body face. Avoid mixing two ornate display faces or near-identical neo-grotesques that merely look mismatched.
- When no brand font is specified (T3), establish clear voice contrast (e.g., editorial serif display + clean sans body, or crisp geometric grotesk + monospace metadata) using verified fonts in the repo.

## Capability-Aware Fallbacks & Failure Handling

- **Multilingual / RTL / CJK content:** Do not guess CJK line-height or Arabic glyph spacing with Latin tracking rules; defer to `ui-multilingual-typography` and `references/domains/frontend/typography-multilingual-deep.md`.
- **Fallback font check:** Verify `max-width: 65ch` and `line-height` remain comfortable even if a custom webfont fails to load and falls back to `system-ui` / `Georgia`.
- **No browser:** Static audit confirms scale tokens, `text-wrap`, `max-width` ch bounds, and `font-variant-numeric`; visual kerning and orphan checks remain `UNVERIFIED_NO_BROWSER`.

## Verification Criteria

1. Headings apply `text-wrap: balance` and inverse line-height (`1.05–1.25`); body prose stays within `45ch–75ch` with `1.5+` line-height.
2. Small uppercase labels get slight positive tracking; body text never uses tight negative tracking.
3. All counters, prices, timestamps, and table columns apply `tabular-nums`.
4. Containers tolerate WCAG 1.4.12 text-spacing overrides without clipping.
