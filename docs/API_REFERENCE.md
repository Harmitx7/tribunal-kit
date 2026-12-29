# Tribunal Kit: Comprehensive API & Interface Reference

**Document:** `docs/API_REFERENCE.md`  
**Package Version:** `9.5.1` [VERIFIED: `package.json`]  
**Interface Surfaces:** Programmatic Node.js (CJS/ESM), CLI (`tk`), MCP (45 tools), HTTP/WS Proxy

---

## 1. Programmatic Node.js API (CJS & ESM)

Tribunal Kit exports full TypeScript declarations in `src/index.d.ts` and supports dual CJS/ESM package imports.

### Import Syntax

```javascript
// CommonJS
const {
  cmdInit,
  cmdStatus,
  cmdMemory,
  cmdAlign,
  cmdUnderstand,
  alignText,
} = require('tribunal-kit');

// ECMAScript Modules (ESM)
import { cmdInit, cmdStatus, cmdMemory, cmdAlign, cmdUnderstand, alignText } from 'tribunal-kit';
```

---

## 2. Core Programmatic Functions

### `cmdInit(flags, quiet)`

Installs the `.agent/` anti-hallucination barrier and IDE bridges into the target workspace.

- **Parameters:**
  - `flags` (`CliFlags`): Target path, force overwrite, dry-run, and profile.
  - `quiet` (`boolean`): Suppresses terminal output.
- **Returns:** `Promise<void>`

### `cmdStatus(flags, quiet)`

Displays the high-density architecture cockpit (active specialists, workflows, skills, scripts, and 4/4 IDE bridges).

- **Parameters:** `flags` (`CliFlags`), `quiet` (`boolean`)
- **Returns:** `void`

### `cmdUnderstand(flags, rawArgv, quiet)`

Executes codebase intelligence: feature flow tracing, module dependency topology, concentric blast radius, and dead code analysis.

- **Parameters:**
  - `flags` (`CliFlags`): Options (`--depth`, `--focus`, `--json`).
  - `rawArgv` (`string[] | string`): Subcommand (`['overview']`, `['trace', 'checkout']`, `['impact', 'src/auth.ts']`).
  - `quiet` (`boolean`): Suppresses human logs.
- **Returns:** `Promise<Object>` (Structured analytical envelope)

### `cmdMemory(flags, argv, quiet)`

Interacts with the 4-Type Taxonomy Persistent Memory Engine (Semantic, Procedural, Episodic, Working).

- **Parameters:**
  - `flags` (`CliFlags`): Memory and token budget flags.
  - `argv` (`string[]`): Subcommand (`['store']`, `['recall', 'auth']`, `['gc']`, `['stats']`).
  - `quiet` (`boolean`)
- **Returns:** `Promise<void>`

### `cmdAlign(flags, argv, quiet)` & `alignText(text)`

Cleans AI-generated text by stripping introductory/outro conversational slop, collapsing single-item bullet lists, and detecting known code traps (Next.js 15, React 19, non-existent models).

- **Returns:** `Promise<void>` or `string`

### `cmdArch(flags, argv, quiet)`

Executes Zero-Trust Architecture Intelligence (mapping modules, verifying trust boundaries, or calculating blast radius).

- **Returns:** `Promise<void>`

### `cmdContract(flags, argv, quiet)`

Executes AI agent behavioral contract verification and trace replay.

- **Returns:** `Promise<void>`

### `cmdSdd(flags, argv, quiet)`

Subagent-Driven Development (SDD) workspace management, task brief slicing, and isolated context diff packaging.

- **Returns:** `Promise<void>`

### `cmdValidate(flags, argv, quiet)`

Validates workspace integrity, rule structure, and Serde/Zod schemas across the `.agent/` payload. It counts the available reviewers and runs none of them.

- **Returns:** `boolean | Promise<void>`

---

## 3. CLI Command Reference (`tribunal-kit` / `tk`)

```bash
tk <command> [subcommand] [flags]
```

### Primary CLI Commands (67 CLI Switch Routes across 39 Command Modules)

| Command            | Category     | Description                                           | Primary Flags                                 |
| :----------------- | :----------- | :---------------------------------------------------- | :-------------------------------------------- |
| `init`             | Lifecycle    | Install `.agent/` into current workspace              | `--force`, `--path`, `--minimal`, `--profile` |
| `status`           | Lifecycle    | Display high-density architecture cockpit             | `--quiet`, `--json`                           |
| `update`           | Lifecycle    | Upgrade `.agent/` to latest engine version            | `--force`                                     |
| `sync`             | Lifecycle    | Synchronize IDE bridge files (`.cursorrules`, etc.)   | `--path`, `--force`                           |
| `uninstall`        | Lifecycle    | Remove `.agent/` folder from project                  | `--force`, `--quiet`                          |
| `guardrail`        | Lifecycle    | Validate `.agent/` integrity and detect drift         | `--quiet`                                     |
| `understand`       | Intelligence | Codebase intelligence (overview, trace, impact)       | `--depth`, `--focus`, `--json`                |
| `arch`             | Architecture | Architecture intelligence (map, verify, impact)       | `--json`                                      |
| `graph`            | Architecture | Build and visualize dependency graph                  | `--json`                                      |
| `validate`         | Governance   | Check JSON payloads or the structure of `.agent/`     | `--file`, `--profile`                         |
| `contract`         | Governance   | Behavioral contract testing and replay                | `--trace-id`                                  |
| `impact-tier`      | Governance   | Classify task impact tier (0-3)                       | `--files`, `--lines`                          |
| `minimal`          | Governance   | Minimal change analysis for current project           | `--quiet`                                     |
| `align`            | Governance   | Clean AI outputs (strip slop, collapse lists)         | `--write`                                     |
| `compile`          | Governance   | Compile rules into static instructions for CLI agents | `--target`                                    |
| `case`             | Memory       | Case Law Precedent Engine (search, add, overrule)     | `--type`, `--severity`                        |
| `memory`           | Memory       | 4-Type Taxonomy Memory Engine (store, recall, gc)     | `--type`, `--budget`                          |
| `learn`            | Evolution    | Evolve project idioms from git diffs                  | `--head`                                      |
| `rsi`              | Evolution    | Recursive Self-Improvement Engine                     | `--watch`                                     |
| `evolve`           | Evolution    | Continuous dual-loop auto-tuning                      | `--strategy`                                  |
| `mutate`           | Verification | Mutation Engine to test test-suite reliability        | `--target`                                    |
| `evalopt`          | Verification | Adversarial red-teaming and evaluation mutator        | `--depth`                                     |
| `sdd`              | Multi-Agent  | Subagent-Driven Development slicing & briefs          | `--brief`, `--workspace`                      |
| `marathon`         | Multi-Agent  | Long-running autonomous agent harness                 | `--init`, `--next`                            |
| `skill-intel`      | Multi-Agent  | Autonomous Skill Intelligence Engine                  | `--gate`                                      |
| `activity`         | Telemetry    | Activity telemetry stream formatter                   | `--stream`, `--env`                           |
| `context`          | Context      | Retrieve token-compressed context snapshot            | `--max-lines`                                 |
| `browse`           | Browser      | Token-efficient web reader (<4KB)                     | `--url`                                       |
| `audit-web`        | Browser      | Live browser accessibility and console auditor        | `--url`                                       |
| `compare-web`      | Browser      | Visual regression differ for CI release gating        | `--url`                                       |
| `deconstruct`      | Browser      | Reverse-engineer live DOM elements to React TSX       | `--url`, `--selector`                         |
| `heal`             | Browser      | Runtime Sentinel error hunter & live fix verifier     | `--url`                                       |
| `system1`          | System-1     | Fast-inference heuristic classification               | `--json`                                      |
| `hook`             | Platform     | Install git hooks: check and learn before a push      | None                                          |
| `min-context`      | Native       | Remove empty lines from context file                  | None                                          |
| `dag-schedule`     | Native       | Compute parallel execution waves from DAG             | None                                          |
| `context-compress` | Native       | Compress context while preserving `// VERIFY`         | None                                          |

### Consent to Use an AI Provider

`tk learn` and the pre-push hook send nothing to an AI provider unless the maintainer has signed a consent for the project. `TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY` and `TRIBUNAL_WRITE_APPROVERS` must be set, as for `tk learn --approve`.

1. Make a request. `--data` takes one or more of `last-commit`, `staged-changes` and `log-file`. A push uses `last-commit`. `--days` is 30 unless you give another number, up to 90.

   ```bash
   node .agent/scripts/skill_evolution.js consent request --provider=anthropic --data=last-commit --approver=alice --file=consent.json
   ```

2. The approver reads `textToSign` in this file. It names the data, the project and the provider in plain words, and it is the only part that is signed. If it is right, the approver signs it with the private Ed25519 key, on the computer that holds the key:

   ```bash
   node -e "const fs=require('fs'),c=require('crypto'),r=JSON.parse(fs.readFileSync('consent.json','utf8'));r.signature=c.sign(null,Buffer.from(r.textToSign),fs.readFileSync('private.pem')).toString('base64');fs.writeFileSync('consent.json',JSON.stringify(r))"
   ```

3. Store it, look at it, or end it:

   ```bash
   node .agent/scripts/skill_evolution.js consent grant --file=consent.json
   node .agent/scripts/skill_evolution.js consent status
   node .agent/scripts/skill_evolution.js consent revoke
   ```

A new consent replaces the older one of the same folder. Each linked worktree needs its own, but `revoke` ends the consents of all worktrees of this clone that were issued until then. Both are stored in the Git folder, not in `.agent/`, so they are never committed and stay after `tk uninstall`. Another clone is not affected. A consent needs a repository with `.agent/` in its top folder and at least one commit. A consent does not apply while the folder is somewhere else. If a grant or revoke fails, it says so and ends with exit code 1. From commits and staged changes, only the text that Git stores for this project is sent, without the code of submodules. A log file can contain anything, so agree to `log-file` only if you know your logs.

The provider's API key must be set too. If the consent is missing, expired, revoked or for something else, the command says so, sends nothing and goes on. An answer that arrives during a push is not saved, because nobody can confirm it there. Run `tk learn --head` in a terminal to save idioms.

### Skill Reconstruction

```bash
node .agent/scripts/skill_reconstruction_engine.js reconstruct <skill>            # preview, writes nothing
node .agent/scripts/skill_reconstruction_engine.js reconstruct <skill> --propose  # saves a proposal
```

Only a signed `tk learn --approve=<proposal>` changes the skill. At present the command answers `REJECTED` for the skills in this kit: it does not run a skill, so it has no evidence for a change. A preview or proposal is made when a program calls `reconstructSkill()` with results of its own.

---

## 4. Model Context Protocol (MCP) Tools Reference

Registered in `bin/mcp-server.js` (45 tools):

1. `tribunal_autopilot_plan`: Plan scoped capabilities against the current workspace.
2. `tribunal_autopilot_execute`: Execute eligible bounded inspections using a server-issued Autopilot plan ID.
3. `tribunal_autopilot_cancel`: Cancel a pending or active Autopilot plan.
4. `tribunal_request_write`: Request permission before writing a file to disk.
5. `tribunal_preview_write`: Inspect a planned write and its blast radius.
6. `tribunal_commit_write`: Commit an approved write to disk.
7. `tribunal_approve_write`: Human Gate approval token processor.
8. `run_tribunal_audit`: Check the files, references and counts in `.agent/`. Runs no reviewers.
9. `sync_ide_bridges`: Re-synchronize `.cursorrules`, `.windsurfrules`, and `AGENTS.md`.
10. `tribunal_analyze_finding`: Analyze a specific defect finding from an audit.
11. `tribunal_plan_correction`: Generate a step-by-step remediation plan.
12. `tribunal_execute_correction`: Execute the planned remediation.
13. `tribunal_verify_correction`: Re-test and verify the fix.
14. `tribunal_run_validation`: Run the project's own npm `test` or `lint` script. Accepts only workspace paths and a test name filter. The project's code runs with normal permissions, so it can still change files.
15. `tribunal_get_resolution_certificate`: Retrieve cryptographic resolution proof.
16. `search_case_law`: Query Case Law precedents by keyword or category.
17. `list_tribunal_agents`: List all 64 registered specialist agents.
18. `get_tribunal_agent`: Fetch system prompt and skills for a specific agent.
19. `list_tribunal_skills`: List all 398 modular skills.
20. `get_tribunal_skill`: Retrieve the complete `SKILL.md` for a skill.
21. `recall_memory`: Query the current project's memory (`.agent/history/memory`), shared with `tk memory`.
22. `store_memory`: Store a memory in the current project (requires `tk init`).
23. `get_sparse_context`: Extract a token-bounded context slice for a file.
24. `align_output`: Strip conversational slop and check code traps.
25. `verify_contracts`: Verify agent behavioral contracts.
26. `query_semantic_graph`: Run graph queries across repository architecture.
27. `exit_plan_mode`: Signal completion of architectural planning phase.
28. `tk_browser_navigate`: Headless browser navigation with SSRF protection.
29. `tk_browser_audit`: Live accessibility and console error inspection.
30. `tk_browser_compare`: Visual regression screenshot comparison.
31. `tk_browser_screenshot`: Capture full-page screenshot.
32. `tk_deconstruct_component`: Convert live DOM element to clean React TSX.
33. `tk_heal_runtime_errors`: Hunt browser runtime exceptions and propose fixes.
34. `tk_codify_browser_audit`: Codify audit findings into regression tests.
35. `tribunal_get_context`: Retrieve optimized context dossier for target file.
36. `tk_format_activity`: Format structured activity event for current host.
37. `tribunal_understand`: Codebase intelligence tool (10 subcommands).
38. `tribunal_run_audit`: Executes the Tribunal Kit `run_audit` script securely.
39. `tribunal_security_scan`: Executes the Tribunal Kit `security_scan` script securely.
40. `tribunal_lint_runner`: Executes the Tribunal Kit `lint_runner` script securely.
41. `tribunal_schema_validator`: Executes the Tribunal Kit `schema_validator` script securely.
42. `tribunal_test_runner`: Executes the Tribunal Kit `test_runner` script securely.
43. `tribunal_dependency_analyzer`: Executes the Tribunal Kit `dependency_analyzer` script securely.
44. `tribunal_dispatch_dag`: Dispatch a Dynamic Directed Acyclic Graph (DAG) for parallel, staged execution.
45. `query_evidence_graph`: Query the typed 6-domain `GraphProjection` materialized from the Canonical Evidence Ledger.

---

## 5. Public TypeScript Types (`src/index.d.ts`)

```typescript
export interface CliFlags {
  force?: boolean;
  quiet?: boolean;
  verbose?: boolean;
  dryRun?: boolean;
  minimal?: boolean;
  path?: string;
  skipUpdateCheck?: boolean;
  head?: boolean;
  write?: boolean;
  target?: string;
  branch?: string;
  log?: string;
  strategy?: string;
  profile?: 'full' | 'minimal' | 'web' | 'mobile' | 'backend' | 'ai';
}

export interface ActivityEvent {
  id: string;
  type: string;
  status: 'pending' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled';
  timestamp: string;
  title: string;
  agent?: string;
  skill?: string;
  tool?: string;
  evidence?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}
```
