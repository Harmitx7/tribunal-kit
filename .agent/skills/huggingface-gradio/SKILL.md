---
name: huggingface-gradio
description: 'Builds and debugs Python Gradio web UIs, Blocks layouts, event listeners, streaming generators, custom gr.HTML components, and gradio info/predict CLI workflows.'
version: 1.0.0
last-updated: 2026-12-21
skills:
  - python-pro
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/lint_runner.js
  - .agent/scripts/verify_all.js
inputs:
  app_file: 'string'
  gradio_version: 'string'
outputs:
  python_app_code: 'string'
  verification_status: 'string'
trigger:
  - 'gradio'
  - 'gr.blocks'
  - 'gr.interface'
  - 'gr.chatinterface'
  - 'huggingface space ui'
---

# Hugging Face Gradio — Python ML UI Engineering

Build interactive Python web interfaces, streaming model demos, and custom `gr.HTML` widgets using Gradio's Python API and CLI.

## Activation Boundaries

- **Activate ONLY for:** Python applications using `gradio` (`gr.Interface`, `gr.Blocks`, `gr.ChatInterface`, custom `gr.HTML` subclasses, Hugging Face Spaces Python apps, or `gradio info` / `gradio predict` CLI integration).
- **DO NOT activate for:** React, Next.js, Vue, or TypeScript web frontends, generic HTML/CSS landing pages, or non-Gradio Python APIs (`fastapi-pro`).

## Core Gradio Architecture Patterns

### 1. Choosing the Right Entrypoint

- **`gr.Interface`**: Fast wrapper around a single pure Python function (`inputs=...`, `outputs=...`). Ideal for straightforward single-step inference demos.
- **`gr.Blocks`**: Explicit layout (`gr.Row`, `gr.Column`, `gr.Tabs`, `gr.Accordion`) and multi-event wiring (`btn.click`, `inp.submit`, `slider.change`, `gr.State` per-session state).
- **`gr.ChatInterface`**: Built-in conversational UI accepting `fn(message, history)` (verify message-dict vs tuple `type=` format against installed `gradio` version before coding).

```python
import gradio as gr


def summarize(text: str, max_words: int) -> str:
    words = text.split()
    return " ".join(words[:max_words])


with gr.Blocks(title="Text Trimmer") as demo:
    with gr.Row():
        source = gr.Textbox(label="Input Text", lines=4)
        limit = gr.Slider(minimum=5, maximum=100, value=25, step=1, label="Max Words")
    run_btn = gr.Button("Trim Text", variant="primary")
    result = gr.Textbox(label="Output", interactive=False)

    run_btn.click(fn=summarize, inputs=[source, limit], outputs=result, api_name="trim")

if __name__ == "__main__":
    demo.launch()
```

### 2. Core Components & Event Listeners

- Verify exact parameter signatures against the installed `gradio` package (`python -c "import inspect, gradio as gr; print(inspect.signature(gr.Textbox.__init__))"`) because Gradio 4.x vs 5.x/6.x options (`buttons`, `type`, `sanitize_html`, `theme` in `launch()` vs `Blocks()`, and `gr.Chatbot` `messages` dict format vs legacy tuple `type=`) evolve between minor releases.
- Key components & common component-specific events:
  - Inputs/Outputs: `gr.Textbox` (`change`, `input`, `submit`, `focus`, `blur`, `stop`, `copy`), `gr.Number`, `gr.Slider` (`change`, `input`, `release`), `gr.Checkbox`, `gr.Dropdown`, `gr.Radio`, `gr.Image` (`clear`, `change`, `stream`, `select`, `upload`, `input`), `gr.Audio` (`stream`, `play`, `pause`, `stop`, `start_recording`, `stop_recording`), `gr.Video`, `gr.File` (`change`, `select`, `clear`, `upload`, `delete`, `download`), `gr.Chatbot` (`change`, `select`, `like`, `retry`, `undo`, `clear`, `copy`, `edit`), `gr.Markdown`, `gr.Dataframe` (`change`, `input`, `select`, `edit`), `gr.JSON`, `gr.HTML` (`click`, `tick`, `load`, `apply`), `gr.Timer` (`tick`), `gr.State` (`change`).
- Event listener controls: configure `queue=True`, `concurrency_limit`, `trigger_mode` (`"once"` | `"multiple"` | `"always_last"`), `show_progress`, `cancels=[...]`, and `api_visibility` (`"public"` | `"private"` | `"undocumented"`).
- Stream long generations via Python `yield` generators inside event handlers so the UI updates progressively without HTTP timeouts.

### 3. Custom `gr.HTML` Components

When built-in widgets fall short, subclass `gr.HTML` using scoped `css_template`, `html_template` (`${}` / `{{}}`), and `js_on_load` (mutating `props.value` and calling `trigger('event_name')`), and implement `api_info()` so API/MCP schemas stay typed. Always keep `sanitize_html=True` on `gr.Chatbot` and `gr.Markdown` when displaying untrusted model or user text. For complete working multi-component apps, inspect the local companion file `.agent/skills/huggingface-gradio/examples.md`.

### 4. Programmatic Inspection & Prediction CLI

```bash
# Discover endpoints and parameter schemas
gradio info <space_id_or_url>

# Invoke a remote endpoint with JSON payload
gradio predict <space_id_or_url> /predict '{"param": "value"}'

# File inputs MUST include meta._type so the CLI uploads the file
gradio predict gradio/image_mod /predict '{"image": {"path": "/path/to/image.png", "meta": {"_type": "gradio.FileData"}}}'
```

Pass `--token` or `HF_TOKEN` environment variable for private Spaces—never hardcode tokens in Python source or shell `$(cat ...)` hacks.

## Security, Concurrency & Resource Hygiene

- **No shared mutable globals:** Store per-user mutable state in `gr.State()`, never module-level Python lists/dicts shared across concurrent users.
- **File path & SSRF safety:** Restrict file reads/writes (`gr.File`, `allowed_paths`) and validate external URLs before fetching.
- **VRAM / timeout bounds:** Load heavy models once at module startup (or cached singleton) with explicit quantization/timeout guards rather than reloading inside every button click handler.

## Failure Handling & Honest Fallbacks

- **`gradio` not installed or version mismatch:** Check `pip show gradio` / `pyproject.toml` / `requirements.txt`; inspect actual installed signatures instead of guessing newer/older kwargs.
- **GPU / HF Space unavailable locally:** Validate Python syntax (`python -m py_compile app.py`), run `ruff`/typecheck/unit tests on pure helper functions, and mark live browser/Space launch checks as `STATUS: UNVERIFIED_NO_BROWSER` (or `UNVERIFIED_RUNTIME`) if `demo.launch()` was not exercised.

## Verification Checklist

- Task genuinely targets a Python Gradio application.
- Component kwargs and event names match the repository's installed `gradio` version.
- Per-session state uses `gr.State`, `sanitize_html` remains enabled for untrusted text, and secrets come strictly from environment variables (`HF_TOKEN`).
- Syntax check / tests / lint pass cleanly with observed terminal output.
