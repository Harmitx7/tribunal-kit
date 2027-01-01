# Tribunal Kit

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.svg">
  <img src="docs/assets/hero-light.svg" width="840" alt="AI generates. Tribunal investigates.">
</picture>

Tribunal Kit is a governance and verification layer for AI coding agents. It checks generated work against your project's rules, technical constraints and evidence, before an authorized change is accepted.

```bash
npx tribunal-kit init
```

[Get started](#quick-start) · [How it works](#how-a-change-gets-accepted) · [Limits](#security-and-trust-boundaries) · [Documentation](https://tribunal-kit-doc.vercel.app/) · [npm](https://www.npmjs.com/package/tribunal-kit) · [GitHub](https://github.com/Harmitx7/tribunal-kit)

[![Release v9.5.1](https://img.shields.io/badge/Release-v9.5.1-ED254E)](CHANGELOG.md)
[![npm version](https://img.shields.io/npm/v/tribunal-kit?color=3f3f46)](https://www.npmjs.com/package/tribunal-kit)
[![CI status](https://img.shields.io/github/actions/workflow/status/Harmitx7/tribunal-kit/ci.yml?label=CI)](https://github.com/Harmitx7/tribunal-kit/actions/workflows/ci.yml)
[![MIT license](https://img.shields.io/badge/License-MIT-3f3f46)](LICENSE)

<img src="docs/assets/guardrail-verdict.png" width="778" alt="Terminal recording. The file src/avatar.js imports ghost-s3-uploader and has an open VERIFY note. tk guardrail reports: REJECTED, 1 critical violation, and ends with exit code 1.">

_A real run of version 9.5.1 on a demo file. The open `// VERIFY` note fails the check. The package that `package.json` does not list is reported as a notice._

<details>
<summary>The verdict as text</summary>

```text
$ tk guardrail --file src/avatar.js

  Files scanned: 1
  Violations:    2
  Critical:      1

  src/avatar.js — REJECTED — 1 critical violation(s)
     [unresolved-verify] Unresolved VERIFY tag: "uploadFile returns a public URL"
        Resolve this verification before shipping
     [import-phantom] Package "ghost-s3-uploader" is not in package.json
        Verify "ghost-s3-uploader" is installed or add it to dependencies

$ echo "exit code $?"
exit code 1
```

</details>

## What it is for

Coding agents write code that looks right. Some of it imports packages that your project does not have, calls functions nobody checked, or brings back a design you rejected last week.

Tribunal Kit adds three things to your repository:

- **Rules that the agent reads.** `init` installs specialist profiles, skills and workflows in `.agent/`, and instruction files for your editor.
- **Checks that you can run.** Local commands look for undeclared packages, open `// VERIFY` notes, common patterns of unsafe SQL, and what a change can reach. They need no AI provider.
- **A gate for writes.** The MCP server holds a proposed change until a person has signed it.

### How it differs from ordinary AI code review

- **Timing.** A review bot comments on code that is already in a branch. The write gate holds a change before it is on your disk.
- **Evidence.** A check names the file, the rule and the reason, and returns an exit code that your scripts can use.
- **Authority.** AI reviewers can reject a change. Their approval is not enough to write one: the gate also asks for the signature of a person that you named.

## How a change gets accepted

This is the path of a change that an agent proposes through the MCP server:

```mermaid
flowchart TD
    A["Proposal<br/>An agent asks to change files"] --> B["Evidence<br/>Paths, size, policy, file hashes"]
    B --> C["Review<br/>An AI provider judges code changes"]
    C -->|REJECTED| X["Nothing is written"]
    C -->|HUMAN_APPROVAL_REQUIRED| D["Authorization<br/>A named person signs the change"]
    D -->|PENDING_COMMIT| E["Controlled write<br/>Hashes match: COMMITTED"]
    classDef default fill:#171717,stroke:#52525b,color:#fafafa
    linkStyle default stroke:#8b8b95
    style D stroke:#ED254E,stroke-width:3px
```

1. **Evidence.** Tribunal Kit refuses paths outside the project, rates the impact from Tier 0 to Tier 3, and applies the write policy. Changes to the rules in `.agent/rules/` are denied.
2. **Review.** Documentation and similar Tier 0 changes skip this step. Everything else goes to the AI provider that you configured. Without a provider, the answer is `REJECTED`.
3. **Authorization.** You read the new content, compare its hash with the proposal, and sign with your private key. An approver named `agent` is refused.
4. **Controlled write.** If the proposal or the target file changed since the request, nothing is written. A write that fails halfway is rolled back.

The gate covers writes that go through the MCP server. An agent that edits files with its own tools does not pass it. [Set up the write gate](docs/REVIEW_SYSTEM.md#the-write-gate).

## Capabilities

| Capability                                                 | What you get                                                                                                |
| :--------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------- |
| **Governance**<br>`tk init`                                | 64 specialist agents, 403 skills and 52 slash workflows, as readable Markdown in your repository            |
| **Specialized review**<br>`/tribunal-full`                 | 28 reviewers for logic, security, SQL, types, accessibility and more. Your AI tool runs them in three waves |
| **Evidence-based checks**<br>`tk guardrail --file`         | Open `// VERIFY` notes, undeclared imports and invented references, each with the rule and the reason       |
| **Controlled writes**<br>`tk mcp`                          | Proposals that need a person's signature, with hash checks and rollback                                     |
| **Memory and precedents**<br>`tk memory`, `tk case`        | Project facts and rejected patterns that later sessions can look up                                         |
| **Architecture and impact**<br>`tk arch`, `tk impact-tier` | A map of the modules, circular dependencies, and what a change can reach                                    |
| **Editor and MCP connection**<br>`tk sync`, `tk mcp`       | Instruction files for common AI editors, and 45 tools for any MCP client                                    |

Every command is in the [CLI reference](docs/CLI_REFERENCE.md).

## Quick start

You need [Node.js](https://nodejs.org/) 18 or newer and a project folder.

**1. Install the governance files.** Run this in the root of your project, not in a copy of this repository:

```bash
npx tribunal-kit init
```

In a terminal, `init` can end with a question about System-1, an optional local classifier. Answer `n` to skip it.

<details>
<summary>What a successful <code>init</code> looks like</summary>

<br>

<img src="docs/assets/init-summary.png" width="680" alt="Terminal recording of tk init: installation complete, 870 files copied, 64 specialists, 403 skills, 8 IDE bridges, version 9.5.1 is installed.">

_A real run of version 9.5.1 in an empty demo project._

</details>

**2. Look at the result.**

```bash
npx tribunal-kit status
```

You see the installed agents, skills, workflows and scripts, and which editor files are linked.

**3. Check a file that an AI wrote.** Use the path of your own file:

```bash
npx tribunal-kit guardrail --file src/avatar.js
```

A clean file ends with `All files clean` and exit code 0. A file with a critical finding ends with `REJECTED` and exit code 1, as in the recording above. Without `--file`, the command checks the `.agent/` folder instead of your code.

**4. Ask for a full review.** Type this in your AI coding tool:

```text
/tribunal-full audit all changes since last commit
```

Your AI tool reads the workflow and starts the reviewers. The result depends on the model that you use.

### The short command

This page writes `tk` for `tribunal-kit`. You get it with a global install:

```bash
npm install -g tribunal-kit
```

Do not run `npx tk`. That name belongs to an unrelated package.

### Pin a version

This page describes version 9.5.1. `npm view tribunal-kit version` shows what npm serves today. An older version installs fewer agents and skills, and has no `tk mcp`.

To pin a version that is on npm, and keep npm from running scripts:

```bash
npx -y --ignore-scripts tribunal-kit@9.5.1 init
```

## Integrations

`tk init` writes these instruction files. It does not change files that you wrote yourself.

| Tool                                  | Instruction files and connection                                                                |
| :------------------------------------ | :---------------------------------------------------------------------------------------------- |
| **Claude Code**                       | `CLAUDE.md` and `.claude/CLAUDE.md`. [Add the MCP server](#connect-the-mcp-server)              |
| **OpenAI Codex**                      | `AGENTS.md`                                                                                     |
| **Google Antigravity and Gemini CLI** | `.gemini/GEMINI.md` and `.gemini/settings.json`. `tk adapt gemini-cli` also adds the MCP server |
| **Cursor**                            | `.cursorrules`. [Add the MCP server](docs/MCP_GUIDE.md#other-clients)                           |
| **Windsurf**                          | `.windsurfrules`. [Add the MCP server](docs/MCP_GUIDE.md#other-clients)                         |
| **GitHub Copilot**                    | `.github/copilot-instructions.md`                                                               |
| **Aider** and **OpenCode**            | Not written by `init`. Run `tk adapt aider` or `tk adapt opencode`                              |

The project's tests check that these files are written correctly. They do not test how each editor follows them.

### Connect the MCP server

Claude Code:

```bash
claude mcp add tribunal-kit -- npx -y tribunal-kit mcp
```

On Windows, write `cmd /c npx` instead of `npx`. Other clients start the same command, `npx -y tribunal-kit mcp`, over stdio. The [MCP guide](docs/MCP_GUIDE.md) has the configuration file, the tools and the resources.

## Architecture

- **Command line and MCP server.** Both are Node.js programs.
- **Rust core.** `tribunal-core` is optional and can take over eight commands, such as `status` and `validate`. The wrapper starts it only if its SHA-256 checksum matches. In every other case, JavaScript does the work. Prebuilt binaries are not on npm yet, so an npm install runs in JavaScript today.
- **Governance files.** `.agent/` holds the agents, skills, workflows, rules and 107 scripts. Your AI tool reads them. A script runs only when you, your AI tool or a Git hook that you installed starts it.
- **Dependencies.** Exactly 2 vetted production runtime dependencies: `zod: "^4.6.7"` checks data, and `ws: "^8.21.3"` handles WebSocket connections.

Package and native core version (9.5.1) always match. More: [system design](docs/SYSTEM_DESIGN.md), [execution flows](docs/EXECUTION_FLOWS.md) and [repository layout](DEVELOPMENT_GUIDE.md).

## Security and trust boundaries

**What it enforces**

- **Files.** Writes outside the project folder are refused, also through symbolic links.
- **Writes through MCP.** A commit needs a signed approval for exactly this proposal.
- **Network addresses.** Browser commands refuse private networks and cloud metadata addresses. `localhost` works only in commands that allow it, such as `tk heal`.
- **Installation.** The package has no `preinstall`, `install` or `postinstall` scripts.

**What leaves your computer**

- `init` and `update` ask npm for the newest version. `--skip-update-check` turns this off.
- The write gate sends proposed code to an AI provider if the server's environment has a provider key. It does not ask again for each request.
- `tk optimize-skill` uses your provider key too. `tk learn` and the pre-push hook send nothing without a [signed consent](docs/API_REFERENCE.md#consent-to-use-an-ai-provider).
- Browser commands open the addresses that you give them.

There is no telemetry service.

**What it does not guarantee**

- It is not a sandbox. A process that can write to your project can go around the gate, and can change Tribunal Kit's own records. For untrusted code, use a container or a virtual machine as well.
- Instructions for an AI are not enforcement. A model can ignore them, and a reviewer can miss a defect or report a wrong one.
- `tk guardrail` compares imports in `.js` and `.ts` files with `package.json`. It does not show that a package is safe.

Read the [security model](docs/SECURITY_MODEL.md), the [capability inventory](docs/security/CAPABILITY_INVENTORY.md) and the [known limitations](docs/KNOWN_LIMITATIONS.md) before you rely on it.

## Documentation

**Use it**

- [Getting started](docs/GETTING_STARTED.md): a longer first session
- [CLI reference](docs/CLI_REFERENCE.md): commands, options and exit codes
- [Review system](docs/REVIEW_SYSTEM.md): reviewers, verdicts and the write gate
- [Configuration](docs/CONFIGURATION.md): editor files, adapters and environment variables
- [Troubleshooting](docs/TROUBLESHOOTING.md): messages and what to do

**Extend it**

- [Skills and references](docs/SKILLS.md): what is in `.agent/`
- [Authoring guide](docs/AUTHORING_GUIDE.md): write your own skill
- [API reference](docs/API_REFERENCE.md): Node.js functions and all MCP tools
- [Development guide](DEVELOPMENT_GUIDE.md): build, test and debug this repository

The [documentation index](docs/README.md) lists the rest.

## Contributing

Bug reports and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains the setup, the checks and the commit style. Questions go to [GitHub Issues](https://github.com/Harmitx7/tribunal-kit/issues).

Please report a vulnerability in private, through [GitHub Security Advisories](https://github.com/Harmitx7/tribunal-kit/security/advisories/new). [SECURITY.md](SECURITY.md) describes the process.

## License

[MIT](LICENSE)
