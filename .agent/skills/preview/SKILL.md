---
name: preview
description: Manage local development server lifecycle (start, stop, restart, status) via .agent/scripts/auto_preview.js with port-conflict checks and cross-platform recovery.
version: 1.0.0
last-updated: 2026-12-21
required-skills:
  - nextjs-react-expert
  - devops-engineer
tools: Read, Grep, Glob, Bash, Edit, Write
scripts-binding:
  - .agent/scripts/auto_preview.js
trigger:
  - '/preview'
  - 'start dev server'
  - 'restart dev server'
  - 'preview server status'
  - 'stop local server'
---

# Preview — Local Development Server Lifecycle

$ARGUMENTS

Controls the workspace dev server through `.agent/scripts/auto_preview.js` so preview URLs, PID tracking (`.preview.pid`), and port readiness are verified from real process state rather than assumed running.

## Activation Boundaries

- **Activate when:** Starting, stopping, restarting, or checking a local dev server after edits, config changes, or before live browser verification.
- **Do not activate when:** Deploying to staging/production CI, auditing bundle size, or editing application code unrelated to server startup.

## Mandatory Pre-Flight Context Inspection

1. **`package.json` scripts**: Confirm a `dev` script (preferred) or `start` script exists — `auto_preview.js` checks `scripts.dev` first, then `scripts.start`.
2. **`.env` port binding**: Check whether `PORT=<n>` is declared; otherwise `auto_preview.js` defaults to port `3000` on `localhost`.
3. **Existing PID/port state**: Run status before starting a duplicate process so you do not orphan a server or collide on the port.

## Lifecycle Commands

| Action | Slash Invocation | Script Command |
| :--- | :--- | :--- |
| Start | `/preview start` | `node .agent/scripts/auto_preview.js start` |
| Stop | `/preview stop` | `node .agent/scripts/auto_preview.js stop` |
| Restart | `/preview restart` | `node .agent/scripts/auto_preview.js restart` |
| Status | `/preview status` | `node .agent/scripts/auto_preview.js status` |

Use `restart` whenever framework config files (`next.config.*`, `vite.config.*`, `tsconfig.json`, `.env`) change, because HMR does not reload startup configuration.

## Truthful Reporting & Verification

Report only observed command output:

- Record the exact command executed, exit code, PID status, and resolved `http://localhost:<port>` URL returned by `auto_preview.js`.
- Never fabricate `Running`, `Hot reload enabled`, or `Type checking active` lines unless confirmed by the actual process output.
- If the port times out after 30 seconds (`TIMEOUT_SECONDS = 30`), report `STATUS: SERVER_START_TIMEOUT` with the captured stderr/stdout snippet.

## Capability-Aware Fallbacks

- **`.agent/scripts/auto_preview.js` unavailable or unsupported runner** (e.g., Python/FastAPI, Go, non-`package.json` repo): inspect the project manifest (`pyproject.toml`, `Makefile`, `docker-compose.yml`) and run its documented local dev command directly, explicitly noting the fallback.
- **Sandboxed / ephemeral shell**: note when a background server is only reachable inside the spawning command session rather than from external browsers.

## Failure Handling & Cross-Platform Recovery

| Failure | Diagnosis | Recovery |
| :--- | :--- | :--- |
| Port already in use | Check listener PID before killing | Windows PowerShell: `Get-NetTCPConnection -LocalPort 3000` then `Stop-Process -Id <PID>`; macOS/Linux: `lsof -i :3000` then `kill -9 <PID>`; or run with an explicit alternate `PORT` |
| Build or compile error on boot | Server exits before binding port | Run `npx tsc --noEmit` (or framework check), fix reported errors, then re-run `start` |
| Missing `dev`/`start` script | `auto_preview.js` cannot locate start command | Inspect `package.json` scripts and ask the user or invoke the framework CLI explicitly |
| Stale `.preview.pid` | Previous process crashed or was terminated externally | Run `node .agent/scripts/auto_preview.js status`, remove stale PID only after verifying the port is free, then restart |

After 3 failed start attempts, stop and report the exact error log and port state to the user.

## Verification-Before-Completion

Before handing off a running preview URL:

1. `status` or a real HTTP probe confirms the port is listening and returning a response.
2. No uncaught startup crash appears in the server output.
3. Next-step handoff is clear: run live browser checks (`ui-browser-verification-engineer`) if Chromium is available, or stop the server with `/preview stop` when finished.
