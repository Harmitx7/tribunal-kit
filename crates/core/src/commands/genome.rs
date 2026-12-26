use anyhow::{Context, Result};
use owo_colors::OwoColorize;
use std::collections::HashMap;
use std::f64::consts::PI;
use std::fs;
use std::path::Path;

fn escape_xml(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#x27;"),
            _ => out.push(ch),
        }
    }
    out
}

#[cfg(test)]
pub fn generate_genome_svg(skills_dir: &str, repo_path: &str) -> Result<String> {
    generate_genome_svg_with_options(skills_dir, repo_path, false)
}

pub fn generate_genome_svg_with_options(
    skills_dir: &str,
    repo_path: &str,
    quiet: bool,
) -> Result<String> {
    let verified_skills = crate::commands::security::contain_cli_path(skills_dir)?;
    let verified_repo = crate::commands::security::contain_cli_path(repo_path)?;
    generate_genome_svg_verified(&verified_skills, skills_dir, &verified_repo, quiet)
}

#[cfg(test)]
pub fn generate_genome_svg_in_root(
    root: &Path,
    skills_dir: &str,
    repo_path: &str,
) -> Result<String> {
    generate_genome_svg_in_root_with_options(root, skills_dir, repo_path, false)
}

#[cfg(test)]
pub fn generate_genome_svg_in_root_with_options(
    root: &Path,
    skills_dir: &str,
    repo_path: &str,
    quiet: bool,
) -> Result<String> {
    let verified_skills = crate::commands::security::contain_path_in_root(root, skills_dir)?;
    let verified_repo = crate::commands::security::contain_path_in_root(root, repo_path)?;
    generate_genome_svg_verified(&verified_skills, skills_dir, &verified_repo, quiet)
}

fn generate_genome_svg_verified(
    verified_skills: &Path,
    skills_display: &str,
    verified_repo: &Path,
    quiet: bool,
) -> Result<String> {
    let graph = crate::commands::skill_resolver::build_skill_graph_in_root(verified_skills, ".")
        .with_context(|| {
            format!("Failed to build skill graph for genome visualization: {skills_display}")
        })?;

    let tribunal_dir = verified_repo.join(".tribunal");
    crate::commands::security::assert_no_symlink(&tribunal_dir)?;
    let genome_dir = tribunal_dir.join("genome");
    crate::commands::security::assert_no_symlink(&genome_dir)?;
    crate::commands::security::assert_within_root(verified_repo, &genome_dir)?;
    fs::create_dir_all(&genome_dir)?;
    crate::commands::security::assert_no_symlink(&genome_dir)?;

    let svg_width = 1200.0;
    let svg_height = 1200.0;
    let center_x = svg_width / 2.0;
    let center_y = svg_height / 2.0;
    let radius = 500.0;

    let mut svg = String::new();
    svg.push_str(&format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {svg_width} {svg_height}" width="{svg_width}" height="{svg_height}" style="background-color: #0f172a; font-family: sans-serif;">"#
    ));

    svg.push_str(r##"
        <defs>
            <marker id="arrowhead" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto">
                <polygon points="0 0, 10 3.5, 0 7" fill="#475569" />
            </marker>
        </defs>
    "##);

    let total_nodes = graph.nodes.len();
    if total_nodes == 0 {
        svg.push_str(&format!(
            r##"<text x="{center_x}" y="{center_y}" fill="#94a3b8" font-size="14" text-anchor="middle" alignment-baseline="middle">No skills indexed</text>"##
        ));
    } else {
        let mut node_positions: HashMap<String, (f64, f64)> = HashMap::new();

        // Group by domain to put them close to each other
        let mut sorted_nodes = graph.nodes.clone();
        sorted_nodes.sort_by(|a, b| a.domain.cmp(&b.domain));

        for (i, node) in sorted_nodes.iter().enumerate() {
            let angle = (i as f64 / total_nodes as f64) * 2.0 * PI;
            let x = center_x + radius * angle.cos();
            let y = center_y + radius * angle.sin();
            node_positions.insert(node.name.clone(), (x, y));
        }

        // Draw Edges First (so they appear underneath)
        for node in &sorted_nodes {
            let Some(&(x1, y1)) = node_positions.get(&node.name) else {
                continue;
            };

            // Co-requires edges
            for target in &node.co_requires {
                if let Some(&(x2, y2)) = node_positions.get(target) {
                    svg.push_str(&format!(
                        r##"<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="#334155" stroke-width="1.5" marker-end="url(#arrowhead)" opacity="0.6" />"##
                    ));
                }
            }

            // Supersedes edges
            if let Some(target) = &node.supersedes {
                if let Some(&(x2, y2)) = node_positions.get(target) {
                    svg.push_str(&format!(
                        r##"<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="#8b5cf6" stroke-width="2" stroke-dasharray="5,5" marker-end="url(#arrowhead)" opacity="0.8" />"##
                    ));
                }
            }

            // Conflicts edges
            for target in &node.conflicts_with {
                if let Some(&(x2, y2)) = node_positions.get(target) {
                    svg.push_str(&format!(
                        r##"<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="#ef4444" stroke-width="1" opacity="0.5" />"##
                    ));
                }
            }
        }

        // Draw Nodes
        for node in &sorted_nodes {
            let Some(&(x, y)) = node_positions.get(&node.name) else {
                continue;
            };

            let color = match node.domain.as_str() {
                "frontend" => "#3b82f6", // blue
                "backend" => "#10b981",  // green
                "database" => "#f59e0b", // yellow
                "motion" => "#8b5cf6",   // purple
                "testing" => "#f43f5e",  // rose
                "security" => "#ef4444", // red
                "devops" => "#06b6d4",   // cyan
                "meta" => "#94a3b8",     // slate
                _ => "#64748b",          // slate
            };

            let escaped_name = escape_xml(&node.name);
            let escaped_domain = escape_xml(&node.domain);
            svg.push_str(&format!(
                r##"<circle cx="{x}" cy="{y}" r="6" fill="{color}" stroke="#1e293b" stroke-width="2" data-domain="{escaped_domain}" />"##
            ));

            // Label (strictly XML-escaped)
            svg.push_str(&format!(
                r##"<text x="{}" y="{}" fill="#cbd5e1" font-size="10" text-anchor="middle" alignment-baseline="middle">{}</text>"##,
                x, y - 12.0, escaped_name
            ));
        }
    }

    svg.push_str("</svg>");

    let out_path =
        crate::commands::security::contain_path_in_root(&genome_dir, "skill-genome.svg")?;
    let lock_path = genome_dir.join(".genome.lock");
    crate::commands::security::assert_no_symlink(&lock_path)?;
    let mut lock_guard = crate::commands::ownership_lock::acquire_ownership_lock(
        &lock_path,
        crate::commands::ownership_lock::DEFAULT_TTL_MS,
        crate::commands::ownership_lock::DEFAULT_WAIT_TIMEOUT_MS,
        "genome",
    )?;
    crate::commands::ownership_lock::write_file_atomic(
        &out_path,
        svg.as_bytes(),
        Some(&lock_guard),
    )?;
    lock_guard.release()?;

    if !quiet {
        println!(
            "{}",
            format!("🧬 Skill Genome generated at {}", out_path.display()).bright_magenta()
        );
    }

    Ok(svg)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_generate_genome_svg_with_skills() {
        let temp_dir = std::env::temp_dir().join(format!("genome_test_{}", std::process::id()));
        let skills_dir = temp_dir.join("skills");
        let skill1_dir = skills_dir.join("skill-alpha");
        fs::create_dir_all(&skill1_dir).unwrap();

        let md = r#"---
name: skill-alpha
routing:
  domain: backend
  tier: pro
---
# Skill Alpha
"#;
        fs::write(skill1_dir.join("SKILL.md"), md).unwrap();

        let svg = generate_genome_svg_in_root(&temp_dir, "skills", ".").unwrap();
        assert!(svg.contains("<svg"));
        assert!(svg.contains("</svg>"));
        assert!(svg.contains("skill-alpha"));

        let out_file = temp_dir
            .join(".tribunal")
            .join("genome")
            .join("skill-genome.svg");
        assert!(out_file.exists());
        assert!(!temp_dir.join(".tribunal/genome/.genome.lock").exists());

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_generate_genome_svg_empty_dir() {
        let temp_dir = std::env::temp_dir().join(format!("genome_empty_{}", std::process::id()));
        let skills_dir = temp_dir.join("skills");
        fs::create_dir_all(&skills_dir).unwrap();

        let svg = generate_genome_svg_in_root(&temp_dir, "skills", ".").unwrap();
        assert!(svg.contains("<svg"));
        assert!(svg.contains("</svg>"));
        assert!(svg.contains("No skills indexed"));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_generate_genome_svg_xml_escaping_and_containment() {
        assert_eq!(
            escape_xml(r#"<script>alert("x"&'y')</script>"#),
            "&lt;script&gt;alert(&quot;x&quot;&amp;&#x27;y&#x27;)&lt;/script&gt;"
        );

        let temp_dir = std::env::temp_dir().join(format!("genome_xss_{}", std::process::id()));
        let skills_dir = temp_dir.join("skills");
        // Directory name valid on Windows & Unix containing XML metacharacters (`&`, `'`)
        let xss_dir = skills_dir.join("evil&'skill");
        fs::create_dir_all(&xss_dir).unwrap();
        fs::write(
            xss_dir.join("SKILL.md"),
            "---\nname: evil\nrouting:\n  domain: meta&test\n---\n# Evil\n",
        )
        .unwrap();

        let svg = generate_genome_svg_in_root_with_options(&temp_dir, "skills", ".", true).unwrap();
        assert!(svg.contains("evil&amp;&#x27;skill"));
        assert!(!svg.contains(">evil&'skill<"));
        assert!(svg.contains("data-domain=\"meta&amp;test\""));

        // Reject outside-root paths
        assert!(
            generate_genome_svg(skills_dir.to_str().unwrap(), temp_dir.to_str().unwrap()).is_err()
        );
        assert!(generate_genome_svg_in_root(&temp_dir, "../outside", ".").is_err());
        assert!(generate_genome_svg_in_root(&temp_dir, "skills", "../outside").is_err());

        let _ = fs::remove_dir_all(&temp_dir);
    }
}
