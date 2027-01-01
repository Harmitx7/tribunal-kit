# Configuration

Tribunal Kit works without a configuration file. This page lists what it writes, and the options and environment variables that change its behavior.

## Installation size

| Install | Command             | What you get                                     |
| :------ | :------------------ | :----------------------------------------------- |
| Full    | `tk init`           | 64 agents, 403 skills, 52 workflows, 107 scripts |
| Minimal | `tk init --minimal` | 20 agents, 19 skills and all workflows           |

To keep npm from running scripts during an install, pass `--ignore-scripts`. The package has no install scripts of its own:

```bash
npx -y --ignore-scripts tribunal-kit init
npm install -g --ignore-scripts tribunal-kit
```

## Editor files

`tk init` and `tk sync` write these instruction files. AI editors read them at the start of a session.

```text
your-project/
├── CLAUDE.md                          Claude Code
├── .claude/CLAUDE.md                  Claude Code
├── AGENTS.md                          OpenAI Codex and other agents
├── .cursorrules                       Cursor
├── .windsurfrules                     Windsurf
├── .github/copilot-instructions.md    GitHub Copilot
└── .gemini/
    ├── GEMINI.md                      Gemini CLI and Google Antigravity
    └── settings.json                  Gemini settings
```

`init` also adds `DESIGN.md` and `design-tokens.json`, two templates for interface work.

### Your own text is kept

- **Your own files are left alone.** If you already have a `CLAUDE.md` of your own, `tk init` and `tk sync` do not change it.
- **You can add your own text.** Tribunal Kit updates only its part of a file, from the line `# Tribunal Kit — … Bridge` to `<!-- tribunal-kit:end -->`. Text above or below that part is kept.
- **Files from version 9.5.1 or older are updated once.** They have no end marker yet. The next `tk sync` adds it, and first saves a copy in `.agent/.backups/bridges/`. Your own text in such a file is kept where the end of the old rules can be recognized. Text that you added between older rules is only in the copy.
- **A `git push` never changes these files.** The pre-push hook only tells you when they may be out of date.
- **`tk sync --force` replaces the whole files**, including your own. It first saves a copy in `.agent/.backups/bridges/`. `tk adapt` and `tk compile --target claude` do the same with the files that they write.

## Terminal agents

`tk adapt` finds the terminal agents on your computer and writes their files. You can also name one:

| Command               | Writes                                                                   |
| :-------------------- | :----------------------------------------------------------------------- |
| `tk adapt claude`     | `.claude/CLAUDE.md` and `.claude/mcp.json`                               |
| `tk adapt codex`      | `AGENTS.md`                                                              |
| `tk adapt gemini-cli` | `.gemini/rules/GEMINI.md`, and the MCP server in `.gemini/settings.json` |
| `tk adapt aider`      | `CONVENTIONS.md`                                                         |
| `tk adapt opencode`   | `.opencode/rules.md`                                                     |

For the MCP server in Claude Code, use `claude mcp add` as the [MCP guide](MCP_GUIDE.md#configuration) shows. Aider reads `CONVENTIONS.md` only if you load it, for example with `aider --read CONVENTIONS.md`.

## Git hooks

`tk hook` installs two hooks in `.git/hooks/`. `tk hook --uninstall` removes them.

- **pre-push** checks the files and references in `.agent/` and stops the push if they are damaged. It does not check your source code. After that, it looks for project habits in your last commit and can save them in `.agent/`. It sends nothing to an AI provider without a [signed consent](API_REFERENCE.md#consent-to-use-an-ai-provider).
- **pre-commit** compares the skill folders of the Tribunal Kit repository. In other projects it does nothing.

To check source code before a commit, call `tk guardrail --file <path>` in a hook of your own.

## Environment variables

### Command line

| Variable                                   | Effect                                                  |
| :----------------------------------------- | :------------------------------------------------------ |
| `TK_SKIP_UPDATE_CHECK=1`                   | `init` and `update` do not ask npm for a newer version  |
| `TRIBUNAL_FORCE_JS=1`, `TK_DISABLE_RUST=1` | Every command runs in JavaScript, without the Rust core |
| `NO_COLOR=1`                               | Output without colors                                   |
| `CHROME_PATH` or `BROWSER_PATH`            | Path of the browser for the web commands                |

The location of the Rust core cannot be set with a variable. The wrapper uses only files in known places, and only if their checksum matches.

### MCP server

| Variable                             | Effect                                                   |
| :----------------------------------- | :------------------------------------------------------- |
| `TRIBUNAL_AUTOPILOT_ROOT`            | The project folder that the server works in              |
| `TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY` | Public Ed25519 key that checks approvals                 |
| `TRIBUNAL_WRITE_APPROVERS`           | Names of the people who may approve, separated by commas |

### AI providers

The [write gate](REVIEW_SYSTEM.md#the-ai-provider) and `tk optimize-skill` use a provider if its key is set. `tk learn` and the pre-push hook also need a signed consent.

| Variable                                      | Provider                               |
| :-------------------------------------------- | :------------------------------------- |
| `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` | Anthropic                              |
| `OPENAI_API_KEY`                              | OpenAI                                 |
| `OPENROUTER_API_KEY`                          | OpenRouter, for the write gate only    |
| `GEMINI_API_KEY`                              | Google Gemini                          |
| `LOCAL_LLM_URL` or `OLLAMA_BASE_URL`          | A local model, for the write gate only |

## Network use

| When                             | Where to                      | How to avoid it                                            |
| :------------------------------- | :---------------------------- | :--------------------------------------------------------- |
| `init` and `update`              | npm registry                  | `--skip-update-check` or `TK_SKIP_UPDATE_CHECK=1`          |
| Write requests above Tier 0      | The configured AI provider    | Start the MCP server without a key, or use a local model   |
| `tk optimize-skill`              | The configured AI provider    | Do not run it                                              |
| `tk learn` and the pre-push hook | The configured AI provider    | Nothing to do: without a signed consent, they send nothing |
| `tk system1 setup`               | npm and the host of the model | Answer `n` when `init` asks                                |
| Web commands                     | The address that you give     | Do not run them                                            |

There is no telemetry service.
