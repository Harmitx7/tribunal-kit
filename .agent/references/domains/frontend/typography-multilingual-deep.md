# Multilingual & Multiscript Typography — L3 Engineering Reference

> **Scope**: Arabic, Hebrew, Unicode bidi isolation, CSS logical layout, CJK/Korean line breaking, vertical writing, script-aware fallback metrics, and localization text expansion budgets.  
> **Status**: Original MIT Tribunal-Kit Reference  
> **Companion Skills**: `ui-multilingual-typography`, `i18n-localization`, `ui-typography-specialist`

---

## 1. Arabic Cursive Shaping & Rendering Integrity

Arabic is a connected, contextually shaped script: each glyph changes form depending on its position (isolated, initial, medial, final) within a word. CSS properties tuned for Latin typography routinely break Arabic legibility.

### Mandatory Invariants

1. **Zero Letter-Spacing (`letter-spacing: 0`)**: Positive or negative `letter-spacing` breaks ligature connections between adjacent glyphs in several engines and produces disconnected, unreadable letterforms. Reset tracking strictly for `:lang(ar)`, `:lang(fa)`, `:lang(ur)`, and `:lang(ps)`.
2. **No `text-transform` Assumptions**: Arabic has no uppercase/lowercase distinction. Applying `uppercase` + wide tracking (common for Latin eyebrow labels and table headers) destroys shaping if `letter-spacing` leaks into Arabic.
3. **Diacritics & Vertical Headroom**: Vowel marks (*harakat*: fatha, kasra, damma, shadda, sukun) extend well above and below the base glyph box. Set `line-height >= 1.65` (often `1.75–1.9` for vocalized text) and never clip lines with tight `overflow: hidden` heights.
4. **Kashida / Justification**: Avoid naive `word-spacing` stretching in narrow columns. Use `text-align: start` by default; reserve `text-align: justify` only with tested engine shaping and adequate measure.
5. **Font Weight & Optical Size**: Arabic strokes often appear visually heavier or denser than Latin strokes at matching numeric weights. Verify `400`/`600`/`700` rendering against Latin peers and avoid faux-bold (`font-synthesis-weight: none` when native bold weights are loaded).
6. **Joining Integrity, `ZWNJ`/`ZWJ` & Combining Marks**: Never wrap individual letters or prefixes inside inline `<span>` elements for styling (e.g., drop-caps or search-match highlights) inside Arabic cursive words or base+combining-mark clusters—splitting runs across element boundaries breaks ligature shaping and detaches diacritics. Preserve Zero-Width Non-Joiners (`\u200C`, critical in Persian/Urdu compound words) and Zero-Width Joiners (`\u200D`), and normalize stored/indexed text with Unicode `NFC` so combining marks align reliably across fonts.

```css
/* Safe Arabic/Persian/Urdu typographic reset */
:is(:lang(ar), :lang(fa), :lang(ur), :lang(ps)) {
  letter-spacing: 0;
  word-spacing: normal;
  text-transform: none;
  line-height: 1.75;
}

/* Disable Latin eyebrow tracking when locale is Arabic-script */
.eyebrow {
  font-size: 0.75rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
:is(:lang(ar), :lang(fa), :lang(ur), :lang(ps)) .eyebrow {
  font-size: 0.875rem;
  letter-spacing: 0;
  text-transform: none;
}
```

---

## 2. Hebrew Typography & Niqqud Headroom

Hebrew is an RTL abjad without cursive joins, so modest display spacing is less destructive than in Arabic, yet aggressive negative tracking collides square glyphs (`ח`, `ה`, `ם`) and impairs word differentiation.

- **Niqqud (Vowel Points) & Cantillation**: When displaying pointed Hebrew (educational, religious, lexical UI), increase `line-height` to `1.7–1.9` and add vertical padding on buttons/badges so bottom dots (`kubutz`, `hirik`, `tzere`) never collide with borders or hit-box edges.
- **Keep `letter-spacing` Minimal**: Stay at `0` for body copy; keep display tracking within `0` to `0.02em` only when visually audited with native Hebrew fonts.
- **Geresh/Gershayim Punctuation**: Preserve Unicode Hebrew punctuation (`׳` U+05F3, `״` U+05F4) rather than ASCII straight quotes (`'`, `"`) when supplied by translators, because straight quotes carry neutral bidi class and can jump to the wrong side of abbreviations.

---

## 3. Unicode Bidirectional (Bidi) Isolation

Mixing RTL prose with LTR tokens (emails, URLs, product codes, version numbers, `@handles`, negative numbers, inline code) triggers the Unicode Bidirectional Algorithm (UBA) to reorder weakly typed punctuation (`.`, `:`, `/`, `-`, `()`).

### Core Rules

1. **Document Root Direction**: Set both `lang` and `dir` on `<html>` (e.g., `<html lang="ar" dir="rtl">`). Never simulate RTL with `float: right` or `flex-direction: row-reverse` hacks.
2. **Isolate Embedded Untrusted / Dynamic Strings**: Wrap every user-generated name, filename, SKU, or mixed-script snippet in `<bdi>` or `unicode-bidi: isolate` so its internal punctuation never leaks into surrounding prose.
3. **Use `dir="auto"` on Free-Text Inputs Only (Not Raw Technical Table Cells)**: Inputs accepting names, comments, or mixed-language search queries should carry `dir="auto"` so the browser sets base direction from the first strong character. On dense data-table `<td>` cells holding technical values (emails, URLs, IDs, SKUs, numbers), avoid blind `dir="auto"` flipping alignment row-by-row — wrap inner content in explicit `<bdi dir="ltr">` with `text-align: end` (or logical `start` per column schema) so column scanning stays aligned in RTL layouts.
4. **Force LTR on Technical Tokens & Signed Numbers**: Emails, URLs, CLI commands, IP addresses, version strings, phone numbers (`+971 50 ...`), and signed numerical deltas (`-12.5%`, `+$40`) inside RTL UI must sit inside `<bdi dir="ltr">` or `dir="ltr"` with `unicode-bidi: isolate` (plus `text-align: end` when in RTL form inputs) so weak `+`/`-`/`/` punctuation never flips sides. Avoid inserting decorative Arabic `tatweel` (`U+0640` kashida) for artificial justification in responsive UIs, and preserve Hebrew heading line-height headroom (`1.15–1.25`) so niqqud/descenders do not clip.
5. **Avoid Deprecated/Fragile Control Characters**: Prefer HTML `dir`/`<bdi>` and CSS `unicode-bidi: isolate` over legacy override marks (`RLO`/`LRO`). Use `LRM` (`\u200E`) / `RLM` (`\u200F`) sparingly only inside plain-text surfaces where markup is unavailable (e.g., `<title>`, CSV, notifications).

```html
<!-- Mixed RTL paragraph with safe LTR isolation -->
<p lang="ar" dir="rtl">
  تم تحديث الملف <bdi dir="ltr">deploy-v2.4.1.tar.gz</bdi> بواسطة
  <bdi>Alice Smith</bdi> (<bdi dir="ltr">ops@example.com</bdi>).
</p>

<!-- User-supplied input adapts direction automatically -->
<input type="text" name="display_name" dir="auto" autocomplete="name" />
```

```css
/* Isolate inline code/paths inside RTL or mixed containers */
.bidi-token {
  direction: ltr;
  unicode-bidi: isolate;
  display: inline-block;
}
```

---

## 4. CSS Logical Geometry & Selective Icon Mirroring

Replace physical left/right declarations with flow-relative logical properties so one stylesheet serves LTR and RTL cleanly without maintaining duplicate override files.

| Physical (Avoid) | Logical (Use) | Purpose |
| :--- | :--- | :--- |
| `margin-left` / `margin-right` | `margin-inline-start` / `margin-inline-end` | Spacing relative to reading start/end |
| `padding-left` / `padding-right` | `padding-inline-start` / `padding-inline-end` | Internal horizontal padding |
| `left` / `right` | `inset-inline-start` / `inset-inline-end` | Positioned badges, drawers, indicators |
| `border-left` / `border-right` | `border-inline-start` / `border-inline-end` | Accent bars, blockquotes, table rules |
| `text-align: left` / `right` | `text-align: start` / `end` | Prose and form label alignment |
| `border-top-left-radius` | `border-start-start-radius` | Asymmetric corner radii |
| `float: left` / `right` | `float: inline-start` / `inline-end` | Wrapped media (prefer Flex/Grid) |

### Icon Mirroring Matrix

Not every icon flips in RTL. Mirror strictly **reading-flow directional** glyphs.

| Mirror in RTL (`scaleX(-1)`) | Keep Unmirrored |
| :--- | :--- |
| Back/forward navigation arrows, breadcrumbs, chevrons | Checkmarks, close `×`, plus `+`, warning triangles |
| Undo / redo (when representing linear history flow) | Analog clocks, timers, circular refresh/spinners (time flows clockwise globally) |
| List bullets, text-align icons, indent/outdent | Media playback controls (play/fast-forward/rewind follow physical tape convention in most markets) |
| Stepper progress bars, horizontal sliders | Brand logos, photographs, user avatars, product photos, flags, maps, mathematical symbols (`+`, `=`, `√`) and physical objects (padlock, magnifying glass optional per brand) |

```css
/* Mirror only explicitly marked directional icons */
:dir(rtl) .icon-directional {
  transform: scaleX(-1);
}
```

---

## 5. CJK & Korean Line Breaking, Punctuation, and Vertical Writing

Chinese, Japanese, and Korean scripts lack inter-word spaces (except Korean, which uses spaces between *eojeol* phrases) and follow distinct typographic rules (*kinsoku shori*).

### Line-Breaking Rules

- **Japanese & Chinese**: Use `line-break: strict` and `word-break: normal` so prohibited line-start punctuation (`、`, `。`, `）`, `」`, small kana `っ`, `ゃ`) never orphans at the start of a new line, and opening brackets (`（`, `「`, `『`) never dangle at the end of a line.
- **Korean**: Apply `word-break: keep-all` paired with `overflow-wrap: break-word` so Hangul words stay intact across spaces while overly long URLs or compounds still wrap cleanly without overflowing containers.
- **Prohibit Narrow CJK Measures**: Avoid `max-width: 65ch` blindly on CJK prose (`ch` measures the width of Latin `0`, which is narrower than a full-width ideograph). Target `30–40` full-width characters per line (`max-inline-size: 38em` or `36ic` where supported) and `line-height: 1.7–1.85` for dense Hanzi/Kanji readability.
- **CJK Font Weight & Size Floor**: Small ideographs collapse stroke clarity below `12px`. Keep body copy `>= 14px–16px` and avoid light weights (`< 400`) on low-DPI screens.

```css
:is(:lang(ja), :lang(zh), :lang(zh-Hant), :lang(zh-Hans)) {
  line-break: strict;
  word-break: normal;
  overflow-wrap: anywhere; /* only fires when a single unbreakable token exceeds container */
  line-height: 1.75;
}

:lang(ko) {
  word-break: keep-all;
  overflow-wrap: break-word;
  line-height: 1.65;
}
```

### Vertical Writing Mode Safety

When vertical Japanese/Chinese editorial layouts (`writing-mode: vertical-rl`) are genuinely requested:

- Rely exclusively on CSS logical properties (`inline-size` becomes vertical height, `block-size` becomes horizontal width).
- Set `text-orientation: mixed` for upright CJK glyphs with rotated Latin runs; wrap 2-digit numbers/dates (`20`, `12`) in `text-combine-upright: all` (*tate-chu-yoko*) so they read cleanly inside a single vertical column.
- Do not force vertical writing on interactive forms, data tables, or dense UI chrome; restrict it to editorial headers, spines, or traditional print-inspired callouts.

---

## 6. Script-Aware Fallback Metrics & Zero-CLS Loading

Mismatch between a webfont and its local system fallback causes Cumulative Layout Shift (CLS) during swap, especially across multilingual stacks where Latin loads from one file and Arabic/CJK loads from another.

### Metric Override Technique

Tune fallback `@font-face` descriptors (`size-adjust`, `ascent-override`, `descent-override`, `line-gap-override`) to match the webfont's x-height, cap-height, and vertical box:

```css
@font-face {
  font-family: "Inter-Fallback";
  src: local("Arial"), local("Helvetica Neue");
  size-adjust: 107%;
  ascent-override: 90%;
  descent-override: 22%;
  line-gap-override: 0%;
}

/* Stack Latin webfont before script-specific system fallbacks */
:root {
  --font-ui: "Inter", "Inter-Fallback", "Noto Sans Arabic", "Noto Sans Hebrew",
    "Hiragino Sans", "PingFang SC", "Microsoft YaHei", "Malgun Gothic", system-ui, sans-serif;
}
```

- **Subset by `unicode-range`**: Split multi-script webfonts into per-script files (Latin, Cyrillic, Arabic, Devanagari, CJK dynamic slices) so an English reader never downloads megabytes of CJK glyphs and an Arabic reader loads Arabic immediately.
- **Avoid `font-display: block` on slow networks**: Use `font-display: swap` combined with metric-adjusted fallbacks (or `optional` for non-critical body webfonts).
- **Never hardcode pixel heights on text buttons/chips**: Allow block size to grow naturally from `padding-block` + `line-height` across scripts.

---

## 7. Localization Text Expansion Budgets

Translated strings rarely match English length. Fixed-width buttons, tabs, badges, and table headers silently clip or wrap awkwardly when localized.

| Language / Script | Typical Length Delta vs. English | Key Layout Risk |
| :--- | :--- | :--- |
| German (`de`), Finnish (`fi`), Dutch (`nl`) | `+25%` to `+45%` (short UI labels can hit `+80%`) | Long compound nouns overflow narrow nav items, badges, and KPI cards |
| French (`fr`), Spanish (`es`), Italian (`it`), Portuguese (`pt`) | `+15%` to `+35%` | Verbose action labels and legal consent strings wrap multi-line |
| Russian (`ru`), Polish (`pl`), Greek (`el`) | `+15%` to `+30%` | Longer inflectional suffixes and wider Cyrillic glyphs |
| Arabic (`ar`), Persian (`fa`), Hebrew (`he`) | `-5%` to `+25%` horizontal, **`+20%` to `+35%` vertical** | Diacritics clip inside fixed-height pills, inputs, and single-line headers |
| CJK (`zh`, `ja`, `ko`) | `-30%` to `0%` horizontal, **`+15%` to `+25%` vertical** | Denser glyph height requires taller line-height and `>= 12px` floor |
| Vietnamese (`vi`) | `+20%` to `+35%` horizontal, **stacked diacritics** | Upper/lower double marks (`ệ`, `ử`, `ắ`) clip with tight `leading-none` |

### Stress-Testing Protocol

1. Run pseudo-localization (`[!! Ŝéţţîñĝš !!]` + `+35%` padding) during component development to expose truncation and wrapping bugs early.
2. Replace `width: 120px` on controls with `min-inline-size` + `padding-inline` + `max-inline-size` and explicit wrap/ellipsis rules (`text-overflow: ellipsis` only where a tooltip, `title`, or detail view reveals full text).
3. Test at least one RTL locale (`ar` with diacritics), one expanded Latin locale (`de` long compounds), and one CJK locale (`ja` or `ko`) before signing off multilingual layouts.

---

## 8. Numeral System Context & Native-Reader Review Disclosure

### Arabic & Hebrew Numeral Conventions

- **Respect Regional Digit Systems:** Western Arabic digits (`0–9`) are standard in Hebrew (`he-IL`), Maghreb Arabic locales (`ar-MA`, `ar-DZ`, `ar-TN`), and technical identifiers (SKUs, code, versions, timestamps in engineering UI). Eastern Arabic-Indic (`٠–٩`) is common in Mashreq/Gulf editorial and consumer UI (`ar-EG`, `ar-SA`, `ar-AE`), while Extended Arabic-Indic (`۰–۹`) is standard in Persian (`fa-IR`) and Urdu (`ur-PK`).
- **Format via `Intl.NumberFormat`:** Use `Intl.NumberFormat(locale)` (or explicit product specification T3) rather than global regex digit replacement, which corrupts URLs, hashes, and version strings. Regardless of script, multi-digit numbers read **left-to-right** inside RTL prose.

### Native-Reader Review Disclosure (Mandatory When Unverified)

Static CSS audits and automated bidi checks catch structural bugs (`letter-spacing`, missing `<bdi>`, physical `left`/`right`) but **cannot verify** idiomatic register, regional numeral expectations, line-break naturalness, or subtle font-specific harakat/niqqud collisions. Whenever shipping or certifying multilingual UI without live native-speaker and rendered viewport inspection, include an explicit disclosure:
`[UNVERIFIED_NATIVE_READER — automated shaping/bidi/logical-CSS checks passed; native-reader visual and contextual review required before release]`.

---

## RTL Hit-Target Invariance, Hebrew Final Descenders & CJK Stroke Weight (Phase 6B Expansion — `P5B_06#03, #19, #20, #21`)

- **Hit-target centering under RTL (`P5B_06#03`):** When mirroring checkboxes, radios, switch thumbs, or disclosure carets, mirror *track direction* using logical transforms/properties without breaking the `44x44px` hit-target centering relative to the visible glyph; read live runtime `dir` (`getComputedStyle(el).direction`) inside keyboard Arrow-key and drag handlers so Left/Right keys always follow visual movement.
- **Arabic & Bidi hygiene (`P5B_06#19`):** Keep `dir="auto"` on free-text inputs only (never blindly on dense technical `<td>` cells); force `dir="ltr"` + `text-align: end` for technical RTL inputs (URLs, emails, keys); avoid artificial Arabic `tatweel` (`U+0640`) justification.
- **Hebrew final letters & prefix hyphenation (`P5B_06#20`):** Final forms (`ק`, `ך`, `ן`, `ף`, `ץ`) descend below the baseline — preserve `1.15–1.25` minimum heading line-height headroom (even without niqqud). Keep attached Hebrew prefixes legible with crisp hyphenation on Latin tokens (`ב-2026`, `ה-API`), and favor concise infinitive/noun button labels where gender-neutral UI phrasing matters.
- **CJK stroke density & Han unification (`P5B_06#21`):** Because CJK ideographs pack dense strokes, step heading weights cleanly (`600–700`, avoiding overly heavy `900` fills at small sizes). Always declare exact BCP 47 `lang` (`zh-Hans`, `zh-Hant`, `ja`, `ko`) so browsers select the culturally correct Han glyph shapes rather than falling back to the wrong regional variant.
