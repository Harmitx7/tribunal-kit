use anyhow::{anyhow, Context, Result};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

/// Find repository root by checking git rev-parse or walking up looking for .git
pub fn find_repo_root() -> Result<PathBuf> {
    if let Ok(output) = Command::new("git")
        .args(["rev-parse", "--show-toplevel"])
        .output()
    {
        if output.status.success() {
            let path_str = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !path_str.is_empty() {
                return Ok(PathBuf::from(path_str));
            }
        }
    }

    let current = std::env::current_dir().context("Failed to get current directory")?;
    let mut dir = current.as_path();
    loop {
        if dir.join(".git").exists() {
            return Ok(dir.to_path_buf());
        }
        match dir.parent() {
            Some(parent) => dir = parent,
            None => break,
        }
    }

    Ok(current)
}

/// Ensure and resolve the plan-scoped SDD workspace directory:
/// `<repo-root>/.tribunal/sdd/<plan-slug>/`
pub fn sdd_workspace(plan_file: &str) -> Result<PathBuf> {
    let repo_root = find_repo_root()?;
    sdd_workspace_in_root(&repo_root, plan_file)
}

fn sdd_workspace_in_root(repo_root: &Path, plan_file: &str) -> Result<PathBuf> {
    let plan_path = crate::commands::security::assert_within_root(repo_root, Path::new(plan_file))?;
    if !plan_path.exists() {
        return Err(anyhow!("No such plan file: {plan_file}"));
    }

    let file_stem = plan_path
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or_else(|| anyhow!("Cannot derive workspace name from: {plan_file}"))?;
    if file_stem.is_empty()
        || file_stem == "."
        || file_stem == ".."
        || file_stem.contains('/')
        || file_stem.contains('\\')
    {
        return Err(anyhow!("Invalid workspace name derived from: {plan_file}"));
    }

    // Rejects links at every level, so neither `.tribunal` nor `sdd` can redirect output.
    let base = crate::commands::security::contain_path_in_root(repo_root, ".tribunal/sdd")?;
    let workspace = crate::commands::security::assert_within_root(&base, &base.join(file_stem))?;

    fs::create_dir_all(&workspace)
        .with_context(|| format!("Failed to create workspace at {workspace:?}"))?;

    // Self-ignoring gitignore in .tribunal/sdd so plans never leak to git status
    let gitignore_path = base.join(".gitignore");
    if !gitignore_path.exists() {
        let _ = crate::commands::ownership_lock::write_file_atomic(&gitignore_path, b"*\n", None);
    }

    Ok(workspace)
}

fn is_matching_task_heading(heading_text: &str, task_num: u32) -> bool {
    let prefix = format!("task {task_num}");
    let lower = heading_text.to_lowercase();
    if lower == prefix {
        return true;
    }
    if let Some(rest) = lower.strip_prefix(&prefix) {
        if let Some(first_char) = rest.chars().next() {
            return !first_char.is_ascii_digit();
        }
        return true;
    }
    false
}

fn resolve_safe_out_file_in_root(repo_root: &Path, out_file: &str) -> Result<PathBuf> {
    let target = Path::new(out_file);
    let resolved = crate::commands::security::assert_within_root(repo_root, target)?;
    if resolved.is_dir() {
        return Err(anyhow!(
            "Path security violation: Output target cannot be a directory: {out_file}"
        ));
    }
    crate::commands::security::assert_no_symlink(&resolved)?;
    Ok(resolved)
}

/// Extract task brief out-of-band to prevent coordinator context saturation
pub fn sdd_brief(plan_file: &str, task_num: u32, out_file: Option<&str>) -> Result<PathBuf> {
    let repo_root = find_repo_root()?;
    sdd_brief_in_root(&repo_root, plan_file, task_num, out_file)
}

fn sdd_brief_in_root(
    repo_root: &Path,
    plan_file: &str,
    task_num: u32,
    out_file: Option<&str>,
) -> Result<PathBuf> {
    let plan_path = crate::commands::security::assert_within_root(repo_root, Path::new(plan_file))?;
    if !plan_path.exists() {
        return Err(anyhow!("Plan file not found: {plan_file}"));
    }

    let content = fs::read_to_string(&plan_path)
        .with_context(|| format!("Failed to read plan file: {plan_file}"))?;

    let target_out = match out_file {
        Some(path) => resolve_safe_out_file_in_root(repo_root, path)?,
        None => {
            let ws = sdd_workspace_in_root(repo_root, plan_file)?;
            ws.join(format!("task-{task_num}-brief.md"))
        }
    };

    let mut in_target_task = false;
    let mut in_code_block = false;
    let mut extracted_lines = Vec::new();

    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("```") {
            in_code_block = !in_code_block;
        }

        if !in_code_block && trimmed.starts_with('#') {
            // Check header level and heading text
            let heading_text = trimmed.trim_start_matches('#').trim();
            if is_matching_task_heading(heading_text, task_num) {
                in_target_task = true;
                extracted_lines.push(line);
                continue;
            } else if in_target_task && heading_text.to_lowercase().starts_with("task ") {
                // Next task reached
                break;
            }
        }

        if in_target_task {
            extracted_lines.push(line);
        }
    }

    if extracted_lines.is_empty() {
        return Err(anyhow!(
            "Task {task_num} not found in {plan_file} (no heading matching 'Task {task_num}')"
        ));
    }

    let brief_content = extracted_lines.join("\n") + "\n";
    crate::commands::ownership_lock::write_file_atomic(&target_out, brief_content.as_bytes(), None)
        .with_context(|| format!("Failed to write task brief to {target_out:?}"))?;

    Ok(target_out)
}

/// Initialize per-task working scratchpad in the plan-scoped workspace or safe out path
pub fn sdd_scratchpad(plan_file: &str, task_num: u32, out_file: Option<&str>) -> Result<PathBuf> {
    let repo_root = find_repo_root()?;
    sdd_scratchpad_in_root(&repo_root, plan_file, task_num, out_file)
}

fn sdd_scratchpad_in_root(
    repo_root: &Path,
    plan_file: &str,
    task_num: u32,
    out_file: Option<&str>,
) -> Result<PathBuf> {
    let target_out = match out_file {
        Some(path) => resolve_safe_out_file_in_root(repo_root, path)?,
        None => {
            let ws = sdd_workspace_in_root(repo_root, plan_file)?;
            ws.join(format!("task-{task_num}-scratchpad.md"))
        }
    };

    if !target_out.exists() {
        let initial = format!(
            "# Scratchpad - Task {task_num}\n\n## 1. Goal\n\n## 2. Execution Plan\n\n## 3. Current Context\n\n## 4. Attempt Log\n"
        );
        crate::commands::ownership_lock::write_file_atomic(&target_out, initial.as_bytes(), None)
            .with_context(|| format!("Failed to write scratchpad to {target_out:?}"))?;
    }

    Ok(target_out)
}

/// Generate out-of-band diff review package for Tribunal reviewer waves
pub fn sdd_diff(
    plan_file: &str,
    base: &str,
    head: &str,
    out_file: Option<&str>,
) -> Result<PathBuf> {
    let repo_root = find_repo_root()?;
    sdd_diff_in_root(&repo_root, plan_file, base, head, out_file)
}

fn sdd_diff_in_root(
    repo_root: &Path,
    plan_file: &str,
    base: &str,
    head: &str,
    out_file: Option<&str>,
) -> Result<PathBuf> {
    crate::commands::security::validate_git_revision(base, "BASE")?;
    crate::commands::security::validate_git_revision(head, "HEAD")?;

    let target_out = match out_file {
        Some(path) => resolve_safe_out_file_in_root(repo_root, path)?,
        None => {
            let ws = sdd_workspace_in_root(repo_root, plan_file)?;
            let short_base = if base.len() > 7 { &base[..7] } else { base };
            let short_head = if head.len() > 7 { &head[..7] } else { head };
            ws.join(format!("review-{short_base}..{short_head}.diff"))
        }
    };

    // Verify revisions exist using -- to prevent option injection
    let verify_base = Command::new("git")
        .args([
            "rev-parse",
            "--verify",
            "--quiet",
            "--",
            &format!("{base}^{{commit}}"),
        ])
        .output()
        .context("Failed to run git rev-parse for base")?;
    if !verify_base.status.success() {
        return Err(anyhow!("Invalid BASE git revision: {base}"));
    }

    let verify_head = Command::new("git")
        .args([
            "rev-parse",
            "--verify",
            "--quiet",
            "--",
            &format!("{head}^{{commit}}"),
        ])
        .output()
        .context("Failed to run git rev-parse for head")?;
    if !verify_head.status.success() {
        return Err(anyhow!("Invalid HEAD git revision: {head}"));
    }

    // git log --oneline -- base..head
    let range = format!("{base}..{head}");
    let log_out = Command::new("git")
        .args(["log", "--oneline", "--", &range])
        .output()
        .context("Failed to run git log")?;
    let log_str = String::from_utf8_lossy(&log_out.stdout);

    // git diff --stat -- base..head
    let stat_out = Command::new("git")
        .args(["diff", "--stat", "--", &range])
        .output()
        .context("Failed to run git diff --stat")?;
    let stat_str = String::from_utf8_lossy(&stat_out.stdout);

    // git diff -U10 -- base..head
    let diff_out = Command::new("git")
        .args(["diff", "-U10", "--", &range])
        .output()
        .context("Failed to run git diff -U10")?;
    let diff_str = String::from_utf8_lossy(&diff_out.stdout);

    let package = format!(
        "# Review package: {base}..{head}\n\n## Commits\n{log_str}\n\n## Files changed\n{stat_str}\n\n## Diff\n{diff_str}\n"
    );

    if let Some(parent) = target_out.parent() {
        let _ = fs::create_dir_all(parent);
    }

    crate::commands::ownership_lock::write_file_atomic(&target_out, package.as_bytes(), None)
        .with_context(|| format!("Failed to write review package to {target_out:?}"))?;

    Ok(target_out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::security::test_support::{link_dir, TestDir};
    use std::io::Write;

    #[test]
    fn test_sdd_brief_extraction() {
        let test_dir = TestDir::new("sdd_brief");
        let temp_dir = test_dir.path();
        let plan_file = temp_dir.join("sample-plan.md");

        let content = r#"# Sample Plan

### Task 1: Initialize Database
**Files:**
- Create: src/db.ts
- [ ] Step 1: Write test

### Task 2: Implement User API
**Files:**
- Create: src/api.ts
- [ ] Step 1: Write API test

### Task 10: Deploy Production Infrastructure
**Files:**
- Create: deploy.tf
- [ ] Step 1: Run terraform

### Task 3: Final Verification
- [ ] Step 1: Run tests
"#;

        let mut f = fs::File::create(&plan_file).unwrap();
        f.write_all(content.as_bytes()).unwrap();

        let out_file = temp_dir.join("task-2-brief.md");
        let result = sdd_brief_in_root(
            temp_dir,
            plan_file.to_str().unwrap(),
            2,
            Some(out_file.to_str().unwrap()),
        )
        .unwrap();

        assert!(result.exists());
        let brief = fs::read_to_string(result).unwrap();
        assert!(brief.contains("Task 2: Implement User API"));
        assert!(!brief.contains("Task 1: Initialize Database"));
        assert!(!brief.contains("Task 10: Deploy Production Infrastructure"));
        assert!(!brief.contains("Task 3: Final Verification"));

        // Verify Task 1 does NOT match Task 10
        let out_file_1 = temp_dir.join("task-1-brief.md");
        let result_1 = sdd_brief_in_root(
            temp_dir,
            plan_file.to_str().unwrap(),
            1,
            Some(out_file_1.to_str().unwrap()),
        )
        .unwrap();
        let brief_1 = fs::read_to_string(result_1).unwrap();
        assert!(brief_1.contains("Task 1: Initialize Database"));
        assert!(!brief_1.contains("Task 10: Deploy Production Infrastructure"));

        // Verify Task 10 extracts cleanly
        let out_file_10 = temp_dir.join("task-10-brief.md");
        let result_10 = sdd_brief_in_root(
            temp_dir,
            plan_file.to_str().unwrap(),
            10,
            Some(out_file_10.to_str().unwrap()),
        )
        .unwrap();
        let brief_10 = fs::read_to_string(result_10).unwrap();
        assert!(brief_10.contains("Task 10: Deploy Production Infrastructure"));
        assert!(!brief_10.contains("Task 1: Initialize Database"));
    }

    #[test]
    fn test_sdd_scratchpad_and_out_of_repo_plan_dir_rejection() {
        let test_dir = TestDir::new("sdd_scratch");
        let temp_dir = test_dir.path();
        let plan_file = temp_dir.join("sample-plan.md");
        fs::write(&plan_file, "# Plan\n### Task 1: Demo\n").unwrap();

        // Scratchpad creation inside root succeeds
        let sp = sdd_scratchpad_in_root(temp_dir, plan_file.to_str().unwrap(), 1, None).unwrap();
        assert!(sp.exists());
        assert!(fs::read_to_string(&sp)
            .unwrap()
            .contains("# Scratchpad - Task 1"));

        // Public sdd_brief must reject out-of-repo plan_dir even when out_file sits next to plan_file
        let outside_out = temp_dir.join("outside-brief.md");
        let err = sdd_brief(
            plan_file.to_str().unwrap(),
            1,
            Some(outside_out.to_str().unwrap()),
        )
        .expect_err("Out-of-repo plan_dir fallback must be rejected");
        assert!(err.to_string().contains("Path security violation"));
    }

    #[test]
    fn test_sdd_diff_rejects_option_injection() {
        let test_dir = TestDir::new("sdd_diff_opts");
        let temp_dir = test_dir.path();
        let plan_file = temp_dir.join("plan.md");
        fs::write(&plan_file, "# Plan\n### Task 1: Demo\n").unwrap();

        // Option injection in base
        let err1 = sdd_diff(plan_file.to_str().unwrap(), "-o/tmp/evil", "HEAD", None);
        assert!(err1.is_err());
        assert!(err1
            .unwrap_err()
            .to_string()
            .contains("cannot start with hyphen"));

        // Option injection in head
        let err2 = sdd_diff(plan_file.to_str().unwrap(), "HEAD", "--output=evil", None);
        assert!(err2.is_err());
        assert!(err2
            .unwrap_err()
            .to_string()
            .contains("cannot start with hyphen"));

        // Metacharacter injection
        let err3 = sdd_diff(plan_file.to_str().unwrap(), "HEAD; rm -rf", "HEAD", None);
        assert!(err3.is_err());
        assert!(err3
            .unwrap_err()
            .to_string()
            .contains("disallowed metacharacters"));
    }

    #[test]
    fn test_sdd_brief_rejects_path_traversal() {
        let test_dir = TestDir::new("sdd_brief_trav");
        let temp_dir = test_dir.path();
        let plan_file = temp_dir.join("plan.md");
        fs::write(&plan_file, "# Plan\n### Task 1: Demo\nContent\n").unwrap();

        let malicious_out = "../../outside_root_evil.md";
        let err = sdd_brief(plan_file.to_str().unwrap(), 1, Some(malicious_out));
        assert!(err.is_err());
        assert!(err
            .unwrap_err()
            .to_string()
            .contains("Path security violation"));
    }

    #[test]
    fn test_sdd_diff_rejects_path_traversal() {
        let test_dir = TestDir::new("sdd_diff_trav");
        let temp_dir = test_dir.path();
        let plan_file = temp_dir.join("plan.md");
        fs::write(&plan_file, "# Plan\n### Task 1: Demo\n").unwrap();

        let malicious_out = "../../outside_root_evil.diff";
        let err = sdd_diff(
            plan_file.to_str().unwrap(),
            "HEAD",
            "HEAD",
            Some(malicious_out),
        );
        assert!(err.is_err());
        assert!(err
            .unwrap_err()
            .to_string()
            .contains("Path security violation"));
    }

    const THREE_TASKS: &str =
        "# Plan\n### Task 1: One\nalpha\n### Task 2: Two\nbeta\n### Task 10: Ten\ngamma\n";

    /// Regression: a repository reached through another name (macOS `/var`, Windows 8.3 names).
    #[test]
    fn briefs_and_scratchpads_work_when_repo_root_is_aliased() {
        let repo = TestDir::new("sdd_alias");
        fs::write(repo.path().join("plan.md"), THREE_TASKS).unwrap();
        let holder = TestDir::new("sdd_alias_link");
        let alias = holder.path().join("repo");
        link_dir(repo.path(), &alias);
        let plan = alias.join("plan.md");
        let plan = plan.to_str().unwrap();
        let workspace = repo.canonical().join(".tribunal").join("sdd").join("plan");

        for (task, body) in [(1, "alpha"), (2, "beta"), (10, "gamma")] {
            let brief = sdd_brief_in_root(&alias, plan, task, None).unwrap();
            assert_eq!(brief, workspace.join(format!("task-{task}-brief.md")));
            let text = fs::read_to_string(brief).unwrap();
            for other in ["alpha", "beta", "gamma"] {
                assert_eq!(text.contains(other), other == body, "task {task}: {text}");
            }
        }
        let pad = sdd_scratchpad_in_root(&alias, plan, 1, None).unwrap();
        assert_eq!(pad, workspace.join("task-1-scratchpad.md"));
    }

    #[test]
    fn outputs_cannot_leave_the_repository_through_links() {
        let outside = TestDir::new("sdd_outside");

        // `.tribunal` itself, or its `sdd` directory, points outside the repository.
        for linked in [".tribunal", ".tribunal/sdd"] {
            let repo = TestDir::new("sdd_link_workspace");
            fs::write(repo.path().join("plan.md"), THREE_TASKS).unwrap();
            let link = repo.path().join(linked);
            fs::create_dir_all(link.parent().unwrap()).unwrap();
            link_dir(outside.path(), &link);
            for result in [
                sdd_brief_in_root(repo.path(), "plan.md", 1, None),
                sdd_scratchpad_in_root(repo.path(), "plan.md", 1, None),
            ] {
                let err = result.expect_err("linked workspace must be rejected");
                assert!(
                    err.to_string().contains("Path security violation"),
                    "{linked}: {err}"
                );
            }
        }

        // An explicit output below a link that leaves the repository.
        let repo = TestDir::new("sdd_link_out");
        fs::write(repo.path().join("plan.md"), THREE_TASKS).unwrap();
        link_dir(outside.path(), &repo.path().join("out"));
        let err = sdd_brief_in_root(repo.path(), "plan.md", 1, Some("out/brief.md"))
            .expect_err("linked output directory must be rejected");
        assert!(err.to_string().contains("Path security violation"));

        assert_eq!(
            fs::read_dir(outside.path()).unwrap().count(),
            0,
            "nothing may be written outside the repository"
        );
    }
}
