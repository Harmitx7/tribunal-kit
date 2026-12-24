---
name: typescript-advanced
description: Design and refactor strict TypeScript architectures using constrained generics, discriminated unions, satisfies, branded nominal types, mapped/template-literal types, and compiler-friendly interfaces.
version: 1.0.0
last-updated: 2026-12-21
skills:
  - clean-code
  - data-validation-schemas
  - lint-and-validate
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
  - 'typescript advanced'
  - 'discriminated union'
  - 'branded types'
  - 'satisfies operator'
  - 'type-level typescript'
---

# Advanced TypeScript — Type Safety & Compiler Craft

Builds expressive, maintainable TypeScript types that prevent invalid states at compile time without sacrificing compiler speed or leaking `any` / unsafe assertions across boundaries.

## Activation Boundaries

- **Activate when:** Designing generic APIs, discriminated union state machines, branded domain IDs, mapped/template-literal utilities, or resolving complex `tsc` type errors and compiler slowdowns.
- **Do not activate when:** Writing plain JavaScript with no TypeScript, designing runtime Zod/Valibot schemas exclusively (`data-validation-schemas`), or tuning CSS/layout.

## Mandatory Pre-Flight Context Inspection

1. **`tsconfig.json` compiler flags**: Check `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `isolatedDeclarations`, and `moduleResolution` before choosing patterns.
2. **TypeScript version** (`package.json`): Verify whether TS 5.0+ (`const` type params), TS 4.9+ (`satisfies`), or TS 5.5+ (inferred type predicates) are supported by the project's installed compiler.
3. **Boundary validation pairing**: Confirm external inputs (HTTP bodies, `JSON.parse`, `process.env`, DB rows) are validated at runtime (e.g., Zod) rather than cast with `as`.

## Core Patterns

### 1. Discriminated Unions & Exhaustive `never` Checks

```typescript
export type RequestState<T> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'success'; data: T }
  | { status: 'error'; error: Error };

function assertNever(value: never): never {
  throw new Error(`Unhandled discriminated case: ${JSON.stringify(value)}`);
}

export function describeState<T>(state: RequestState<T>): string {
  switch (state.status) {
    case 'idle':
      return 'Waiting';
    case 'loading':
      return 'Loading';
    case 'success':
      return `Loaded: ${String(state.data)}`;
    case 'error':
      return `Error: ${state.error.message}`;
    default:
      return assertNever(state);
  }
}
```

### 2. Constrained Generics, `const` Type Params & `satisfies`

```typescript
// Preserve literal tuple/object inference while enforcing a constraint
export function defineRoutes<const T extends Record<string, `/${string}`>>(routes: T): T {
  return routes;
}

// `satisfies` validates shape without widening member types
type ColorMap = Record<string, readonly [number, number, number] | string>;

export const PALETTE = {
  red: [255, 0, 0],
  green: '#00ff00',
} satisfies ColorMap;

PALETTE.red.map((v) => v); // Inferred as readonly [255, 0, 0]
PALETTE.green.toUpperCase(); // Inferred as '#00ff00'
```

### 3. Branded Nominal Types (Zero Runtime Cost)

```typescript
declare const brand: unique symbol;
export type Brand<T, Name extends string> = T & { readonly [brand]: Name };

export type UserId = Brand<string, 'UserId'>;
export type OrderId = Brand<string, 'OrderId'>;

export function toUserId(raw: string): UserId {
  if (!raw.trim()) throw new Error('UserId cannot be empty');
  return raw as UserId;
}
```

### 4. Conditional, Mapped & Template-Literal Types

```typescript
// Conditional inference + distributive union filtering
export type UnwrapPromise<T> = T extends Promise<infer U> ? U : T;
export type NonNullableValue<T> = T extends null | undefined ? never : T;

// Mapped key remapping with `as`
export type Getters<T> = {
  [K in keyof T as `get${Capitalize<string & K>}`]: () => T[K];
};
export type StringKeys<T> = {
  [K in keyof T as T[K] extends string ? K : never]: T[K];
};

// Template-literal route parameter extraction
export type ExtractParams<T extends string> = T extends `${string}:${infer Param}/${infer Rest}`
  ? Param | ExtractParams<Rest>
  : T extends `${string}:${infer Param}`
    ? Param
    : never;
```

Prefer built-in utility types (`Pick`, `Omit`, `Partial`, `Required`, `Readonly`, `Record`, `Extract`, `Exclude`, `NonNullable`, `ReturnType`, `Parameters`, `Awaited`) instead of reimplementing them.

### 5. Compiler Performance & Cleanliness Rules

- **Prefer `interface B extends A`** over chaining deep object intersections (`A & B & C & D`) for public object contracts so `tsc` caches interface symbols.
- **Explicit return types on exported functions** when `isolatedDeclarations` is enabled or in shared monorepo libraries.
- **Avoid recursive conditional type depth bombs** (`Type instantiation is excessively deep`): cap recursion depth or switch to flat lookup maps.
- **Handle `noUncheckedIndexedAccess`**: Guard `arr[i]` and `record[key]` against `undefined` instead of using non-null `!`.
- **Ban silent escape hatches**: Never add `as any`, `// @ts-ignore`, or `!` to silence errors; prefer `unknown` + narrowing or `// @ts-expect-error -- <concrete reason>` when testing intentional type failures.

## Capability-Aware Fallbacks & Failure Handling

- **Older TypeScript (< 5.0 / < 5.5)**: Avoid `const` type parameters or assume inferred type predicates when `package.json` pins an older `typescript`; adapt to explicit type guards (`x is T`) if required by `tsc`.
- **`tsc` binary unavailable or custom project refs**: Inspect `tsconfig.json` (`references` -> `tsc -b --noEmit`) before reporting compilation results.

## Verification-Before-Completion

1. Run `npx tsc --noEmit` (or `npx tsc -b --noEmit` for composite projects) after the final edit and confirm exit code `0`.
2. Confirm no unexplained `any`, `as any`, `@ts-ignore`, or non-null `!` assertions were introduced.
3. Verify runtime schema parsing backs any boundary types receiving external data.
