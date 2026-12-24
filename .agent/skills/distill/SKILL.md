---
name: distill
description: 'Simplifies cluttered screens by cutting redundant containers, collapsing secondary actions into progressive disclosure, tightening filler copy, and grouping related form fields.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - clarify
  - baseline-ui
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
trigger:
  - 'distill'
  - 'simplify-ui'
  - 'declutter'
  - 'progressive-disclosure'
---

# Distill — Structural Simplification & Decluttering

Reduces visual and cognitive clutter **without deleting required capabilities, brownfield routes/test-ids, or critical error/safety visibility.**

## Precedence & Non-Activation

- **Protect T1/T2/T4:** Never collapse required legal notices, active validation errors, or high-frequency primary workflow actions in operator consoles just to hit a button count.
- **Brownfield safety:** Preserve existing interactive handlers, form field names, routes, and `data-testid` hooks when reorganizing markup.
- **Do NOT activate when:** The user explicitly asks for high-information-density side-by-side comparison views or a richer visual presence (use `bolder`).

## 4 Distillation Passes

1. **Remove Redundant Visual Chrome**
   - Strip nested cards inside cards sharing the same surface color; replace inner box borders with consistent whitespace (`16–24px` section rhythm) or a single hairline divider.
   - Remove decorative icons that duplicate obvious text labels (e.g., envelope icon beside `"Send email"`), keeping icons that accelerate scanning in toolbars or icon-only controls (with `aria-label`).

2. **Collapse Secondary Actions (Progressive Disclosure)**
   - Surface **1 primary action** and at most **1–2 frequent secondary actions** inline; group infrequent/tertiary actions into a labeled overflow menu (`More actions` / `⋯`).
   - Move advanced configuration flags into an expandable accordion (`<details>` or accessible disclosure button) showing a concise summary of active non-default overrides when collapsed.

3. **Trim Filler Copy**
   - Cut conversational preamble that delays action: `"Please fill out the form below to register your account"` → `"Create account"`.
   - Shorten verbose buttons: `"Click here to update your profile settings"` → `"Save profile"`. Preserve helper text that prevents costly input errors (formats, limits, consequences).

4. **Consolidate Related Inputs**
   - Group related fields under concise section headings or inline rows (e.g., `City / Region / Postal` or `Date range`).
   - Merge split inputs (e.g., `First name` + `Last name` → `Full name`) **only when** backend schemas, billing, or i18n requirements do not require separate fields — verify schema contracts first.

## Verification Criteria

- Before/after inventory accounts for every removed/relocated control so zero functional requirements vanish silently.
- Collapsed sections remain keyboard-accessible (`button[aria-expanded]` or `<details>`) and expose active error/validation counts inside their summary.
- Net reduction in redundant borders/nesting and word count is confirmed via diff/markup inspection (`[OBSERVED]`).
