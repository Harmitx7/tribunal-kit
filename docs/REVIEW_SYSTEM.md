# Review system

Tribunal Kit has three separate kinds of checks. They differ in who runs them and in what they can stop.

| Check              | Who runs it                               | Needs an AI  | What it can stop                           |
| :----------------- | :---------------------------------------- | :----------- | :----------------------------------------- |
| **Local checks**   | You, a script or CI                       | No           | A build or a commit, through the exit code |
| **Reviewers**      | Your AI coding tool, with a slash command | Yes          | Nothing by themselves. They give a verdict |
| **The write gate** | The MCP server                            | Above Tier 0 | A write that an agent requests through MCP |

## Local checks

```bash
tk guardrail --file src/avatar.js
node .agent/scripts/dependency_analyzer.js .
node .agent/scripts/security_scan.js .
```

| Finding                                      | `tk guardrail --file` | `dependency_analyzer.js` | `security_scan.js` |
| :------------------------------------------- | :-------------------- | :----------------------- | :----------------- |
| Open `// VERIFY` note                        | Critical, exit code 1 | Not checked              | Not checked        |
| Import that `package.json` does not list     | Notice, exit code 0   | Exit code 1              | Not checked        |
| SQL with interpolated values or request data | Not checked           | Not checked              | Exit code 1        |

`tk guardrail` looks at imports in `.js` and `.ts` files. `dependency_analyzer.js` also covers `.jsx`, `.tsx`, `.mjs` and `.cjs`, so use it where an undeclared package must fail the build. Neither of them shows that a package is trustworthy: they compare names with `package.json`.

`tk validate` checks the structure of `.agent/` and runs no reviewers.

## Reviewers

A reviewer is an agent profile in `.agent/agents/`. Your AI tool reads it and does the review, so the quality depends on the model. Start a review with a slash command:

| Command                                    | Use it for                                   |
| :----------------------------------------- | :------------------------------------------- |
| `/tribunal-full`                           | Everything, before a merge or a deployment   |
| `/tribunal-backend`, `/tribunal-database`  | APIs, authentication, queries and migrations |
| `/tribunal-frontend`, `/tribunal-ui`       | Components, accessibility and design         |
| `/tribunal-mobile`                         | React Native and other mobile code           |
| `/tribunal-performance`, `/tribunal-speed` | Slow code, latency and load                  |
| `/tribunal-cicd`                           | Workflows and containers                     |

### The three waves

`/tribunal-full` splits the 28 reviewers into waves, so that each one gets a smaller context.

**Wave 1: integrity and precedents**

| Reviewer               | Looks for                                                |
| :--------------------- | :------------------------------------------------------- |
| `precedence-reviewer`  | Patterns that this project rejected before               |
| `logic-reviewer`       | Invented methods, impossible logic, undefined references |
| `schema-reviewer`      | Missing input validation                                 |
| `resilience-reviewer`  | Swallowed errors, unhandled rejections, missing retries  |
| `architecture-auditor` | Broken module boundaries                                 |

**Wave 2: security, types and code quality**

| Reviewer                | Looks for                                              |
| :---------------------- | :----------------------------------------------------- |
| `security-auditor`      | Injection, token handling, SSRF, missing access checks |
| `agent-shield-auditor`  | Prompt injection and untrusted MCP input               |
| `dependency-reviewer`   | Invented packages and version conflicts                |
| `type-safety-reviewer`  | `any`, unchecked casts, unguarded access               |
| `complexity-reviewer`   | Code that is more complicated than the problem         |
| `minimalist-reviewer`   | Code that nobody asked for                             |
| `anti-pattern-reviewer` | Very large functions, tight coupling                   |
| `sql-reviewer`          | SQL injection, N+1 queries, missing indexes            |

**Wave 3: domain, interface and performance**

| Reviewer                 | Looks for                                    |
| :----------------------- | :------------------------------------------- |
| `frontend-reviewer`      | Wrong use of React, hydration errors         |
| `accessibility-reviewer` | WCAG 2.2 AA, focus, ARIA                     |
| `ux-reviewer`            | Confusing flows, too much at once            |
| `visual-reviewer`        | Alignment, spacing, type scale               |
| `interaction-reviewer`   | Missing feedback and states                  |
| `product-reviewer`       | Conventions of the product category          |
| `anti-slop-auditor`      | Generic design without a purpose             |
| `vitals-reviewer`        | Core Web Vitals                              |
| `performance-reviewer`   | Memory leaks, slow algorithms                |
| `mobile-reviewer`        | Threads, lists and safe areas on mobile      |
| `ai-code-reviewer`       | Invented model names, cost, prompt injection |
| `test-coverage-reviewer` | Missing edge cases, brittle tests            |
| `pipeline-reviewer`      | Permissions and supply chain in CI           |

Two older names, `ui-ux-auditor` and `ui-visual-auditor`, are still counted. Both lead to `frontend-reviewer`.

### Which ones matter for your code

Reviewers that do not fit the code report `SKIPPED`.

| Code                 | Most relevant reviewers                                           |
| :------------------- | :---------------------------------------------------------------- |
| REST API route       | logic, security, dependency, type-safety, sql, schema, resilience |
| React component      | logic, frontend, accessibility, type-safety, resilience           |
| Next.js page         | logic, frontend, performance, accessibility                       |
| Database query       | logic, security, sql, resilience                                  |
| Authentication       | security, logic, type-safety                                      |
| AI integration       | logic, security, ai-code, dependency                              |
| React Native or Expo | mobile, logic, security, performance                              |
| Test file            | test-coverage, logic                                              |

### Verdicts

The first line that applies decides:

1. One reviewer rejects: the result is `REJECTED`.
2. An active reviewer gives no verdict: the result is `REJECTED`, and that reviewer must run again.
3. One reviewer warns: the result is `WARNINGS`.
4. All reviewers that ran approve: the result is `APPROVED`.

`SKIPPED` is not an approval. If no reviewer ran, there is no verdict. After three failed attempts, the agent stops and reports to you.

These rules are in [`tribunal-full.md`](../.agent/workflows/tribunal-full.md). They are instructions for your AI tool, not a technical barrier.

## Impact tiers

| Tier | Name           | Typical change                                     |
| :--- | :------------- | :------------------------------------------------- |
| 0    | Fast-Pass      | Typo, formatting, documentation                    |
| 1    | Express        | One component or function                          |
| 2    | Targeted Audit | A feature in several files                         |
| 3    | Full Gauntlet  | Authentication, schema, migration, breaking change |

```bash
tk impact-tier --files src/auth/login.js --lines 40
```

## The write gate

The gate is a part of the [MCP server](MCP_GUIDE.md). An agent uses four tools:

| Step | Tool                     | Result                                                                                           |
| :--- | :----------------------- | :----------------------------------------------------------------------------------------------- |
| 1    | `tribunal_request_write` | The change is checked and reviewed. Status: `REJECTED` or `HUMAN_APPROVAL_REQUIRED`, and a token |
| 2    | `tribunal_preview_write` | The files, the impact tier, the policy, the findings and the hashes of the proposal              |
| 3    | `tribunal_approve_write` | Takes the signature of a person. Status: `PENDING_COMMIT`                                        |
| 4    | `tribunal_commit_write`  | Checks the hashes again and writes the files. Status: `COMMITTED`                                |

A commit without step 3 is refused. So is a path outside the project folder, and an approver with a name such as `agent`.

### Policy

| Policy            | Applies to                                                                                                                                     |
| :---------------- | :--------------------------------------------------------------------------------------------------------------------------------------------- |
| `ALLOW`           | Tier 0 changes to ordinary files. A person still signs them                                                                                    |
| `REVIEW_REQUIRED` | Everything above Tier 0, and sensitive files: `.env`, keys, credentials, `package.json`, GitHub workflows, and paths with `auth` or `security` |
| `DENY`            | The rules in `.agent/rules/`                                                                                                                   |

### The AI provider

Above Tier 0, the gate sends the proposed change to an AI provider for review. It uses the first of these that it finds in the environment of the MCP server: `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY`, or a local model through `LOCAL_LLM_URL` or `OLLAMA_BASE_URL`.

- The gate does not ask again for each request. Do not start the server with a key if the code must stay on your computer, or use a local model.
- Without a provider, every request above Tier 0 ends as `REJECTED`.

### Set it up

1. Create a key pair. Keep the private key where your AI agent cannot read it. Whoever has this key can approve changes.

   ```bash
   openssl genpkey -algorithm ed25519 -out private.pem
   openssl pkey -in private.pem -pubout -out public.pem
   ```

2. Give the MCP server the public key and the names of the people who may approve. In a JSON configuration, write the line breaks of the key as `\n`:

   ```json
   {
     "mcpServers": {
       "tribunal-kit": {
         "command": "npx",
         "args": ["-y", "tribunal-kit", "mcp"],
         "env": {
           "TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY": "-----BEGIN PUBLIC KEY-----\n<your key>\n-----END PUBLIC KEY-----\n",
           "TRIBUNAL_WRITE_APPROVERS": "dana@example.com"
         }
       }
     }
   }
   ```

   `TRIBUNAL_WRITE_APPROVERS` takes several names, separated by commas. Without both settings, nothing can be approved.

3. Save this script as `sign.js`, next to the private key:

   ```js
   const fs = require('fs');
   const crypto = require('crypto');

   const [token, approver, previewFile, keyFile] = process.argv.slice(2);
   const { approval, policyDecision } = JSON.parse(fs.readFileSync(previewFile, 'utf8'));
   const message = [
     token,
     approver.toLowerCase(),
     approval.proposalHash,
     approval.requestHash,
     policyDecision,
   ];
   const key = fs.readFileSync(keyFile);
   console.log(crypto.sign(null, Buffer.from(JSON.stringify(message)), key).toString('base64'));
   ```

### Approve a change

1. Ask the agent for the token, for the full new content of each file, and for the output of `tribunal_preview_write`. Save that output as `preview.json`.
2. Read the content. The preview has no diff: it lists each file with a `contentHash`, which is the SHA-256 hash of the new content. Compare them, so that you sign what you have read.
3. Sign, and give the signature to the agent for `tribunal_approve_write`:

   ```bash
   node sign.js <token> dana@example.com preview.json private.pem
   ```

The signature is valid only for this proposal. If the proposal or a target file changes before the commit, nothing is written.

### What the gate does not cover

- Files that an agent edits with its own tools or with a shell command.
- A process that can write to your project folder. It can also change the records of the gate.

For untrusted code, use a container or a virtual machine as well. See the [security model](SECURITY_MODEL.md).
