# Getting Started with Tribunal Kit

Get from zero to governed AI coding in 5 minutes.

## Prerequisites

- **Node.js** >= 18.0.0 ([Download](https://nodejs.org/))
- An AI coding tool: [Cursor](https://cursor.sh/), [VSCode](https://code.visualstudio.com/), [Windsurf](https://windsurf.ai/), [Claude Code](https://claude.ai/), or [Aider](https://aider.chat/)

## Step 1: Install

Open a terminal in your project root and run:

```bash
npx tribunal-kit init
```

This installs the `.agent/` intelligence payload into your project:

- **64 specialist agents** — domain-specific coding guidelines
- **28 parallel reviewers** — the Tribunal pipeline
- **403 reusable skills** — deep knowledge packs for every framework
- **52 slash workflows** — one-command operations
- **Automation scripts** — guardrails, checklist, and verification

> **Minimal dependencies.** Tribunal Kit maintains a minimal supply-chain footprint with exactly 2 production dependencies (`zod` and `ws`) for deterministic schema validation and the local WebSocket proxy. The [network use](CONFIGURATION.md#network-use) table lists every request that it can make.

## Step 2: Bridge with Your IDE

```bash
npx tribunal-kit sync
```

This creates configuration bridges for your IDE:

- `.cursorrules` — Cursor
- `.windsurfrules` — Windsurf
- `.github/copilot-instructions.md` — GitHub Copilot
- `.claude/CLAUDE.md` — Claude Code
- `.gemini/GEMINI.md` — Gemini / Antigravity

Your AI coding agent will automatically load these rules on its next conversation.

## Step 3: Verify

```bash
npx tribunal-kit status
```

You should see a green status report showing all agents, skills, and workflows are loaded correctly.

## Step 4: Catch Your First Hallucination

Now use your AI coding agent normally. When it has written a file, check that file:

```bash
npx tribunal-kit guardrail --file src/your-file.js
```

The guardrail engine looks for:

- **Phantom packages** — imports that don't exist in your `package.json`
- **Unresolved `// VERIFY` tags** — uncertain API calls the AI flagged itself
- **Numeric inconsistencies** — hallucinated count claims in documentation
- **Missing files** — references to agents, skills, or scripts that don't exist

Only critical findings, such as an open `// VERIFY` tag, end with exit code 1. An undeclared package is a notice. [Local checks](REVIEW_SYSTEM.md#local-checks) shows a check that fails for it. Without `--file`, the command checks the `.agent/` folder instead of your code.

## Step 5: Install the Git Hook (Optional)

```bash
npx tribunal-kit hook
```

This installs a `pre-push` Git hook that checks the `.agent/` folder before every push. It does not check your source code. The hook does not change `CLAUDE.md`, `AGENTS.md` or your other project files.

If you installed the hook with version 9.5.1 or older, update the package and run `tk update` and then `tk hook`. The older hook runs `tk sync` on every push. If you added your own lines to it, `tk hook` keeps the whole hook. Then remove the lines that start `tribunal-kit` yourself.

The first `tk sync` after such an update also updates instruction files from the older version, and saves a copy in `.agent/.backups/bridges/`. If you added your own text to one of them, compare it with that copy.

---

## What Happens Next

Once the governance layer is installed, your AI coding agent automatically benefits from:

1. **Better code generation** — 403 skills teach your AI framework-specific best practices, preventing common mistakes (React 19 hook constraints, Next.js 15 route headers, Drizzle ORM filters)

2. **Multi-reviewer pipeline** — Use slash commands like `/generate`, `/tribunal-full`, or `/audit` to route code through parallel domain-specific reviewers

3. **Persistent memory** — Use `tk memory store` to save project context that survives across sessions

4. **Case law** — Use `tk case add` to record AI mistakes as precedents, so that later reviews can find them

5. **Self-evolution** — Use `tk optimize-skill` to rewrite an instruction file against a test command. It needs an AI provider key

---

## CLI Quick Reference

| Command                  | What It Does                             |
| :----------------------- | :--------------------------------------- |
| `tk init`                | Install the `.agent/` governance payload |
| `tk sync`                | Bridge with Cursor / Windsurf / VSCode   |
| `tk status`              | Check workspace integrity                |
| `tk guardrail --file`    | Check a file that an AI wrote            |
| `tk hook`                | Install Git pre-push guardrail           |
| `tk case add`            | Record an AI mistake as precedent        |
| `tk case search "query"` | Search case law database                 |
| `tk memory store`        | Save project context                     |
| `tk memory recall`       | Retrieve relevant memories               |
| `tk learn`               | Distill project idioms from Git history  |
| `tk optimize-skill`      | Self-evolve a skill file (Loop 1)        |
| `tk evalopt`             | Adversarial red-team mutations (Loop 2)  |
| `tk evolve`              | Continuous Dual-Loop Auto-Tuning loop    |
| `tk graph`               | Map codebase dependencies                |
| `tk marathon init`       | Start a long-running autonomous task     |

The [CLI reference](CLI_REFERENCE.md) has every command.

---

## MCP Server Setup

To connect Tribunal Kit as an MCP server (for dynamic tool access from your AI agent):

**Cursor / Claude Desktop** — Add to your MCP config:

```json
{
  "mcpServers": {
    "tribunal-kit": {
      "command": "node",
      "args": ["./node_modules/tribunal-kit/bin/mcp-server.js"],
      "env": {
        "NODE_ENV": "production",
        "TRIBUNAL_AUTOPILOT_ROOT": "."
      }
    }
  }
}
```

This exposes tools like `run_tribunal_audit`, `search_case_law`, `get_tribunal_skill`, and `list_tribunal_agents` directly to your AI agent.

---

## Need Help?

- **Troubleshooting**: See [TROUBLESHOOTING.md](TROUBLESHOOTING.md)
- **Questions and bugs**: [GitHub Issues](https://github.com/Harmitx7/tribunal-kit/issues)
- **Contributing**: See [CONTRIBUTING.md](../CONTRIBUTING.md)
- **Security**: See [SECURITY.md](../SECURITY.md)
