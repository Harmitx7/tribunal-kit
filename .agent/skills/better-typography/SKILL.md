---
name: better-typography
description: 'Implements modular fluid type scales with clamp(), optical line-length measure (45ch–75ch), balanced heading wraps, tabular lining numerals, tracking curves, and CLS-safe font loading strategies.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - typeset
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
  - 'better-typography'
  - 'font-loading'
  - 'fluid-type-scale'
  - 'tabular-nums'
---

# Better Typography — Web Type Engineering & Font Loading

Use `better-typography` to engineer readable, CLS-safe web typography across editorial, marketing, and data-dense product interfaces.

## Scope & Non-Activation

- **Use for:** CSS type scales, fluid `clamp()` sizing, reading measure (`45ch–75ch`), `text-wrap: balance`/`pretty`, OpenType numerals, tracking curves, `@font-face` loading (`font-display`, fallback metric overrides), and font smoothing.
- **Do NOT use for:** Deep Arabic/Hebrew/CJK/Indic shaping, bidi isolation, or vertical CJK writing modes—route those to `ui-multilingual-typography` (and `references/domains/frontend/typography-multilingual-deep.md` when available). Do not activate for native iOS Dynamic Type (`swiftui-expert`).

## Precedence (T1–T7)

**T1** Safety > **T2** WCAG 2.2 AA (1.4.4 Resize Text to 200%, 1.4.12 Text Spacing override tolerance, readable contrast, avoid `<12px` body/meta text for reading) > **T3** Explicit user/brand font family (never override a specified brand typeface!) > **T4** Surface density (dense dashboards use tighter ratios like `1.125–1.20` and smaller body controls than long-form editorial) > **T5** Design-system tokens (`@theme static` / CSS vars) > **T6** Expressive pairing defaults > **T7** Generic defaults.

## 1. Modular Type Scales (Context-Aware Ratios)

Choose scale ratio to match information density, not habit:
- **Dense SaaS / Tables:** Major Second (`1.125`) or Minor Third (`1.20`), keeping controls crisp at `13–14px` and table figures legible.
- **Editorial / Docs:** Major Third (`1.25`) with comfortable `16–18px` body text and generous heading separation.
- **Landing / Display:** Perfect Fourth (`1.333`) with fluid `clamp()` display steps capped so zoom still scales smoothly.

```css
:root {
  --text-xs: 0.75rem;    /* 12px - Labels, micro-meta */
  --text-sm: 0.875rem;   /* 14px - Dense UI, captions */
  --text-base: 1rem;     /* 16px - Reading body */
  --text-lg: 1.125rem;   /* 18px - Lead copy */
  --text-xl: clamp(1.25rem, 1.1rem + 0.6vw, 1.5rem);
  --text-2xl: clamp(1.5rem, 1.25rem + 1.1vw, 2rem);
  --text-3xl: clamp(1.875rem, 1.4rem + 2.1vw, 3rem);

  --leading-display: 1.08;
  --leading-heading: 1.18;
  --leading-body: 1.55;
  --leading-tight: 1.28;
}
```

## 2. Measure, Wrapping & Optical Tracking

```css
h1, h2, h3, h4 {
  text-wrap: balance;
  line-height: var(--leading-heading);
  letter-spacing: -0.025em;
}
p, li {
  max-width: 65ch;          /* Keep prose between 45ch and 75ch */
  text-wrap: pretty;        /* Prevent single-word trailing lines */
  line-height: var(--leading-body);
}
.eyebrow, .caption-caps {
  text-transform: uppercase;
  letter-spacing: 0.06em;   /* Positive tracking for small all-caps */
}
```

- **WCAG 1.4.12 Text Spacing tolerance:** Avoid fixed pixel heights on text containers (`height: 24px`) or `overflow: hidden` that clips when users increase line-height (`1.5x`), letter-spacing (`0.12em`), or word-spacing (`0.16em`).
- **Avoid negative tracking on body text or scripts with cursive joins/diacritics** (e.g., Arabic, Thai—defer shaping to `ui-multilingual-typography`).

## 3. OpenType Figures & Rendering Polish

- Use `font-variant-numeric: tabular-nums lining-nums;` on data tables, financial totals, counters, timers, badges, and sortable numeric columns so digits align vertically and never jitter during live updates.
- Keep proportional oldstyle/lining numerals in flowing editorial prose where appropriate.
- Apply `-webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale;` selectively on dark-mode high-DPI displays; note on low-DPI light themes default subpixel/grayscale smoothing may read crisper—verify visually rather than forcing blindly.

## 4. CLS-Safe Font Loading

- Prefer self-hosted `woff2` variable fonts subsetted for target scripts (fewer network requests and privacy/offline resilience).
- Declare `font-display: swap` (body/UI) or `optional` (when zero layout shift beats custom face on slow connections).
- Pair custom webfonts with metric-matched fallback descriptors (`size-adjust`, `ascent-override`, `descent-override`, `line-gap-override`) so swap does not cause CLS jumps.
- Never load 6+ static weight files when 1 variable font covers `wght 300..700`.

## Capability-Aware Fallbacks & Failure Handling

- **Offline / sandboxed builds:** When external Google Fonts CDNs are blocked or forbidden, bind a clean system font stack fallback (`ui-sans-serif, system-ui, ...` / `ui-serif, Georgia, ...`) without failing CSS compilation or inventing missing local `.woff2` files.
- **No browser:** Verify `rem`/`clamp()` units, `max-width` measure rules, `tabular-nums` on numeric selectors, and `font-display` declarations statically; mark visual optical balance & fallback swap CLS as `UNVERIFIED_NO_BROWSER`.
- **Failure path:** If custom font fails to load, ensure fallback stack retains line-height headroom and legible weight differentiation (`400` vs `600/700`).

## Verification Criteria

1. Body prose stays within `45ch–75ch`; headings use `text-wrap: balance` and inverse line-height scaling.
2. All `clamp()` values retain `rem` scaling so 200% browser zoom works cleanly.
3. Tables, KPIs, prices, and timers enable `tabular-nums`.
4. Text containers survive WCAG 1.4.12 spacing overrides without truncation or overlap.
5. Custom fonts specify `font-display` and verified local/fallback stacks (zero fabricated font paths).
