---
name: edge-ai-mobile
description: Implement on-device machine learning inference (CoreML, TensorFlow Lite, ONNX Runtime Mobile, ExecuTorch) exclusively on native iOS, Android, React Native, or Flutter mobile apps—never activate for regular mobile UI or responsive web tasks.
version: 1.0.0
last-updated: 2026-12-21
skills:
  - mobile-developer
  - performance-profiling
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
  - 'coreml inference'
  - 'tflite mobile'
  - 'onnxruntime-react-native'
  - 'executorch mobile'
  - 'on-device ml mobile'
---

# Edge AI & On-Device Mobile Inference

Designs and hardens **on-device ML inference** inside native iOS, Android, React Native, and Flutter apps using CoreML, TFLite / LiteRT, ONNX Runtime Mobile, or ExecuTorch.

## Strict Activation Boundaries (BASE-06 Guard)

- **Activate ONLY when:** The task explicitly involves running, quantizing, accelerating (ANE / NNAPI / Metal / Vulkan), loading, or debugging **on-device ML models** (`CoreML`, `TFLite`, `LiteRT`, `onnxruntime-react-native`, `ExecuTorch`, `llama.cpp` mobile bindings, `MLKit` custom models) on native iOS/Android/React Native/Flutter.
- **DO NOT activate when:**
  - Building standard mobile UI screens, navigation, touch targets, safe areas, forms, or animations without on-device ML (`mobile-design` / `mobile-developer` / `expo-router-v4` handle those).
  - Building responsive web apps, mobile web breakpoints, PWAs, or browser-based WebGPU/Transformers.js inference (`browser-native-ai` handles web).
  - Calling remote cloud AI APIs from a mobile client (that is standard HTTP/streaming API integration, not on-device ML).

## Mandatory Pre-Flight Context Inspection

1. **Mobile ML runtime manifest**: Confirm the exact native inference SDK in `package.json`, `Podfile`, `build.gradle`, or `pubspec.yaml` (`onnxruntime-react-native`, `react-native-fast-tflite`, `CoreML`, `ExecuTorch`).
2. **Model footprint & quantization**: Check `.onnx` / `.tflite` / `.mlpackage` / `.pte` byte size, tensor input/output dtypes, and quantization (`int8` / `fp16` / `q4`) against device RAM budgets.
3. **Hardware delegate compatibility**: Verify execution provider / delegate support per OS (CoreML/ANE on iOS, NNAPI/QNN/GPU delegate on Android) with clean CPU fallback.
4. **Thread & lifecycle isolation**: Confirm model initialization and `session.run()` execute off the UI/JS main thread and release native session buffers on teardown.

## Core On-Device Inference Patterns

### 1. Native Mobile ONNX Runtime (`onnxruntime-react-native`)

```typescript
import * as ort from 'onnxruntime-react-native';

export class MobileEmbeddingEngine {
  private session: ort.InferenceSession | null = null;

  async init(modelAssetUri: string): Promise<void> {
    if (this.session) return;
    // VERIFY: confirm modelAssetUri resolves to bundled native file path
    this.session = await ort.InferenceSession.create(modelAssetUri, {
      executionProviders: ['coreml', 'nnapi', 'cpu'],
    });
  }

  async runEmbeddings(tokenIds: number[]): Promise<Float32Array> {
    if (!this.session) throw new Error('InferenceSession not initialized');
    if (tokenIds.length === 0) throw new Error('tokenIds must be non-empty');

    const inputTensor = new ort.Tensor(
      'int64',
      BigInt64Array.from(tokenIds, (id) => BigInt(id)),
      [1, tokenIds.length]
    );
    try {
      const outputs = await this.session.run({ input_ids: inputTensor });
      const embedding = outputs.embedding;
      if (!embedding) throw new Error('Missing expected output tensor: embedding');
      return embedding.data as Float32Array;
    } finally {
      inputTensor.dispose?.();
    }
  }

  async dispose(): Promise<void> {
    await this.session?.release();
    this.session = null;
  }
}
```

### 2. Model Packaging, Thermal Throttling & Privacy

- **App binary size vs. OTA download**: Bundle only tiny models (<20MB) inside the app binary; fetch larger quantized weights lazily over HTTPS with SHA-256 checksum verification and store in app-private storage (excluded from cloud backup if large).
- **Thermal & battery guardrails**: Track inference latency and memory pressure (`didReceiveMemoryWarning` / `onTrimMemory`), release cached sessions in background states, and limit concurrent inference runs with a single-flight queue/mutex.
- **Typed tensor boundaries**: Validate input shapes, sequence lengths, and image normalization parameters (`[0, 1]` vs `[-1, 1]`, NCHW vs NHWC) before calling native delegates.

## Capability-Aware Fallbacks & Failure Handling

| Failure Mode | Cause | Mitigation |
| :--- | :--- | :--- |
| Delegate init fails on older chipset | Missing NPU/NNAPI driver or unsupported op | Order `executionProviders` with explicit `'cpu'` fallback and log active provider |
| OOM kill during model load | Unquantized FP32 model or duplicate sessions | Enforce `int8`/`q4` weights, singleton session lifecycle, and `release()` on background/unmount |
| Tensor shape/dtype mismatch | Wrong token length, `int32` vs `int64`, or channel layout | Assert tensor dimensions/dtypes before `session.run()` and surface typed errors |
| No physical device/emulator | Running in headless CI or Node-only workspace | Run TypeScript/unit tests on pre/post-processing only; mark device NPU latency/thermal checks `[UNVERIFIED]` |

## Verification-Before-Completion

1. Verify native ML dependency and model asset path/checksum handling match the project manifest.
2. Confirm session reuse, tensor/session disposal, empty-input guards, and CPU delegate fallback are implemented.
3. Separate static typecheck/unit test results (`[OBSERVED]`) from real device delegate/NPU benchmarks (`[UNVERIFIED]` unless executed on target hardware).
