use anyhow::Result;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

#[cfg(test)]
pub fn pollinate_skills(skills_dir: &str) -> Result<String> {
    pollinate_skills_with_dry_run(skills_dir, false)
}

pub fn pollinate_skills_with_dry_run(skills_dir: &str, dry_run: bool) -> Result<String> {
    let repo_root = match crate::commands::sdd::find_repo_root() {
        Ok(r) => r,
        Err(_) => std::env::current_dir().unwrap_or_else(|_| std::path::PathBuf::from(".")),
    };
    let skills_root = repo_root.join(".agent").join("skills");
    pollinate_skills_in_root(&skills_root, skills_dir, dry_run)
}

pub fn pollinate_skills_in_root(
    skills_root: &Path,
    skills_dir: &str,
    dry_run: bool,
) -> Result<String> {
    let verified_dir =
        crate::commands::security::assert_within_root(skills_root, Path::new(skills_dir))?;
    crate::commands::security::assert_no_symlink(&verified_dir)?;
    if !verified_dir.exists() || !verified_dir.is_dir() {
        anyhow::bail!("Skills directory not found: {skills_dir}");
    }

    // Map of domain -> list of traps
    let mut domain_traps: HashMap<String, HashSet<String>> = HashMap::new();
    let mut skill_files = Vec::new();

    // 1. Scan all SKILL.md files without following symlinks and skipping _deprecated
    let walker = walkdir::WalkDir::new(&verified_dir)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| !e.path_is_symlink() && e.file_name() != "_deprecated");

    for entry in walker.filter_map(|e| e.ok()) {
        if entry.file_type().is_file() && entry.file_name() == "SKILL.md" {
            let Ok(verified_file) =
                crate::commands::security::assert_within_root(&verified_dir, entry.path())
            else {
                continue;
            };
            if crate::commands::security::assert_no_symlink(&verified_file).is_err() {
                continue;
            }
            skill_files.push(verified_file.clone());

            if let Ok(content) = fs::read_to_string(&verified_file) {
                let domain =
                    extract_primary_domain(&content).unwrap_or_else(|| "global".to_string());

                let traps = extract_traps(&content);
                let pool = domain_traps.entry(domain).or_default();
                for trap in traps {
                    pool.insert(trap);
                }
            }
        }
    }

    let mut updated_count = 0;
    let mut reports = Vec::new();
    let mut pending_writes: Vec<(std::path::PathBuf, String, String, usize)> = Vec::new();

    // 2. Cross-pollinate traps back to skills in the same domain
    for path in skill_files {
        if let Ok(content) = fs::read_to_string(&path) {
            let domain = extract_primary_domain(&content).unwrap_or_else(|| "global".to_string());
            if let Some(domain_pool) = domain_traps.get(&domain) {
                let existing_traps = extract_traps(&content);

                // Find traps in the domain pool that are NOT in this skill
                let mut new_traps: Vec<&String> = domain_pool
                    .iter()
                    .filter(|t| !existing_traps.contains(*t))
                    .collect();

                if !new_traps.is_empty() {
                    new_traps.sort(); // Deterministic ordering
                    let mut updated_content = content.clone();

                    // Append to the file
                    if !updated_content.contains("## Epistemic Traps") {
                        if !updated_content.ends_with('\n') {
                            updated_content.push('\n');
                        }
                        updated_content.push_str("\n## Epistemic Traps\n\n");
                    } else if !updated_content.ends_with('\n') {
                        updated_content.push('\n');
                    }

                    for trap in new_traps.iter() {
                        updated_content.push_str(trap);
                        updated_content.push('\n');
                    }

                    let skill_name = path
                        .parent()
                        .and_then(|p| p.file_name())
                        .and_then(|n| n.to_str())
                        .unwrap_or("unknown")
                        .to_string();
                    pending_writes.push((path, updated_content, skill_name, new_traps.len()));
                }
            }
        }
    }

    if dry_run {
        for (_path, _updated_content, skill_name, count) in pending_writes {
            updated_count += 1;
            reports.push(format!(
                "[DRY RUN] Would pollinate {count} new traps into {skill_name}"
            ));
        }
    } else if !pending_writes.is_empty() {
        let lock_path = verified_dir.join(".pollinate.lock");
        let mut lock_guard = crate::commands::ownership_lock::acquire_ownership_lock(
            &lock_path,
            crate::commands::ownership_lock::DEFAULT_TTL_MS,
            crate::commands::ownership_lock::DEFAULT_WAIT_TIMEOUT_MS,
            "pollinate",
        )?;
        for (path, updated_content, skill_name, count) in pending_writes {
            if crate::commands::ownership_lock::write_file_atomic(
                &path,
                updated_content.as_bytes(),
                Some(&lock_guard),
            )
            .is_ok()
            {
                updated_count += 1;
                reports.push(format!("Pollinated {count} new traps into {skill_name}"));
            }
        }
        let _ = lock_guard.release();
    }

    let report_json = serde_json::json!({
        "success": true,
        "dry_run": dry_run,
        "domains_processed": domain_traps.len(),
        "skills_updated": updated_count,
        "reports": reports
    });

    Ok(serde_json::to_string_pretty(&report_json)?)
}

fn extract_primary_domain(content: &str) -> Option<String> {
    if !content.starts_with("---") {
        return None;
    }
    let end_idx = content[3..].find("\n---")?;
    let frontmatter = &content[3..3 + end_idx];

    for line in frontmatter.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("domain:") {
            return Some(rest.trim().trim_matches('"').trim_matches('\'').to_string());
        }
        if let Some(rest) = trimmed.strip_prefix("tags:") {
            // grab the first tag
            let tags_str = rest.trim().trim_start_matches('[').trim_end_matches(']');
            if let Some(first_tag) = tags_str.split(',').next() {
                let tag = first_tag.trim().trim_matches('"').trim_matches('\'');
                if !tag.is_empty() {
                    return Some(tag.to_string());
                }
            }
        }
    }
    None
}

fn extract_traps(content: &str) -> HashSet<String> {
    let mut traps = HashSet::new();
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.contains("// VERIFY") || trimmed.contains("❌") || trimmed.contains("✅") {
            traps.insert(trimmed.to_string());
        }
    }
    traps
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::security::test_support::{link_dir, TestDir};

    #[test]
    fn test_pollinate_skills_success() {
        let temp_dir = std::env::temp_dir().join(format!("pollinate_test_{}", std::process::id()));
        let skills_root = temp_dir.join(".agent").join("skills");
        let skill_a = skills_root.join("sql-master");
        let skill_b = skills_root.join("db-latency");
        fs::create_dir_all(&skill_a).unwrap();
        fs::create_dir_all(&skill_b).unwrap();

        let content_a = r#"---
domain: database
---
# SQL Master
## Traps
- ❌ Never string-interpolate SQL
"#;

        let content_b = r#"---
domain: database
---
# DB Latency
"#;

        fs::write(skill_a.join("SKILL.md"), content_a).unwrap();
        fs::write(skill_b.join("SKILL.md"), content_b).unwrap();

        // Dry run must NOT modify files or create lock
        let dry_json =
            pollinate_skills_in_root(&skills_root, skills_root.to_str().unwrap(), true).unwrap();
        let dry_res: serde_json::Value = serde_json::from_str(&dry_json).unwrap();
        assert_eq!(dry_res["dry_run"], true);
        assert_eq!(dry_res["skills_updated"], 1);
        assert!(!fs::read_to_string(skill_b.join("SKILL.md"))
            .unwrap()
            .contains("## Epistemic Traps"));

        // Actual run updates atomically with ownership lock
        let res_json =
            pollinate_skills_in_root(&skills_root, skills_root.to_str().unwrap(), false).unwrap();
        let res: serde_json::Value = serde_json::from_str(&res_json).unwrap();

        assert_eq!(res["success"], true);
        assert_eq!(res["skills_updated"], 1);

        let updated_b = fs::read_to_string(skill_b.join("SKILL.md")).unwrap();
        assert!(updated_b.contains("## Epistemic Traps"));
        assert!(updated_b.contains("Never string-interpolate SQL"));

        // Out-of-root directory must be rejected
        let err = pollinate_skills(std::env::temp_dir().to_str().unwrap())
            .expect_err("Outside .agent/skills dir must fail closed");
        assert!(err.to_string().contains("Path security violation"));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_pollinate_missing_dir() {
        let missing_root =
            std::env::temp_dir().join(format!("pollinate_missing_{}", std::process::id()));
        fs::create_dir_all(&missing_root).unwrap();
        let res = pollinate_skills_in_root(&missing_root, "non_existent_pollinate_dir_xyz", false);
        assert!(res.is_err());
        assert!(res
            .unwrap_err()
            .to_string()
            .contains("Skills directory not found"));
        let _ = fs::remove_dir_all(&missing_root);
    }

    fn write_skill(dir: &Path, body: &str) {
        fs::create_dir_all(dir).unwrap();
        fs::write(
            dir.join("SKILL.md"),
            format!("---\ndomain: database\n---\n# Skill\n{body}"),
        )
        .unwrap();
    }

    /// Regression for aliased temp roots, plus: only authorized skill files may change.
    #[test]
    fn pollinates_through_an_aliased_root_without_touching_links_or_deprecated() {
        let repo = TestDir::new("pollinate_alias");
        let outside = TestDir::new("pollinate_outside");
        let skills = repo.path().join("skills");
        write_skill(&skills.join("source"), "- ❌ B trap\n- ❌ A trap\n");
        write_skill(&skills.join("target"), "");
        write_skill(&skills.join("_deprecated").join("old"), "");
        write_skill(outside.path(), "- ❌ foreign trap\n");
        link_dir(outside.path(), &skills.join("linked"));
        let holder = TestDir::new("pollinate_alias_link");
        let alias = holder.path().join("repo");
        link_dir(repo.path(), &alias);
        let alias_skills = alias.join("skills");
        let read = |rel: &str| fs::read_to_string(skills.join(rel).join("SKILL.md")).unwrap();
        let before = (read("target"), read("_deprecated/old"), read("linked"));

        let run = |dry_run: bool| -> serde_json::Value {
            let out =
                pollinate_skills_in_root(&alias_skills, alias_skills.to_str().unwrap(), dry_run)
                    .unwrap();
            serde_json::from_str(&out).unwrap()
        };
        assert_eq!(run(true)["skills_updated"], 1);
        assert_eq!(read("target"), before.0, "dry run must not write");
        assert!(!skills.join(".pollinate.lock").exists());

        assert_eq!(run(false)["skills_updated"], 1);
        assert!(read("target").ends_with("## Epistemic Traps\n\n- ❌ A trap\n- ❌ B trap\n"));
        assert_eq!(read("_deprecated/old"), before.1);
        assert_eq!(read("linked"), before.2);
        assert!(!skills.join(".pollinate.lock").exists());
    }
}
