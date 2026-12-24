---
name: react-specialist
description: 'Authors idiomatic React 19+ components and client state architectures using direct ref props, useActionState, useOptimistic, use(), async startTransition, React Compiler conventions, and compound component composition.'
version: 1.0.0
last-updated: 2026-12-21
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
inputs:
  target_files: 'array'
  react_version: 'string'
outputs:
  component_code: 'string'
  architecture_notes: 'string'
  verification_status: 'string'
trigger:
  - 'react-specialist'
  - 'react 19'
  - 'useActionState'
  - 'useOptimistic'
  - 'compound component'
  - 'react hooks'
---

# React 19+ Component & State Architecture

Design clean, strictly typed React components and hooks matched to the repository's actual React version. Check `package.json` before emitting React 19-only APIs (`ref` prop without `forwardRef`, `use()`, `useActionState`, `useOptimistic`, `<Context value={...}>`) so you never break React 18 codebases. Read `references/domains/frontend/react19-rsc.md` for Server/Client boundary details when pairing with RSC.

## Mandatory Pre-Flight Context Inspection

1. **Exact React Version**: Read `package.json` (`react`, `react-dom`, `@types/react`). In React 18, keep `forwardRef` and `useContext`; in React 19+, use direct `ref` props, `use()`, and `useActionState`.
2. **React Compiler Config**: Check whether `babel-plugin-react-compiler` is active; avoid manual `useMemo`/`useCallback`/`React.memo` clutter when compiled.
3. **Existing State Stack**: Inspect `package.json` for Zustand, Jotai, TanStack Query, or React Hook Form + Zod before introducing a new state library.
4. **TypeScript Strictness**: Inspect `tsconfig.json` (`strict`, `jsx`) and use `ComponentProps<'button'>` / `Ref<T>` rather than `any` or untyped props.
5. **Testing Stack**: Check Vitest/Jest + `@testing-library/react` + MSW setup.

## Activation & Non-Activation Boundaries

- **Activate when**: Building React components, custom hooks, compound component APIs, form actions (`useActionState`/`useOptimistic`), client state stores, or concurrent transitions (`useTransition`/`useDeferredValue`).
- **Do NOT activate when**:
  - Working in **Vue / Nuxt** (use `vue-expert`).
  - Configuring Next.js App Router route segments, caching, cookies/headers, or middleware (use `nextjs-react-expert`).
  - Debugging rendering leaks/loops in existing React code (use `react-doctor`).

## Precedence (T1–T7)

Type safety, hook rule invariants, and accessible DOM semantics (**T1–T2**) outrank brevity (**T5**) or clever abstractions (**T7**). Match existing repo patterns (**T3**) before refactoring unrelated state stores.

## React 19 Core Patterns (Version-Gated)

### 1. Direct `ref` Prop & Typed Polymorphism

In React 19+, function components accept `ref` directly:

```tsx
import type { ComponentProps, Ref } from 'react';

interface TextInputProps extends ComponentProps<'input'> {
  ref?: Ref<HTMLInputElement>;
}

export function TextInput({ ref, className, ...props }: TextInputProps) {
  return <input ref={ref} className={className} {...props} />;
}
```

*(If `package.json` shows React 18, wrap with `forwardRef<HTMLInputElement, TextInputProps>` instead.)*

### 2. Async Form Actions: `useActionState`, `useFormStatus`, `useOptimistic`

- Use `useActionState` (replaces experimental `useFormState`) for form submission state, validation errors, and `isPending`.
- Remember `useFormStatus()` (from `react-dom`) reads the **nearest ancestor `<form>`** — it MUST live in a child submit button component, never in the same component that renders `<form>`.
- Use `useOptimistic` inside an async transition/action for instant UI feedback that automatically reconciles or reverts when the server promise settles:

```tsx
'use client';
import { useOptimistic, useTransition } from 'react';

export function TaskToggle({ done, onToggle }: { done: boolean; onToggle: () => Promise<void> }) {
  const [optimisticDone, setOptimisticDone] = useOptimistic(done);
  const [isPending, startTransition] = useTransition();

  return (
    <button
      type="button"
      aria-pressed={optimisticDone}
      aria-busy={isPending}
      onClick={() => {
        startTransition(async () => {
          setOptimisticDone(!optimisticDone);
          await onToggle();
        });
      }}
    >
      {optimisticDone ? 'Completed' : 'Mark complete'}
    </button>
  );
}
```

### 3. Conditional Context & Promise Unwrapping via `use()`

- `use(MyContext)` may be called inside conditionals or loops (unlike `useContext`), and `<MyContext value={val}>` replaces `<MyContext.Provider value={val}>` in React 19+.
- When passing Promises from a Server Component to a Client Component with `use(promise)`, create/fetch the Promise **outside** the client render body so re-renders do not recreate a new Promise on every pass; always pair with `<Suspense>` and an Error Boundary.

### 4. Concurrent UI Responsiveness

- **`useTransition`**: Wrap async navigations, tab changes, and filter commits so user typing stays responsive (`startTransition(async () => ...)` in React 19).
- **`useDeferredValue(value, initialFallback)`**: Defer expensive filtered lists/charts while keeping input state immediate; dim stale views gently (`opacity` or subtle indicator) without layout shifts.

### 5. Compound Components & State Separation

- Share implicit coordination via Context in compound widgets (`Tabs`, `Tabs.List`, `Tabs.Tab`, `Tabs.Panel`) instead of prop-drilling 12 configuration flags.
- Split state and dispatch contexts when consumers only dispatch actions.
- For global client stores (Zustand/Jotai/TanStack Query), select atomic slices (`useStore(s => s.count)`), put `atomWithStorage` from `jotai/utils`, and use query key factories + `cancelQueries` on optimistic mutations.

## Negative Constraints & Legitimate Exceptions

- **Never** invent unverified hooks or pass async functions directly to `useEffect(async () => ...)` — define an inner async function with cancellation.
- **Never** destructure a whole Zustand store (`const store = useStore()`) inside leaf components; select individual fields or `useShallow`.
- **Never** test internal component state or ref values with React Testing Library — test user-observable DOM, ARIA roles/states, and network behavior via `userEvent` and MSW.
- **React 18 exception**: Keep `forwardRef` and `<Context.Provider>` whenever `package.json` targets React 18.x.

## Failure Handling & Capability-Aware Fallbacks

- **Mixed React 18/19 workspace**: Inspect the specific workspace package's `package.json` before choosing `forwardRef` vs `ref` prop.
- **Promise rejection inside `use(promise)`**: Ensure an ancestor Error Boundary catches rejected promises with a clear retry reset.
- **No test runner or browser**: Run `tsc --noEmit` and ESLint if available; deliver typed components and RTL/`userEvent` test cases marked `UNVERIFIED_RUNTIME` if tests cannot execute.

## Verification-Before-Completion

1. Confirm `package.json` React version matches all APIs used (`useActionState`, `use()`, `ref` prop).
2. Confirm `tsc --noEmit` passes with zero implicit `any`.
3. Verify component behavior tests pass (`userEvent` clicks/keyboard/form submit) and report exact command results.
