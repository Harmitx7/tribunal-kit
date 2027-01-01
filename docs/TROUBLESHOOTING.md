# Troubleshooting

Start with `tk status`. It shows whether `.agent/` is installed and which editor files are linked.

## Installation

### `Cannot run init/update inside the tribunal-kit package itself`

You are in a copy of the Tribunal Kit repository. Run `npx tribunal-kit init` in the root of the project that you want to protect.

### `.agent/ not found. Run: npx tribunal-kit init`

The command needs an installed project. Run `npx tribunal-kit init` in the project root, or point to the project with `--path <dir>`.

### `init` waits for a long time without a network

It asks npm for a newer version. Use `--skip-update-check`, or set `TK_SKIP_UPDATE_CHECK=1`.

### `init` asks about System-1

System-1 is an optional local model. Answer `n` to go on without it. `tk system1 setup` installs it later. If a command says that the model file is corrupted, run `tk system1 repair`, or `tk system1 uninstall`. The other checks work without it.

### `npx tk` does something else

`tk` is an unrelated package on npm. Write `npx tribunal-kit`, or install the kit with `npm install -g tribunal-kit`.

### `Unknown command: "mcp"`

Your version is older than 9.5.1. Look at it with `tk --version`, and update the package.

## Checks

### `tk guardrail` reports nothing about my code

Without `--file`, it checks the `.agent/` folder. Use `tk guardrail --file <path>` for a source file.

### An undeclared package does not fail the check

`tk guardrail` reports it as a notice and ends with exit code 0. To fail a build, run `node .agent/scripts/dependency_analyzer.js .`

### `Push blocked by Tribunal Guardrail`

The pre-push hook found a damaged or missing file in `.agent/`. The message shows the command with the details. `npx tribunal-kit@latest update` repairs the folder, and `tk hook --uninstall` removes the hooks.

## Editor and MCP

### The AI tool ignores the rules

1. Run `tk status` to see whether the file of your editor is linked.
2. Run `tk sync`. It names the files that it left alone because they are your own.
3. Start a new session in the editor. Most tools read these files only at the start.

`tk sync --force` also replaces your own files, after a backup. Even then, the rules are instructions: a model can ignore them.

### Claude Code does not show the MCP tools

`claude mcp list` shows the registered servers. Add the server with `claude mcp add`, as the [MCP guide](MCP_GUIDE.md#configuration) shows. Claude Code does not read `.claude/mcp.json`.

### Every write request ends as `REJECTED`

Above Tier 0, the gate needs an [AI provider](REVIEW_SYSTEM.md#the-ai-provider). Set a provider key, or `LOCAL_LLM_URL`, in the environment of the MCP server.

### `Context Snapshot not found`

Run `tk graph` once. It creates the summaries that `tk context` prints.

### An approval is refused

Check that `TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY` and `TRIBUNAL_WRITE_APPROVERS` are set for the MCP server, that the approver is in the list, and that you [signed this proposal](REVIEW_SYSTEM.md#approve-a-change) and not an older one.

## Rust core

### `Rust engine failed (...). Falling back to JS engine`

The command goes on in JavaScript, so you do not need to do anything. `TRIBUNAL_FORCE_JS=1` skips the Rust core and the message.

## Still stuck?

Open an [issue](https://github.com/Harmitx7/tribunal-kit/issues) with your operating system, `node --version`, `tk --version`, the command and its output. Report a vulnerability [in private](../SECURITY.md).
