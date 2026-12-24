---
name: i18n-localization
description: 'Implements internationalization with ICU message catalogs, native Intl formatting, RTL CSS logical properties, and expansion-safe layouts without hardcoded strings.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - nextjs-react-expert
  - adapt
  - baseline-ui
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  locales: 'array'
  framework: 'string'
  target_file: 'string'
outputs:
  i18n_code: 'string'
  verification_status: 'string'
trigger:
  - 'i18n'
  - 'localization'
  - 'rtl layout'
  - 'icu messages'
  - 'intl formatting'
---

# i18n & Localization — ICU, RTL & Expansion-Safe UI

Architect multi-locale interfaces using ICU plural/select rules, native `Intl` formatters, CSS logical properties for bidirectional layouts, and layouts resilient to 30–200% text expansion.

For script-specific font stacks, line-height adjustments (`zh`/`ja`/`ko`/`ar`), CJK wrapping, and typographic details, pair this skill with `ui-multilingual-typography` and `references/domains/frontend/typography-multilingual-deep.md` when available.

## Activation Boundaries

- **Activate for:** Adding or auditing `next-intl` / `react-i18next` / `FormatJS` message extraction, ICU plural/gender/select formatting, `Intl.NumberFormat`/`DateTimeFormat`/`RelativeTimeFormat`, RTL (`dir="rtl"`) mirroring, and locale routing/fallback behavior.
- **DO NOT activate for:** Single-locale English microcopy polish only (`ui-content-and-microcopy-designer`) or machine-translating marketing copy outside codebase localization plumbing.

## Core Localization Rules

### 1. ICU Message Syntax & Zero String Concatenation

Never concatenate translated fragments (`t('hello') + ' ' + name + '!'`)—word order and grammatical agreement change across languages. Use full ICU sentences with named placeholders and plural/select blocks:

```json
{
  "Inbox": {
    "greeting": "Welcome back, {name}.",
    "unreadCount": "{count, plural, =0 {No unread messages} one {1 unread message} other {# unread messages}}"
  }
}
```

- Use the repo's verified i18n library (`next-intl` `useTranslations`, `react-i18next`, `vue-i18n`, etc.) from `package.json`.
- Keep HTML/JSX interpolation rich (`t.rich(...)` / `<Trans>`) rather than splitting links into separate keys before and after an anchor.
- Audit components for hardcoded untranslated strings using the local checker when Python is available: `python .agent/skills/i18n-localization/scripts/i18n_checker.py <target_dir>`.

### 2. Native `Intl` Formatting Over Manual Parsing

Use browser/Node standard `Intl` APIs keyed to the active locale—never regex currency builders or `moment.js` format strings:

```ts
export function formatLocalizedPrice(amount: number, locale: string, currency: string): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(amount);
}

export function formatLocalizedDate(date: Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(date);
}

export function formatRelativeDays(deltaDays: number, locale: string): string {
  return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(deltaDays, 'day');
}
```

For SSR/edge locale detection, parse `Accept-Language` against canonical supported locales with a safe default fallback (e.g., `/dashboard` -> `/ja/dashboard`) and let users override locale explicitly.

### 3. Bidirectional (RTL) CSS Logical Properties

When supporting Arabic, Hebrew, Farsi, or Urdu:

- Set `<html lang={locale} dir={isRtl ? 'rtl' : 'ltr'}>` dynamically at the document root; use `dir="auto"` on user-generated mixed-script inputs/snippets.
- Replace physical properties with **CSS logical properties** (`margin-inline-start` / Tailwind `ms-*`, `padding-inline-end` / `pe-*`, `inset-inline-start` / `start-*`, `text-start`, `border-inline-start`).
- Mirror directional icons (chevrons, back/next arrows, progress indicators) using `rtl:rotate-180` or directional variants; **never** flip non-directional icons (checkmarks, clocks, media play icons).

### 4. Text Expansion Resilience (30–200% Growth)

German, Finnish, and French strings frequently run 30–100%+ longer than English; short English UI labels can double or triple:

- Avoid fixed pixel widths (`w-[96px]`) and forced `whitespace-nowrap` on buttons, tabs, and nav pills—use `min-width`, flexible padding, and clean multi-line wrapping (`min-w-0`).
- Test layouts with pseudo-localization (~40% padded strings + accented characters) and an RTL locale (`ar`) so clipping and overlaps surface before shipping.

## Failure Handling & Honest Fallbacks

- **Missing translation key at runtime:** Configure explicit fallback locale resolution (`en` or namespace default) and log missing keys in dev/CI instead of rendering raw dot-paths (`Dashboard.nav.settings`) silently to end users.
- **Unsupported locale / invalid BCP-47 tag:** Guard `new Intl.*(locale)` with a `try/catch` or `Intl.getCanonicalLocales` check falling back to the app's default locale so malformed `Accept-Language` headers never throw `RangeError`.
- **No browser verification for RTL/pseudo-locale wrapping:** Run key-completeness checks, TypeScript, and unit tests for ICU/`Intl` helpers, and report RTL visual alignment as `STATUS: UNVERIFIED_NO_BROWSER`.

## Verification Checklist

- Zero hardcoded user-facing strings left in localized components; zero string concatenation across translations.
- All pluralized counts use proper ICU `plural` rules rather than `count === 1 ? '' : 's'`.
- Physical `ml-*`/`mr-*`/`left-*`/`right-*` replaced with logical equivalents where RTL is supported.
- Cross-check script typography rules with `ui-multilingual-typography` and `references/domains/frontend/typography-multilingual-deep.md` when present.
