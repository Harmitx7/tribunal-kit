# Tribunal-Kit MCP Server Guide

`tribunal-kit` exposes a high-performance Model Context Protocol (MCP) server (`bin/mcp-server.js`, 45 tools) that enables AI clients (Cursor, Windsurf, Claude Code, Antigravity) to natively query case law, audit code, recall persistent memories, inspect agents/skills, and execute workflows. It speaks JSON-RPC 2.0 over stdio, with MCP protocol version 2025-03-26.

---

## Configuration

`tk mcp` starts the server. It needs version 9.5.1 or newer.

### Claude Code

```bash
claude mcp add tribunal-kit -- npx -y tribunal-kit mcp
```

On native Windows, wrap `npx` with `cmd /c`:

```bash
claude mcp add tribunal-kit -- cmd /c npx -y tribunal-kit mcp
```

### Other clients

With the package installed in your project (`npm install --save-dev tribunal-kit`), add `tribunal-kit` to your MCP configuration (`mcp_config.json` or `.cursor/mcp.json`):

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

> When running directly inside the `tribunal-kit` repository root itself, use `"args": ["bin/mcp-server.js"]`. Supported environment variables are `NODE_ENV`, `TRIBUNAL_AUTOPILOT_ROOT`, `TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY`, and `TRIBUNAL_WRITE_APPROVERS` (or run `npx tribunal-kit adapt` to configure the terminal agents on your computer). The [write gate](REVIEW_SYSTEM.md#the-write-gate) explains the last two, and when proposed code is sent to an AI provider.

---

## Capabilities

### 1. MCP Tools (45 Registered Tools)

- **`run_tribunal_audit`**: Checks the files, references and counts in `.agent/` for invented entries. Runs no reviewers.
- **`sync_ide_bridges`**: Re-generate `.cursorrules`, `.windsurfrules`, `.gemini/GEMINI.md`, etc.
- **`search_case_law`**: Query past code rejections and legal precedents.
- **`list_tribunal_agents`** & **`get_tribunal_agent`**: Inspect agent definitions.
- **`list_tribunal_skills`** & **`get_tribunal_skill`**: Inspect skill instructions.
- **`recall_memory`** & **`store_memory`**: 4-Type Taxonomy Memory Engine access.
- **`align_output`**: Clean AI output slop and validate anti-patterns.

### 2. MCP Resources (`tribunal://`)

Agents, skills, and workflows can be read directly as native MCP Resources:

- `tribunal://agent/{name}` — Read agent markdown file (e.g., `tribunal://agent/security-auditor`).
- `tribunal://skill/{name}` — Read skill instruction file (e.g., `tribunal://skill/react-specialist`).
- `tribunal://workflow/{name}` — Read workflow guide (e.g., `tribunal://workflow/audit`).

### 3. MCP Prompts

Workflow instructions are available as native MCP prompts (e.g., `/audit`, `/enhance`, `/generate`, `/pipeline`, `/refactor`).
