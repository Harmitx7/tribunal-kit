use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct TaskNode {
    pub id: String,
    pub dependencies: Option<Vec<String>>,
    pub tier: Option<String>, // "fast" | "deep"
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct WaveGroup {
    pub wave_index: usize,
    pub tasks: Vec<String>,
    pub fast_tasks: Vec<String>,
    pub deep_tasks: Vec<String>,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct DagScheduleResult {
    pub success: bool,
    pub total_tasks: usize,
    pub total_waves: usize,
    pub waves: Vec<Vec<String>>,
    pub wave_groups: Vec<WaveGroup>,
    pub is_cyclic: bool,
}

/// Compute concurrent execution waves for agent tasks using Kahn's topological sort
pub fn schedule_dag(tasks_json: &str) -> Result<String> {
    let tasks: Vec<TaskNode> = serde_json::from_str(tasks_json)
        .with_context(|| "Failed to parse task nodes JSON for DAG scheduling")?;

    let mut tier_map: HashMap<String, String> = HashMap::new();
    let mut in_degree: HashMap<String, usize> = HashMap::new();
    let mut adj_list: HashMap<String, Vec<String>> = HashMap::new();
    let mut all_ids: HashSet<String> = HashSet::new();

    for task in &tasks {
        if task.id.trim().is_empty() {
            anyhow::bail!("Invalid task node: every task must have a non-empty task ID");
        }
        if !all_ids.insert(task.id.clone()) {
            anyhow::bail!("Duplicate task ID detected in DAG: '{}'", task.id);
        }
        tier_map.insert(
            task.id.clone(),
            task.tier.clone().unwrap_or_else(|| "fast".to_string()),
        );
        in_degree.entry(task.id.clone()).or_insert(0);
        adj_list.entry(task.id.clone()).or_default();
    }

    for task in &tasks {
        if let Some(deps) = &task.dependencies {
            let mut unique_deps = HashSet::new();
            for dep in deps {
                if !all_ids.contains(dep) {
                    anyhow::bail!(
                        "Task '{}' declares dependency on nonexistent task '{}'",
                        task.id,
                        dep
                    );
                }
                if unique_deps.insert(dep) {
                    adj_list
                        .entry(dep.clone())
                        .or_default()
                        .push(task.id.clone());
                    *in_degree.entry(task.id.clone()).or_insert(0) += 1;
                }
            }
        }
    }

    let mut waves: Vec<Vec<String>> = Vec::new();
    let mut wave_groups: Vec<WaveGroup> = Vec::new();
    let mut current_wave: Vec<String> = in_degree
        .iter()
        .filter(|(_, &deg)| deg == 0)
        .map(|(id, _)| id.clone())
        .collect();

    // Sort current wave alphabetically for deterministic execution order
    current_wave.sort();

    let mut processed_count = 0;
    let mut wave_idx = 0;

    while !current_wave.is_empty() {
        processed_count += current_wave.len();
        let mut next_candidates = Vec::new();

        let mut fast_tasks = Vec::new();
        let mut deep_tasks = Vec::new();

        for node_id in &current_wave {
            if tier_map.get(node_id).map(|s| s.as_str()) == Some("deep") {
                deep_tasks.push(node_id.clone());
            } else {
                fast_tasks.push(node_id.clone());
            }

            if let Some(neighbors) = adj_list.get(node_id) {
                for neighbor in neighbors {
                    if let Some(deg) = in_degree.get_mut(neighbor) {
                        *deg -= 1;
                        if *deg == 0 {
                            next_candidates.push(neighbor.clone());
                        }
                    }
                }
            }
        }

        wave_groups.push(WaveGroup {
            wave_index: wave_idx,
            tasks: current_wave.clone(),
            fast_tasks,
            deep_tasks,
        });

        waves.push(current_wave);
        next_candidates.sort();
        next_candidates.dedup();
        current_wave = next_candidates;
        wave_idx += 1;
    }

    let is_cyclic = processed_count < tasks.len();
    let result = DagScheduleResult {
        success: !is_cyclic,
        total_tasks: tasks.len(),
        total_waves: waves.len(),
        waves,
        wave_groups,
        is_cyclic,
    };

    Ok(serde_json::to_string_pretty(&result)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_dag_schedule_linear() {
        let json = r#"[
            {"id": "lint-runner", "dependencies": []},
            {"id": "type-safety", "dependencies": ["lint-runner"]},
            {"id": "security-auditor", "dependencies": ["type-safety"]}
        ]"#;

        let res_str = schedule_dag(json).unwrap();
        let res: DagScheduleResult = serde_json::from_str(&res_str).unwrap();

        assert!(res.success);
        assert_eq!(res.total_waves, 3);
        assert_eq!(res.waves[0], vec!["lint-runner"]);
        assert_eq!(res.waves[1], vec!["type-safety"]);
        assert_eq!(res.waves[2], vec!["security-auditor"]);
    }

    #[test]
    fn test_dag_schedule_parallel() {
        let json = r#"[
            {"id": "lint-runner", "dependencies": [], "tier": "fast"},
            {"id": "type-safety", "dependencies": [], "tier": "fast"},
            {"id": "security-auditor", "dependencies": ["lint-runner", "type-safety"], "tier": "deep"}
        ]"#;

        let res_str = schedule_dag(json).unwrap();
        let res: DagScheduleResult = serde_json::from_str(&res_str).unwrap();

        assert!(res.success);
        assert_eq!(res.total_waves, 2);
        assert_eq!(res.waves[0], vec!["lint-runner", "type-safety"]);
        assert_eq!(res.waves[1], vec!["security-auditor"]);
        assert_eq!(
            res.wave_groups[0].fast_tasks,
            vec!["lint-runner", "type-safety"]
        );
        assert_eq!(res.wave_groups[1].deep_tasks, vec!["security-auditor"]);
    }

    #[test]
    fn test_dag_schedule_cyclic() {
        let json = r#"[
            {"id": "task-a", "dependencies": ["task-b"]},
            {"id": "task-b", "dependencies": ["task-a"]}
        ]"#;

        let res_str = schedule_dag(json).unwrap();
        let res: DagScheduleResult = serde_json::from_str(&res_str).unwrap();

        assert!(!res.success);
        assert!(res.is_cyclic);
    }

    #[test]
    fn test_dag_schedule_single_node() {
        let json = r#"[
            {"id": "solo-task", "dependencies": []}
        ]"#;

        let res_str = schedule_dag(json).unwrap();
        let res: DagScheduleResult = serde_json::from_str(&res_str).unwrap();

        assert!(res.success);
        assert_eq!(res.total_waves, 1);
        assert_eq!(res.waves[0], vec!["solo-task"]);
    }

    #[test]
    fn test_dag_schedule_reject_duplicate_id() {
        let json = r#"[
            {"id": "task-dup", "dependencies": []},
            {"id": "task-dup", "dependencies": []}
        ]"#;

        let res = schedule_dag(json);
        assert!(res.is_err());
        assert!(res.unwrap_err().to_string().contains("Duplicate task ID"));
    }

    #[test]
    fn test_dag_schedule_reject_missing_dependency() {
        let json = r#"[
            {"id": "task-a", "dependencies": ["nonexistent-prereq"]}
        ]"#;

        let res = schedule_dag(json);
        assert!(res.is_err());
        assert!(res.unwrap_err().to_string().contains("nonexistent task"));
    }

    #[test]
    fn test_dag_schedule_duplicate_dependency_dedup() {
        let json = r#"[
            {"id": "task-root", "dependencies": []},
            {"id": "task-child", "dependencies": ["task-root", "task-root"]}
        ]"#;

        let res_str = schedule_dag(json).unwrap();
        let res: DagScheduleResult = serde_json::from_str(&res_str).unwrap();
        assert!(res.success);
        assert_eq!(res.total_waves, 2);
        assert_eq!(res.waves[0], vec!["task-root"]);
        assert_eq!(res.waves[1], vec!["task-child"]);
    }

    #[test]
    fn test_dag_schedule_reject_empty_id() {
        let empty_json = r#"[{"id": "", "dependencies": []}]"#;
        let err = schedule_dag(empty_json).expect_err("Empty task ID must be rejected");
        assert!(err.to_string().contains("non-empty task ID"));

        let ws_json = r#"[{"id": "   ", "dependencies": []}]"#;
        let err_ws = schedule_dag(ws_json).expect_err("Whitespace task ID must be rejected");
        assert!(err_ws.to_string().contains("non-empty task ID"));
    }
}
