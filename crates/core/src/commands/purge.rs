use anyhow::{Context, Result};
use std::fs;
use std::path::{Path, PathBuf};

use super::fitness_scorer::{score_skill_content, FitnessReport};

pub fn cmd_purge(skills_dir: &str, dry_run: bool) -> Result<()> {
    let repo_root = match crate::commands::sdd::find_repo_root() {
        Ok(r) => r,
        Err(_) => std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")),
    };
    let skills_root = repo_root.join(".agent").join("skills");
    cmd_purge_in_root(&skills_root, skills_dir, dry_run)
}

pub fn cmd_purge_in_root(skills_root: &Path, skills_dir: &str, dry_run: bool) -> Result<()> {
    println!("🔥 Initiating The Darwinian Purge...");

    let verified_skills_dir =
        crate::commands::security::assert_within_root(skills_root, Path::new(skills_dir))?;
    crate::commands::security::assert_no_symlink(&verified_skills_dir)?;
    if !verified_skills_dir.exists() || !verified_skills_dir.is_dir() {
        anyhow::bail!("Skills directory not found: {skills_dir}");
    }

    // Collect & score skills in memory without writing `.tribunal/fitness/*` side effects
    let mut reports: Vec<(FitnessReport, PathBuf)> = Vec::new();
    let walker = walkdir::WalkDir::new(&verified_skills_dir)
        .follow_links(false)
        .max_depth(3)
        .into_iter()
        .filter_entry(|e| !e.path_is_symlink() && e.file_name() != "_deprecated");

    for entry in walker.filter_map(|e| e.ok()) {
        if entry.file_type().is_file() && entry.file_name() == "SKILL.md" {
            let Ok(verified_file) =
                crate::commands::security::assert_within_root(&verified_skills_dir, entry.path())
            else {
                continue;
            };
            if crate::commands::security::assert_no_symlink(&verified_file).is_err() {
                continue;
            }
            let Some(skill_dir) = verified_file.parent() else {
                continue;
            };
            if skill_dir == verified_skills_dir {
                continue;
            }
            let skill_name = skill_dir
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("unknown")
                .to_string();
            let content = fs::read_to_string(&verified_file)
                .with_context(|| format!("Failed to read skill file: {verified_file:?}"))?;
            let report = score_skill_content(&skill_name, &content);
            reports.push((report, skill_dir.to_path_buf()));
        }
    }

    let deprecated_dir = verified_skills_dir.join("_deprecated");
    let mut lock_guard = if !dry_run {
        crate::commands::security::assert_no_symlink(&deprecated_dir)?;
        if !deprecated_dir.exists() {
            fs::create_dir_all(&deprecated_dir)?;
        }
        let lock_path = verified_skills_dir.join(".purge.lock");
        Some(crate::commands::ownership_lock::acquire_ownership_lock(
            &lock_path,
            crate::commands::ownership_lock::DEFAULT_TTL_MS,
            crate::commands::ownership_lock::DEFAULT_WAIT_TIMEOUT_MS,
            "purge",
        )?)
    } else {
        None
    };

    let mut purged_count = 0;
    let mut fission_count = 0;

    for (report, src_path) in reports {
        if report.composite_fitness < 0.20 {
            println!(
                "💀 PURGING: {} (Fitness: {:.2})",
                report.skill_name, report.composite_fitness
            );

            if !dry_run {
                let verified_src =
                    crate::commands::security::assert_within_root(&verified_skills_dir, &src_path)?;
                crate::commands::security::assert_no_symlink(&verified_src)?;
                let dest_path = crate::commands::security::assert_within_root(
                    &deprecated_dir,
                    &deprecated_dir.join(&report.skill_name),
                )?;
                crate::commands::security::assert_no_symlink(&dest_path)?;
                if dest_path.exists() {
                    fs::remove_dir_all(&dest_path)?;
                }
                fs::rename(&verified_src, &dest_path).with_context(|| {
                    format!("Failed to move skill {} to _deprecated", report.skill_name)
                })?;
                purged_count += 1;
            } else {
                purged_count += 1;
            }
        } else if report.composite_fitness > 0.95 && report.total_tokens_estimate > 4000 {
            println!(
                "⚠️ FISSION RECOMMENDED: {} (Fitness: {:.2}, Tokens: {})",
                report.skill_name, report.composite_fitness, report.total_tokens_estimate
            );
            fission_count += 1;
        }
    }

    if let Some(ref mut guard) = lock_guard {
        let _ = guard.release();
    }

    println!("---------------------------------------------------");
    println!("Purge Complete.");
    if dry_run {
        println!("(DRY RUN) Skills to purge: {purged_count}");
    } else {
        println!("Skills purged: {purged_count}");
    }
    println!("Skills recommending fission: {fission_count}");

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::security::test_support::{link_dir, TestDir};

    fn create_low_fitness_skill(dir: &Path, name: &str) {
        let skill_dir = dir.join(name);
        fs::create_dir_all(&skill_dir).unwrap();
        let content = format!(
            "---\nname: {name}\nlast-updated: 2020-01-01\n---\n\n# {name}\n\nmake sure to ensure quality and follow guidelines as needed.\n"
        );
        fs::write(skill_dir.join("SKILL.md"), content).unwrap();
    }

    #[test]
    fn test_purge_dry_run_and_actual() {
        let temp_dir = std::env::temp_dir().join(format!("purge_test_{}", std::process::id()));
        let skills_dir = temp_dir.join(".agent").join("skills");
        fs::create_dir_all(&skills_dir).unwrap();

        create_low_fitness_skill(&skills_dir, "useless-skill");

        // Dry run: should NOT move the skill or create _deprecated / .purge.lock / .tribunal
        let res_dry = cmd_purge_in_root(&skills_dir, skills_dir.to_str().unwrap(), true);
        assert!(res_dry.is_ok());
        assert!(skills_dir.join("useless-skill").exists());
        assert!(!skills_dir.join("_deprecated").exists());
        assert!(!skills_dir.join(".purge.lock").exists());

        // Actual run: should move the skill to _deprecated and clean up lock
        let res_actual = cmd_purge_in_root(&skills_dir, skills_dir.to_str().unwrap(), false);
        assert!(res_actual.is_ok());
        assert!(!skills_dir.join("useless-skill").exists());
        assert!(skills_dir
            .join("_deprecated")
            .join("useless-skill")
            .exists());
        assert!(!skills_dir.join(".purge.lock").exists());

        // Outside-root dir must fail closed
        let outside_err = cmd_purge(std::env::temp_dir().to_str().unwrap(), true)
            .expect_err("Outside .agent/skills dir must fail closed");
        assert!(outside_err.to_string().contains("Path security violation"));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    /// Regression for aliased temp roots, plus: linked skills are never moved.
    #[test]
    fn purges_through_an_aliased_root_and_ignores_links() {
        let repo = TestDir::new("purge_alias");
        let outside = TestDir::new("purge_outside");
        let skills = repo.path().join("skills");
        create_low_fitness_skill(&skills, "useless-skill");
        create_low_fitness_skill(outside.path(), "foreign-skill");
        link_dir(outside.path(), &skills.join("linked"));
        let holder = TestDir::new("purge_alias_link");
        let alias = holder.path().join("repo");
        link_dir(repo.path(), &alias);
        let alias_skills = alias.join("skills");
        let target = alias_skills.to_str().unwrap();

        cmd_purge_in_root(&alias_skills, target, true).unwrap();
        assert!(skills.join("useless-skill").exists());
        assert!(!skills.join("_deprecated").exists());
        assert!(!skills.join(".purge.lock").exists());

        cmd_purge_in_root(&alias_skills, target, false).unwrap();
        assert!(!skills.join("useless-skill").exists());
        assert!(skills.join("_deprecated").join("useless-skill").exists());
        assert!(outside.path().join("foreign-skill").exists());
        assert!(!skills.join(".purge.lock").exists());
    }

    #[test]
    fn releases_the_lock_when_a_purge_fails() {
        let repo = TestDir::new("purge_fail");
        let skills = repo.path().join("skills");
        create_low_fitness_skill(&skills, "useless-skill");
        // A file where the destination directory should go makes the move fail.
        fs::create_dir_all(skills.join("_deprecated")).unwrap();
        fs::write(skills.join("_deprecated").join("useless-skill"), "x").unwrap();

        assert!(cmd_purge_in_root(&skills, skills.to_str().unwrap(), false).is_err());
        assert!(skills.join("useless-skill").join("SKILL.md").exists());
        assert!(!skills.join(".purge.lock").exists());
    }
}
