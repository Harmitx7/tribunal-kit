---
name: tribunal-frontend
description: Multi-perspective frontend code and React/Next.js review gate checking logic, XSS/security, RSC boundaries, TypeScript safety, WCAG 2.2 AA accessibility, motion discipline, and visual truth invariants.
version: 1.0.0
last-updated: 2026-12-21
required-skills:
  - ui-skill-packs
  - react-specialist
  - nextjs-react-expert
  - frontend-design
  - review-animations
  - emil-design-eng
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/security_scan.js
  - .agent/scripts/visual_audit.js
trigger:
  - '/tribunal-frontend'
  - 'review frontend code'
  - 'audit react component'
  - 'next.js code review'
---

# /tribunal-frontend — Frontend Code & UI Engineering Gate

$ARGUMENTS

Runs a structured multi-angle audit for React, Next.js, Vue, and web UI diffs before Human Gate approval. Designed to run identically across any standard CLI or editor harness with zero proprietary runtime coupling.

## Activation Boundaries

- **Activate when:** Auditing React components (Server or Client), custom hooks, Next.js App Router pages/layouts/Server Actions, UI state management, or frontend styling diffs.
- **Do not activate when:** Reviewing backend-only APIs (`/tribunal-backend`), database queries (`/tribunal-database`), native mobile logic (`/tribunal-mobile`), or pure visual/UX hierarchy without code review (`/tribunal-ui`).

## 7-Tier Precedence Hierarchy

When reviewer findings conflict, resolve strictly in this order:

1. **Security, Accessibility & Legal/Safety** (XSS, secrets, WCAG 2.2 AA blockers)
2. **Explicit User Prompt & Repository Case Law** (past rejections, project contracts)
3. **Active Design System & Brownfield Preservation** (preserve existing routes, component APIs, form actions, auth behavior, event handlers, state management, design tokens, navigation, responsive behavior, user-entered data, a11y semantics, and `data-testid` selectors across API key consoles, pricing pages, dashboard tables, account settings forms, webhooks, and app nav)
4. **Measured Runtime & Browser Evidence** (real Chromium/Playwright/test output over static opinion)
5. **Platform & Framework Semantics** (React 19, Next.js 15+, APG/ARIA, HTML standards)
6. **Domain Skill Guidance** (motion, layout, typography, performance patterns)
7. **Aesthetic Defaults & Stylistic Taste** (lowest priority; never overrides tiers 1–6)

## Mandatory Pre-Flight Context Inspection

1. **Framework & dependency versions** (`package.json`): Confirm exact React, Next.js, Tailwind, and motion library versions before flagging API misuse (e.g., `useActionState` vs. `useFormState`, awaited `params`/`cookies()`/`headers()`).
2. **Design tokens & styling context** (`globals.css`, `tailwind.config.*`, `DESIGN.md` if present): Verify existing tokens, typography scale, and dark-mode strategy before suggesting new styles.
3. **Target scope & browser availability**: Check whether live Chromium/Playwright tooling is actually available before promising visual/DOM verification.

## Review Lenses

| Lens | Core Checks |
| :--- | :--- |
| `precedence-reviewer` | Local repository Case Law, past rejections, and brownfield contract preservation |
| `logic-reviewer` | Non-existent hooks, React 19 `useActionState` rename, stale `useEffect` deps, race conditions, missing async error handling |
| `security-auditor` | `dangerouslySetInnerHTML` XSS, unsafe URL schemes (`javascript:`), `eval`/`new Function`, secret/PII leakage to client bundles |
| `frontend-reviewer` | Missing `'use client'` on hooks/browser APIs, missing `'use server'` on Server Actions, unawaited `params`/`searchParams`/`cookies()`/`headers()` in Next.js 15+, uncleaned listeners/subscriptions, unstable array-index keys, imperative DOM mutations |
| `type-safety-reviewer` | Unexplained `any`, untyped event handlers, missing `Promise<>` on Next.js 15+ async route props, missing explicit hook return contracts |
| `accessibility-reviewer` | Semantic HTML, accessible names, keyboard focus/trap, focus-visible ring, WCAG 2.2 AA contrast (4.5:1 text, 3:1 UI/large text), target sizing |
| `ui-ux-auditor` | Full interactive states (default/hover/active/focus-visible/disabled/loading/error/empty), visual hierarchy, spacing rhythm, anti-slop purpose gates |
| `review-animations` | UI transitions within responsive budgets (typically <=300ms for micro-interactions), compositor-only properties (`transform`/`opacity`), `prefers-reduced-motion` support, interruptibility |
| `ui-visual-auditor` | Static check via `node .agent/scripts/visual_audit.js --file <target>` (when present) **separate from** live browser verification |

## Truthful Verdict & No-Browser Invariant

Never fabricate visual verification, pixel scores, contrast readings from rendered pixels, or browser `PASS` verdicts when Chromium/Playwright/evidence is absent.

| State | Meaning | Permitted Claim |
| :--- | :--- | :--- |
| `REJECTED` | Blocking security, logic, RSC, type, or a11y defect found | Block Human Gate until fixed |
| `WARNING` | Non-blocking defect or convention mismatch found | Present at Human Gate with exact file:line |
| `APPROVED` | All runnable static checks passed **and** live browser verification succeeded (if UI rendering was claimed) | Proceed to Human Gate |
| `STATUS: UNVERIFIED_NO_BROWSER` | Static checks ran, but Chromium/Playwright/live URL evidence is absent | **Never emit `PASS` for visual/layout/runtime claims** — report static results separately and list what remains unverified |

## Common Framework Traps

```typescript
// React 19: useFormState -> useActionState
import { useActionState } from 'react';

// Next.js 15+: route params and searchParams are Promises
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <DetailView id={id} />;
}
```

## Failure Handling & Capability-Aware Fallbacks

- **`.agent/scripts/visual_audit.js` or `lint_runner.js` missing**: Run available project scripts (`npm run lint`, `npx tsc --noEmit`) and record skipped scripts explicitly.
- **Browser unavailable**: Complete full static source review, emit `STATUS: UNVERIFIED_NO_BROWSER` for rendered visual/layout checks, and provide exact commands to verify once a browser is present.
- **Reviewer conflict or 3 consecutive rejections**: Halt, present the conflicting evidence and precedence tier, and escalate to the user.

## Verification-Before-Completion

1. Cite exact file paths, line numbers, and observed command outputs (`[OBSERVED]` vs. `[INFERRED]` vs. `[UNVERIFIED]`).
2. Never report visual/runtime rendering as verified without real browser output or screenshot artifacts.
3. Wait for explicit Human Gate sign-off before writing generated fixes to disk in gated workflows.
