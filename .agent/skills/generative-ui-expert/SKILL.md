---
name: generative-ui-expert
description: 'Builds schema-validated streaming AI interfaces (tool UI components, progressive skeletons, structured JSON streams, and error-resilient chat state) with safe citation rendering.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - nextjs-react-expert
  - react-specialist
  - browser-native-ai
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  ai_sdk_version: 'string'
  tool_schemas: 'array'
  target_file: 'string'
outputs:
  streaming_ui_code: 'string'
  verification_status: 'string'
trigger:
  - 'generative ui'
  - 'streaming ui'
  - 'ai sdk ui'
  - 'tool call component'
  - 'streamobject'
---

# Generative UI Expert — Schema-Validated Streaming Interfaces

Turn LLM tool calls and structured streams into deterministic, accessible React components with crisp progressive loading states and strict schema/security boundaries.

## Activation Boundaries

- **Activate for:** Building AI chat/assistant interfaces that stream structured tool outputs, React Server Components (`ai/rsc` where present), Vercel AI SDK `streamText`/`streamObject`/`useChat`/`useObject` flows, or interactive generative widgets with progressive fallback states.
- **DO NOT activate for:** Static CRUD pages without LLM streaming, Python Gradio UIs (`huggingface-gradio`), or pure client-side WebGPU/Transformers.js model loading without UI orchestration (`browser-native-ai`).

## Pre-Flight SDK & Boundary Inspection

Before writing imports, inspect `package.json` to verify the installed AI SDK package and major version (`ai`, `@ai-sdk/react`, `@ai-sdk/rsc`, `zod`). APIs differ across AI SDK v3/v4/v5 (`ai/rsc` vs `useChat` tool-invocation rendering vs `streamObject`). Never guess API signatures without checking installed declarations.

## Core Architecture Rules

### 1. Structured Tool Outputs Over Unparsed Markdown

- Define strict `zod` schemas for every tool parameter and structured UI payload (`streamObject` / `tool` schemas).
- Validate both model tool arguments and returned tool payloads before rendering UI cards—models can hallucinate invalid enum values, missing fields, or malformed URLs.

### 2. Progressive Loading & State Separation

- Yield or render an explicit skeleton/pending state keyed to `toolCallId` while slow external APIs execute (e.g., `yield <WeatherSkeleton city={city} />` inside async `streamUI` tool generators or `isLoading` fallback with `useObject`/`streamObject`), then swap cleanly into the resolved result card without layout jump (`aspect-ratio` / `min-height`). Server-streamed UI must wrap interactive widgets in `'use client'` boundaries rather than sending raw client hooks across the RSC boundary.
- Keep stable unique `id` keys on streamed message items and tool parts so partial token updates do not remount interactive child controls.
- Announce streamed completion or errors politely (`aria-live="polite"` on final status, never `assertive` on every token chunk so screen readers aren't flooded).

### 3. Safe Rendering of Model Output & Citations

- Treat every LLM-generated string, markdown block, and citation URL as **untrusted input** (`frontend-security-expert`):
  - Validate citation `href` values against `https:`/`http:` allowlists before rendering clickable links (block `javascript:` and `data:`).
  - Never pipe raw LLM HTML through `dangerouslySetInnerHTML` without strict sanitization.

### 4. Bounded Server Execution & Cancellation

- Annotate Server Actions with `'use server'`, enforce auth/session checks before invoking model/tool calls, and forward `AbortSignal` / `maxDuration` / `maxSteps` limits so abandoned streams do not leak compute or bill runaway loops.

## Reference Tool-Card Boundary Pattern

```tsx
import { z } from 'zod';

export const WeatherCardSchema = z.object({
  city: z.string().min(1),
  temperatureC: z.number(),
  condition: z.string().min(1),
  sourceUrl: z.string().url().optional(),
});

export type WeatherCardData = z.infer<typeof WeatherCardSchema>;

export function safeToolPayload(raw: unknown): WeatherCardData | null {
  const parsed = WeatherCardSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}
```

## Failure Handling & Honest Fallbacks

- **Schema validation failure on streamed/tool chunk:** Render a clean fallback summary card or raw plain-text fallback (`"Could not render structured view"`) with a retry option—never crash the whole chat thread with an uncaught render error. Wrap generative widgets in React Error Boundaries.
- **Stream abort / network drop / rate limit (429):** Preserve user prompt text, surface an inline retry control (`role="alert"`), and disable duplicate sends while streaming.
- **No LLM API key or runtime available during tests:** Test Zod schemas, fallback error boundaries, and mocked stream fixtures with Vitest/Playwright; never claim live provider responses succeeded if only mocks ran.

## Verification Checklist

- Installed AI SDK imports match `package.json` and `node_modules` types.
- Every tool schema uses `zod` validation with safe fallback UI on parse failure or network abort.
- Citation links and rich text pass URL-scheme/XSS sanitization (`frontend-security-expert`).
- Typecheck, lint, and unit/component tests execute cleanly with actual terminal proof.
