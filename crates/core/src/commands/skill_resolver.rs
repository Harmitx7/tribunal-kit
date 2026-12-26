//! Skill Dependency Resolution Engine for Tribunal Kit v10 — Sovereign Intelligence Drop 1
//!
//! Parses all SKILL.md frontmatter YAML across `.agent/skills/`, builds a dependency
//! graph from `co-requires`, `supersedes`, and `conflicts-with` metadata, then resolves
//! the minimal, deduplicated skill set for a given task.
//!
//! Resoluti
//! 2. Build adjacency graph from co-requires edges
//! 3. For each requested skill:
//!    a. Check if a pro-tier skill supersedes it → swap
//!    b. Resolve co-requires transitively (BFS)
//!    c. Check for conflicts-with violations → warn
//! 4. Deduplicate final skill list
//! 5. Estimate total token cost
//! 6. Return ResolvedSkillSet as JSON

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::Path;

// ── Structs ─────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SkillNode {
    pub name: String,
    pub domain: String,
    pub tier: String,
    pub co_requires: Vec<String>,
    pub supersedes: Option<String>,
    pub conflicts_with: Vec<String>,
    pub file_size_bytes: usize,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct SkillGraph {
    pub success: bool,
    pub total_skills: usize,
    pub nodes: Vec<SkillNode>,
    pub edges_co_requires: usize,
    pub edges_supersedes: usize,
    pub edges_conflicts: usize,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct ResolvedSkillSet {
    pub success: bool,
    pub primary_skills: Vec<String>,
    pub auto_loaded: Vec<String>,
    pub superseded: Vec<String>,
    pub conflicts_detected: Vec<String>,
    #[serde(default)]
    pub unresolved_skills: Vec<String>,
    pub total_skills: usize,
    pub estimated_tokens: usize,
}

// ── Frontmatter Parsing ─────────────────────────────────────────────────────

fn parse_yaml_inline_array(val: &str) -> Option<Vec<String>> {
    let trimmed = val.trim();
    if !(trimmed.starts_with('[') && trimmed.ends_with(']')) {
        return None;
    }
    let inner = &trimmed[1..trimmed.len() - 1];
    let items = inner
        .split(',')
        .map(|part| {
            part.trim()
                .trim_matches(|c| c == '\'' || c == '"')
                .trim()
                .to_string()
        })
        .filter(|s| !s.is_empty())
        .collect();
    Some(items)
}

fn push_list_items(
    key: &str,
    items: Vec<String>,
    co_requires: &mut Vec<String>,
    conflicts_with: &mut Vec<String>,
) {
    match key {
        "co_requires" | "skills" => co_requires.extend(items),
        "conflicts_with" => conflicts_with.extend(items),
        _ => {}
    }
}

fn parse_skill_frontmatter(content: &str, skill_name: &str, file_size: usize) -> Option<SkillNode> {
    if !content.starts_with("---") {
        return None;
    }
    let end_idx = content[3..].find("\n---")?;
    let frontmatter = &content[3..3 + end_idx];

    let mut domain = String::from("meta");
    let mut tier = String::from("basic");
    let mut co_requires: Vec<String> = Vec::new();
    let mut supersedes: Option<String> = None;
    let mut conflicts_with: Vec<String> = Vec::new();

    // Parse YAML-like frontmatter line by line (supports arbitrary indentation & inline [a, b] arrays)
    let mut current_key = String::new();
    let mut in_list = false;
    let mut routing_indent: Option<usize> = None;

    for raw_line in frontmatter.lines() {
        let line = raw_line.trim_end_matches('\r');
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let indent = line.len() - line.trim_start_matches([' ', '\t']).len();

        // Exit routing block when returning to same or lesser indentation as `routing:`
        if let Some(r_indent) = routing_indent {
            if indent <= r_indent {
                routing_indent = None;
                in_list = false;
            }
        }

        // Detect routing: block
        if trimmed == "routing:" {
            routing_indent = Some(indent);
            in_list = false;
            continue;
        }

        // Handle indented routing sub-keys & list items
        if routing_indent.is_some() {
            if in_list && trimmed.starts_with('-') {
                let item = trimmed[1..]
                    .trim()
                    .trim_matches(|c| c == '\'' || c == '"')
                    .to_string();
                if !item.is_empty() {
                    push_list_items(
                        &current_key,
                        vec![item],
                        &mut co_requires,
                        &mut conflicts_with,
                    );
                }
                continue;
            }

            in_list = false;
            if let Some(rest) = trimmed.strip_prefix("domain:") {
                let val = rest
                    .trim()
                    .trim_matches(|c| c == '\'' || c == '"')
                    .to_string();
                if !val.is_empty() {
                    domain = val;
                }
            } else if let Some(rest) = trimmed.strip_prefix("tier:") {
                let val = rest
                    .trim()
                    .trim_matches(|c| c == '\'' || c == '"')
                    .to_string();
                if !val.is_empty() {
                    tier = val;
                }
            } else if let Some(rest) = trimmed.strip_prefix("supersedes:") {
                let val = rest
                    .trim()
                    .trim_matches(|c| c == '\'' || c == '"')
                    .to_string();
                if !val.is_empty() {
                    supersedes = Some(val);
                }
            } else if let Some(rest) = trimmed
                .strip_prefix("co-requires:")
                .or_else(|| trimmed.strip_prefix("co_requires:"))
            {
                let val = rest.trim();
                if let Some(items) = parse_yaml_inline_array(val) {
                    co_requires.extend(items);
                } else if val.is_empty() {
                    current_key = "co_requires".to_string();
                    in_list = true;
                }
            } else if let Some(rest) = trimmed
                .strip_prefix("conflicts-with:")
                .or_else(|| trimmed.strip_prefix("conflicts_with:"))
            {
                let val = rest.trim();
                if let Some(items) = parse_yaml_inline_array(val) {
                    conflicts_with.extend(items);
                } else if val.is_empty() {
                    current_key = "conflicts_with".to_string();
                    in_list = true;
                }
            }
            continue;
        }

        // Top-level keys
        if indent == 0 {
            in_list = false;

            if let Some(rest) = trimmed.strip_prefix("skills:") {
                let val = rest.trim();
                if let Some(items) = parse_yaml_inline_array(val) {
                    co_requires.extend(items);
                } else if val.is_empty() {
                    current_key = "skills".to_string();
                    in_list = true;
                }
            } else if let Some(rest) = trimmed
                .strip_prefix("co-requires:")
                .or_else(|| trimmed.strip_prefix("co_requires:"))
            {
                let val = rest.trim();
                if let Some(items) = parse_yaml_inline_array(val) {
                    co_requires.extend(items);
                } else if val.is_empty() {
                    current_key = "co_requires".to_string();
                    in_list = true;
                }
            } else if let Some(rest) = trimmed
                .strip_prefix("conflicts-with:")
                .or_else(|| trimmed.strip_prefix("conflicts_with:"))
            {
                let val = rest.trim();
                if let Some(items) = parse_yaml_inline_array(val) {
                    conflicts_with.extend(items);
                } else if val.is_empty() {
                    current_key = "conflicts_with".to_string();
                    in_list = true;
                }
            }
            continue;
        }

        // Handle top-level list items
        if in_list && trimmed.starts_with('-') {
            let item = trimmed[1..]
                .trim()
                .trim_matches(|c| c == '\'' || c == '"')
                .to_string();
            if !item.is_empty() {
                push_list_items(
                    &current_key,
                    vec![item],
                    &mut co_requires,
                    &mut conflicts_with,
                );
            }
        }
    }

    // If domain not set in routing block, detect from name
    if domain == "meta" {
        domain = detect_domain_from_name(skill_name);
    }

    Some(SkillNode {
        name: skill_name.to_string(),
        domain,
        tier,
        co_requires,
        supersedes,
        conflicts_with,
        file_size_bytes: file_size,
    })
}

fn detect_domain_from_name(name: &str) -> String {
    let n = name.to_lowercase();
    if n.contains("anim") || n.contains("motion") || n.contains("gsap") {
        return "motion".to_string();
    }
    if n.contains("react")
        || n.contains("ui")
        || n.contains("css")
        || n.contains("frontend")
        || n.contains("vue")
    {
        return "frontend".to_string();
    }
    if n.contains("sql") || n.contains("db") || n.contains("data") || n.contains("supabase") {
        return "database".to_string();
    }
    if n.contains("security") || n.contains("audit") || n.contains("vulnerab") {
        return "security".to_string();
    }
    if n.contains("test") || n.contains("qa") || n.contains("playwright") {
        return "testing".to_string();
    }
    if n.contains("devops") || n.contains("ci") || n.contains("cloud") || n.contains("docker") {
        return "devops".to_string();
    }
    if n.contains("mobile") || n.contains("swift") || n.contains("expo") {
        return "mobile".to_string();
    }
    if n.contains("python") || n.contains("rust") || n.contains("backend") || n.contains("node") {
        return "backend".to_string();
    }
    "meta".to_string()
}

// ── Build Skill Graph ───────────────────────────────────────────────────────

pub fn build_skill_graph_internal(skills_dir: &str) -> Result<SkillGraph> {
    let verified_dir = crate::commands::security::contain_cli_path(skills_dir)?;
    build_skill_graph_verified(&verified_dir, skills_dir)
}

pub fn build_skill_graph_in_root(root: &Path, skills_dir: &str) -> Result<SkillGraph> {
    let verified_dir = crate::commands::security::contain_path_in_root(root, skills_dir)?;
    build_skill_graph_verified(&verified_dir, skills_dir)
}

fn build_skill_graph_verified(verified_dir: &Path, display_dir: &str) -> Result<SkillGraph> {
    if !verified_dir.exists() || !verified_dir.is_dir() {
        anyhow::bail!("Skills directory not found: {display_dir}");
    }

    let mut nodes: Vec<SkillNode> = Vec::new();
    let mut edges_co_requires = 0usize;
    let mut edges_supersedes = 0usize;
    let mut edges_conflicts = 0usize;

    let entries = fs::read_dir(verified_dir)
        .with_context(|| format!("Failed to read skills directory: {display_dir}"))?;

    for entry in entries.flatten() {
        let entry_path = entry.path();
        let is_non_symlink_dir = fs::symlink_metadata(&entry_path)
            .map(|m| !m.file_type().is_symlink() && m.file_type().is_dir())
            .unwrap_or(false);
        if !is_non_symlink_dir {
            continue;
        }
        if crate::commands::security::assert_within_root(verified_dir, &entry_path).is_err() {
            continue;
        }

        let skill_md = entry_path.join("SKILL.md");
        let is_non_symlink_file = fs::symlink_metadata(&skill_md)
            .map(|m| !m.file_type().is_symlink() && m.file_type().is_file())
            .unwrap_or(false);
        if !is_non_symlink_file {
            continue;
        }
        if crate::commands::security::assert_within_root(verified_dir, &skill_md).is_err() {
            continue;
        }

        let skill_name = entry.file_name().to_string_lossy().to_string();
        if let Ok(content) = fs::read_to_string(&skill_md) {
            let file_size = content.len();
            if let Some(node) = parse_skill_frontmatter(&content, &skill_name, file_size) {
                edges_co_requires += node.co_requires.len();
                if node.supersedes.is_some() {
                    edges_supersedes += 1;
                }
                edges_conflicts += node.conflicts_with.len();
                nodes.push(node);
            }
        }
    }

    Ok(SkillGraph {
        success: true,
        total_skills: nodes.len(),
        nodes,
        edges_co_requires,
        edges_supersedes,
        edges_conflicts,
    })
}

pub fn build_skill_graph(skills_dir: &str) -> Result<String> {
    let graph = build_skill_graph_internal(skills_dir)?;
    Ok(serde_json::to_string_pretty(&graph)?)
}

// ── Resolve Skills ──────────────────────────────────────────────────────────

pub fn resolve_skills(skills_dir: &str, requested_skills: &[String]) -> Result<String> {
    let graph = build_skill_graph_internal(skills_dir)?;
    resolve_skills_from_graph(&graph, requested_skills)
}

#[cfg(test)]
pub fn resolve_skills_in_root(
    root: &Path,
    skills_dir: &str,
    requested_skills: &[String],
) -> Result<String> {
    let graph = build_skill_graph_in_root(root, skills_dir)?;
    resolve_skills_from_graph(&graph, requested_skills)
}

fn resolve_skills_from_graph(graph: &SkillGraph, requested_skills: &[String]) -> Result<String> {
    // Index nodes by name for fast lookup
    let mut node_map: HashMap<String, &SkillNode> = HashMap::new();
    let mut supersedes_map: HashMap<String, String> = HashMap::new(); // basic → pro

    for node in &graph.nodes {
        node_map.insert(node.name.clone(), node);
        if let Some(ref base) = node.supersedes {
            supersedes_map.insert(base.clone(), node.name.clone());
        }
    }

    let mut primary_skills: Vec<String> = Vec::new();
    let mut auto_loaded: Vec<String> = Vec::new();
    let mut superseded: Vec<String> = Vec::new();
    let mut conflicts_detected: Vec<String> = Vec::new();
    let mut unresolved_skills: Vec<String> = Vec::new();
    let mut resolved_set: HashSet<String> = HashSet::new();
    let mut unresolved_seen: HashSet<String> = HashSet::new();

    // Phase 1: Apply supersedes (basic → pro upgrade)
    let mut effective_requests: Vec<String> = Vec::new();
    for raw_skill in requested_skills {
        let skill = raw_skill.trim();
        if skill.is_empty() {
            continue;
        }
        if let Some(pro_skill) = supersedes_map.get(skill) {
            // A pro skill supersedes this basic one
            if node_map.contains_key(pro_skill) {
                superseded.push(format!("{skill} → superseded by {pro_skill}"));
                effective_requests.push(pro_skill.clone());
                continue;
            }
        }
        effective_requests.push(skill.to_string());
    }

    // Phase 2: BFS to resolve co-requires transitively (only existing skills enter resolved_set)
    let mut queue: VecDeque<String> = VecDeque::new();
    for skill in &effective_requests {
        if !node_map.contains_key(skill) {
            if unresolved_seen.insert(skill.clone()) {
                unresolved_skills.push(skill.clone());
            }
            continue;
        }
        if resolved_set.insert(skill.clone()) {
            queue.push_back(skill.clone());
            primary_skills.push(skill.clone());
        }
    }

    while let Some(current) = queue.pop_front() {
        if let Some(node) = node_map.get(&current) {
            for dep in &node.co_requires {
                let target_dep = if let Some(pro) = supersedes_map.get(dep) {
                    if node_map.contains_key(pro) {
                        if !superseded.iter().any(|s| s.starts_with(dep)) {
                            superseded.push(format!("{dep} → superseded by {pro}"));
                        }
                        pro
                    } else {
                        dep
                    }
                } else {
                    dep
                };

                if node_map.contains_key(target_dep) && resolved_set.insert(target_dep.clone()) {
                    queue.push_back(target_dep.clone());
                    auto_loaded.push(target_dep.clone());
                }
            }
        }
    }

    // Phase 3: Detect conflicts
    for name in &resolved_set {
        if let Some(node) = node_map.get(name) {
            for conflict in &node.conflicts_with {
                if resolved_set.contains(conflict) {
                    conflicts_detected.push(format!(
                        "⚠ Conflict: '{}' conflicts with '{}' — both are in the resolved set",
                        node.name, conflict
                    ));
                }
            }
        }
    }

    // Phase 4: Estimate token cost
    let estimated_tokens: usize = resolved_set
        .iter()
        .filter_map(|name| node_map.get(name))
        .map(|node| node.file_size_bytes / 4) // ~4 chars per token
        .sum();

    let result = ResolvedSkillSet {
        success: true,
        primary_skills,
        auto_loaded,
        superseded,
        conflicts_detected,
        unresolved_skills,
        total_skills: resolved_set.len(),
        estimated_tokens,
    };

    Ok(serde_json::to_string_pretty(&result)?)
}

// ── Tests ───────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    fn create_skill(dir: &Path, name: &str, frontmatter: &str) {
        let skill_dir = dir.join(name);
        fs::create_dir_all(&skill_dir).unwrap();
        let content = format!("---\n{frontmatter}\n---\n\n# {name}\n\nSome content here.\n");
        fs::write(skill_dir.join("SKILL.md"), content).unwrap();
    }

    #[test]
    fn test_basic_resolution() {
        let temp_dir = std::env::temp_dir().join(format!("resolver_basic_{}", std::process::id()));
        fs::create_dir_all(&temp_dir).unwrap();

        create_skill(
            &temp_dir,
            "skill-a",
            "name: skill-a\ndescription: Test skill A",
        );

        let result = resolve_skills_in_root(&temp_dir, ".", &["skill-a".to_string()]).unwrap();
        let resolved: ResolvedSkillSet = serde_json::from_str(&result).unwrap();

        assert!(resolved.success);
        assert_eq!(resolved.total_skills, 1);
        assert!(resolved.primary_skills.contains(&"skill-a".to_string()));
        assert!(resolved.auto_loaded.is_empty());

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_co_requires_transitive() {
        let temp_dir = std::env::temp_dir().join(format!("resolver_trans_{}", std::process::id()));
        fs::create_dir_all(&temp_dir).unwrap();

        create_skill(&temp_dir, "skill-a", "name: skill-a\nskills:\n  - skill-b");
        create_skill(&temp_dir, "skill-b", "name: skill-b\nskills:\n  - skill-c");
        create_skill(
            &temp_dir,
            "skill-c",
            "name: skill-c\ndescription: Leaf skill",
        );

        let result = resolve_skills_in_root(&temp_dir, ".", &["skill-a".to_string()]).unwrap();
        let resolved: ResolvedSkillSet = serde_json::from_str(&result).unwrap();

        assert!(resolved.success);
        assert_eq!(resolved.total_skills, 3);
        assert!(resolved.primary_skills.contains(&"skill-a".to_string()));
        assert!(resolved.auto_loaded.contains(&"skill-b".to_string()));
        assert!(resolved.auto_loaded.contains(&"skill-c".to_string()));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_supersedes() {
        let temp_dir = std::env::temp_dir().join(format!("resolver_super_{}", std::process::id()));
        fs::create_dir_all(&temp_dir).unwrap();

        create_skill(
            &temp_dir,
            "basic-skill",
            "name: basic-skill\ndescription: Basic",
        );
        create_skill(
            &temp_dir,
            "pro-skill",
            "name: pro-skill\nrouting:\n  tier: pro\n  supersedes: basic-skill",
        );

        let result = resolve_skills_in_root(&temp_dir, ".", &["basic-skill".to_string()]).unwrap();
        let resolved: ResolvedSkillSet = serde_json::from_str(&result).unwrap();

        assert!(resolved.success);
        assert!(resolved.primary_skills.contains(&"pro-skill".to_string()));
        assert!(!resolved.primary_skills.contains(&"basic-skill".to_string()));
        assert!(!resolved.superseded.is_empty());

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_conflict_detection() {
        let temp_dir =
            std::env::temp_dir().join(format!("resolver_conflict_{}", std::process::id()));
        fs::create_dir_all(&temp_dir).unwrap();

        create_skill(
            &temp_dir,
            "skill-x",
            "name: skill-x\nrouting:\n  conflicts-with:\n    - skill-y",
        );
        create_skill(
            &temp_dir,
            "skill-y",
            "name: skill-y\ndescription: Conflicting skill",
        );

        let result = resolve_skills_in_root(
            &temp_dir,
            ".",
            &["skill-x".to_string(), "skill-y".to_string()],
        )
        .unwrap();
        let resolved: ResolvedSkillSet = serde_json::from_str(&result).unwrap();

        assert!(resolved.success);
        assert!(!resolved.conflicts_detected.is_empty());

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_circular_dependency() {
        let temp_dir =
            std::env::temp_dir().join(format!("resolver_circular_{}", std::process::id()));
        fs::create_dir_all(&temp_dir).unwrap();

        // A requires B, B requires A — should not infinite loop
        create_skill(&temp_dir, "cycle-a", "name: cycle-a\nskills:\n  - cycle-b");
        create_skill(&temp_dir, "cycle-b", "name: cycle-b\nskills:\n  - cycle-a");

        let result = resolve_skills_in_root(&temp_dir, ".", &["cycle-a".to_string()]).unwrap();
        let resolved: ResolvedSkillSet = serde_json::from_str(&result).unwrap();

        // BFS with HashSet prevents infinite loop
        assert!(resolved.success);
        assert_eq!(resolved.total_skills, 2);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_build_skill_graph() {
        let temp_dir = std::env::temp_dir().join(format!("resolver_graph_{}", std::process::id()));
        fs::create_dir_all(&temp_dir).unwrap();

        create_skill(&temp_dir, "alpha", "name: alpha\nskills:\n  - beta");
        create_skill(&temp_dir, "beta", "name: beta\ndescription: Beta skill");
        create_skill(
            &temp_dir,
            "gamma",
            "name: gamma\nrouting:\n  supersedes: beta",
        );

        let graph = build_skill_graph_in_root(&temp_dir, ".").unwrap();

        assert!(graph.success);
        assert_eq!(graph.total_skills, 3);
        assert!(graph.edges_co_requires >= 1);
        assert!(graph.edges_supersedes >= 1);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_ghost_dependency_filtering() {
        let temp_dir = std::env::temp_dir().join(format!("resolver_ghost_{}", std::process::id()));
        fs::create_dir_all(&temp_dir).unwrap();

        create_skill(
            &temp_dir,
            "skill-with-ghost",
            "name: skill-with-ghost\nskills:\n  - non-existent-ghost-skill",
        );

        let result =
            resolve_skills_in_root(&temp_dir, ".", &["skill-with-ghost".to_string()]).unwrap();
        let resolved: ResolvedSkillSet = serde_json::from_str(&result).unwrap();

        assert!(resolved.success);
        assert_eq!(resolved.total_skills, 1);
        assert!(!resolved
            .auto_loaded
            .contains(&"non-existent-ghost-skill".to_string()));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_transitive_superseding() {
        let temp_dir =
            std::env::temp_dir().join(format!("resolver_trans_super_{}", std::process::id()));
        fs::create_dir_all(&temp_dir).unwrap();

        create_skill(
            &temp_dir,
            "caller-skill",
            "name: caller-skill\nskills:\n  - old-lib",
        );
        create_skill(
            &temp_dir,
            "old-lib",
            "name: old-lib\ndescription: Old library",
        );
        create_skill(
            &temp_dir,
            "new-lib",
            "name: new-lib\nrouting:\n  tier: pro\n  supersedes: old-lib",
        );

        let result = resolve_skills_in_root(&temp_dir, ".", &["caller-skill".to_string()]).unwrap();
        let resolved: ResolvedSkillSet = serde_json::from_str(&result).unwrap();

        assert!(resolved.success);
        assert_eq!(resolved.total_skills, 2);
        assert!(resolved.auto_loaded.contains(&"new-lib".to_string()));
        assert!(!resolved.auto_loaded.contains(&"old-lib".to_string()));
        assert!(resolved
            .superseded
            .iter()
            .any(|s| s.contains("old-lib → superseded by new-lib")));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_inline_yaml_arrays_and_nonexistent_requests() {
        let temp_dir = std::env::temp_dir().join(format!(
            "resolver_inline_nonexistent_{}",
            std::process::id()
        ));
        fs::create_dir_all(&temp_dir).unwrap();

        create_skill(
            &temp_dir,
            "inline-a",
            "name: inline-a\nrouting:\n    domain: backend\n    co-requires: [inline-b, \"inline-c\"]\n    conflicts-with: [inline-d]",
        );
        create_skill(&temp_dir, "inline-b", "name: inline-b\nskills: [inline-d]");
        create_skill(&temp_dir, "inline-c", "name: inline-c");
        create_skill(&temp_dir, "inline-d", "name: inline-d");

        let result = resolve_skills_in_root(
            &temp_dir,
            ".",
            &[
                "inline-a".to_string(),
                "does-not-exist".to_string(),
                "".to_string(),
            ],
        )
        .unwrap();
        let resolved: ResolvedSkillSet = serde_json::from_str(&result).unwrap();

        assert_eq!(resolved.primary_skills, vec!["inline-a".to_string()]);
        assert!(!resolved
            .primary_skills
            .contains(&"does-not-exist".to_string()));
        assert_eq!(
            resolved.unresolved_skills,
            vec!["does-not-exist".to_string()]
        );
        assert_eq!(resolved.total_skills, 4);
        assert!(resolved.auto_loaded.contains(&"inline-b".to_string()));
        assert!(resolved.auto_loaded.contains(&"inline-c".to_string()));
        assert!(resolved.auto_loaded.contains(&"inline-d".to_string()));
        assert!(!resolved.conflicts_detected.is_empty());

        // Public entrypoint must reject out-of-workspace path
        assert!(resolve_skills(temp_dir.to_str().unwrap(), &["inline-a".to_string()]).is_err());

        let _ = fs::remove_dir_all(&temp_dir);
    }
}
