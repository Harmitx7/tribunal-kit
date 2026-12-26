use crate::commands::fitness_scorer::compute_fitness_summary;
#[cfg(test)]
use crate::commands::fitness_scorer::compute_fitness_summary_in_root;
use anyhow::{Context, Result};
use owo_colors::OwoColorize;
#[cfg(test)]
use std::path::Path;

pub fn render_leaderboard(skills_dir: &str, repo_path: &str, limit: usize) -> Result<String> {
    let _verified_repo = crate::commands::security::contain_cli_path(repo_path)?;
    let summary = compute_fitness_summary(skills_dir)
        .context("Failed to compute fitness summary for leaderboard")?;
    format_leaderboard(&summary, limit)
}

#[cfg(test)]
pub fn render_leaderboard_in_root(
    root: &Path,
    skills_dir: &str,
    repo_path: &str,
    limit: usize,
) -> Result<String> {
    let _verified_repo = crate::commands::security::contain_path_in_root(root, repo_path)?;
    let summary = compute_fitness_summary_in_root(root, skills_dir)
        .context("Failed to compute fitness summary for leaderboard")?;
    format_leaderboard(&summary, limit)
}

fn format_leaderboard(
    summary: &crate::commands::fitness_scorer::FitnessSummary,
    limit: usize,
) -> Result<String> {
    let mut out = String::new();
    out.push_str(&format!(
        "\n{}\n",
        "🏆 Tribunal Kit Skill Leaderboard".bold().bright_magenta()
    ));
    out.push_str(&format!(
        "Total Skills: {} | Avg Fitness: {:.2}\n",
        summary.total_skills.bold().cyan(),
        summary.average_fitness.bold().yellow()
    ));

    out.push_str("┌────┬──────────────────────────────────────┬───────┬───────┬───────┐\n");
    out.push_str(&format!(
        "│ {}  │ {:<36} │ {} │ {} │ {} │\n",
        "#".bold(),
        "Skill".bold(),
        "Score".bold(),
        "Traps".bold(),
        "Tokens".bold()
    ));
    out.push_str("├────┼──────────────────────────────────────┼───────┼───────┼───────┤\n");

    for (rank, report) in (1..).zip(summary.reports.iter().take(limit)) {
        let score_str = format!("{:.2}", report.composite_fitness);
        let score_color = if report.composite_fitness > 0.90 {
            score_str.bright_green().to_string()
        } else if report.composite_fitness > 0.70 {
            score_str.bright_yellow().to_string()
        } else {
            score_str.bright_red().to_string()
        };

        out.push_str(&format!(
            "│ {:<2} │ {:<36} │ {}  │ {:.2}  │ {:<5} │\n",
            rank,
            report.skill_name.cyan(),
            score_color,
            report.trap_density,
            report.total_tokens_estimate
        ));
    }

    out.push_str("└────┴──────────────────────────────────────┴───────┴───────┴───────┘\n");

    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn test_render_leaderboard_with_skills() {
        let temp_dir =
            std::env::temp_dir().join(format!("leaderboard_test_{}", std::process::id()));
        let skills_dir = temp_dir.join("skills");
        let skill1 = skills_dir.join("leader-skill");
        fs::create_dir_all(&skill1).unwrap();

        let md = r#"---
name: leader-skill
routing:
  domain: frontend
---
# Leader Skill
"#;
        fs::write(skill1.join("SKILL.md"), md).unwrap();

        let table = render_leaderboard_in_root(&temp_dir, "skills", ".", 5).unwrap();
        assert!(table.contains("Tribunal Kit Skill Leaderboard"));
        assert!(table.contains("Total Skills:"));
        assert!(table.contains("Avg Fitness:"));
        assert!(table.contains("leader-skill"));
        assert!(
            !temp_dir.join(".tribunal").exists(),
            "Leaderboard must be read-only and never write .tribunal/"
        );

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_render_leaderboard_empty_dir() {
        let temp_dir =
            std::env::temp_dir().join(format!("leaderboard_empty_{}", std::process::id()));
        let skills_dir = temp_dir.join("skills");
        fs::create_dir_all(&skills_dir).unwrap();

        let table = render_leaderboard_in_root(&temp_dir, "skills", ".", 5).unwrap();
        assert!(table.contains("Tribunal Kit Skill Leaderboard"));
        assert!(table.contains("Total Skills:"));
        assert!(table.contains("Avg Fitness:"));
        assert!(!temp_dir.join(".tribunal").exists());

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_render_leaderboard_rejects_escape() {
        let temp_dir = std::env::temp_dir().join(format!("leaderboard_sec_{}", std::process::id()));
        fs::create_dir_all(&temp_dir).unwrap();

        assert!(render_leaderboard_in_root(&temp_dir, "../outside", ".", 5).is_err());
        assert!(render_leaderboard_in_root(&temp_dir, "skills", "../outside", 5).is_err());
        assert!(
            render_leaderboard(temp_dir.to_str().unwrap(), temp_dir.to_str().unwrap(), 5).is_err()
        );

        let _ = fs::remove_dir_all(&temp_dir);
    }
}
