//! Fast AST & diff impact tier classifier for Tribunal Kit Rust Core Engine.
//! Aligned with JS `impact_classifier.js` and `decision_engine.js` monotonic rules.

use serde::{Deserialize, Serialize};

fn strip_zero_width(value: &str) -> String {
    value
        .chars()
        .filter(|&c| !matches!(c, '\u{200B}' | '\u{200C}' | '\u{200D}' | '\u{FEFF}'))
        .collect()
}

fn contains_word_ci(haystack_lower: &str, word: &str) -> bool {
    let bytes = haystack_lower.as_bytes();
    let w_bytes = word.as_bytes();
    if w_bytes.is_empty() || bytes.len() < w_bytes.len() {
        return false;
    }
    let is_word_byte = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
    let mut start = 0;
    while let Some(pos) = haystack_lower[start..].find(word) {
        let idx = start + pos;
        let left_ok = idx == 0 || !is_word_byte(bytes[idx - 1]);
        let right_idx = idx + w_bytes.len();
        let right_ok = right_idx == bytes.len() || !is_word_byte(bytes[right_idx]);
        if left_ok && right_ok {
            return true;
        }
        start = idx + 1;
    }
    false
}

fn matches_high_risk_patterns(text: &str) -> bool {
    let lower = text.to_lowercase();
    const WORDS: &[&str] = &[
        "auth",
        "authentication",
        "authorization",
        "login",
        "sign-in",
        "sso",
        "oauth",
        "identity",
        "role",
        "roles",
        "access-control",
        "permission",
        "permissions",
        "ownership",
        "admin",
        "secret",
        "secrets",
        "credential",
        "credentials",
        "api key",
        "api keys",
        "signing-key",
        "signing-keys",
        "postgres",
        "sql",
        "schema",
        "migration",
        "transaction",
        "pool",
        "pools",
        "database",
        "db",
        "container",
        "containers",
        "privilege",
        "privileges",
        "deployment",
        "network policy",
        "network policies",
        "tls",
        "certificate",
        "certificates",
        "ci",
        "redis",
        "docker",
        "password",
        "passwords",
        "token",
        "tokens",
        "jwt",
        "rbac",
        "infrastructure",
        "provisioning",
        "session",
        "sessions",
    ];
    WORDS.iter().any(|w| contains_word_ci(&lower, w))
}

fn matches_high_risk_extension(text: &str) -> bool {
    let lower = text.to_lowercase();
    [".sql", ".prisma", ".tf", ".tofu"].iter().any(|ext| {
        lower.ends_with(ext)
            || lower.contains(&format!("{ext} "))
            || lower.contains(&format!("{ext}\n"))
    })
}

fn matches_critical_pattern(value: &str) -> bool {
    let lower = value.to_lowercase().replace('\\', "/");
    let critical_substrings = [
        "auth",
        "security",
        "payment",
        "billing",
        "schema",
        "migration",
        "permission",
        "jwt",
        "crypto",
        "secret",
        "eval",
        "credential",
        "package.json",
        "package-lock.json",
        "pnpm-lock.yaml",
        "yarn.lock",
        "cargo.lock",
        "cargo.toml",
        ".github/workflows",
        ".agent/",
        ".tribunal/",
        "dockerfile",
        "docker-compose",
        ".env",
        "server.js",
    ];
    critical_substrings.iter().any(|p| lower.contains(p))
        || lower.ends_with(".tf")
        || lower.ends_with(".tfvars")
        || matches_high_risk_patterns(&lower)
        || matches_high_risk_extension(&lower)
}

fn matches_secret_or_exec_in_diff(diff: &str) -> bool {
    let lower = diff.to_lowercase();
    if (lower.contains("-----begin ") && lower.contains("key-----"))
        || diff.contains("AKIA")
        || diff.contains("eyJ")
    {
        // Confirm AKIA<16> or JWT header.payload or PEM block
        let has_akia = diff.match_indices("AKIA").any(|(idx, _)| {
            diff[idx + 4..]
                .chars()
                .take(16)
                .filter(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
                .count()
                == 16
        });
        let has_jwt = diff
            .split_whitespace()
            .any(|tok| tok.starts_with("eyJ") && tok.split('.').count() >= 2 && tok.len() > 24);
        if (lower.contains("-----begin ") && lower.contains("key-----")) || has_akia || has_jwt {
            return true;
        }
    }
    const SECRET_KEYS: &[&str] = &[
        "api_key",
        "api-key",
        "apikey",
        "secret",
        "secret_key",
        "secret-key",
        "password",
        "bearer",
        "auth_token",
        "auth-token",
        "access_key",
        "access_key_id",
        "aws_secret",
    ];
    for line in lower.lines() {
        for key in SECRET_KEYS {
            if let Some(pos) = line.find(key) {
                let after = line[pos + key.len()..].trim_start();
                if let Some(rest) = after.strip_prefix(':').or_else(|| after.strip_prefix('=')) {
                    let val = rest.trim().trim_matches(|c| c == '\'' || c == '"');
                    if val.len() >= 6 {
                        return true;
                    }
                }
            }
        }
    }
    false
}

fn diff_has_added_code(diff: &str) -> bool {
    const PREFIXES: &[&str] = &[
        "const ",
        "let ",
        "var ",
        "function ",
        "def ",
        "import ",
        "require",
        "class ",
        "export ",
        "db.",
        "select ",
        "update ",
        "delete ",
        "insert ",
        "jwt.",
        "auth.",
    ];
    for line in diff.lines() {
        if let Some(added) = line.strip_prefix('+') {
            if added.starts_with('+') {
                continue;
            }
            let trimmed_lower = added.trim_start().to_lowercase();
            if PREFIXES.iter().any(|p| trimmed_lower.starts_with(p)) {
                return true;
            }
        }
    }
    false
}

fn is_fast_pass_file(file: &str) -> bool {
    let f = file.to_lowercase();
    [
        ".css", ".scss", ".less", ".md", ".txt", ".svg", ".png", ".jpg",
    ]
    .iter()
    .any(|ext| f.ends_with(ext))
}

fn is_pure_doc_file(file: &str) -> bool {
    let f = file.to_lowercase().replace('\\', "/");
    [".md", ".txt", ".markdown", ".rst", ".adoc"]
        .iter()
        .any(|ext| f.ends_with(ext))
        || f.contains("docs/")
}

fn resolve_monotonic_impact_tier(files: &[String], lines: usize, task: &str, diff: &str) -> u8 {
    let file_count = files.len();
    let is_fast_pass = file_count > 0
        && file_count <= 2
        && lines <= 10
        && files.iter().all(|f| is_fast_pass_file(f));

    let base_tier: u8 = if is_fast_pass || (file_count == 0 && lines <= 5) {
        0
    } else if file_count <= 1 && lines <= 50 {
        1
    } else if file_count <= 5 && lines <= 200 {
        2
    } else {
        3
    };

    let is_pure_doc_files = file_count > 0 && files.iter().all(|f| is_pure_doc_file(f));
    let diff_matches_high_risk_code = diff_has_added_code(diff) && matches_high_risk_patterns(diff);
    let diff_has_high_risk = matches_high_risk_extension(diff)
        || diff_matches_high_risk_code
        || (!is_pure_doc_files && matches_high_risk_patterns(diff))
        || matches_secret_or_exec_in_diff(diff);

    let file_has_high_risk = files.iter().any(|f| {
        let fl = f.to_lowercase().replace('\\', "/");
        matches_high_risk_extension(&fl)
            || (!is_pure_doc_files && matches_high_risk_patterns(&fl))
            || fl.contains("docker")
            || fl.contains(".github/")
    });

    let combined_task_files = format!("{} {}", task, files.join(" "));
    let risk_evidence_tier: u8 = if diff_has_high_risk
        || file_has_high_risk
        || (!is_pure_doc_files && matches_high_risk_patterns(&combined_task_files))
    {
        3
    } else {
        0
    };

    if is_pure_doc_files && !diff_has_high_risk && !file_has_high_risk {
        return 0;
    }

    let word_count = task.split_whitespace().count();
    let ambiguity_tier: u8 = if word_count > 0
        && word_count <= 2
        && file_count > 0
        && !is_pure_doc_files
        && !is_fast_pass
    {
        2
    } else {
        0
    };

    base_tier.max(risk_evidence_tier).max(ambiguity_tier)
}

#[allow(dead_code)]
#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum ImpactTier {
    Tier0FastPass,
    Tier1Express,
    Tier2Targeted,
    Tier3Gauntlet,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ImpactResult {
    pub tier: u8,
    pub tier_name: String,
    pub score: f32,
    pub require_gate: bool,
    pub max_reviewers: usize,
    pub fast_pass: bool,
    pub reasoning: Vec<String>,
    pub recommended_reviewers: Vec<String>,
    pub domain_hint: String,
}

// ── Domain Detection ────────────────────────────────────────────────────────

fn detect_domain_from_files(files: &[String], task: &str) -> String {
    let task_lower = task.to_lowercase();

    // Check task keywords first (highest signal)
    if task_lower.contains("auth")
        || task_lower.contains("security")
        || task_lower.contains("injection")
        || task_lower.contains("xss")
        || task_lower.contains("csrf")
    {
        return "security".to_string();
    }
    if task_lower.contains("schema")
        || task_lower.contains("migration")
        || task_lower.contains("database")
        || task_lower.contains("sql")
        || task_lower.contains("prisma")
    {
        return "database".to_string();
    }
    if task_lower.contains("deploy")
        || task_lower.contains("docker")
        || task_lower.contains("ci/cd")
        || task_lower.contains("pipeline")
        || task_lower.contains("terraform")
    {
        return "devops".to_string();
    }
    if task_lower.contains("test") || task_lower.contains("spec") || task_lower.contains("coverage")
    {
        return "testing".to_string();
    }

    // Check file extensions
    for file in files {
        let f = file.to_lowercase();
        if f.ends_with(".tsx")
            || f.ends_with(".jsx")
            || f.ends_with(".css")
            || f.ends_with(".scss")
            || f.ends_with(".vue")
            || f.ends_with(".svelte")
        {
            return "frontend".to_string();
        }
        if f.ends_with(".sql")
            || f.contains("migration")
            || f.contains("schema.prisma")
            || f.contains("drizzle")
        {
            return "database".to_string();
        }
        if f.ends_with(".py") || f.contains("fastapi") || f.contains("django") {
            return "backend".to_string();
        }
        if f.ends_with(".rs") {
            return "backend".to_string();
        }
        if f.ends_with(".swift")
            || f.ends_with(".kt")
            || f.contains("expo")
            || f.contains("react-native")
        {
            return "mobile".to_string();
        }
        if f.contains("dockerfile")
            || f.contains(".yml")
            || f.contains(".yaml")
            || f.contains("terraform")
            || f.contains(".tf")
        {
            return "devops".to_string();
        }
        if f.contains(".test.") || f.contains(".spec.") || f.contains("__tests__") {
            return "testing".to_string();
        }
    }

    // Default to backend for .ts/.js (most common)
    for file in files {
        let f = file.to_lowercase();
        if f.ends_with(".ts") || f.ends_with(".js") {
            // Check if it's a route/API file
            if f.contains("api/")
                || f.contains("route")
                || f.contains("server")
                || f.contains("middleware")
            {
                return "backend".to_string();
            }
            // Check if it's a component/page
            if f.contains("component")
                || f.contains("page")
                || f.contains("layout")
                || f.contains("app/")
            {
                return "frontend".to_string();
            }
        }
    }

    "meta".to_string()
}

fn get_reviewers_for_domain(domain: &str, tier: u8) -> Vec<String> {
    // Tier 0: no reviewers (fast pass)
    if tier == 0 {
        return Vec::new();
    }

    let all_reviewers: Vec<&str> = match domain {
        "frontend" => vec![
            "logic-reviewer",
            "type-safety-reviewer",
            "frontend-reviewer",
            "ui-ux-auditor",
            "accessibility-reviewer",
            "visual-reviewer",
            "interaction-reviewer",
            "complexity-reviewer",
        ],
        "backend" => vec![
            "logic-reviewer",
            "security-auditor",
            "type-safety-reviewer",
            "resilience-reviewer",
            "schema-reviewer",
            "dependency-reviewer",
            "performance-reviewer",
            "complexity-reviewer",
        ],
        "database" => vec![
            "logic-reviewer",
            "security-auditor",
            "sql-reviewer",
            "schema-reviewer",
            "db-latency-auditor",
            "complexity-reviewer",
        ],
        "security" => vec![
            "security-auditor",
            "logic-reviewer",
            "penetration-tester",
            "resilience-reviewer",
            "dependency-reviewer",
            "complexity-reviewer",
        ],
        "devops" => vec![
            "pipeline-reviewer",
            "security-auditor",
            "resilience-reviewer",
            "dependency-reviewer",
            "complexity-reviewer",
        ],
        "testing" => vec![
            "logic-reviewer",
            "test-coverage-reviewer",
            "type-safety-reviewer",
            "complexity-reviewer",
        ],
        "mobile" => vec![
            "logic-reviewer",
            "mobile-reviewer",
            "frontend-reviewer",
            "type-safety-reviewer",
            "performance-reviewer",
            "complexity-reviewer",
        ],
        "motion" => vec![
            "frontend-reviewer",
            "visual-reviewer",
            "interaction-reviewer",
            "ui-ux-auditor",
        ],
        _ => vec![
            "logic-reviewer",
            "security-auditor",
            "type-safety-reviewer",
            "complexity-reviewer",
        ],
    };

    // Adaptive wave sizing by tier
    let max_count = match tier {
        1 => 3,                   // Express: top 3 reviewers
        2 => 6,                   // Targeted: top 6 reviewers
        3 => all_reviewers.len(), // Gauntlet: all domain reviewers
        _ => 0,
    };

    all_reviewers
        .into_iter()
        .take(max_count)
        .map(|s| s.to_string())
        .collect()
}

// ── Main Classification ─────────────────────────────────────────────────────

#[cfg(test)]
pub fn classify_impact(files: &[String], diff_lines: usize, task: &str) -> ImpactResult {
    classify_impact_with_diff(files, Some(diff_lines), task, "")
}

pub fn classify_impact_with_diff(
    files: &[String],
    diff_lines: Option<usize>,
    task: &str,
    diff: &str,
) -> ImpactResult {
    let clean_files: Vec<String> = files
        .iter()
        .map(|f| strip_zero_width(f).trim().replace('\\', "/"))
        .filter(|f| !f.is_empty())
        .collect();
    let clean_task = strip_zero_width(task);
    let clean_diff = strip_zero_width(diff);
    let effective_lines = diff_lines.unwrap_or_else(|| {
        if clean_diff.is_empty() {
            0
        } else {
            clean_diff.lines().count()
        }
    });

    if clean_files.is_empty()
        && clean_diff.is_empty()
        && clean_task.trim().is_empty()
        && effective_lines == 0
    {
        let domain_hint = "security".to_string();
        let recommended_reviewers = get_reviewers_for_domain(&domain_hint, 3);
        let max_reviewers = recommended_reviewers.len();
        return ImpactResult {
            tier: 3,
            tier_name: "Full Gauntlet".to_string(),
            score: 1.0,
            require_gate: true,
            max_reviewers,
            fast_pass: false,
            reasoning: vec![
                "Fail-closed: No governance context (files, lines, task, or diff) supplied"
                    .to_string(),
            ],
            recommended_reviewers,
            domain_hint,
        };
    }

    let mut score: f32 = 0.2;
    let mut reasoning = Vec::new();

    let is_critical_file = clean_files.iter().any(|f| matches_critical_pattern(f));
    let is_critical_task = !clean_task.trim().is_empty() && matches_critical_pattern(&clean_task);
    let is_critical_diff = !clean_diff.trim().is_empty()
        && (matches_critical_pattern(&clean_diff) || matches_secret_or_exec_in_diff(&clean_diff));
    let is_critical = is_critical_file || is_critical_task || is_critical_diff;

    if is_critical {
        score += 0.6;
        reasoning.push("Critical path or secret pattern detected".to_string());
    }

    let all_fast_pass = !clean_files.is_empty() && clean_files.iter().all(|f| is_fast_pass_file(f));
    if all_fast_pass {
        score -= 0.25;
        reasoning.push("All modified files are low-risk assets (styles/docs/assets)".to_string());
    }

    if !is_critical {
        if effective_lines <= 10 {
            score -= 0.15;
            reasoning.push("Small diff size (<= 10 lines)".to_string());
        } else if effective_lines > 100 {
            score += 0.3;
            reasoning.push("Large diff size (> 100 lines)".to_string());
        } else if effective_lines > 30 {
            score += 0.15;
            reasoning.push("Medium diff size (30-100 lines)".to_string());
        }
    } else if effective_lines > 100 {
        score += 0.3;
        reasoning.push("Large diff size in critical path (> 100 lines)".to_string());
    } else if effective_lines > 30 {
        score += 0.15;
        reasoning.push("Medium diff size in critical path (30-100 lines)".to_string());
    }

    let task_lower = clean_task.to_lowercase();
    if [
        "typo",
        "fix comment",
        "format",
        "lint",
        "rename",
        "css",
        "style",
        "docs",
        "readme",
    ]
    .iter()
    .any(|kw| task_lower.contains(kw))
    {
        score -= 0.2;
        reasoning.push("Task signals simple edit or formatting".to_string());
    }
    if [
        "refactor",
        "rewrite",
        "architecture",
        "redesign",
        "migration",
        "overhaul",
        "security",
    ]
    .iter()
    .any(|kw| task_lower.contains(kw))
    {
        score += 0.35;
        reasoning.push("Task signals structural refactor or security review".to_string());
    }

    let mut clamped_score = score.clamp(0.0, 1.0);
    let mut tier: u8 = if is_critical {
        clamped_score = clamped_score.max(0.85);
        3
    } else if clamped_score < 0.15 && all_fast_pass {
        0
    } else if clamped_score < 0.35 {
        1
    } else if clamped_score < 0.70 {
        2
    } else {
        3
    };

    let monotonic_tier =
        resolve_monotonic_impact_tier(&clean_files, effective_lines, &clean_task, &clean_diff);
    let single_non_critical_express = tier == 1
        && monotonic_tier == 2
        && clean_files.len() == 1
        && effective_lines <= 50
        && !is_critical;
    if !single_non_critical_express && monotonic_tier > tier {
        tier = monotonic_tier;
        clamped_score = clamped_score.max(match tier {
            3 => 0.85,
            2 => 0.45,
            1 => 0.2,
            _ => 0.0,
        });
        reasoning.push(format!(
            "Monotonic safety alignment upgraded tier to Tier {tier}"
        ));
    }

    let domain_hint = detect_domain_from_files(&clean_files, &clean_task);
    let recommended_reviewers = get_reviewers_for_domain(&domain_hint, tier);
    let max_reviewers = recommended_reviewers.len();
    let tier_name = match tier {
        0 => "Fast-Pass",
        1 => "Express Pass",
        2 => "Targeted Audit",
        _ => "Full Gauntlet",
    }
    .to_string();

    ImpactResult {
        tier,
        tier_name,
        score: clamped_score,
        require_gate: tier >= 2,
        max_reviewers,
        fast_pass: tier == 0,
        reasoning,
        recommended_reviewers,
        domain_hint,
    }
}

// ── Tests ───────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_domain_hint_from_extension() {
        let files = vec!["src/components/Header.tsx".to_string()];
        let result = classify_impact(&files, 20, "refactor header component");
        assert_eq!(result.domain_hint, "frontend");
    }

    #[test]
    fn test_domain_hint_database() {
        let files = vec!["prisma/schema.prisma".to_string()];
        let result = classify_impact(&files, 50, "add user table migration");
        assert_eq!(result.domain_hint, "database");
    }

    #[test]
    fn test_recommended_reviewers_backend() {
        let files = vec!["src/api/users.ts".to_string()];
        let result = classify_impact(&files, 50, "add user API endpoint");
        assert_eq!(result.domain_hint, "backend");
        assert!(result
            .recommended_reviewers
            .contains(&"logic-reviewer".to_string()));
        assert!(result
            .recommended_reviewers
            .contains(&"security-auditor".to_string()));
    }

    #[test]
    fn test_tier0_no_reviewers() {
        let files = vec!["README.md".to_string()];
        let result = classify_impact(&files, 2, "fix typo in readme");
        assert_eq!(result.tier, 0);
        assert!(result.recommended_reviewers.is_empty());
        assert!(result.fast_pass);
    }

    #[test]
    fn test_tier3_critical_all_reviewers() {
        let files = vec!["src/auth/login.ts".to_string()];
        let result = classify_impact(&files, 200, "refactor auth flow security");
        assert_eq!(result.tier, 3);
        assert!(result.recommended_reviewers.len() >= 4);
        assert!(result.require_gate);
    }

    #[test]
    fn test_security_domain_from_task() {
        let files = vec!["src/utils/helper.ts".to_string()];
        let result = classify_impact(&files, 30, "fix SQL injection vulnerability");
        assert_eq!(result.domain_hint, "security");
    }

    #[test]
    fn test_empty_context_fails_closed_tier3() {
        let files: Vec<String> = Vec::new();
        let result = classify_impact(&files, 0, "");
        assert_eq!(result.tier, 3);
        assert_eq!(result.tier_name, "Full Gauntlet");
        assert!(result.require_gate);
        assert!(!result.fast_pass);
        assert!(!result.recommended_reviewers.is_empty());
    }

    #[test]
    fn test_zero_width_evasion_and_diff_secret_tier3() {
        // Zero-width space embedded in "au\u{200B}th" must still resolve to Tier 3
        let files = vec!["src/au\u{200B}th/login.ts".to_string()];
        let zw_res = classify_impact_with_diff(&files, Some(5), "small fix", "");
        assert_eq!(zw_res.tier, 3);

        // Documentation change with embedded secret in diff must escalate to Tier 3
        let docs = vec!["docs/guide.md".to_string()];
        let secret_diff = "+api_key = \"super_secret_value_12345\"";
        let diff_res = classify_impact_with_diff(&docs, Some(3), "update docs", secret_diff);
        assert_eq!(diff_res.tier, 3);
    }
}
