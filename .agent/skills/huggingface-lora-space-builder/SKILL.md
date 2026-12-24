---
name: huggingface-lora-space-builder
description: Build and publish tailored Gradio demos on Hugging Face Spaces (ZeroGPU by default, private by default) for Hub-hosted diffusion LoRAs such as FLUX, SDXL, Qwen-Image, Qwen-Image-Edit, LTX-Video, and Wan.
version: 1.0.0
last-updated: 2026-12-21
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
  - 'lora space'
  - 'gradio lora demo'
  - 'publish lora space'
  - 'huggingface space lora'
---

# Hugging Face LoRA Space Builder

Designs, scaffolds, publishes (private by default on ZeroGPU), and smoke-tests custom Gradio Spaces tailored to a specific Hub LoRA rather than generic one-size-fits-all templates.

## Activation Boundaries

- **Activate when:** Building, customizing, publishing, or debugging a Hugging Face Gradio Space/demo for a specific diffusion LoRA (`text-to-image`, `image-to-image`, `text-to-video`, `image-to-video`, `video-to-video`).
- **Do not activate when:** Training/fine-tuning a LoRA (`huggingface-llm-trainer`, `trl-training`), building general Python Gradio apps unrelated to Hub LoRA Spaces (`huggingface-gradio`), or writing standard web apps.

## Mandatory Pre-Flight Context Inspection

1. **Hub access & token check**: Try public Hub reads first (`huggingface_hub.HfApi`, `ModelCard.load(repo_id)`). Only check `get_token()` / `HF_TOKEN` when the repo returns 401/403 or when publishing:
   ```python
   from huggingface_hub import HfApi, get_token

   cached_token = get_token()  # picks up HF_TOKEN env var or cached CLI login
   if cached_token:
       try:
           username = HfApi().whoami(token=cached_token)["name"]
       except Exception:
           cached_token = None
   ```
   Request a write-scoped HF token once if unauthenticated for private/publish ops (never hardcode or print tokens).
2. **LoRA repo & weights file**: Inspect `list_repo_files(repo_id)` and the model card (`data` + README text) to extract `base_model`, `pipeline_tag`/task, trigger words, recommended steps, guidance/CFG, LoRA scale, example media, and exact `.safetensors` filename (see `.agent/skills/huggingface-lora-space-builder/references/zerogpu-and-publishing.md`: README-recommended file > `pytorch_lora_weights.safetensors` > latest checkpoint > ask).
3. **Base pipeline class verification**: Load the base model's own Hub card to verify the exact `diffusers` pipeline class (e.g., `QwenImageEditPipeline` vs. `QwenImageEditPlusPipeline`, `LTXPipeline` vs. `LTX2Pipeline`):
   ```python
   from huggingface_hub import ModelCard
   base_card = ModelCard.load(base_model_id)  # inspect diffusers snippet in base_card.text
   ```
   Load this skill's local references under `.agent/skills/huggingface-lora-space-builder/references/` (`references/base-models/qwen-image.md`, `references/base-models/ltx.md`, `references/base-models/krea-2.md`, `references/adapting-to-the-lora.md`, `references/zerogpu-and-publishing.md`).
4. **Input shape & hardware target**: Confirm ZeroGPU constraints (`@spaces.GPU(duration=...)`, no `torch.compile`, `hardware: zero-a10g` in `README.md` YAML).

## 6-Phase Build & Publish Workflow

### Phase 1 — Gather LoRA Metadata

- Extract base model, task, sub-task (e.g., relighting vs. pose-control vs. outpainting), trigger word, recommended parameters, and example inputs.
- If multiple `.safetensors` checkpoints exist or task/base model is missing from the card, batch all clarifying questions into one message.

### Phase 2 — Select Base Pipeline

- Default to `diffusers` with `pipe.load_lora_weights(..., weight_name=...)` when supported; fall back to native pipelines only when the base model reference requires it (e.g., specific LTX variants).
- Never guess pipeline classes from memory — confirm from the base model card or reference doc.

### Phase 3 — Design Tailored Gradio UI

- Read local skill references `.agent/skills/huggingface-lora-space-builder/references/tasks.md` and `.agent/skills/huggingface-lora-space-builder/references/adapting-to-the-lora.md` (plus `.agent/skills/huggingface-lora-space-builder/references/creative-mode.md` only if the input requires bespoke interactive HTML/JS overlays via `gr.HTML`).
- Match controls strictly to the LoRA's real inputs (`gr.ImageSlider` for edit comparisons, masked/brush inputs for relight/inpaint, aspect-ratio controls for outpainting); omit redundant diffusers sliders.
- For missing media examples, pull CC0 examples (`linoyts/repo-to-space-example-inputs` / `linoyts/repo-to-space-example-videos`) and configure `gr.Examples(..., cache_examples=True, cache_mode="lazy")` (never eager `cache_examples=True` on ZeroGPU; see `.agent/skills/huggingface-lora-space-builder/references/zerogpu-and-publishing.md`). Ensure `gr.Examples(fn=...)` parameters not listed in `inputs=` have defaults so example clicks never raise `TypeError`.

### Phase 4 — Write Coupled Space Files Together (Single Batched Approval)

Write `app.py`, `requirements.txt`, and `README.md` together with no per-file approval interruptions, then present all three for one review:

1. **`app.py`**:
   - Load model at module level onto `"cuda"` (required for ZeroGPU pre-allocation; never lazy-load inside `@spaces.GPU`), passing `token=os.environ["HF_TOKEN"]` only when reading private/gated repos.
   - Decorate inference with `@spaces.GPU(duration=...)`; do not use `torch.compile`.
   - Validate inputs early (`raise gr.Error(...)`), inject trigger words as documented, track progress with `gr.Progress(track_tqdm=True)`, and return the effective seed.
2. **`requirements.txt`**:
   - Include every non-stdlib import in `app.py`, base-model transitive extras (`torchvision`, `imageio[ffmpeg]`, etc.), and `diffusers`/`transformers`/`accelerate`/`peft`/`safetensors` (use `git+https://github.com/huggingface/diffusers` only when required by recent pipelines).
   - **Do NOT list** `gradio` (controlled by `sdk_version:` in `README.md`), `torch`, `spaces`, or `huggingface_hub` unless a specific pin is strictly unavoidable.
   - Avoid `flash-attn` and `xformers` unless `app.py` explicitly uses them. On Blackwell ZeroGPU, disable `xformers` FA3 dispatch at module load if `xformers` is required:
     ```python
     try:
         from xformers.ops.fmha import _set_use_fa3
         _set_use_fa3(False)
     except Exception:
         pass
     ```
3. **`README.md` YAML frontmatter**:
   - Set `sdk: gradio`, verified `sdk_version`, `app_file: app.py`, `hardware: zero-a10g`, `models:`, and keep `short_description` <= ~60 chars to avoid `api/validate-yaml` HTTP 400 errors.

### Phase 5 — Publish Private Space

- Confirm target `{username}/{space_name}` before calling `HfApi.create_repo(..., repo_type="space", space_sdk="gradio", space_hardware=SpaceHardware.ZERO_A10G, private=True, exist_ok=True)`.
- Upload `app.py`, `requirements.txt`, and `README.md`; add `HF_TOKEN` via `api.add_space_secret` if the LoRA or base model is private/gated.
- If `create_repo` returns `403` on `zero-a10g` (non-PRO account), retry without `space_hardware` while keeping `hardware: zero-a10g` in `README.md` and inform the user about PRO/community GPU grant options.

### Phase 6 — Build Wait & Live Inference Smoke-Test

1. Poll `api.get_space_runtime(repo_id).stage` until `RUNNING` (halt on `BUILD_ERROR` / `RUNTIME_ERROR` / `CONFIG_ERROR` and inspect `/logs/container`).
2. Verify endpoint schema with `gradio info {repo_id} --token ...` and execute one lightweight inference via `gradio predict` (passing `{"path": "...", "meta": {"_type": "gradio.FileData"}}` for file inputs). If the Space returns HTTP 503 (`"Space is sleeping"`), wake it with `api.restart_space(repo_id)` and retry.
3. If using custom `gr.HTML` JS, verify interactive behavior in a real browser (`STATUS: UNVERIFIED_NO_BROWSER` if no browser is available).

## Capability-Aware Fallbacks & Failure Handling

- **Unsupported base model**: Inform the user explicitly rather than silently guessing a pipeline; ask whether to adapt the closest documented recipe or stop.
- **Offline / no HF token / sandboxed network**: Generate and validate `app.py` (`py_compile` / AST check), `requirements.txt`, and `README.md` YAML locally, and mark Space publishing & live `gradio predict` smoke tests as `[UNVERIFIED]`.

## Verification-Before-Completion

1. Python syntax and imports verified locally; `README.md` frontmatter `short_description` <= 60 chars and `gradio` omitted from `requirements.txt`.
2. When publishing is executed, report exact Space URL, `RUNNING` runtime stage, and real `gradio info`/`gradio predict` output; never claim a working Space before inference smoke-testing passes.
