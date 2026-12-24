---
name: browser-native-ai
description: Build client-side browser inference using WebGPU, Chrome Prompt API / Built-in AI, WebNN, ONNX Runtime Web, and @huggingface/transformers inside Web Workers with OPFS/Cache API weight storage.
version: 1.0.0
last-updated: 2026-12-21
skills:
  - webgpu-performance
  - 60fps-animation
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/bundle_analyzer.js
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  task: 'string'
  target_file: 'string'
outputs:
  result: 'string'
  verification_status: 'boolean'
trigger:
  - 'browser-native ai'
  - 'transformers.js'
  - 'webgpu inference'
  - 'onnxruntime-web'
  - 'chrome prompt api'
  - 'in-browser llm'
---

# Browser-Native AI — WebGPU, Prompt API & Transformers.js

Implements privacy-preserving, client-side AI inference in web browsers using WebGPU, ONNX Runtime Web / Transformers.js, or browser-built-in Prompt APIs while keeping the UI thread responsive.

## Activation Boundaries

- **Activate when:** Running ML models, embeddings, or SLMs directly inside a web browser (`@huggingface/transformers`, `onnxruntime-web`, WebLLM, WebNN, or Chrome Built-in AI `LanguageModel` / Prompt API).
- **Do not activate when:** Calling server-side LLM APIs (OpenAI, Anthropic, Gemini SDKs over HTTP), building regular browser UI without local ML, or running native iOS/Android inference (`edge-ai-mobile`).

## Mandatory Pre-Flight Context Inspection

1. **Installed ML packages** (`package.json`): Verify whether `@huggingface/transformers`, `onnxruntime-web`, or `@mlc-ai/web-llm` is installed before importing APIs.
2. **Device & browser capabilities**: Always feature-detect `navigator.gpu` (WebGPU), `window.LanguageModel` / `ai.languageModel` (Prompt API — verify exact target browser flag/origin-trial spec), and `SharedArrayBuffer` / COOP+COEP headers for multi-threaded Wasm.
3. **Model memory & download budget**: Check quantized checkpoint sizes (`q4`, `q4f16`, `int8`) against browser tab memory limits (~0.5B–1.5B SLMs max for mobile-safe web tabs; avoid multi-GB FP16/FP32 weights).
4. **Main-thread isolation**: Confirm inference executes inside a dedicated Web Worker (`Worker` + `postMessage` / Comlink) rather than inside React render or click handlers.

## Core Implementation Patterns

### 1. Web Worker + WebGPU Feature Extraction (`@huggingface/transformers`)

```typescript
// ai.worker.ts — runs off the UI thread
import { pipeline, env } from '@huggingface/transformers';

env.allowLocalModels = false;

let extractorPromise: Promise<any> | null = null;

async function getDevice(): Promise<'webgpu' | 'wasm'> {
  if (typeof navigator !== 'undefined' && 'gpu' in navigator) {
    const adapter = await navigator.gpu.requestAdapter();
    if (adapter) return 'webgpu';
  }
  return 'wasm';
}

async function getExtractor(onProgress?: (p: unknown) => void) {
  if (!extractorPromise) {
    extractorPromise = (async () => {
      const device = await getDevice();
      return pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', {
        device,
        dtype: device === 'webgpu' ? 'fp32' : 'q8', // VERIFY: match model repo quantized artifacts
        progress_callback: onProgress,
      });
    })().catch((err) => {
      extractorPromise = null; // Reset on failure so caller can retry
      throw err;
    });
  }
  return extractorPromise;
}

self.addEventListener('message', async (event: MessageEvent<{ id: string; text: string }>) => {
  try {
    const extractor = await getExtractor((progress) => {
      self.postMessage({ id: event.data.id, type: 'progress', progress });
    });
    const output = await extractor(event.data.text, { pooling: 'mean', normalize: true });
    self.postMessage({ id: event.data.id, type: 'result', embedding: Array.from(output.data) });
  } catch (error) {
    self.postMessage({
      id: event.data.id,
      type: 'error',
      message: error instanceof Error ? error.message : 'Inference failed',
    });
  }
});
```

### 2. Progressive Enhancement with Built-in Prompt API & Server Fallback

1. Check browser-native Prompt API availability (`availability()` / `capabilities()`) when targeting Chrome built-in AI; never assume it exists in Safari, Firefox, or mobile browsers.
2. Fall back cleanly: **Built-in Prompt API / WebGPU Worker -> Wasm (single-threaded if no COOP/COEP) -> Optional Server API or explicit unsupported notice**.
3. Expose download progress (`progress_callback`) and a user-triggered **Cancel / Unload** control (`worker.terminate()` or `AbortController`) for large weight fetches.

### 3. Caching, Storage Quota & Security

- Cache downloaded weights in Cache API or Origin Private File System (OPFS) and handle `QuotaExceededError` gracefully.
- Treat local model outputs as untrusted text: render via React text nodes or sanitized markdown — never `dangerouslySetInnerHTML`.
- Dispose intermediate tensors/sessions when switching models so GPU memory is released.

## Capability-Aware Fallbacks & Failure Handling

| Failure Mode | Cause | Mitigation |
| :--- | :--- | :--- |
| `navigator.gpu` unavailable or `requestAdapter()` returns `null` | Older GPU, disabled WebGPU, headless browser | Degrade automatically to `'wasm'` backend or server fallback |
| UI freezes during load/inference | Inference invoked on React main thread | Move pipeline strictly into a Web Worker |
| Stuck failed singleton promise | Cached rejected `pipeline(...)` promise never cleared | Clear cached promise in `.catch()` so retries work |
| Out-of-memory tab crash on mobile | Loading FP16/FP32 or >2B parameter model | Enforce `q4`/`q4f16` quantization and check `navigator.deviceMemory` |

## Verification-Before-Completion

1. Verify `tsc --noEmit`, bundler build, and worker bundling succeed with no Node-only imports leaked into client code.
2. Confirm Web Worker isolation, `progress_callback` UI feedback, WebGPU-to-Wasm fallback, and error recovery exist in the implementation.
3. Never claim real WebGPU inference speed or model download behavior passed without running in a WebGPU-capable browser (`STATUS: UNVERIFIED_NO_BROWSER` if only static/unit tests ran).
