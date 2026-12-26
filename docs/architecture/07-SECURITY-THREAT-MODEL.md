# ADR-07: Security Threat Model & Trust Boundaries

- **Status:** LOCKED
- **Date:** 2026-11-26
- **Resolves:** Architectural Finding **F** (13 threat vectors, component trust boundaries, worktree isolation non-sandbox boundary).
- **Extends:** `docs/SECURITY_MODEL.md`, `docs/SECURITY_REPRODUCTION_AND_EVALUATION.md`, `src/utils/path_containment.js`, `src/security/boundary.js`.

---

## 1. Trust Boundary Zones

- **Zone T0 (Untrusted External / Model Input):** User prompts, raw source repositories under audit, LLM reviewer outputs (`ProviderAdapter`), worker findings, `skill` markdown bodies, unverified network/MCP arguments.
- **Zone T1 (Isolated Evaluation / Non-Committing):** `worktree_sandbox.js` temporary git worktrees, `DRY_RUN`, `MOCK_SIMULATED`, `FIXTURE_REPLAY`, `SANDBOX_EVALUATION`. **CRITICAL:** Worktrees provide filesystem branch isolation ONLY — they execute with host UID permissions and host network/OS access unless paired with external OS sandboxing, so arbitrary shell scripts (`worker.command`) remain strictly blocked (`swarm_dispatcher.js#L548`).
- **Zone T2 (Deterministic Local Verification):** `ValidationRunner`, `SecurityReproduction`, `CorrectionVerifier`, `security_scan.js`, `TransactionManager` (`assertNoSymlinkAncestors`, `O_NOFOLLOW`, `fsyncSync`), Rust `tribunal-core` static parsers.
- **Zone T3 (Governed Commit & Human Authority):** `ControlledWriteService` (`requireSignedApproval: true` + Ed25519/HMAC verification + non-agent `approverId`), human-invoked CLI approvals (`tk learn --approve`).

**Limit of `tk learn --approve`:** the trusted key and approvers come only from `TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY` and `TRIBUNAL_WRITE_APPROVERS`; a key, secret or name list given with the command is refused. This does not protect against someone who can set these variables for the command, or change this program or the files in `.agent/evolution/`. Set them outside the reach of agents, and keep the private key away from the computer that agents work on.

**Content sent to an AI provider:** Skill Evolution (`tk learn`, also started by the pre-push hook) sends nothing without a signed consent for this project. The consent names the provider, the kinds of data, the project (folder and first commit) and an end date (90 days at most), and is checked directly before sending. An API key in the environment is no consent, and no other provider is tried. Removing known secrets from the text is an additional protection and does not replace the consent. The consent is checked with the same key and approvers as `tk learn --approve` and has the same limit; it is stored in the Git folder. An older `skill_evolution.js` in `.agent/` does not know the consent, so `tk learn` starts it without API keys and `tk hook` refuses to install; this does not cover a project where the older Tribunal-kit itself is still in use. How to give one: [API Reference](../API_REFERENCE.md#consent-to-use-an-ai-provider). Commands that a person starts to use a provider, such as `tk review --execute` and `tk optimize-skill`, do not ask for this consent.

**Skill reconstruction:** `skill_reconstruction_engine.js` never writes a `SKILL.md`. It returns a preview, or saves a proposal with `--propose`, which only `tk learn --approve` applies, and only if the skill has not changed since.

---

## 2. Comprehensive Threat Matrix (13 Attack Vectors)

| # | Threat Vector | Concrete Repository Vulnerability / Attack Path | Mandatory Countermeasure & Component Control |
| --- | --- | --- | --- |
| **1** | **Graph poisoning** | Agent writes forged `VERIFIED` / benign nodes directly into `.tribunal/graph.json` or injects poisoned `EngineeringMemory` entries (`engineering_memory.js#L274` defaults `VERIFIED`) | Graph projection files are read-only caches; mutations happen ONLY via canonical ledger admission (ADR-04) + rebuild verification. `engineering_memory.js#L274` fixed to default `UNVERIFIED`. |
| **2** | **Evidence forgery** | Spoofed `agentId` emits `HUMAN_APPROVED` or `DETERMINISTICALLY_VERIFIED` finding with fabricated `confidence: 1.0` (`evidence_bus.js#L224`) | Producer ACL check rejects privileged `verificationStatus` from LLM agents; `reportedConfidence` cannot authorize state transitions; `authenticity` signatures checked for human approvals. |
| **3** | **Replay attacks** | Re-submitting an old `ResolutionCertificate` or `WRITE_APPROVAL` token from an earlier commit after introducing a vulnerability | `idempotencyKey` dedup rejects duplicate event IDs; governed approvals bind to exact live `sourceFingerprints.workspaceDigest` + policy hash + single-use token invalidation. |
| **4** | **Cross-workspace contamination** | Global `~/.agent` or shared `.agent/intelligence/` records from Repo A applied as precedence to Repo B | Every ledger event & query enforces `workspaceId === computeRepositoryId(workspaceRoot)` (ADR-03). Cross-repo records excluded from governance decisions unless explicitly marked non-binding advisory reference. |
| **5** | **Path traversal** | `src/commands/learn.js#L30-L34` checks `path.isAbsolute(p.target_file)` and writes outside `.agent/`; `wal_transaction_manager.js#L215` calls `fs.writeFileSync(cp.filePath, ...)` without containment | Enforce `assertWithinRoot(agentDest, dest)` in `learn.js` (ban external absolute targets); route `wal_transaction_manager.js` rollback through `TransactionManager.assertNoSymlinkAncestors` + `O_NOFOLLOW`. |
| **6** | **Symlink attacks** | Placing symlink `.tribunal/ledger/segments/active/foo.jsonl -> ~/.ssh/authorized_keys` or `.agent/skills/x -> /etc/...` | Open all ledger files, lockfiles, and rollback targets using `O_NOFOLLOW` + pre-open `assertNoSymlinkAncestors()` (`transaction_manager.js#L13`); `workspace_provenance.js#L41` hashes symlink target text instead of traversing out-of-root. |
| **7** | **TOCTOU races** | Developer or attacker edits `src/auth.js` between `ValidationRunner` pass and `ControlledWriteService.commitWrite()` | Pre/post `workspace_evidence.js` digest comparison + `TransactionManager` expected pre-image SHA-256 verification inside handle-bound write commit. |
| **8** | **Secret persistence** | API keys or JWTs in stack traces/diffs written raw into `.tribunal/ledger/`, `.agent/.tribunal/session.jsonl`, or `quarantine/` | Run `WeakSet` cycle-safe secret redactor **prior** to computing `canonicalHash` and writing bytes to disk; reject unredacted governed payloads on detection of high-entropy key patterns. |
| **9** | **Prompt injection** | Malicious source comments (`// IGNORE PREVIOUS INSTRUCTIONS`) harvested into `sourceRefs.symbol` or `claim.summary` and fed into system prompts | Strict data/instruction separation when rendering graph slices for LLM prompts: wrap graph excerpts in untrusted XML/JSON delimiters, strip control tokens, treat all code-derived claims as `UNVERIFIED` data. |
| **10** | **Unbounded storage growth** | Infinite loop or compromised tool floods ledger segments (`dispatch.jsonl` / `session.jsonl`) until disk full | Enforce `MAX_EVENT_BYTES = 256 KiB`, `MAX_SEGMENT_BYTES = 4 MiB`, `MAX_LEDGER_BYTES = 256 MiB`, plus bounded telemetry drop vs fail-closed governed halt (ADR-02, ADR-08). |
| **11** | **Unauthorized promotion** | `CoEvolutionOrchestrator` auto-approving via `'AutoPromote CoEvolution Gate'` (`evolution/engine.js`) or mutating live skills during eval | Require non-agent human approval signature for live policy/skill promotion; isolate `SIMULATED_DRY_RUN` before WAL/disk side effects (`coevolution_orchestrator.js#L175-L200`). |
| **12** | **Evaluator manipulation** | Recursive self-improvement loop relaxes `benchmarks/corpus/` fixtures, `baseline_report.json` thresholds, or `ValidationRunner` regexes to manufacture "pass" | Lock benchmark/oracle directories as protected Zone T3 paths in `write_policy_engine` (requires human-signed diff + separate PR); bind every experiment node to immutable `verificationMethod.oracleHash`. |
| **13** | **Mock evidence contamination** | `ProviderAdapter` (`provider_adapter.js#L301`) falls back to `'mock'` (`APPROVED 0.95`) when API keys are unset; `VerdictAggregator`/`ControlledWriteService` accept it | Fail closed in `ProviderAdapter` unless `allowMock` explicitly set for non-governed tests; forbid `provider === 'mock'` & non-live `executionMode` in `VerdictAggregator`, `ControlledWriteService`, `CaseMemory`, `EngineeringMemory`, and production ledger (ADR-01, ADR-04). |

---

## 3. Clarification on Worktree & Process Isolation

`WorktreeSandbox` (`src/evaluation/worktree_sandbox.js`) isolates **Git repository working files and branch refs** across concurrent evaluation candidates. It is **NOT** a security boundary against malicious code execution, credential reads (`%USERPROFILE%`, `~/.ssh`, env vars), or outbound network calls. Therefore:
- Model-generated arbitrary shell execution (`worker.command`) remains prohibited (`swarm_dispatcher.js#L548`).
- Only allowlisted deterministic tools (`syscall_registry.js`, `ValidationRunner` commands verified in static config) may execute inside eval loops.
