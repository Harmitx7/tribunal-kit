---
name: ui-multilingual-typography
description: 'Engineers multiscript and bidirectional UI typography across Arabic, Hebrew, CJK, Korean, and expanded Latin locales using cursive shaping resets, Unicode bidi isolation, CSS logical properties, kinsoku line-breaking, metric-matched fallbacks, and expansion budgets.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - ui-typography-specialist
  - i18n-localization
  - ui-accessibility-engineer
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'rtl-typography'
  - 'arabic-shaping'
  - 'hebrew-niqqud'
  - 'bidi-isolation'
  - 'cjk-line-break'
  - 'multiscript-fonts'
  - 'NOT ascii-english-only'
  - 'NOT runtime-translation-api'
---

# UI Multilingual Typography

## Mandatory Pre-Flight Context Inspection

Verify these 5 parameters before editing styles, layout geometry, or font stacks for internationalized UI:

1. **Active Scripts**: Inventory target locales (Arabic/Persian/Urdu, Hebrew, CJK, Korean, Vietnamese, expanded Latin) and verify `unicode-range` font subsetting.
2. **Shaping & Diacritic Headroom**: Check that Latin tracking (`letter-spacing`), `uppercase`, and tight `line-height` (`< 1.5`) never leak onto Arabic, pointed Hebrew, or Vietnamese glyphs.
3. **Bidi Boundaries**: Locate every embedded LTR token (emails, SKUs, URLs, versions, handles) rendered inside RTL prose or tables.
4. **Logical CSS**: Audit stylesheets for physical properties (`left`, `right`, `margin-left`, `border-right`, `text-align: left`) that break under `dir="rtl"`.
5. **Expansion Budgets**: Check fixed-width buttons, tabs, and pills against `+30–45%` German/Finnish horizontal growth and `+20–35%` Arabic vertical growth.

## Scope & Non-Activation

- **Activate for:** RTL locales (`ar`, `he`, `fa`, `ur`), CJK/Korean (`ja`, `zh`, `ko`), mixed-script UI, multiscript font fallback tuning, and text-expansion hardening.
- **Do NOT activate for:** Single-locale ASCII English UI (`ui-typography-specialist` suffices), ICU message-catalog backend plumbing (`i18n-localization`), or marketing copywriting.

## Contextual Precedence (T1–T7)

**T1 Safety** (escaped dynamic strings inside `<bdi>`/`dir="auto"`) > **T2 Accessibility** (`>= 14px` CJK floor, unclipped diacritics, accurate `lang` attributes) > **T3 Brand/User Brief** (approved regional fonts) > **T4 Functional Scope** (`min-inline-size` + clean wrap over silent clipping) > **T5 Design System Tokens** > **T6 Creative Direction** > **T7 Anti-Slop Defaults**.

## Decision Heuristics

- **Arabic/Persian/Urdu:** Enforce `letter-spacing: 0`, `word-spacing: normal`, `text-transform: none`, and `line-height >= 1.7`; strip eyebrow tracking. Preserve `ZWNJ` (`\u200C`) / `ZWJ` (`\u200D`), normalize to Unicode `NFC`, and **never** split cursive letters or combining diacritics across inline `<span>` tags.
- **Hebrew & Niqqud:** Keep body `letter-spacing: 0` (max `0–0.02em` on audited display), raise `line-height` to `1.7–1.9` with vertical button padding when vowel points (*niqqud*) are shown, and preserve Unicode `׳`/`״` (*geresh*/*gershayim*) instead of neutral ASCII quotes.
- **Mixed RTL + LTR & Numerals:** Isolate dynamic user strings with `<bdi>`, and wrap strictly LTR technical tokens (paths, emails, versions), phone numbers, and negative/currency deltas (`-12.5%`) in `<bdi dir="ltr">`; apply `dir="auto"` on inputs. Respect regional numeral scripts (`0–9` in Maghreb Arabic `ar-MA`/`ar-DZ`/`ar-TN` & Hebrew `he-IL`, `٠–٩` in Mashreq/Gulf `ar-EG`/`ar-SA`, `۰–۹` in `fa-IR`/`ur-PK`) via `Intl.NumberFormat(locale)` rather than blanket regex replacement, and keep technical IDs/codes in Western `0–9`.
- **Japanese/Chinese:** Set `line-break: strict`, `word-break: normal`, `line-height: 1.75`, and `max-inline-size: 38em` (avoid `65ch` because Latin `0` narrows ideograph measure).
- **Korean:** Set `word-break: keep-all` with `overflow-wrap: break-word` so Hangul words stay intact while long URLs wrap safely.
- **RTL Icon Mirroring:** Mirror directional flow icons (arrows, chevrons, undo/redo, indent) via `:dir(rtl) .icon-directional { transform: scaleX(-1); }`; keep brand logos, photographs/avatars, checkmarks, clocks, refresh spinners, and media play icons unmirrored.

## Conditional Techniques

Apply script-scoped resets and metric-tuned fallbacks when shipping non-Latin locales or custom webfonts:

```css
:is(:lang(ar), :lang(fa), :lang(ur), :lang(ps)) {
  letter-spacing: 0;
  text-transform: none;
  line-height: 1.75;
}
:is(:lang(ja), :lang(zh), :lang(zh-Hant), :lang(zh-Hans)) {
  line-break: strict;
  word-break: normal;
  overflow-wrap: anywhere;
  line-height: 1.75;
}
:lang(ko) { word-break: keep-all; overflow-wrap: break-word; line-height: 1.65; }

@font-face {
  font-family: "UI-Fallback";
  src: local("Arial"), local("Helvetica Neue");
  size-adjust: 105%; ascent-override: 92%; descent-override: 22%; line-gap-override: 0%;
}
```

Use `<bdi>` isolation and logical spacing in shared templates:

```html
<p lang="ar" dir="rtl" class="ps-4 border-s-2 text-start">
  الحزمة <bdi dir="ltr">v4.2.0-rc1</bdi> جاهزة للمستخدم <bdi>{{userName}}</bdi>.
</p>
```

## Negative Constraints & Exceptions

- **Ban** non-zero `letter-spacing` on Arabic cursive text (breaks glyph joins—no exception).
- **Ban** `row-reverse` or `float: right` RTL workarounds instead of `<html dir="rtl">` + logical CSS properties.
- **Ban** fixed pixel `width`/`height` on localized text controls. *Exception:* Square icon-only buttons (`24px–44px`).
- **Ban** `vertical-rl` on interactive forms or tables. *Exception:* Vertical Japanese/Chinese editorial headers using `text-combine-upright: all` on 2-digit numbers.

## Failure-Handling & Capability Fallbacks

- **Unavailable Webfont / Offline Mode:** Fall back to metric-adjusted local stacks (`Noto Sans Arabic`, `Noto Sans Hebrew`, `Hiragino Sans`, `PingFang SC`, `Malgun Gothic`) instead of uncalibrated swaps.
- **CLI / No-Browser / No-Native-Reader Mode:** Scan CSS for `letter-spacing` leaks, `<span>` splits inside cursive/combining runs, physical `left`/`right` properties, and missing `<bdi>`/`dir="auto"`. When no native speaker or rendered multi-script screenshot audit was performed, explicitly emit `[UNVERIFIED_NATIVE_READER — automated shaping/bidi/logical-CSS checks passed; native-reader visual & contextual review required before release]`.

## Verification-Before-Completion

1. Confirm zero non-zero `letter-spacing` or `uppercase` rules target `:lang(ar)`/`:lang(fa)`/`:lang(ur)`.
2. Confirm physical directional CSS properties are replaced with logical equivalents (`inline-start`/`inline-end`) and logos/photos/clocks stay unmirrored.
3. Confirm mixed-direction tokens, negative deltas, and phone numbers use `<bdi dir="ltr">` / `unicode-bidi: isolate`, inputs use `dir="auto"`, and numerals respect `Intl.NumberFormat(locale)`.
4. Validate `+35%` expansion, CJK/Korean breaking rules, and native-reader review disclosure against `references/domains/frontend/typography-multilingual-deep.md`.
