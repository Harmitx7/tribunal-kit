---
name: redesign-skill
description: 'Upgrades existing brownfield UIs visually while strictly preserving routes, form fields, API contracts, state hooks, and data-testid selectors.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - taste-skill
  - better-ui
  - baseline-ui
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  target_files: 'array'
  preserve_contract: 'boolean'
outputs:
  redesign_diff: 'string'
  preservation_report: 'object'
trigger:
  - 'redesign'
  - 'ui refresh'
  - 'visual overhaul'
  - 'brownfield ui upgrade'
  - 'modernize existing ui'
---

# Redesign Skill — Contract-Preserving Brownfield UI Upgrade

Modernize the visual system, hierarchy, spacing, and tactile polish of an **existing** interface without breaking a single route, form contract, handler, or automated test selector.

## Activation Boundaries

- **Activate for:** Refreshing legacy or cluttered screens inside an existing codebase where business logic, routes, forms, APIs, and E2E selectors must remain intact.
- **DO NOT activate for:** Greenfield blank-canvas design explorations (use `design-lab`), database/API refactors, or deleting/rewriting core domain logic under the cover of a "CSS cleanup."

## Brownfield Preservation Contract (`--before` / `--kept`)

Before modifying any markup or CSS, capture an explicit baseline manifest (`--before`) and verify every single item remains present and functionally equivalent after the edit (`--kept`):

| Contract Surface | `--before` (Audit Before Editing) | `--kept` (Verify After Editing) |
| :--- | :--- | :--- |
| **Routes & Navigation** | Every `<a href>`, `<Link to>`, `router.push()`, dynamic param, query key, active nav item, breadcrumb, and mobile drawer toggle | Exact same paths, param names, redirects, and keyboard-accessible app navigation |
| **Component APIs & Handlers** | Public prop interfaces/callbacks, `onClick`, `onChange`, keyboard shortcuts, and row actions | Backward-compatible component props and identical event firing/arguments |
| **Form Actions & Fields** | `action=`, Server Actions, `onSubmit`, CSRF/method, plus every input's `name`, `id`, `type`, `required`, and validation rule | Exact same submission targets, payload keys, and validation triggers |
| **Auth & Permissions** | Session/role guards, protected redirects, login/logout callbacks, and permission-gated controls | Zero weakened auth checks, exposed admin controls, or broken gated flows |
| **State & User-Entered Data** | `useState`/`useReducer`/store/URL query bindings, `useEffect` deps, unsaved form drafts, search/filter queries, and selected rows | Zero deleted hooks, zero dropped error/retry states, and preserved user-entered data |
| **Tokens & Responsive Flow** | Existing CSS variables/theme tokens and mobile/tablet/desktop breakpoint behavior | Reuse repo tokens cleanly with zero breakpoint regressions or horizontal overflow |
| **Accessibility Semantics** | Landmarks, headings, labels, modal focus traps, `aria-live` regions, keyboard shortcuts | Equal or improved semantics; zero regressions |
| **Existing Tests & Selectors** | Every `data-testid`, `data-cy`, ARIA `role` + accessible name used by unit/E2E tests | Exact same selectors preserved or explicitly migrated with test updates |

Apply extra care on high-risk brownfield surfaces: **API key consoles** (create/copy/revoke modals, masked secrets), **pricing pages** (cycle toggles, plan query params, checkout CTAs), **dashboard tables** (sort/filter/pagination state, row actions), **account settings forms** (field names, Server Actions, draft retention), **webhooks** (endpoint URLs, secret rotation, event toggles, test triggers), and **app navigation** (active states, role-gated links, mobile menu `aria-expanded`). Never remove an edge-case state (loading, empty, validation error, permission denied, retry) just to make a screenshot look cleaner.

## 4-Phase Upgrade Sequence

### Phase 1: Contract & Logic Isolation

Read the target component(s), their callers, and associated tests. Record the `--before` inventory in your working notes (routes, form names/ids, `data-testid`s, handlers, async states). Separate presentation layout wrappers from state/data hooks without changing runtime behavior.

### Phase 2: Spatial Grid & Typographic Rhythm

- Normalize ad-hoc margins (`mt-[13px]`, `p-[19px]`) onto the repository's spacing scale (typically 4px/8px increments such as `gap-3`, `gap-4`, `p-6`).
- Establish clear modular hierarchy across headings, labels, body copy, and tabular data (`font-variant-numeric: tabular-nums` for numbers/prices/metrics).
- Apply `text-wrap: balance` on key headings and constrain long prose columns to `45ch–75ch`.

### Phase 3: Surface Polarity, Color & Borders

- Reuse existing repository design tokens first. Where raw `#fff`/`#000` hacks exist, map them to semantic OKLCH or CSS custom property layers (`--bg-base`, `--bg-surface`, `--bg-elevated`, `--border-subtle`, `--text-primary`, `--text-muted`).
- Replace heavy solid black boxes with restrained low-opacity hairlines and calibrated elevation shadows that work in both light and dark modes if the app supports theming.
- Verify body and muted text contrast reaches WCAG AA (`>= 4.5:1` normal text, `>= 3:1` large text/UI controls).

### Phase 4: Interactive States & Polish

- Ensure all interactive controls implement clear default, hover, `:focus-visible` ring, `:active` subtle feedback (e.g., `scale(0.98)` where appropriate), and disabled/loading states.
- Respect `prefers-reduced-motion: reduce` on added transitions.
- Add zero unrequested third-party packages; stick to dependencies already verified in `package.json`.

## Preserved vs Changed Output Format

When completing a redesign, always emit a concise diff table confirming:

```text
--before / --kept Check
- Routes & navigation preserved: [N/N exact paths, params, active nav states]
- Component APIs, form actions & fields preserved: [list actions, name/id pairs, prop signatures]
- Auth, handlers, state & user-entered data preserved: [guards, drafts, filter/pagination state]
- Tokens, responsive breakpoints & a11y semantics preserved: [tokens, 375/768/1440px, ARIA/focus]
- Test IDs & ARIA roles preserved: [list data-testid / role+name]
- States preserved: [loading | empty | error | disabled | success]
- Visual upgrades applied: [brief factual summary]
```

## Failure Handling & Honest Fallbacks

- **Missing test suite or broken baseline build:** Record the pre-existing failure explicitly before editing so regressions are not confused with baseline issues. Do not delete failing tests to make CI green.
- **Ambiguous unused prop/handler:** Keep it intact and flag it for follow-up rather than guessing it is dead code.
- **No browser runtime available:** Run TypeScript/lint/unit/component tests to verify contract preservation (`--kept`). Report visual spacing, contrast, and responsive rendering as `STATUS: UNVERIFIED_NO_BROWSER`.

## Verification Checklist

- Every item in the `--before` inventory passes the `--kept` check against the diff and grep results.
- Existing unit/component/E2E tests referencing routes, labels, or `data-testid` pass (or are honestly marked unexecuted if Playwright/browser is absent).
- Diff touches only presentation/layout files required for the upgrade; zero unrelated business logic changes.
- Reference `references/domains/frontend/accessibility-apg.md` when replacing custom interactive widgets.
