---
name: vue-expert
description: 'Builds and audits Vue 3.4/3.5+ and Nuxt 3/4 applications using <script setup lang="ts">, defineModel(), useId(), Composition API reactivity (ref, computed, watch), Pinia setup stores with storeToRefs(), Vue Router 4, and SSR hydration-safe patterns.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - ui-accessibility-engineer
  - ui-component-state-engineer
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
inputs:
  target_files: 'array'
  vue_version: 'string'
outputs:
  component_code: 'string'
  architecture_notes: 'string'
  verification_status: 'string'
trigger:
  - 'vue-expert'
  - 'vue 3'
  - 'script setup'
  - 'pinia'
  - 'nuxt'
  - 'composable'
---

# Vue 3.5+ & Nuxt — Composition API Engineering

Author idiomatic, type-safe Vue 3 and Nuxt components using `<script setup lang="ts">`, clean Composition API reactivity boundaries, Pinia setup stores, and SSR-safe data loading. Strictly distinct from React/Next.js—never introduce React hooks, JSX assumptions (unless explicitly using Vue JSX), or Next.js `'use server'`/`'use client'` directives into Vue codebases.

## Mandatory Pre-Flight Context Inspection

1. **Exact Vue & Nuxt Versions**: Read `package.json` (`vue`, `nuxt`, `pinia`, `vue-router`, `vue-tsc`) — remember `defineModel()` requires Vue 3.4+ and `useId()` / `useTemplateRef()` require Vue 3.5+.
2. **UI & Styling Stack**: Check `package.json` for Reka UI / Radix Vue, PrimeVue, Vuetify, Tailwind CSS, or scoped `<style scoped>` CSS Modules.
3. **Auto-Imports (`nuxt.config.ts` / `unplugin-auto-import`)**: Check whether `ref`, `computed`, `useFetch`, and `composables/*` are auto-imported or require explicit imports.
4. **SSR vs SPA Mode**: Verify `ssr: false` vs SSR enabled in Nuxt/Vite so browser-only APIs (`window`, `localStorage`) stay safely inside `onMounted` or `<ClientOnly>`.
5. **Testing & Typecheck Tools**: Check for `vue-tsc`, `vitest`, `@vue/test-utils`, and `eslint-plugin-vue`.

## Activation & Non-Activation Boundaries

- **Activate when**: Writing or reviewing `.vue` Single File Components, Vue composables, Pinia stores, Vue Router 4 navigation guards, or Nuxt `useFetch`/`useAsyncData`/server routes.
- **Do NOT activate when**:
  - Working in **React or Next.js** (`react-specialist`, `nextjs-react-expert`).
  - Writing vanilla static HTML/JS with no Vue dependency.
  - Modifying backend Python/Go/SQL services unrelated to Nuxt Nitro routes.

## Precedence (T1–T7)

Reactivity correctness, prop immutability, SSR hydration safety, and accessible native semantics (**T1–T2**) outrank syntactic shortcuts (**T5**). Follow existing project conventions (**T3**) if a legacy codebase uses Options API in existing modules unless refactoring was requested.

## Core Vue 3.5+ & Nuxt Patterns

### 1. `<script setup lang="ts">` Component Contract

```vue
<script setup lang="ts">
import { computed, useId } from 'vue';

interface Props {
  label: string;
  disabled?: boolean;
}

const { label, disabled = false } = defineProps<Props>(); // Reactive Props Destructure (Vue 3.5+)
const model = defineModel<string>({ default: '' });        // Vue 3.4+ two-way v-model
const emit = defineEmits<{ submit: [value: string] }>();
const inputId = useId();                                   // SSR-safe ID (Vue 3.5+)
const hasValue = computed(() => model.value.trim().length > 0);
</script>

<template>
  <form @submit.prevent="hasValue && emit('submit', model)">
    <label :for="inputId" class="block text-sm font-medium">{{ label }}</label>
    <input
      :id="inputId"
      v-model="model"
      :disabled="disabled"
      class="mt-1 w-full rounded-md border px-3 py-2 focus-visible:outline-2 focus-visible:outline-offset-2"
    />
  </form>
</template>
```

*(For Vue 3.3 or earlier, use `withDefaults(defineProps<Props>(), { disabled: false })` and `modelValue` + `update:modelValue`, avoiding `useId()`.)*

### 2. Reactivity Traps & Performance Discipline

- Use `ref()` for primitives and reassignable state; reserve `reactive()` for non-reassigned objects and **never destructure `reactive()` or a Pinia store directly** without `toRefs()` / `storeToRefs()` (destructuring drops reactivity!).
- Watch a specific property via a getter: `watch(() => props.userId, fetchUser, { immediate: true })` — never `watch(props.userId, ...)`.
- For large immutable/tabular datasets (>1,000 rows), use `shallowRef` or `markRaw` to avoid deep proxy overhead, and `v-memo` on dense static/rarely updated list rows.
- Never mutate props directly; emit events or bind `defineModel()`.

### 3. Pinia Setup Stores & Composables

- Prefer Setup Stores (`defineStore('name', () => { ... })`) with `storeToRefs(store)` for state/getters and plain destructuring only for actions.
- Return `readonly(state)` from shared composables when mutations must go through explicit methods.
- Clean up event listeners, timers, and `AbortController` inside `onUnmounted` or `onWatcherCleanup` (Vue 3.5+).

### 4. Nuxt Data Fetching & Teleport / Suspense

- Pass a **unique deterministic key** to `useAsyncData(key, fn)` (or rely on `useFetch`) so SSR payload hydration matches client navigation without stale cross-route collisions.
- Ensure `<Teleport to="body">` modals wrap triggers/focus traps cleanly and only mount client-side targets safely during SSR (`defer` in Vue 3.5+ or `<ClientOnly>` when targeting dynamic DOM nodes).

## Negative Constraints & Legitimate Exceptions

- **Never** mix React patterns (`className`, `useEffect`, `useState`, `forwardRef`) into `.vue` files.
- **Never** use `v-for` without a stable `:key` (avoid array index on reorderable/filterable lists), and **never** pair `v-if` with `v-for` on the same element (`v-if` evaluates first in Vue 3!).
- **Never** use `v-html` on untrusted user/AI input without strict sanitization (DOMPurify).
- **Vue 3.4 vs 3.5 exception**: Only use reactive prop destructuring (`const { a = 1 } = defineProps<...>()`), `useId()`, and `useTemplateRef()` when `package.json` confirms `vue >= 3.5.0`.

## Failure Handling & Capability-Aware Fallbacks

- **Hydration mismatch warnings in Nuxt**: Isolate timestamps (`Intl.DateTimeFormat`), random values, or `window.innerWidth` reads inside `onMounted` or `<ClientOnly>`.
- **No test runner / browser**: Run `vue-tsc --noEmit` and ESLint (`eslint-plugin-vue`) if available; mark runtime SSR hydration and browser focus behavior as `UNVERIFIED_NO_BROWSER`.

## Verification-Before-Completion

1. Confirm `vue-tsc --noEmit` (or `tsc --noEmit`) passes with strict prop/emit/model typing.
2. Confirm zero `v-if` + `v-for` collisions, zero unguarded `store` destructuring, and zero uncleaned listeners/timers.
3. Run component tests (`vitest` / `@vue/test-utils`) and report exact pass/fail results.
