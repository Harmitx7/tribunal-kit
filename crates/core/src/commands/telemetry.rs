//! Dispatch Telemetry Collector for Tribunal Kit v10 — Sovereign Intelligence Drop 1
//!
//! Local-only event logging for every agent dispatch outcome.
//! Records events to `.tribunal/telemetry/dispatch.jsonl` (append-only JSONL).
//! Provides aggregation for per-agent performance statistics.
//! Zero network calls. Strictly local. Privacy-first.

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, Write};
use std::path::Path;

// ── Event Schema ────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct DispatchEvent {
    pub timestamp: String,
    pub agent_name: String,
    #[serde(default)]
    pub skills_loaded: Vec<String>,
    #[serde(default)]
    pub task_classification: String,
    #[serde(default)]
    pub impact_tier: u8,
    pub outcome: String,
    #[serde(default)]
    pub revision_count: u32,
    #[serde(default)]
    pub token_budget_used: u32,
    #[serde(default)]
    pub duration_ms: u64,
}

// ── Summary Schema ──────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct AgentStat {
    pub agent_name: String,
    pub dispatch_count: usize,
    pub success_rate: f64,
    pub avg_duration_ms: f64,
    pub avg_revisions: f64,
    pub total_tokens: u64,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct TelemetrySummary {
    pub success: bool,
    pub total_dispatches: usize,
    pub unique_agents: usize,
    pub avg_approval_rate: f64,
    pub avg_duration_ms: f64,
    pub agent_stats: Vec<AgentStat>,
    pub classification_breakdown: HashMap<String, usize>,
    pub outcome_breakdown: HashMap<String, usize>,
    pub tier_breakdown: HashMap<String, usize>,
}

// ── Telemetry Directory ─────────────────────────────────────────────────────

fn telemetry_paths(
    verified_repo: &Path,
) -> Result<(std::path::PathBuf, std::path::PathBuf, std::path::PathBuf)> {
    let tribunal_dir = verified_repo.join(".tribunal");
    crate::commands::security::assert_no_symlink(&tribunal_dir)?;
    let telemetry_dir = tribunal_dir.join("telemetry");
    crate::commands::security::assert_no_symlink(&telemetry_dir)?;
    crate::commands::security::assert_within_root(verified_repo, &telemetry_dir)?;
    let log_path = telemetry_dir.join("dispatch.jsonl");
    crate::commands::security::assert_no_symlink(&log_path)?;
    Ok((tribunal_dir, telemetry_dir, log_path))
}

// ── Record a Dispatch Event ─────────────────────────────────────────────────

use super::ownership_lock::{
    acquire_ownership_lock, write_file_atomic, DEFAULT_TTL_MS, DEFAULT_WAIT_TIMEOUT_MS,
};

pub fn record_dispatch(event_json: &str, repo_path: &str) -> Result<String> {
    let event: DispatchEvent =
        serde_json::from_str(event_json).with_context(|| "Failed to parse dispatch event JSON")?;
    let verified_repo = crate::commands::security::contain_cli_path(repo_path)?;
    record_dispatch_verified(&verified_repo, event)
}

#[cfg(test)]
pub fn record_dispatch_in_root(root: &Path, event_json: &str, repo_path: &str) -> Result<String> {
    let event: DispatchEvent =
        serde_json::from_str(event_json).with_context(|| "Failed to parse dispatch event JSON")?;
    let verified_repo = crate::commands::security::contain_path_in_root(root, repo_path)?;
    record_dispatch_verified(&verified_repo, event)
}

fn record_dispatch_verified(verified_repo: &Path, event: DispatchEvent) -> Result<String> {
    let (_tribunal_dir, telemetry_dir, log_path) = telemetry_paths(verified_repo)?;
    if !telemetry_dir.exists() {
        fs::create_dir_all(&telemetry_dir)
            .with_context(|| format!("Failed to create telemetry directory: {telemetry_dir:?}"))?;
    }
    crate::commands::security::assert_no_symlink(&telemetry_dir)?;
    crate::commands::security::assert_within_root(verified_repo, &log_path)?;
    crate::commands::security::assert_no_symlink(&log_path)?;

    let lock_path = telemetry_dir.join("dispatch.jsonl.lock");
    crate::commands::security::assert_no_symlink(&lock_path)?;
    let mut lock_guard = acquire_ownership_lock(
        &lock_path,
        DEFAULT_TTL_MS,
        DEFAULT_WAIT_TIMEOUT_MS,
        "telemetry-record",
    )?;

    // Re-check symlink status immediately before opening under lock
    crate::commands::security::assert_no_symlink(&log_path)?;

    // Append to JSONL log atomically under ownership lock with durability flush
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .with_context(|| format!("Failed to open dispatch log: {log_path:?}"))?;

    let line = serde_json::to_string(&event)?;
    writeln!(file, "{line}")?;
    file.sync_data()?;
    drop(file);
    lock_guard.release()?;

    let result = serde_json::json!({
        "success": true,
        "event_recorded": true,
        "agent": event.agent_name,
        "outcome": event.outcome,
        "log_path": log_path.display().to_string()
    });

    Ok(serde_json::to_string(&result)?)
}

// ── Summarize Telemetry ─────────────────────────────────────────────────────

pub fn summarize_telemetry(repo_path: &str) -> Result<String> {
    summarize_telemetry_with_write(repo_path, false)
}

pub fn summarize_telemetry_with_write(repo_path: &str, write: bool) -> Result<String> {
    let verified_repo = crate::commands::security::contain_cli_path(repo_path)?;
    summarize_telemetry_verified(&verified_repo, write)
}

#[cfg(test)]
pub fn summarize_telemetry_in_root(root: &Path, repo_path: &str) -> Result<String> {
    summarize_telemetry_in_root_with_write(root, repo_path, false)
}

#[cfg(test)]
pub fn summarize_telemetry_in_root_with_write(
    root: &Path,
    repo_path: &str,
    write: bool,
) -> Result<String> {
    let verified_repo = crate::commands::security::contain_path_in_root(root, repo_path)?;
    summarize_telemetry_verified(&verified_repo, write)
}

fn summarize_telemetry_verified(verified_repo: &Path, write: bool) -> Result<String> {
    let (_tribunal_dir, telemetry_dir, log_path) = telemetry_paths(verified_repo)?;

    if !log_path.exists() {
        let empty_summary = TelemetrySummary {
            success: true,
            total_dispatches: 0,
            unique_agents: 0,
            avg_approval_rate: 0.0,
            avg_duration_ms: 0.0,
            agent_stats: Vec::new(),
            classification_breakdown: HashMap::new(),
            outcome_breakdown: HashMap::new(),
            tier_breakdown: HashMap::new(),
        };
        return Ok(serde_json::to_string_pretty(&empty_summary)?);
    }

    crate::commands::security::assert_within_root(verified_repo, &log_path)?;
    let file = fs::File::open(&log_path)
        .with_context(|| format!("Failed to open dispatch log: {log_path:?}"))?;
    let reader = std::io::BufReader::new(file);

    let mut events: Vec<DispatchEvent> = Vec::new();
    let mut corrupt_lines: usize = 0;
    for line in reader.lines() {
        let line = line?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        match serde_json::from_str::<DispatchEvent>(trimmed) {
            Ok(event) => events.push(event),
            Err(_) => {
                corrupt_lines += 1;
            }
        }
    }
    if corrupt_lines > 0 {
        eprintln!(
            "⚠ Telemetry warning: skipped {} corrupt JSONL line(s) in {}",
            corrupt_lines,
            log_path.display()
        );
    }

    let total_dispatches = events.len();
    if total_dispatches == 0 {
        let empty_summary = TelemetrySummary {
            success: true,
            total_dispatches: 0,
            unique_agents: 0,
            avg_approval_rate: 0.0,
            avg_duration_ms: 0.0,
            agent_stats: Vec::new(),
            classification_breakdown: HashMap::new(),
            outcome_breakdown: HashMap::new(),
            tier_breakdown: HashMap::new(),
        };
        return Ok(serde_json::to_string_pretty(&empty_summary)?);
    }

    // Per-agent aggregation
    let mut agent_data: HashMap<String, Vec<&DispatchEvent>> = HashMap::new();
    let mut classification_breakdown: HashMap<String, usize> = HashMap::new();
    let mut outcome_breakdown: HashMap<String, usize> = HashMap::new();
    let mut tier_breakdown: HashMap<String, usize> = HashMap::new();

    for event in &events {
        agent_data
            .entry(event.agent_name.clone())
            .or_default()
            .push(event);
        *classification_breakdown
            .entry(event.task_classification.clone())
            .or_insert(0) += 1;
        *outcome_breakdown.entry(event.outcome.clone()).or_insert(0) += 1;
        *tier_breakdown
            .entry(format!("tier_{}", event.impact_tier))
            .or_insert(0) += 1;
    }

    let mut agent_stats: Vec<AgentStat> = Vec::new();
    let mut total_success = 0usize;
    let mut total_duration = 0u64;

    for (agent_name, agent_events) in &agent_data {
        let count = agent_events.len();
        let successes = agent_events
            .iter()
            .filter(|e| e.outcome == "COMPLETE")
            .count();
        let success_rate = successes as f64 / count as f64;
        let avg_dur = agent_events.iter().map(|e| e.duration_ms).sum::<u64>() as f64 / count as f64;
        let avg_rev = agent_events
            .iter()
            .map(|e| e.revision_count as f64)
            .sum::<f64>()
            / count as f64;
        let total_tokens = agent_events
            .iter()
            .map(|e| e.token_budget_used as u64)
            .sum::<u64>();

        total_success += successes;
        total_duration += agent_events.iter().map(|e| e.duration_ms).sum::<u64>();

        agent_stats.push(AgentStat {
            agent_name: agent_name.clone(),
            dispatch_count: count,
            success_rate,
            avg_duration_ms: avg_dur,
            avg_revisions: avg_rev,
            total_tokens,
        });
    }

    // Sort by dispatch count descending
    agent_stats.sort_by_key(|b| std::cmp::Reverse(b.dispatch_count));

    let avg_approval_rate = total_success as f64 / total_dispatches as f64;
    let avg_duration_ms = total_duration as f64 / total_dispatches as f64;

    let summary = TelemetrySummary {
        success: true,
        total_dispatches,
        unique_agents: agent_data.len(),
        avg_approval_rate,
        avg_duration_ms,
        agent_stats,
        classification_breakdown,
        outcome_breakdown,
        tier_breakdown,
    };

    let summary_json = serde_json::to_string_pretty(&summary)?;

    // Only persist summary.json when explicitly requested, under OwnershipLock
    if write {
        if !telemetry_dir.exists() {
            fs::create_dir_all(&telemetry_dir).with_context(|| {
                format!("Failed to create telemetry directory: {telemetry_dir:?}")
            })?;
        }
        crate::commands::security::assert_no_symlink(&telemetry_dir)?;
        let summary_path =
            crate::commands::security::contain_path_in_root(&telemetry_dir, "summary.json")?;
        let lock_path = telemetry_dir.join("summary.json.lock");
        crate::commands::security::assert_no_symlink(&lock_path)?;
        let mut lock_guard = acquire_ownership_lock(
            &lock_path,
            DEFAULT_TTL_MS,
            DEFAULT_WAIT_TIMEOUT_MS,
            "telemetry-summary",
        )?;
        write_file_atomic(&summary_path, summary_json.as_bytes(), Some(&lock_guard))?;
        lock_guard.release()?;
    }

    Ok(summary_json)
}

// ── Tests ───────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_event(agent: &str, outcome: &str, duration: u64) -> String {
        serde_json::json!({
            "timestamp": "2026-09-15T18:00:00Z",
            "agent_name": agent,
            "skills_loaded": ["react-specialist"],
            "task_classification": "BUILD",
            "impact_tier": 2,
            "outcome": outcome,
            "revision_count": 0,
            "token_budget_used": 1500,
            "duration_ms": duration
        })
        .to_string()
    }

    #[test]
    fn test_record_and_summarize() {
        let temp_dir = std::env::temp_dir().join(format!("telemetry_test_{}", std::process::id()));
        fs::create_dir_all(&temp_dir).unwrap();

        // Record 5 events
        record_dispatch_in_root(
            &temp_dir,
            &sample_event("frontend-specialist", "COMPLETE", 1200),
            ".",
        )
        .unwrap();
        record_dispatch_in_root(
            &temp_dir,
            &sample_event("frontend-specialist", "COMPLETE", 800),
            ".",
        )
        .unwrap();
        record_dispatch_in_root(
            &temp_dir,
            &sample_event("backend-specialist", "COMPLETE", 600),
            ".",
        )
        .unwrap();
        record_dispatch_in_root(
            &temp_dir,
            &sample_event("backend-specialist", "ERROR", 2000),
            ".",
        )
        .unwrap();
        record_dispatch_in_root(
            &temp_dir,
            &sample_event("security-auditor", "COMPLETE", 3000),
            ".",
        )
        .unwrap();

        // Default read-only summarize MUST NOT write summary.json
        let result = summarize_telemetry_in_root(&temp_dir, ".").unwrap();
        let summary: TelemetrySummary = serde_json::from_str(&result).unwrap();

        assert!(summary.success);
        assert_eq!(summary.total_dispatches, 5);
        assert_eq!(summary.unique_agents, 3);
        assert!(summary.avg_approval_rate > 0.7); // 4/5 = 0.8
        assert!(
            !temp_dir.join(".tribunal/telemetry/summary.json").exists(),
            "Read-only telemetry summary must NOT write summary.json by default"
        );

        // Check agent stats
        let frontend_stat = summary
            .agent_stats
            .iter()
            .find(|s| s.agent_name == "frontend-specialist")
            .unwrap();
        assert_eq!(frontend_stat.dispatch_count, 2);
        assert!((frontend_stat.success_rate - 1.0).abs() < 0.001);

        let backend_stat = summary
            .agent_stats
            .iter()
            .find(|s| s.agent_name == "backend-specialist")
            .unwrap();
        assert_eq!(backend_stat.dispatch_count, 2);
        assert!((backend_stat.success_rate - 0.5).abs() < 0.001);

        // Explicit write=true writes summary.json atomically under OwnershipLock and cleans up lock
        summarize_telemetry_in_root_with_write(&temp_dir, ".", true).unwrap();
        assert!(temp_dir.join(".tribunal/telemetry/summary.json").exists());
        assert!(!temp_dir
            .join(".tribunal/telemetry/summary.json.lock")
            .exists());

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_empty_telemetry() {
        let temp_dir = std::env::temp_dir().join(format!("telemetry_empty_{}", std::process::id()));
        fs::create_dir_all(&temp_dir).unwrap();

        let result = summarize_telemetry_in_root(&temp_dir, ".").unwrap();
        let summary: TelemetrySummary = serde_json::from_str(&result).unwrap();

        assert!(summary.success);
        assert_eq!(summary.total_dispatches, 0);
        assert_eq!(summary.unique_agents, 0);
        assert!(
            !temp_dir.join(".tribunal").exists(),
            "Read-only summarize on empty repo must NOT create .tribunal/telemetry"
        );

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_malformed_event_json() {
        let result = record_dispatch("not valid json", ".");
        assert!(result.is_err());
    }

    #[test]
    fn test_telemetry_rejects_escape_and_symlink() {
        let temp_dir = std::env::temp_dir().join(format!("telemetry_sec_{}", std::process::id()));
        fs::create_dir_all(&temp_dir).unwrap();

        assert!(record_dispatch(
            &sample_event("a", "COMPLETE", 10),
            temp_dir.to_str().unwrap()
        )
        .is_err());
        assert!(record_dispatch_in_root(
            &temp_dir,
            &sample_event("a", "COMPLETE", 10),
            "../outside"
        )
        .is_err());
        assert!(summarize_telemetry(temp_dir.to_str().unwrap()).is_err());
        assert!(summarize_telemetry_in_root(&temp_dir, "../outside").is_err());

        let _ = fs::remove_dir_all(&temp_dir);
    }
}
