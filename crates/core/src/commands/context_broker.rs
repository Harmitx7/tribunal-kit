use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Serialize, Deserialize, Debug)]
pub struct MatchedRule {
    pub name: String,
    pub path: String,
    pub category: String,
    pub content: String,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct ContextBrokerResult {
    pub success: bool,
    pub repo_path: String,
    pub target_file: Option<String>,
    pub rules_matched: usize,
    pub skills_matched: usize,
    pub total_tokens_estimate: usize,
    pub rules: Vec<MatchedRule>,
    pub context_snapshot: String,
}

/// Perform fast native scanning of .agent rules, skills, and dependencies for a target file/topic
pub fn resolve_context(repo_path: &str, target_file: Option<&str>) -> Result<String> {
    let verified_repo = crate::commands::security::contain_cli_path(repo_path)?;
    resolve_context_verified(&verified_repo, repo_path, target_file)
}

pub fn resolve_context_in_root(
    workspace_root: &Path,
    repo_path: &str,
    target_file: Option<&str>,
) -> Result<String> {
    let verified_repo =
        crate::commands::security::contain_path_in_root(workspace_root, repo_path)?;
    resolve_context_verified(&verified_repo, repo_path, target_file)
}

fn resolve_context_verified(
    verified_repo: &Path,
    repo_path_label: &str,
    target_file: Option<&str>,
) -> Result<String> {
    if verified_repo.exists() && !verified_repo.is_dir() {
        anyhow::bail!("Repository path is not a directory: {repo_path_label}");
    }

    if let Some(tf) = target_file {
        let _verified_target = crate::commands::security::contain_path_in_root(verified_repo, tf)?;
    }

    let agent_dir = verified_repo.join(".agent");
    crate::commands::security::assert_no_symlink(&agent_dir)?;

    let mut rules = Vec::new();
    let mut skills_matched = 0;

    let target_ext =
        target_file.and_then(|tf| Path::new(tf).extension().and_then(|ext| ext.to_str()));

    // 1. Scan .agent/rules/
    let rules_dir = agent_dir.join("rules");
    crate::commands::security::assert_no_symlink(&rules_dir)?;
    if rules_dir.exists() && rules_dir.is_dir() {
        if let Ok(entries) = fs::read_dir(&rules_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                let is_non_symlink_file = fs::symlink_metadata(&path)
                    .map(|m| !m.file_type().is_symlink() && m.file_type().is_file())
                    .unwrap_or(false);
                if !is_non_symlink_file {
                    continue;
                }
                if crate::commands::security::assert_within_root(verified_repo, &path).is_err() {
                    continue;
                }
                if path.extension().and_then(|e| e.to_str()) == Some("md") {
                    let file_name = path
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .to_string();
                    if let Ok(content) = fs::read_to_string(&path) {
                        rules.push(MatchedRule {
                            name: file_name.clone(),
                            path: path.to_string_lossy().to_string(),
                            category: "rule".to_string(),
                            content,
                        });
                    }
                }
            }
        }
    }

    // 2. Count .agent/skills/ (skip symlinks)
    let skills_dir = agent_dir.join("skills");
    crate::commands::security::assert_no_symlink(&skills_dir)?;
    if skills_dir.exists() && skills_dir.is_dir() {
        if let Ok(entries) = fs::read_dir(&skills_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                let is_non_symlink_dir = fs::symlink_metadata(&path)
                    .map(|m| !m.file_type().is_symlink() && m.file_type().is_dir())
                    .unwrap_or(false);
                if is_non_symlink_dir
                    && crate::commands::security::assert_within_root(verified_repo, &path).is_ok()
                {
                    skills_matched += 1;
                }
            }
        }
    }

    // 3. Assemble compressed context snapshot
    let rules_matched = rules.len();
    let mut snapshot_lines = Vec::with_capacity(rules_matched * 16 + 4);
    snapshot_lines.push(format!(
        "# Context Snapshot for: {}",
        target_file.unwrap_or("Global Workspace")
    ));
    if let Some(ext) = target_ext {
        snapshot_lines.push(format!("Target Extension: .{ext}"));
    }
    snapshot_lines.push(format!("Active Governance Rules: {rules_matched}"));

    for rule in &rules {
        snapshot_lines.push(format!("--- Rule: {} ---", rule.name));
        // Include first 15 lines of each rule for token-efficient snapshot
        for line in rule.content.lines().take(15) {
            snapshot_lines.push(line.to_string());
        }
    }

    let context_snapshot = snapshot_lines.join("\n");
    let total_tokens_estimate = context_snapshot.len() / 4; // Approx 4 chars/token

    let result = ContextBrokerResult {
        success: true,
        repo_path: repo_path_label.to_string(),
        target_file: target_file.map(|s| s.to_string()),
        rules_matched,
        skills_matched,
        total_tokens_estimate,
        rules,
        context_snapshot,
    };

    Ok(serde_json::to_string(&result)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_resolve_context_empty_dir() {
        let temp_dir = std::env::temp_dir().join(format!("test_broker_empty_{}", std::process::id()));
        fs::create_dir_all(&temp_dir).unwrap();
        let res_str = resolve_context_in_root(&temp_dir, ".", Some("test.ts")).unwrap();
        let res: ContextBrokerResult = serde_json::from_str(&res_str).unwrap();

        assert!(res.success);
        assert_eq!(res.target_file, Some("test.ts".to_string()));
        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_resolve_context_with_rules_and_skills() {
        let temp_dir = std::env::temp_dir().join(format!("test_repo_{}", std::process::id()));
        let agent_dir = temp_dir.join(".agent");
        let rules_dir = agent_dir.join("rules");
        let skills_dir = agent_dir.join("skills");
        fs::create_dir_all(&rules_dir).unwrap();
        fs::create_dir_all(skills_dir.join("skill-1")).unwrap();
        fs::create_dir_all(skills_dir.join("skill-2")).unwrap();

        let rule_file = rules_dir.join("test_rule.md");
        fs::write(&rule_file, "# Test Rule\nRule content goes here.").unwrap();

        let res_str = resolve_context_in_root(&temp_dir, ".", Some("app.tsx")).unwrap();
        let res: ContextBrokerResult = serde_json::from_str(&res_str).unwrap();

        assert!(res.success);
        assert_eq!(res.rules_matched, 1);
        assert_eq!(res.skills_matched, 2);
        assert!(res.context_snapshot.contains("Test Rule"));
        assert_eq!(res.total_tokens_estimate, res.context_snapshot.len() / 4);

        let _ = fs::remove_dir_all(temp_dir);
    }

    #[test]
    fn test_resolve_context_rejects_traversal_and_escape() {
        let temp_dir =
            std::env::temp_dir().join(format!("test_broker_sec_{}", std::process::id()));
        fs::create_dir_all(&temp_dir).unwrap();

        let err_repo = resolve_context(temp_dir.to_str().unwrap(), None)
            .expect_err("Outside-workspace repo_path must fail closed");
        assert!(err_repo.to_string().contains("Path security violation"));

        let err_target = resolve_context_in_root(&temp_dir, ".", Some("../../etc/passwd"))
            .expect_err("target_file traversal must fail closed");
        assert!(err_target.to_string().contains("Path security violation"));

        let err_null = resolve_context_in_root(&temp_dir, ".", Some("a\0b.ts"))
            .expect_err("Null byte target_file must fail closed");
        assert!(err_null.to_string().contains("Null byte"));

        let _ = fs::remove_dir_all(&temp_dir);
    }
}
