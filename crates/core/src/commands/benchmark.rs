use anyhow::{Context, Result};
use owo_colors::OwoColorize;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::Path;

#[derive(Serialize, Deserialize, Debug)]
pub struct BenchmarkReport {
    pub timestamp: String,
    pub token_efficiency: Option<f64>,
    pub avg_fitness_score: f64,
    pub telemetry_success_rate: Option<f64>,
    pub total_skills_evaluated: usize,
    pub total_dispatches: usize,
    pub simulated: bool,
    pub measurements_status: String,
    pub integrity_hash: String,
}

#[derive(Serialize)]
struct BenchmarkCanonicalPayload<'a> {
    timestamp: &'a str,
    token_efficiency: Option<f64>,
    avg_fitness_score: f64,
    telemetry_success_rate: Option<f64>,
    total_skills_evaluated: usize,
    total_dispatches: usize,
    simulated: bool,
    measurements_status: &'a str,
}

pub fn compute_integrity_hash(report: &BenchmarkReport) -> Result<String> {
    let payload = BenchmarkCanonicalPayload {
        timestamp: &report.timestamp,
        token_efficiency: report.token_efficiency,
        avg_fitness_score: report.avg_fitness_score,
        telemetry_success_rate: report.telemetry_success_rate,
        total_skills_evaluated: report.total_skills_evaluated,
        total_dispatches: report.total_dispatches,
        simulated: report.simulated,
        measurements_status: &report.measurements_status,
    };
    let canonical_json = serde_json::to_string(&payload)?;
    let mut hasher = Sha256::new();
    hasher.update(canonical_json.as_bytes());
    Ok(hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>())
}

#[cfg(test)]
pub fn run_benchmark(skills_dir: &str, repo_path: &str, publish: bool) -> Result<String> {
    run_benchmark_with_options(skills_dir, repo_path, publish, false)
}

pub fn run_benchmark_with_options(
    skills_dir: &str,
    repo_path: &str,
    publish: bool,
    quiet: bool,
) -> Result<String> {
    let verified_skills = crate::commands::security::contain_cli_path(skills_dir)?;
    let verified_repo = crate::commands::security::contain_cli_path(repo_path)?;
    run_benchmark_verified(&verified_skills, skills_dir, &verified_repo, publish, quiet)
}

#[cfg(test)]
pub fn run_benchmark_in_root(
    root: &Path,
    skills_dir: &str,
    repo_path: &str,
    publish: bool,
) -> Result<String> {
    run_benchmark_in_root_with_options(root, skills_dir, repo_path, publish, false)
}

#[cfg(test)]
pub fn run_benchmark_in_root_with_options(
    root: &Path,
    skills_dir: &str,
    repo_path: &str,
    publish: bool,
    quiet: bool,
) -> Result<String> {
    let verified_skills = crate::commands::security::contain_path_in_root(root, skills_dir)?;
    let verified_repo = crate::commands::security::contain_path_in_root(root, repo_path)?;
    run_benchmark_verified(&verified_skills, skills_dir, &verified_repo, publish, quiet)
}

fn run_benchmark_verified(
    verified_skills: &Path,
    skills_display: &str,
    verified_repo: &Path,
    publish: bool,
    quiet: bool,
) -> Result<String> {
    // 1. Evaluate Fitness in memory (never write .tribunal/fitness/* unless --publish)
    let fitness_summary = if publish {
        let json = crate::commands::fitness_scorer::score_all_skills_in_root(
            verified_repo,
            verified_skills.to_str().unwrap_or(skills_display),
            ".",
        )
        .context("Failed to run fitness scorer for benchmark")?;
        serde_json::from_str::<crate::commands::fitness_scorer::FitnessSummary>(&json)?
    } else {
        crate::commands::fitness_scorer::compute_fitness_summary_in_root(verified_skills, ".")
            .context("Failed to compute fitness summary for benchmark")?
    };

    // 2. Evaluate Telemetry safely (read-only, no directory creation, no symlinks)
    let tribunal_dir = verified_repo.join(".tribunal");
    crate::commands::security::assert_no_symlink(&tribunal_dir)?;
    let telemetry_dir = tribunal_dir.join("telemetry");
    crate::commands::security::assert_no_symlink(&telemetry_dir)?;
    let telemetry_path = telemetry_dir.join("dispatch.jsonl");
    crate::commands::security::assert_no_symlink(&telemetry_path)?;

    let mut total_dispatches = 0usize;
    let mut successful_dispatches = 0usize;

    if telemetry_path.exists() {
        crate::commands::security::assert_within_root(verified_repo, &telemetry_path)?;
        let content = fs::read_to_string(&telemetry_path)?;
        for line in content.lines() {
            if line.trim().is_empty() {
                continue;
            }
            total_dispatches += 1;
            if let Ok(event) = serde_json::from_str::<serde_json::Value>(line) {
                if let Some(outcome) = event.get("outcome").and_then(|v| v.as_str()) {
                    if outcome == "COMPLETE" {
                        successful_dispatches += 1;
                    }
                }
            }
        }
    }

    let telemetry_success_rate = if total_dispatches > 0 {
        Some((successful_dispatches as f64 / total_dispatches as f64) * 100.0)
    } else {
        None
    };

    // Never simulate token_efficiency when real baseline/actual token tracking is absent
    let token_efficiency: Option<f64> = None;
    let measurements_status = if total_dispatches == 0 {
        "UNMEASURED".to_string()
    } else {
        "PARTIAL".to_string()
    };

    let mut report = BenchmarkReport {
        timestamp: chrono::Utc::now().to_rfc3339(),
        token_efficiency,
        avg_fitness_score: fitness_summary.average_fitness,
        telemetry_success_rate,
        total_skills_evaluated: fitness_summary.total_skills,
        total_dispatches,
        simulated: false,
        measurements_status,
        integrity_hash: String::new(),
    };

    report.integrity_hash = compute_integrity_hash(&report)?;
    let out_json = serde_json::to_string_pretty(&report)?;

    if publish {
        let benchmarks_dir = tribunal_dir.join("benchmarks");
        crate::commands::security::assert_no_symlink(&benchmarks_dir)?;
        crate::commands::security::assert_within_root(verified_repo, &benchmarks_dir)?;
        fs::create_dir_all(&benchmarks_dir)?;
        crate::commands::security::assert_no_symlink(&benchmarks_dir)?;

        let file_name = format!("benchmark-{}.json", report.integrity_hash);
        let pub_path =
            crate::commands::security::contain_path_in_root(&benchmarks_dir, &file_name)?;
        let lock_path = benchmarks_dir.join(".benchmark.lock");
        crate::commands::security::assert_no_symlink(&lock_path)?;
        let mut lock_guard = crate::commands::ownership_lock::acquire_ownership_lock(
            &lock_path,
            crate::commands::ownership_lock::DEFAULT_TTL_MS,
            crate::commands::ownership_lock::DEFAULT_WAIT_TIMEOUT_MS,
            "benchmark",
        )?;
        crate::commands::ownership_lock::write_file_atomic(
            &pub_path,
            out_json.as_bytes(),
            Some(&lock_guard),
        )?;
        lock_guard.release()?;

        if !quiet {
            println!(
                "{}",
                format!("✅ Benchmark published to .tribunal/benchmarks/{file_name}")
                    .bright_green()
            );
            println!("Integrity Hash: {}", report.integrity_hash.bright_yellow());
        }
    }

    Ok(out_json)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_run_benchmark_publish_and_hash() {
        let temp_dir = std::env::temp_dir().join(format!("benchmark_test_{}", std::process::id()));
        let skills_dir = temp_dir.join("skills");
        let skill1 = skills_dir.join("test-skill");
        fs::create_dir_all(&skill1).unwrap();

        let md = r#"---
name: test-skill
routing:
  domain: general
---
# Test Skill
"#;
        fs::write(skill1.join("SKILL.md"), md).unwrap();

        // 1. Without publish: NO .tribunal/fitness or .tribunal/benchmarks, NO simulated 0.85 or 100.0
        let res1_str = run_benchmark_in_root(&temp_dir, "skills", ".", false).unwrap();
        let report1: BenchmarkReport = serde_json::from_str(&res1_str).unwrap();
        assert!(!report1.integrity_hash.is_empty());
        assert_eq!(report1.total_skills_evaluated, 1);
        assert_eq!(report1.total_dispatches, 0);
        assert_eq!(report1.token_efficiency, None);
        assert_eq!(report1.telemetry_success_rate, None);
        assert!(!report1.simulated);
        assert_eq!(report1.measurements_status, "UNMEASURED");
        assert_eq!(
            compute_integrity_hash(&report1).unwrap(),
            report1.integrity_hash,
            "Integrity hash must match canonical unhashed payload"
        );
        assert!(!temp_dir.join(".tribunal").exists());

        // 2. With publish: writes atomically under OwnershipLock
        let res2_str = run_benchmark_in_root(&temp_dir, "skills", ".", true).unwrap();
        let report2: BenchmarkReport = serde_json::from_str(&res2_str).unwrap();
        let pub_file = temp_dir
            .join(".tribunal")
            .join("benchmarks")
            .join(format!("benchmark-{}.json", report2.integrity_hash));
        assert!(pub_file.exists());
        assert!(!temp_dir
            .join(".tribunal/benchmarks/.benchmark.lock")
            .exists());

        // 3. Verify telemetry measured rate when dispatches exist
        let tel_dir = temp_dir.join(".tribunal").join("telemetry");
        fs::create_dir_all(&tel_dir).unwrap();
        fs::write(
            tel_dir.join("dispatch.jsonl"),
            "{\"outcome\":\"COMPLETE\"}\n{\"outcome\":\"FAILED\"}\n",
        )
        .unwrap();
        let res3_str = run_benchmark_in_root(&temp_dir, "skills", ".", false).unwrap();
        let report3: BenchmarkReport = serde_json::from_str(&res3_str).unwrap();
        assert_eq!(report3.total_dispatches, 2);
        assert!((report3.telemetry_success_rate.unwrap() - 50.0).abs() < 0.001);
        assert_eq!(report3.token_efficiency, None);
        assert!(!report3.simulated);
        assert_eq!(report3.measurements_status, "PARTIAL");

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_benchmark_rejects_escape() {
        let temp_dir = std::env::temp_dir().join(format!("benchmark_sec_{}", std::process::id()));
        fs::create_dir_all(&temp_dir).unwrap();

        assert!(run_benchmark(
            temp_dir.to_str().unwrap(),
            temp_dir.to_str().unwrap(),
            false
        )
        .is_err());
        assert!(run_benchmark_in_root(&temp_dir, "../outside", ".", false).is_err());
        assert!(run_benchmark_in_root(&temp_dir, "skills", "../outside", false).is_err());

        let _ = fs::remove_dir_all(&temp_dir);
    }
}
