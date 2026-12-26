use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Number, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

pub const EVIDENCE_SCHEMA_VERSION: &str = "1.0.0";
pub const MAX_ENVELOPE_BYTES: usize = 256 * 1024;
pub const ZERO_HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum EvidenceClass {
    Governed,
    Telemetry,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum EvidenceDomain {
    Verdict,
    Review,
    Execution,
    WriteTx,
    Approval,
    Resolution,
    Memory,
    Context,
    Graph,
    Policy,
    SecurityReproduction,
    Telemetry,
    Compaction,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ExecutionMode {
    LiveVerified,
    DeterministicLocal,
    LocalTransport,
    SandboxEvaluation,
    DryRun,
    MockSimulated,
    FixtureReplay,
    Unconfigured,
    HeuristicFallback,
}

impl ExecutionMode {
    pub fn is_non_authoritative(&self) -> bool {
        matches!(
            self,
            Self::SandboxEvaluation
                | Self::DryRun
                | Self::MockSimulated
                | Self::FixtureReplay
                | Self::Unconfigured
                | Self::HeuristicFallback
        )
    }

    pub fn as_wire_str(&self) -> &'static str {
        match self {
            Self::LiveVerified => "LIVE_VERIFIED",
            Self::DeterministicLocal => "DETERMINISTIC_LOCAL",
            Self::LocalTransport => "LOCAL_TRANSPORT",
            Self::SandboxEvaluation => "SANDBOX_EVALUATION",
            Self::DryRun => "DRY_RUN",
            Self::MockSimulated => "MOCK_SIMULATED",
            Self::FixtureReplay => "FIXTURE_REPLAY",
            Self::Unconfigured => "UNCONFIGURED",
            Self::HeuristicFallback => "HEURISTIC_FALLBACK",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ProducerKind {
    Cli,
    Mcp,
    Runtime,
    Reviewer,
    Human,
    System,
    Telemetry,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum VerificationStatus {
    Unverified,
    UnverifiedAdvisory,
    Observed,
    Verified,
    Failed,
    Conflicting,
    Contradicted,
    Stale,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DurabilityState {
    Pending,
    Buffered,
    Fsynced,
    QuorumNone,
    DegradedBestEffort,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRef {
    pub workspace_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repo_root_hash: Option<String>,
    pub workspace_digest: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceContext {
    pub run_id: Option<String>,
    pub task_id: Option<String>,
    pub review_run_id: Option<String>,
    pub proposal_id: Option<String>,
    pub tx_id: Option<String>,
    pub session_id: Option<String>,
    pub parent_event_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionInfo {
    pub execution_mode: ExecutionMode,
    pub execution_environment: String,
    pub execution_method: String,
    pub authoritative: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProducerInfo {
    pub producer_id: String,
    pub producer_kind: ProducerKind,
    pub producer_version: String,
    pub trusted_seal_verified: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenUsage {
    pub input: u64,
    pub output: u64,
    pub total: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransportInfo {
    pub provider: Option<String>,
    pub endpoint_trust: String,
    pub transport_verified: bool,
    pub http_status: Option<u16>,
    pub token_usage: Option<TokenUsage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerificationInfo {
    pub verification_status: VerificationStatus,
    pub verification_method: String,
    pub check_outcome: String,
    pub reported_confidence: Option<f64>,
    pub calibrated_confidence: String,
    pub oracle_digest: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorizationInfo {
    pub required: bool,
    pub granted: bool,
    pub authority_type: String,
    pub approver_id: Option<String>,
    pub approval_id: Option<String>,
    pub expires_at_ms: Option<u64>,
    pub policy_digest: Option<String>,
    pub candidate_digest: Option<String>,
    pub target_path: Option<String>,
    pub signature_verified: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FreshnessInfo {
    pub source_fingerprints: BTreeMap<String, String>,
    pub workspace_digest_at_issue: Option<String>,
    pub ttl_ms: Option<u64>,
    pub invalidated: bool,
    pub invalidation_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SupersessionInfo {
    pub supersedes_event_ids: Vec<String>,
    pub superseded_by_event_id: Option<String>,
    pub epoch: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SensitivityInfo {
    pub classification: String,
    pub redaction_applied: bool,
    pub redacted_field_count: u64,
    pub redacted_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DurabilityInfo {
    pub state: DurabilityState,
    pub durability_class: EvidenceClass,
    pub writer_id: Option<String>,
    pub writer_seq: Option<u64>,
    pub segment_id: Option<String>,
    pub prev_segment_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrityInfo {
    pub artifact_digests: BTreeMap<String, String>,
    pub payload_digest: String,
    pub logical_digest: String,
    pub event_digest: String,
    pub durability: DurabilityInfo,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanonicalEvidenceEnvelope {
    pub schema_version: String,
    pub event_id: String,
    pub idempotency_key: Option<String>,
    pub timestamp_ms: u64,
    pub timestamp: String,
    pub evidence_class: EvidenceClass,
    pub domain: EvidenceDomain,
    pub evidence_type: String,
    pub workspace: WorkspaceRef,
    pub context: EvidenceContext,
    pub execution: ExecutionInfo,
    pub producer: ProducerInfo,
    pub transport: TransportInfo,
    pub verification: VerificationInfo,
    pub authorization: AuthorizationInfo,
    pub freshness: FreshnessInfo,
    pub supersession: SupersessionInfo,
    pub sensitivity: SensitivityInfo,
    pub integrity: IntegrityInfo,
    pub payload: Value,
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

pub fn is_hex64(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Normalizes a serde_json::Value so canonical JSON matches JavaScript `canonicalStringify`:
/// sorted object keys and integer-valued finite floats serialized without `.0`.
pub fn canonicalize_value(val: &Value) -> Value {
    match val {
        Value::Null | Value::Bool(_) | Value::String(_) => val.clone(),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Value::Number(Number::from(i))
            } else if let Some(u) = n.as_u64() {
                Value::Number(Number::from(u))
            } else if let Some(f) = n.as_f64() {
                if !f.is_finite() {
                    Value::Null
                } else if f == 0.0 {
                    Value::Number(Number::from(0))
                } else if f.fract() == 0.0 && f.abs() < 9_007_199_254_740_992.0 {
                    Value::Number(Number::from(f as i64))
                } else {
                    Number::from_f64(f)
                        .map(Value::Number)
                        .unwrap_or(Value::Null)
                }
            } else {
                Value::Null
            }
        }
        Value::Array(arr) => Value::Array(arr.iter().map(canonicalize_value).collect()),
        Value::Object(obj) => {
            let mut sorted: Vec<(&String, &Value)> = obj.iter().collect();
            sorted.sort_by(|a, b| a.0.cmp(b.0));
            let mut map = Map::new();
            for (k, v) in sorted {
                map.insert(k.clone(), canonicalize_value(v));
            }
            Value::Object(map)
        }
    }
}

pub fn canonical_stringify(val: &Value) -> Result<String> {
    let normalized = canonicalize_value(val);
    Ok(serde_json::to_string(&normalized)?)
}

pub fn compute_logical_idempotency_digest(env: &CanonicalEvidenceEnvelope) -> Result<String> {
    let tuple = serde_json::json!({
        "schemaVersion": EVIDENCE_SCHEMA_VERSION,
        "evidenceClass": env.evidence_class,
        "domain": env.domain,
        "evidenceType": env.evidence_type,
        "idempotencyKey": env.idempotency_key,
        "workspaceId": env.workspace.workspace_id,
        "context": {
            "runId": env.context.run_id,
            "taskId": env.context.task_id,
            "reviewRunId": env.context.review_run_id,
            "proposalId": env.context.proposal_id,
            "txId": env.context.tx_id,
            "sessionId": env.context.session_id,
        },
        "producerId": env.producer.producer_id,
        "producerKind": env.producer.producer_kind,
        "executionMode": env.execution.execution_mode.as_wire_str(),
        "candidateDigest": env.authorization.candidate_digest,
        "targetPath": env.authorization.target_path,
        "payloadDigest": env.integrity.payload_digest,
    });
    Ok(sha256_hex(canonical_stringify(&tuple)?.as_bytes()))
}

pub fn compute_event_integrity_digest(env: &CanonicalEvidenceEnvelope) -> Result<String> {
    let material = serde_json::json!({
        "schemaVersion": env.schema_version,
        "eventId": env.event_id,
        "idempotencyKey": env.idempotency_key,
        "timestampMs": env.timestamp_ms,
        "timestamp": env.timestamp,
        "evidenceClass": env.evidence_class,
        "domain": env.domain,
        "evidenceType": env.evidence_type,
        "workspace": env.workspace,
        "context": env.context,
        "execution": env.execution,
        "producer": env.producer,
        "transport": env.transport,
        "verification": env.verification,
        "authorization": env.authorization,
        "freshness": env.freshness,
        "supersession": env.supersession,
        "sensitivity": env.sensitivity,
        "integrity": {
            "artifactDigests": env.integrity.artifact_digests,
            "payloadDigest": env.integrity.payload_digest,
            "logicalDigest": env.integrity.logical_digest,
            "durability": {
                "durabilityClass": env.integrity.durability.durability_class,
                "writerId": env.integrity.durability.writer_id,
                "writerSeq": env.integrity.durability.writer_seq,
                "segmentId": env.integrity.durability.segment_id,
                "prevSegmentHash": env.integrity.durability.prev_segment_hash,
            }
        },
        "payload": env.payload,
    });
    Ok(sha256_hex(canonical_stringify(&material)?.as_bytes()))
}

pub fn verify_envelope_integrity(env: &CanonicalEvidenceEnvelope) -> Result<()> {
    if env.schema_version != EVIDENCE_SCHEMA_VERSION {
        bail!(
            "ERR_UNSUPPORTED_SCHEMA_VERSION: expected {}, got {}",
            EVIDENCE_SCHEMA_VERSION,
            env.schema_version
        );
    }
    if env.event_id.trim().is_empty() || env.evidence_type.trim().is_empty() {
        bail!("ERR_EVIDENCE_SCHEMA: eventId and evidenceType must be non-empty");
    }
    if !is_hex64(&env.workspace.workspace_id) {
        bail!("ERR_EVIDENCE_SCHEMA: invalid workspaceId");
    }
    if env.execution.authoritative
        && (env.execution.execution_mode.is_non_authoritative()
            || matches!(
                env.verification.verification_status,
                VerificationStatus::UnverifiedAdvisory
                    | VerificationStatus::Failed
                    | VerificationStatus::Contradicted
            ))
    {
        bail!("ERR_INVALID_AUTHORITY_INVARIANT: mock/sandbox/dry-run/advisory cannot be authoritative");
    }
    if env.producer.producer_kind == ProducerKind::Telemetry
        && env.evidence_class != EvidenceClass::Telemetry
    {
        bail!("ERR_PRODUCER_UNAUTHORIZED: telemetry producer cannot emit governed class");
    }
    if let Some(conf) = env.verification.reported_confidence {
        if !conf.is_finite() || !(0.0..=1.0).contains(&conf) {
            bail!("ERR_EVIDENCE_SCHEMA: reportedConfidence out of bounds [0, 1]");
        }
    }
    if env.integrity.durability.durability_class != env.evidence_class {
        bail!("ERR_EVIDENCE_SCHEMA: durabilityClass mismatch");
    }

    let encoded_len = canonical_stringify(&serde_json::to_value(env)?)?.len();
    if encoded_len > MAX_ENVELOPE_BYTES {
        bail!("ERR_ENVELOPE_TOO_LARGE: {encoded_len} bytes exceeds 256 KiB");
    }

    let expected_payload_digest = sha256_hex(canonical_stringify(&env.payload)?.as_bytes());
    if !env
        .integrity
        .payload_digest
        .eq_ignore_ascii_case(&expected_payload_digest)
    {
        bail!("ERR_PAYLOAD_DIGEST_MISMATCH");
    }
    let expected_logical = compute_logical_idempotency_digest(env)?;
    if !env
        .integrity
        .logical_digest
        .eq_ignore_ascii_case(&expected_logical)
    {
        bail!("ERR_LOGICAL_DIGEST_MISMATCH");
    }
    let expected_event = compute_event_integrity_digest(env)?;
    if !env
        .integrity
        .event_digest
        .eq_ignore_ascii_case(&expected_event)
    {
        bail!("ERR_EVENT_DIGEST_MISMATCH");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_json_and_digests_are_deterministic() {
        let env_json = serde_json::json!({
            "schemaVersion": "1.0.0",
            "eventId": "evt_test_001",
            "idempotencyKey": "idem-key-1",
            "timestampMs": 1700000000000u64,
            "timestamp": "2023-11-14T22:13:20.000Z",
            "evidenceClass": "GOVERNED",
            "domain": "EXECUTION",
            "evidenceType": "CHECK_RUN",
            "workspace": {
                "workspaceId": "a".repeat(64),
                "repoRootHash": "a".repeat(64),
                "workspaceDigest": "b".repeat(64)
            },
            "context": {
                "runId": "run-1",
                "taskId": "task-1",
                "reviewRunId": null,
                "proposalId": null,
                "txId": null,
                "sessionId": null,
                "parentEventIds": []
            },
            "execution": {
                "executionMode": "DETERMINISTIC_LOCAL",
                "executionEnvironment": "LOCAL_DEV",
                "executionMethod": "DETERMINISTIC_TOOL",
                "authoritative": true
            },
            "producer": {
                "producerId": "jest-runner",
                "producerKind": "RUNTIME",
                "producerVersion": "1.0.0",
                "trustedSealVerified": true
            },
            "transport": {
                "provider": null,
                "endpointTrust": "LOCAL_PROCESS",
                "transportVerified": false,
                "httpStatus": null,
                "tokenUsage": null
            },
            "verification": {
                "verificationStatus": "VERIFIED",
                "verificationMethod": "DETERMINISTIC_CHECK",
                "checkOutcome": "PASSED",
                "reportedConfidence": 1.0,
                "calibratedConfidence": "HIGH",
                "oracleDigest": "c".repeat(64)
            },
            "authorization": {
                "required": false,
                "granted": true,
                "authorityType": "POLICY_AUTOMATED",
                "approverId": null,
                "approvalId": null,
                "expiresAtMs": null,
                "policyDigest": null,
                "candidateDigest": null,
                "targetPath": null,
                "signatureVerified": false
            },
            "freshness": {
                "sourceFingerprints": {},
                "workspaceDigestAtIssue": "b".repeat(64),
                "ttlMs": null,
                "invalidated": false,
                "invalidationReason": null
            },
            "supersession": {
                "supersedesEventIds": [],
                "supersededByEventId": null,
                "epoch": 0
            },
            "sensitivity": {
                "classification": "INTERNAL",
                "redactionApplied": false,
                "redactedFieldCount": 0,
                "redactedPaths": []
            },
            "integrity": {
                "artifactDigests": {},
                "payloadDigest": ZERO_HASH,
                "logicalDigest": ZERO_HASH,
                "eventDigest": ZERO_HASH,
                "durability": {
                    "state": "PENDING",
                    "durabilityClass": "GOVERNED",
                    "writerId": null,
                    "writerSeq": null,
                    "segmentId": null,
                    "prevSegmentHash": null
                }
            },
            "payload": { "z": 1, "a": [1, 2, 3] }
        });

        let mut env: CanonicalEvidenceEnvelope = serde_json::from_value(env_json).unwrap();
        env.integrity.payload_digest =
            sha256_hex(canonical_stringify(&env.payload).unwrap().as_bytes());
        env.integrity.logical_digest = compute_logical_idempotency_digest(&env).unwrap();
        env.integrity.event_digest = compute_event_integrity_digest(&env).unwrap();

        assert!(verify_envelope_integrity(&env).is_ok());

        env.payload = serde_json::json!({ "z": 2, "a": [1, 2, 3] });
        assert!(verify_envelope_integrity(&env).is_err());
    }

    #[test]
    fn js_golden_vectors_verify_bit_for_bit_in_rust() {
        let raw = include_str!("../../../../test/fixtures/evidence_golden_vectors.json");
        let vectors: Vec<CanonicalEvidenceEnvelope> = serde_json::from_str(raw).unwrap();
        assert_eq!(vectors.len(), 5);
        for env in &vectors {
            verify_envelope_integrity(env).expect("JS golden vector failed Rust verification");
        }
        assert_eq!(
            vectors[0].integrity.event_digest,
            "1ec310c15b658f4826e96f652a803859540f976480ecfff352e9ec8cd947a67a"
        );
        assert_eq!(
            vectors[1].integrity.event_digest,
            "c47a9ecf4e5b8d5a53be7a04ffcb32d306846b369a4a2acfa7ce8fa3539664c1"
        );
        assert_eq!(
            vectors[2].integrity.event_digest,
            "8d5f9f78e8f5b28745e31c2a60a61ecdb5724add5b9e7cbd720e21f02263791f"
        );
        assert_eq!(
            vectors[3].integrity.event_digest,
            "96a01d0bf7392b6423f9af03d199a8f2427e637f27146537bb4f15b4f4ba9f57"
        );
        assert_eq!(
            vectors[4].integrity.logical_digest,
            vectors[0].integrity.logical_digest
        );
        assert_ne!(
            vectors[4].integrity.event_digest,
            vectors[0].integrity.event_digest
        );
        assert_eq!(
            vectors[4].integrity.event_digest,
            "9b55ec59bdbd3c03e46a2361b8178b08b571c9e41fd6730aa0078e96974371cf"
        );
    }

    #[test]
    fn rejects_unsupported_versions_malformed_and_contradictory_authority() {
        let raw = include_str!("../../../../test/fixtures/evidence_golden_vectors.json");
        let vectors: Vec<CanonicalEvidenceEnvelope> = serde_json::from_str(raw).unwrap();

        let mut bad_ver = vectors[0].clone();
        bad_ver.schema_version = "99.0.0".to_string();
        assert!(verify_envelope_integrity(&bad_ver)
            .unwrap_err()
            .to_string()
            .contains("ERR_UNSUPPORTED_SCHEMA_VERSION"));

        let mut bad_ws = vectors[0].clone();
        bad_ws.workspace.workspace_id = "not-hex".to_string();
        assert!(verify_envelope_integrity(&bad_ws)
            .unwrap_err()
            .to_string()
            .contains("invalid workspaceId"));

        let mut bad_conf = vectors[0].clone();
        bad_conf.verification.reported_confidence = Some(1.5);
        assert!(verify_envelope_integrity(&bad_conf).is_err());

        let mut bad_auth = vectors[0].clone();
        bad_auth.execution.execution_mode = ExecutionMode::MockSimulated;
        bad_auth.execution.authoritative = true;
        assert!(verify_envelope_integrity(&bad_auth)
            .unwrap_err()
            .to_string()
            .contains("ERR_INVALID_AUTHORITY_INVARIANT"));

        let mut bad_tel = vectors[1].clone();
        bad_tel.producer.producer_kind = ProducerKind::Telemetry;
        bad_tel.evidence_class = EvidenceClass::Governed;
        assert!(verify_envelope_integrity(&bad_tel)
            .unwrap_err()
            .to_string()
            .contains("ERR_PRODUCER_UNAUTHORIZED"));
    }
}
