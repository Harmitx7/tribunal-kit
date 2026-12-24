# ADR-05: Evidence Freshness & Invalidation Rules

- **Status:** LOCKED
- **Date:** 2026-11-26
- **Resolves:** Architectural Finding **E** (Evidence freshness, workspace drift, historical preservation).
- **Reuses:** `src/system1/repository_cache_contract.js` (`CACHE_SCHEMA_VERSION = 1`, `ALLOWED_ARTIFACT_TYPES`, `FORBIDDEN_ARTIFACT_TYPES`, `computeRepositoryId`, `computeCacheKey`, `computeEntryIntegrityHash`), `src/execution/workspace_provenance.js` (`fingerprintWorkspace`), `src/autopilot/workspace_evidence.js` (`collectWorkspaceEvidence`), `.agent/scripts/architecture_verifier.js`, `.agent/scripts/evidence_verifier.js`.

---

## 1. Core Freshness Invariant

**Rule:** Historical verification records are **never deleted or overwritten to look current**; instead, query-time validation and background invalidation sweeps mark outdated records as `freshness.status = 'STALE'` (preserving immutable raw ledger records for historical forensics, precedence analysis, and trend metrics).

Consistent with `RepositoryCacheContract.FORBIDDEN_ARTIFACT_TYPES` (`src/system1/repository_cache_contract.js#L36-L247`), cached derived graph/AST metadata MUST NEVER cache or substitute `EVIDENCE_TRUST_STATE`, `FINAL_VERDICT`, or `HUMAN_APPROVAL`. Freshness verification for any governed commit or trust promotion re-computes live source fingerprints immediately prior to use.

---

## 2. Reusable Fingerprint Primitives

1. **`workspaceDigest` (`workspace_provenance.js#L11-L56`):** Deterministic SHA-256 over sorted `git ls-files -z --cached --others --exclude-standard`, hashing symlink targets (`lstatSync` + `readlinkSync`, never following symlink targets outside root), executable permissions (`stat.mode & 0o111`), and file content SHA-256.
2. **Pre/Post Execution Window Check (`workspace_evidence.js#L24-L145`):** Captures `HEAD`, tracked modified paths, staged index paths, and untracked file SHA-256 digests before and after execution so mid-run workspace mutations immediately invalidate verification verdicts.
3. **File/Line Digest Verification (`architecture_verifier.js#L28-L75`, `evidence_verifier.js#L110-L196`):** Line-range and whole-file SHA-256 prefix matching flags `staleEntities` / `stale_evidence` without scanning the entire repository when scoped to `sourceRefs[]`.

---

## 3. Comprehensive 10-Scenario Invalidation Matrix

| Mutation Condition | Detection Signal | Required Invalidation Behavior | Historical Record Treatment |
| --- | --- | --- | --- |
| **1. Modified files** | File `sha256` or file `mode` (`0o111`) in `sourceFingerprints.files[]` differs from current working tree | Mark matching file nodes + all `CHECK_RESULT`/`VERDICT`/`FINDING` records referencing modified path (or transitively depending on it via AST/dependency edges) as `STALE` | Original ledger event remains queryable with `freshness.status: 'STALE'` and `invalidatedReason: 'SOURCE_MODIFIED'` |
| **2. Deleted files** | File present in `sourceFingerprints.files[]` no longer exists on disk | Mark all evidence tied to deleted `sourceRefs[].path` as `STALE` (`SOURCE_DELETED`); project `FILE_DELETED` state into graph node | Retained for incident/archaeology lookup; excluded from current active verification checks |
| **3. Renamed files** | `workspace_evidence.js#L68,L74` uses `--no-renames` (so rename appears as delete + create) | Compute content SHA-256 of newly created path; emit `SUPERSEDED` link or force re-verification of renamed path & importers referencing old specifier (`RENAMED_SOURCE`) | Old-path verification marked `STALE`; cannot auto-inherit approval onto new import path |
| **4. Untracked files** | New path from `git ls-files --others --exclude-standard -z` inside scoped module/test roots | Changes `workspaceDigest`; invalidates repository-wide `workspaceDigest` verdicts (`ResolutionCertificate`, full-suite `CHECK_RESULT`, Autopilot cache keys) | File-scoped checks on unrelated unmodified files stay valid only when scoped by explicit dependency cone; full-repo checks marked `STALE` |
| **5. Dependency changes** | Digest change in `package.json`, `package-lock.json`, `npm-shrinkwrap.json`, `Cargo.toml`, `Cargo.lock` | Invalidate ALL behavioral/runtime/security `CHECK_RESULT`, `dependency_graph_engine` nodes, and cached test passes across workspace | Retained with `invalidatedReason: 'DEPENDENCY_MANIFEST_CHANGED'` |
| **6. Policy changes** | Digest change in `.agent/rules/**`, `AGENTS.md`, `src/execution/resolution_policy.js`, `write_policy_engine`, `package.json` gate config | Invalidate all pending `PENDING_COMMIT` / `HUMAN_APPROVAL_REQUIRED` / `APPROVED` write tokens and cached policy gate evaluations (`POLICY_CHANGED`) | Existing `APPROVAL`/`VERDICT` records retained as governed under previous policy hash |
| **7. Benchmark changes** | Digest change in `benchmarks/corpus/**`, `src/evaluation/**`, or `verificationMethod.oracleHash` | Invalidate all `EXPERIMENT` / skill-evaluation baselines & CoEvolution promotion eligibility (`ORACLE_CHANGED`); forbid cross-oracle A/B comparisons | Historical experiment scores tagged with exact `oracleHash` so curves never mix incomparable versions |
| **8. Agent & skill version changes** | Digest change in `.agent/agents/*.md`, `.agent/skills/*/SKILL.md`, `.agent/config/specialist-registry.json`, or `artifactVersion.agentSpecDigest` | Invalidate cached agent review plans, skill suitability metrics, and pending skill-mutating proposals (`AGENT_OR_SKILL_CHANGED`) | Historical agent runs remain inspectable tagged with their immutable `artifactVersion` |
| **9. Git branch transitions** | `git rev-parse HEAD` or branch ref hash differs from `sourceFingerprints.gitHead` | Trigger targeted diff between old `gitHead` and new `HEAD`; invalidate changed files + dependent cones + all branch-local pending tokens (`HEAD_TRANSITION`) | Unchanged immutable commit evidence remains valid if `workspaceId` & referenced file hashes + policy + oracle hashes still match |
| **10. Symlinks & submodules** | Symlink target changes (`readlinkSync`), symlink escapes workspace root (fail-closed!), or submodule gitlink (`160000` tree entry) / dirty submodule `HEAD` changes | Sudo/root-escaping symlinks trigger `SECURITY_VIOLATION` (`STALE` + `REJECTED`); modified symlink target or submodule commit/dirty state invalidates dependent evidence (`SYMLINK_OR_SUBMODULE_CHANGED`) | Never silently skip symlinks or assume clean submodule when dirty |

---

## 4. Scoped vs. Full Revalidation Strategy

- **Tier 2/3 Write & Commit Gates (`ControlledWriteService`, `CorrectionRunEngine`):** MUST run **live fresh verification** comparing both current `workspaceDigest` and exact touched-file SHA-256 before `approveWrite` or `commitWrite`. Zero cached approval reuse across file edits.
- **Context Retrieval Queries (`Autopilot`, `CaseSimilarity`, MCP tools):** Compute O(N touched files) hash check against `projection-meta.json` lazily on read, marking drifted nodes `[STALE]` in returned graph views rather than failing non-governed context lookups.
