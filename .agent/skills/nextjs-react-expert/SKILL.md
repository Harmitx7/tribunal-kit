---
name: nextjs-react-expert
description: 'Architects and audits Next.js 15+ App Router applications using React Server Components, async request APIs (params, searchParams, cookies, headers), Server Actions with server-side validation/auth, streaming Suspense boundaries, caching semantics, and Partial Prerendering.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - react-specialist
  - react-doctor
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
inputs:
  target_files: 'array'
  next_version: 'string'
outputs:
  architecture_notes: 'string'
  code_changes: 'string'
  verification_status: 'string'
trigger:
  - 'nextjs-react-expert'
  - 'next.js app router'
  - 'server components'
  - 'server actions'
  - 'next 15'
  - 'ppr'
---

# Next.js 15+ App Router & RSC Architecture

Build and audit Next.js App Router applications respecting the Server/Client module boundary, Next.js 15+ async request APIs, explicit caching semantics, and secure Server Action mutations. Read `references/domains/frontend/react19-rsc.md` when designing RSC composition or `useActionState` flows.

## Mandatory Pre-Flight Context Inspection

1. **Exact Next.js & React Versions**: Read `package.json` (`next`, `react`, `react-dom`) — do NOT apply Next.js 15 async `params`/`cookies()` syntax blindly to Next.js 13/14, or Next.js 14 default `force-cache` assumptions to Next.js 15+.
2. **Router Architecture**: Verify `app/` (App Router) vs `pages/` (Pages Router) vs hybrid before proposing `route.ts`, `layout.tsx`, or `next/navigation` APIs.
3. **Auth & Data Access Layer**: Identify where session verification and DB access live so every Server Action and Route Handler checks auth + authorization *inside* the handler (not solely in middleware!).
4. **Config Flags**: Read `next.config.*` for `images`, `experimental.ppr`, `dynamicIO` / caching flags, `output: 'standalone' | 'export'`, and `reactCompiler`.
5. **Security Boundary**: Inspect Server Actions and Client Components to confirm no secrets, internal URLs, or privileged DTO fields leak across serialized props.

## Activation & Non-Activation Boundaries

- **Activate when**: Writing or reviewing Next.js App Router layouts, pages, loading/error boundaries, Server Components, Server Actions, Route Handlers, middleware, caching/revalidation, or streaming Suspense/PPR.
- **Do NOT activate when**:
  - Working in a **client-only React SPA** (Vite/CRA), **static HTML site**, or non-Next.js SSR framework — do NOT introduce `'use server'`, `next/headers`, or App Router conventions there.
  - Working in **Vue / Nuxt** (use `vue-expert`).
  - General React component hook/state patterns with no Next.js boundary concerns (use `react-specialist` or `react-doctor`).

## Precedence (T1–T7)

Security, auth checks, input validation, and serialization safety (**T1**) strictly outrank performance tricks (**T4–T5**) and developer convenience. Never rely on `middleware.ts` alone as an authorization boundary.

## Core Next.js 15+ Invariants

### 1. Async Request APIs (Next.js 15+)

`params`, `searchParams`, `cookies()`, and `headers()` are **Promises** in Next.js 15+:

```tsx
import { cookies } from 'next/headers';

export default async function ProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const { id } = await params;
  const { tab = 'overview' } = await searchParams;
  const cookieStore = await cookies();
  // Pass only serialized, permission-scoped fields to Client Components
  return <ProjectView projectId={id} initialTab={tab} hasPrefs={Boolean(cookieStore.get('prefs'))} />;
}
```

### 2. Server vs Client Composition Boundary

- Keep routes and data-loading shells as **Server Components** (default, zero client JS).
- Add `'use client'` at the **lowest leaf** needing state, effects, refs, browser APIs, or DOM events.
- Interleave Server Components inside Client shells via `children` or named ReactNode props — **never import a Server Component file directly into a `'use client'` module**.
- Avoid passing entire DB records (password hashes, internal emails, billing tokens) from Server to Client; map to minimal DTOs.

### 3. Secure Server Actions

Treat every `'use server'` export as a **public HTTP endpoint**:

```ts
'use server';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

const UpdateTitleSchema = z.object({
  projectId: z.string().min(1),
  title: z.string().trim().min(2).max(120),
});

export type ActionState = { error?: string; fieldErrors?: Record<string, string[]>; ok?: boolean };

export async function updateProjectTitle(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  // 1. Auth & object-level authorization FIRST (never rely only on middleware)
  const session = await getVerifiedSession();
  if (!session) return { error: 'Authentication required' };

  // 2. Validate untrusted FormData
  const parsed = UpdateTitleSchema.safeParse({
    projectId: formData.get('projectId'),
    title: formData.get('title'),
  });
  if (!parsed.success) {
    return { fieldErrors: parsed.error.flatten().fieldErrors };
  }

  // 3. Authorize ownership/tenant scope on the specific resource
  const updated = await renameProjectForUser(session.userId, parsed.data.projectId, parsed.data.title);
  if (!updated) return { error: 'Not found or access denied' };

  revalidatePath(`/projects/${parsed.data.projectId}`);
  return { ok: true };
}
```

### 4. Caching & Parallelism Defaults (Next.js 15+)

- `fetch()` defaults to **uncached** (`no-store`) in Next.js 15+, unlike Next.js 14. Opt in explicitly with `{ cache: 'force-cache' }`, `{ next: { revalidate: 300 } }`, or `{ next: { tags: ['projects'] } }` + `revalidateTag()`.
- Eliminate sequential waterfalls with `Promise.all([getProject(id), getMembers(id)])` when calls are independent.
- Stream slow dynamic panels inside `<Suspense fallback={<PanelSkeleton />}>` so static/fast shells flush immediately (required for PPR when enabled in `next.config.*`).

### 5. App Router File Conventions

`layout.tsx` (persistent shell) · `page.tsx` (route UI) · `loading.tsx` (segment Suspense) · `error.tsx` (MUST be `'use client'`) · `not-found.tsx` (404) · `global-error.tsx` (root boundary) · `api/**/route.ts` (HTTP handlers; return typed status codes + validated JSON).

## Negative Constraints & Legitimate Exceptions

- **Never** import `next/router` inside `app/` — use `next/navigation` (`useRouter`, `usePathname`, `useSearchParams`). *Exception*: legacy `pages/` routes still use `next/router`.
- **Never** pass non-serializable functions or class instances from Server to Client Components. *Exception*: `'use server'` Server Actions are serializable references.
- **Never** assume `unstable_cache` or `experimental.ppr` is stable across minor versions; verify against the installed Next.js docs/types.
- **Never** use `'use client'` at `layout.tsx` or root `page.tsx` just to wrap a toast or theme script — isolate the provider into a tiny Client leaf accepting `children`.
- **Never** skip `export const config = { matcher: [...] }` in `middleware.ts`, and never run heavy DB queries in Edge middleware.

## Failure Handling & Capability-Aware Fallbacks

- **Missing Next.js build tooling / offline docs**: Inspect `node_modules/next/dist/docs` or installed `.d.ts` files directly before guessing experimental API signatures.
- **Static export (`output: 'export'`)**: Flag Server Actions, dynamic Route Handlers, `cookies()`, and `headers()` as incompatible with pure static export.
- **No runtime server available**: Verify with `tsc --noEmit` and static boundary inspection; mark live hydration, streaming TTFB, and cache revalidation behavior as `UNVERIFIED_RUNTIME`.

## Verification-Before-Completion

1. Confirm zero client-boundary violations (no DB/secret imports reachable from `'use client'`, no Server Component imported into Client modules).
2. Confirm every Server Action and Route Handler checks auth + object scope + input schema.
3. Run `tsc --noEmit` and `next build` (when available in environment) and report exact errors or pass status.
