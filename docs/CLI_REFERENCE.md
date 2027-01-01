# CLI reference

`tribunal-kit` and `tk` are the same program. Without a global install, write `npx tribunal-kit <command>`. Do not run `npx tk`: that name belongs to an unrelated package.

```bash
tk <command> [arguments] [options]
```

`tk --help` lists the commands, and `tk <command> --help` shows one of them. Most commands need a project in which you have run `tk init`.

## Install and maintain

| Command     | Syntax                                                           | What it does                                                                               |
| :---------- | :--------------------------------------------------------------- | :----------------------------------------------------------------------------------------- |
| `init`      | `tk init [--minimal] [--force] [--dry-run]`                      | Installs `.agent/` and the instruction files for AI editors                                |
| `status`    | `tk status [--json]`                                             | Shows the installed agents, skills, workflows and scripts, and the linked editor files     |
| `sync`      | `tk sync [--force]`                                              | Writes the instruction files again. [What is kept](CONFIGURATION.md#your-own-text-is-kept) |
| `adapt`     | `tk adapt [claude\|codex\|gemini-cli\|aider\|opencode]`          | Sets up terminal agents. Without a name, it sets up those that it finds                    |
| `mcp`       | `tk mcp`                                                         | Runs the MCP server over stdio. Your AI tool starts it                                     |
| `hook`      | `tk hook [--uninstall]`                                          | Installs or removes the [Git hooks](CONFIGURATION.md#git-hooks)                            |
| `update`    | `tk update [--dry-run]`                                          | Replaces the installed `.agent/` with the one of the package                               |
| `uninstall` | `tk uninstall [--dry-run]`                                       | Removes `.agent/`. Save your own files in that folder first                                |
| `system1`   | `tk system1 <setup\|status\|verify\|repair\|disable\|uninstall>` | Manages System-1, an optional local model that rates the impact of a change                |

`init` and `update` do not run inside the Tribunal Kit repository itself.

## Check code and changes

| Command       | Syntax                                                           | What it does                                                                                                                |
| :------------ | :--------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------- |
| `guardrail`   | `tk guardrail --file <path> [--json]`                            | Checks one file for open `// VERIFY` notes, undeclared imports and invented references                                      |
| `guardrail`   | `tk guardrail [--json]`                                          | Without `--file`: checks the files, references and counts in `.agent/`, not your source code                                |
| `validate`    | `tk validate [--file <path>] [--schema <type>]`                  | Checks the structure of `.agent/`, or a JSON payload. Schema types are `swarm`, `dag` and `micro-worker`. Runs no reviewers |
| `impact-tier` | `tk impact-tier --files <list> --lines <n>`                      | Rates a change from Tier 0 (fast pass) to Tier 3 (full review)                                                              |
| `contract`    | `tk contract <init\|list\|verify\|trace list\|replay\|generate>` | Keeps rules for generated code in `.tribunal/contracts/` and checks code against them                                       |
| `minimal`     | `tk minimal`                                                     | Looks for changes that are larger than they need to be                                                                      |
| `mutate`      | `tk mutate <file> "<test command>"`                              | Puts faults in a file and reports whether your tests notice. `Total Mutants: 0` means that nothing was tested               |
| `align`       | `tk align --file <path> [--write]`                               | Removes filler text from AI output                                                                                          |

`guardrail --fix` and `align --write` change files.

Two checks run as scripts:

```bash
node .agent/scripts/dependency_analyzer.js .   # imports that package.json does not list
node .agent/scripts/security_scan.js .         # common patterns, such as request data in SQL
```

The [review system](REVIEW_SYSTEM.md#local-checks) explains which findings make a check fail.

## Understand a codebase

| Command      | Syntax                                       | What it does                                                                                                          |
| :----------- | :------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------- |
| `arch`       | `tk arch map`                                | Builds a model of the modules                                                                                         |
|              | `tk arch impact <file>`                      | Shows what a change to a file can reach                                                                               |
|              | `tk arch audit`                              | Finds circular dependencies and gaps in tests                                                                         |
|              | `tk arch verify`                             | Checks the model against the code                                                                                     |
|              | `tk arch diff <base.json> <head.json>`       | Compares two models                                                                                                   |
|              | `tk arch project`                            | Writes the model as an HTML page                                                                                      |
| `graph`      | `tk graph`                                   | Builds the dependency graph and opens it in your browser                                                              |
| `understand` | `tk understand <question> [target] [--json]` | `overview`, `trace`, `dependencies`, `relevant-files`, `impact`, `dead-code`, `onboard`, `prepare` or `change-impact` |
| `context`    | `tk context <file>`                          | Prints a short summary of a file and of the code that uses it. Run `tk graph` first                                   |

## Memory and learning

| Command          | Syntax                                                       | What it does                                                                             |
| :--------------- | :----------------------------------------------------------- | :--------------------------------------------------------------------------------------- |
| `case`           | `tk case <add\|search\|list\|show\|stats\|export\|overrule>` | Keeps rejected patterns, so that a later review can find them                            |
| `memory`         | `tk memory <store\|recall\|gc\|stats\|export>`               | Keeps project facts. Types: `semantic`, `procedural`, `episodic` (30 days) and `working` |
| `learn`          | `tk learn [--head] [--dry-run]`                              | Collects habits of the project from Git diffs                                            |
| `rsi`            | `tk rsi <status\|run\|watch\|rollback\|freeze\|unfreeze>`    | Self-improvement engine, with a log for rollback                                         |
| `evolve`         | `tk evolve <skill> --harness-cmd "<test command>"`           | Tunes a skill against a test command                                                     |
| `optimize-skill` | `tk optimize-skill --target <skill> "<test command>"`        | Rewrites a skill with an AI provider. Needs a provider key                               |
| `evalopt`        | `tk evalopt [--status]`                                      | Creates adversarial test scenarios                                                       |

```bash
tk memory store --type semantic --content "Uses PostgreSQL" --tags db
tk memory recall --query "PostgreSQL" --budget 2000
tk case search "raw sql"
```

`tk learn` uses an AI provider only with a [signed consent](API_REFERENCE.md#consent-to-use-an-ai-provider).

## Longer agent work

| Command       | Syntax                                                                                        | What it does                                                |
| :------------ | :-------------------------------------------------------------------------------------------- | :---------------------------------------------------------- |
| `marathon`    | `tk marathon <init\|status\|next\|mark\|log\|session-start\|session-end\|add-feature\|reset>` | Tracks the features of a long task over several sessions    |
| `sdd`         | `tk sdd <workspace\|brief\|scratchpad\|diff>`                                                 | Cuts a plan into briefs for subagents and packs their diffs |
| `skill-intel` | `tk skill-intel "<task>"`                                                                     | Finds skills for a task                                     |
| `compile`     | `tk compile [--target <name>] [--skills]`                                                     | Writes the rules as one static instruction file             |
| `autopilot`   | `tk autopilot <plan\|inspect> "<outcome>" [files]`                                            | Plans scoped work, or runs a limited inspection             |
| `cockpit`     | `tk cockpit`                                                                                  | Live dashboard in the terminal                              |
| `activity`    | `tk activity <announce\|skill\|event>`                                                        | Formats activity messages for the current host              |

## Web pages

These commands need Chrome or Edge. Set `CHROME_PATH` if the browser is in an unusual place.

| Command       | Syntax                                          | What it does                                           |
| :------------ | :---------------------------------------------- | :----------------------------------------------------- |
| `browse`      | `tk browse <url> [--json]`                      | Reads a page as compact text                           |
| `audit-web`   | `tk audit-web <url> [--json]`                   | Checks accessibility, console errors and loading times |
| `compare-web` | `tk compare-web <url1> <url2> [--max-diff <n>]` | Compares two pages visually                            |
| `deconstruct` | `tk deconstruct <url> --selector "<css>"`       | Turns an element of a page into a React component      |
| `heal`        | `tk heal <url> [--verify]`                      | Collects runtime errors of a page, also on `localhost` |

Private networks and cloud metadata addresses are refused.

## Common options

```text
--path <dir>           Use another project folder
--json                 Print JSON for scripts
--quiet                Print only what is necessary
--verbose              Print details for debugging
--dry-run              Show what would change, without changing it
--skip-update-check    Do not ask npm for a newer version
--version, -v          Print the version
--help                 Print help
```

A command accepts only the options that its `--help` lists.

## Exit codes

Exit code 0 means that the command ended and found nothing that fails. Any other code means a failed check, a wrong option or an error. `tk guardrail` ends with 1 only for critical findings: warnings and notices leave it at 0.

## Native commands

`min-context`, `context-compress`, `context-broker`, `telemetry-record`, `resolve-skills` and `ast-extract` are internal helpers of the optional [Rust core](../ARCHITECTURE.md). The core can also answer `validate` and `status`. Every other command runs in JavaScript.
