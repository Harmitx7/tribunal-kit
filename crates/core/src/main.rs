use anyhow::{Context, Result};
use clap::{Parser, Subcommand};
use indicatif::{ProgressBar, ProgressStyle};
use owo_colors::OwoColorize;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

mod commands;
mod tui;

// ── CLI Argument Definitions ────────────────────────────────────────────────
// clap derives the full CLI schema at compile time — no runtime parsing ambiguity.

#[derive(Parser)]
#[command(
    name = "tribunal-core",
    version,
    about = "High-performance Rust core for Tribunal-Kit",
    long_about = "Anti-Hallucination Agent System — Rust Engine.\n\
                  Handles init, validation, and schema enforcement at native speed."
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Initialize a new tribunal configuration in the target directory
    Init {
        /// Target directory to initialize (defaults to current directory)
        #[arg(default_value = ".")]
        path: String,

        /// Overwrite existing .agent/ directory if present
        #[arg(long, default_value_t = false)]
        force: bool,

        /// Preview actions without writing any files
        #[arg(long, default_value_t = false)]
        dry_run: bool,

        /// Suppress all output
        #[arg(long, default_value_t = false)]
        quiet: bool,

        /// Install only core agents and skills
        #[arg(long, default_value_t = false)]
        minimal: bool,

        /// Internal: Absolute path to the source tribunal-kit package
        #[arg(long)]
        source_dir: String,
    },

    /// Validate a JSON payload or .agent/ structure against strict tribunal schemas
    Validate {
        /// Path to the JSON file to validate (optional, validates .agent/ if omitted)
        #[arg(short, long, alias = "target")]
        file: Option<String>,

        /// Schema type to validate against (optional, auto-detected if omitted)
        #[arg(short, long, alias = "type")]
        schema: Option<SchemaType>,

        /// Target workspace directory for .agent/ validation (defaults to current directory)
        #[arg(long, default_value = ".")]
        path: String,

        /// Output machine-readable JSON
        #[arg(long, default_value_t = false)]
        json: bool,

        /// Suppress non-essential output
        #[arg(short, long, default_value_t = false)]
        quiet: bool,
    },

    /// Check installation status
    Status {
        /// Target directory to check (defaults to current directory)
        #[arg(default_value = ".")]
        path: String,

        /// Output machine-readable JSON
        #[arg(long, default_value_t = false)]
        json: bool,

        /// Suppress non-essential output
        #[arg(long, default_value_t = false)]
        quiet: bool,
    },

    /// Interactive real-time TUI swarm monitor dashboard
    Cockpit {
        /// Target directory to inspect (defaults to current directory)
        #[arg(default_value = ".")]
        path: String,

        /// Output machine-readable JSON
        #[arg(long, default_value_t = false)]
        json: bool,

        /// Suppress non-essential output
        #[arg(long, default_value_t = false)]
        quiet: bool,
    },

    /// Sync IDE bridge configurations
    Sync {
        /// Target directory to sync (defaults to current directory)
        #[arg(default_value = ".")]
        path: String,

        /// Suppress output
        #[arg(long, default_value_t = false)]
        quiet: bool,
    },

    /// Manage git hooks
    Hook {
        /// Target directory
        #[arg(default_value = ".")]
        path: String,
    },

    /// Uninstall tribunal configuration
    Uninstall {
        /// Target directory
        #[arg(default_value = ".")]
        path: String,

        /// Preview actions without writing any files
        #[arg(long, default_value_t = false)]
        dry_run: bool,

        /// Suppress output
        #[arg(long, default_value_t = false)]
        quiet: bool,
    },

    /// 4-Type Taxonomy Persistent Memory Engine
    Memory {
        /// Memory subcommand
        #[command(subcommand)]
        action: MemoryAction,

        /// Target directory (defaults to current directory)
        #[arg(long, global = true, default_value = ".")]
        path: String,

        /// Suppress output
        #[arg(long, global = true, default_value_t = false)]
        quiet: bool,
    },

    /// Bounded edit step for SkillOpt text-space optimization
    OptimizeStep {
        /// Path to the skill file to optimize
        #[arg(long)]
        skill_path: String,

        /// JSON string containing the proposed edits
        #[arg(long)]
        edits_json: String,

        /// Maximum edit budget L_t
        #[arg(long, default_value_t = 4)]
        budget: u32,

        /// Optional target workspace/repository root directory
        #[arg(long)]
        cwd: Option<String>,
    },

    /// Rapid context minification for orchestrator token saving
    MinContext {
        /// Path to the file to minify
        #[arg(short, long)]
        file: String,

        /// Maximum lines to retain
        #[arg(long)]
        max_lines: Option<usize>,

        /// Suppress non-essential stderr output
        #[arg(short, long, default_value_t = false)]
        quiet: bool,
    },

    /// Compute concurrent execution waves for agent tasks using Kahn's topological sort
    DagSchedule {
        /// JSON array string of tasks with id and dependencies
        #[arg(short, long)]
        tasks: String,

        /// Suppress non-essential stderr warnings
        #[arg(short, long, default_value_t = false)]
        quiet: bool,
    },

    /// Strip redundant comments and whitespace to compress agent context payloads
    ContextCompress {
        /// Path to the file to compress
        #[arg(short, long)]
        file: String,

        /// Maximum lines to retain
        #[arg(long)]
        max_lines: Option<usize>,

        /// Suppress non-essential stderr output
        #[arg(short, long, default_value_t = false)]
        quiet: bool,
    },

    /// Fast native resolution of agent rules, skills, and context graphs
    ContextBroker {
        /// Target repository path
        #[arg(long, default_value = ".")]
        repo_path: String,

        /// Target file path to resolve context for
        #[arg(long)]
        target_file: Option<String>,
    },

    /// Fast AST and diff governance impact tiering
    ImpactTier {
        /// Comma-separated list of modified files
        #[arg(long, default_value = "")]
        files: String,

        /// Number of diff lines
        #[arg(long)]
        lines: Option<i64>,

        /// Task description
        #[arg(long, default_value = "")]
        task: String,

        /// Optional raw git diff content for risk/secret scanning
        #[arg(long, default_value = "")]
        diff: String,

        /// Suppress non-essential stderr output
        #[arg(long, default_value_t = false)]
        quiet: bool,
    },

    /// Generate AOT Semantic Context Graph
    Graph {
        /// Target directory to scan
        #[arg(default_value = ".")]
        path: String,
    },

    /// Subagent-Driven Development (SDD) workspace, brief slicing, and diff packaging
    Sdd {
        #[command(subcommand)]
        action: SddAction,

        /// Suppress output path printing
        #[arg(long, global = true, default_value_t = false)]
        quiet: bool,
    },

    /// Compute composite fitness scores for skills
    Fitness {
        /// Path to the skills directory (defaults to .agent/skills)
        #[arg(long, default_value = ".agent/skills")]
        skills_dir: String,

        /// Optional: score a single skill file path
        #[arg(long)]
        skill: Option<String>,

        /// Target directory (for output to .tribunal/fitness/)
        #[arg(long, default_value = ".")]
        repo_path: String,

        /// Persist fitness reports to .tribunal/fitness/ in directory mode
        #[arg(long, default_value_t = false)]
        write: bool,

        /// Evaluate in memory without writing .tribunal/fitness/
        #[arg(long, default_value_t = false)]
        dry_run: bool,

        /// Suppress non-essential stderr output
        #[arg(short, long, default_value_t = false)]
        quiet: bool,
    },

    /// Record a dispatch telemetry event
    TelemetryRecord {
        /// JSON string of the DispatchEvent
        #[arg(long)]
        event: String,

        /// Target repository path
        #[arg(long, default_value = ".")]
        repo_path: String,
    },

    /// Summarize dispatch telemetry
    TelemetrySummary {
        /// Target repository path
        #[arg(long, default_value = ".")]
        repo_path: String,

        /// Persist summary.json to .tribunal/telemetry/ under ownership lock
        #[arg(long, alias = "publish", default_value_t = false)]
        write: bool,
    },

    /// Resolve skill dependencies for a given set of requested skills
    ResolveSkills {
        /// Skills directory
        #[arg(long)]
        skills_dir: String,

        /// Comma-separated list of requested skill names
        #[arg(long)]
        skills: String,
    },

    /// Generate an agent telemetry heatmap
    Heatmap {
        /// Target repository path
        #[arg(long, default_value = ".")]
        repo_path: String,

        /// Output machine-readable JSON
        #[arg(long, default_value_t = false)]
        json: bool,
    },

    /// Cross-pollinate // VERIFY traps across skills in the same domain
    Pollinate {
        /// Skills directory
        #[arg(long)]
        skills_dir: String,

        /// Preview changes without modifying any files
        #[arg(long, default_value_t = false)]
        dry_run: bool,
    },

    /// Render competitive skill leaderboard
    Leaderboard {
        /// Skills directory
        #[arg(long)]
        skills_dir: String,

        /// Target repository path
        #[arg(long, default_value = ".")]
        repo_path: String,

        /// Limit number of skills to display
        #[arg(long, default_value_t = 20)]
        limit: usize,
    },

    /// Run and publish synthetic benchmarks
    Benchmark {
        /// Skills directory
        #[arg(long)]
        skills_dir: String,

        /// Target repository path
        #[arg(long, default_value = ".")]
        repo_path: String,

        /// Publish benchmark results
        #[arg(long, default_value_t = false)]
        publish: bool,

        /// Output machine-readable JSON
        #[arg(long, default_value_t = false)]
        json: bool,

        /// Suppress non-JSON human output
        #[arg(short, long, default_value_t = false)]
        quiet: bool,
    },

    /// Generate Skill Genome SVG visualization
    Genome {
        /// Skills directory
        #[arg(long)]
        skills_dir: String,

        /// Target repository path
        #[arg(long, default_value = ".")]
        repo_path: String,

        /// Suppress non-JSON human output
        #[arg(short, long, default_value_t = false)]
        quiet: bool,
    },

    /// AST Skill Compiler: Compresses skills into a dense YAML Super-Prompt
    Compile {
        /// Skills directory
        #[arg(long)]
        skills_dir: String,

        /// Comma-separated list of skills to compile
        #[arg(long)]
        skills: String,
    },

    /// The Darwinian Purge: Prunes weak skills and recommends fission for bloated ones
    Purge {
        /// Skills directory
        #[arg(long)]
        skills_dir: String,

        /// Preview actions without moving files
        #[arg(long, default_value_t = false)]
        dry_run: bool,
    },

    /// Extract AST metadata (imports, exports, types) from a TS/JS file
    AstExtract {
        /// Path to the TS/JS file
        #[arg(short, long)]
        file: String,
    },
}

#[derive(Subcommand)]
enum SddAction {
    /// Resolve and ensure the plan-scoped SDD workspace directory
    Workspace {
        /// Path to the implementation plan file
        #[arg(long)]
        plan: String,
    },

    /// Extract a single task's text from a plan file out-of-band
    Brief {
        /// Path to the implementation plan file
        #[arg(long)]
        plan: String,

        /// Task number to extract
        #[arg(long)]
        task: u32,

        /// Optional custom output file path
        #[arg(long)]
        out: Option<String>,
    },

    /// Initialize a per-task working scratchpad
    Scratchpad {
        /// Path to the implementation plan file
        #[arg(long)]
        plan: String,

        /// Task number for the scratchpad
        #[arg(long)]
        task: u32,

        /// Optional custom output file path
        #[arg(long)]
        out: Option<String>,
    },

    /// Generate an out-of-band diff package for Tribunal reviewer waves
    Diff {
        /// Path to the implementation plan file
        #[arg(long)]
        plan: String,

        /// Base git commit / revision
        #[arg(long)]
        base: String,

        /// Head git commit / revision
        #[arg(long)]
        head: String,

        /// Optional custom output file path
        #[arg(long)]
        out: Option<String>,
    },
}

#[derive(Subcommand)]
enum MemoryAction {
    /// Store a new memory entry
    Store {
        /// Memory type: episodic, semantic, procedural, working
        #[arg(long, value_enum)]
        r#type: commands::memory::MemoryType,

        /// The memory content to store
        #[arg(long)]
        content: String,

        /// Comma-separated tags for searchability
        #[arg(long, default_value = "")]
        tags: String,

        /// Session ID (for working memory)
        #[arg(long)]
        session_id: Option<String>,
    },

    /// Budget-constrained memory recall
    Recall {
        /// Search query
        #[arg(long)]
        query: Option<String>,

        /// Search query (positional)
        #[arg(value_name = "QUERY")]
        positional_query: Option<String>,

        /// Maximum token budget for recall (default: 2000)
        #[arg(long, default_value_t = 2000)]
        budget: u32,

        /// Session ID to scope working memories
        #[arg(long)]
        session_id: Option<String>,

        /// Read-only recall without mutating access stats or writing `.memory.idx`
        #[arg(long, default_value_t = false)]
        no_access_stats: bool,
    },

    /// Get a single memory entry by ID
    Get {
        /// Entry ID
        #[arg(long)]
        id: Option<u32>,

        /// Entry ID (positional)
        #[arg(value_name = "ID")]
        positional_id: Option<u32>,
    },

    /// Delete a memory entry by ID and record a tombstone
    Delete {
        /// Entry ID
        #[arg(long)]
        id: Option<u32>,

        /// Entry ID (positional)
        #[arg(value_name = "ID")]
        positional_id: Option<u32>,
    },

    /// Clear all WORKING memory entries and record tombstones
    ClearWorking,

    /// Garbage collect: remove expired episodic + all working memories
    Gc,

    /// Show memory index statistics
    Stats,

    /// Export MEMORY.md projection
    Export,
}

// ── Schema Types ────────────────────────────────────────────────────────────
// Every valid schema type is enumerated at compile time.
// If an LLM hallucinates a schema type, clap rejects it before main() runs.

#[derive(Clone, Debug, clap::ValueEnum)]
enum SchemaType {
    /// Agent definition schema
    Agent,
    /// Workflow definition schema
    Workflow,
    /// Skill definition schema
    Skill,
    /// Case law entry schema
    CaseLaw,
    /// Marathon feature spec schema
    Marathon,
    /// Memory entry schema
    Memory,
    /// Swarm worker payload schema
    Swarm,
    /// Micro-worker dispatch schema
    #[value(alias = "microworker")]
    MicroWorker,
    /// DAG execution payload schema
    Dag,
}

// ── Strict Data Schemas (Anti-Hallucination Barrier) ────────────────────────
// serde will REJECT any JSON that doesn't match these exact shapes.
// This is the mathematical guarantee against internal hallucination.

#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
struct DagTaskSchema {
    id: String,
    #[serde(default)]
    agent: Option<String>,
    #[serde(default)]
    target_agent: Option<String>,
    #[serde(default)]
    goal: Option<String>,
    #[serde(default)]
    task_description: Option<String>,
    #[serde(default)]
    deps: Vec<String>,
    #[serde(default)]
    files: Option<Vec<String>>,
    #[serde(default)]
    files_attached: Option<Vec<String>>,
    #[serde(default)]
    syscall: Option<String>,
    #[serde(default)]
    args: Option<Vec<String>>,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
struct DagPayloadSchema {
    tasks: Vec<DagTaskSchema>,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
struct MicroWorkerDispatch {
    target_agent: String,
    #[serde(default)]
    task_description: String,
    #[serde(default)]
    context_summary: String,
    #[serde(default)]
    files_attached: Vec<String>,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
struct MicroWorkerPayload {
    dispatch_micro_workers: Vec<MicroWorkerDispatch>,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
struct WorkerRequest {
    #[serde(default)]
    task_id: String,
    #[serde(default)]
    worker_type: String,
    #[serde(default)]
    target_agent: String,
    #[serde(default)]
    goal: String,
    #[serde(default)]
    context: String,
    #[serde(default)]
    files: Vec<String>,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
struct SwarmPayload {
    #[serde(default)]
    workers: Vec<WorkerRequest>,
    #[serde(default)]
    dispatch_micro_workers: Vec<MicroWorkerDispatch>,
}
// This is the mathematical guarantee against internal hallucination.

/// The output payload returned by the `init` command.
#[derive(Serialize, Deserialize, Debug)]
struct InitResult {
    status: InitStatus,
    path: String,
    files_copied: u32,
    agents_count: u32,
    workflows_count: u32,
    skills_count: u32,
    scripts_count: u32,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "snake_case")]
enum InitStatus {
    Success,
    AlreadyExists,
    Error,
    DryRun,
}

/// Schema for validating agent definition files.
#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
struct AgentSchema {
    name: String,
    description: String,
    #[serde(default)]
    skills: Vec<String>,
    #[serde(default)]
    triggers: Vec<String>,
}

/// Schema for validating case law entries.
#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
struct CaseLawEntry {
    id: u32,
    domain: String,
    violation: String,
    rejected_code: String,
    corrected_code: String,
    reason: String,
    severity: Severity,
    timestamp: String,
    #[serde(default)]
    overruled: bool,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "snake_case")]
enum Severity {
    Critical,
    High,
    Medium,
    Low,
}

/// Schema for marathon feature specs.
#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
struct MarathonFeature {
    id: u32,
    category: String,
    description: String,
    status: FeatureStatus,
    steps: Vec<String>,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "snake_case")]
enum FeatureStatus {
    Pending,
    InProgress,
    Pass,
    Fail,
    Blocked,
}

// ── Main Entry ──────────────────────────────────────────────────────────────

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();

    match cli.command {
        Commands::Init {
            path,
            force,
            dry_run,
            quiet,
            minimal,
            source_dir,
        } => cmd_init(&path, force, dry_run, quiet, minimal, &source_dir).await,

        Commands::Validate {
            file,
            schema,
            path,
            json,
            quiet,
        } => cmd_validate(file.as_deref(), schema.as_ref(), &path, json, quiet).await,

        Commands::Status { path, json, quiet } => cmd_status(&path, json, quiet).await,

        Commands::Cockpit { path, json, quiet } => cmd_cockpit(&path, json, quiet).await,

        Commands::Sync { path, quiet } => cmd_sync(&path, quiet).await,

        Commands::Hook { path } => cmd_hook(&path).await,

        Commands::Uninstall {
            path,
            dry_run,
            quiet,
        } => cmd_uninstall(&path, dry_run, quiet).await,

        Commands::Memory {
            action,
            path,
            quiet,
        } => cmd_memory(&path, action, quiet).await,

        Commands::OptimizeStep {
            skill_path,
            edits_json,
            budget,
            cwd,
        } => cmd_optimize_step(&skill_path, &edits_json, budget, cwd.as_deref()).await,

        Commands::MinContext {
            file,
            max_lines,
            quiet,
        } => cmd_min_context(&file, max_lines, quiet).await,

        Commands::DagSchedule { tasks, quiet } => cmd_dag_schedule(&tasks, quiet).await,

        Commands::ContextCompress {
            file,
            max_lines,
            quiet,
        } => cmd_context_compress(&file, max_lines, quiet).await,

        Commands::ContextBroker {
            repo_path,
            target_file,
        } => cmd_context_broker(&repo_path, target_file.as_deref()).await,

        Commands::ImpactTier {
            files,
            lines,
            task,
            diff,
            quiet,
        } => cmd_impact_tier(&files, lines, &task, &diff, quiet).await,

        Commands::Graph { path } => cmd_graph(&path).await,

        Commands::Sdd { action, quiet } => cmd_sdd(action, quiet).await,

        Commands::Fitness {
            skills_dir,
            skill,
            repo_path,
            write,
            dry_run,
            quiet,
        } => {
            cmd_fitness(
                &skills_dir,
                skill.as_deref(),
                &repo_path,
                write,
                dry_run,
                quiet,
            )
            .await
        }

        Commands::TelemetryRecord { event, repo_path } => {
            cmd_telemetry_record(&event, &repo_path).await
        }

        Commands::TelemetrySummary { repo_path, write } => {
            cmd_telemetry_summary(&repo_path, write).await
        }

        Commands::ResolveSkills { skills_dir, skills } => {
            cmd_resolve_skills(&skills_dir, &skills).await
        }

        Commands::Heatmap { repo_path, json } => cmd_heatmap(&repo_path, json).await,

        Commands::Pollinate {
            skills_dir,
            dry_run,
        } => cmd_pollinate(&skills_dir, dry_run).await,

        Commands::Leaderboard {
            skills_dir,
            repo_path,
            limit,
        } => cmd_leaderboard(&skills_dir, &repo_path, limit).await,

        Commands::Benchmark {
            skills_dir,
            repo_path,
            publish,
            json,
            quiet,
        } => cmd_benchmark(&skills_dir, &repo_path, publish, json, quiet).await,

        Commands::Genome {
            skills_dir,
            repo_path,
            quiet,
        } => cmd_genome(&skills_dir, &repo_path, quiet).await,

        Commands::Compile { skills_dir, skills } => cmd_compile(&skills_dir, &skills).await,

        Commands::Purge {
            skills_dir,
            dry_run,
        } => cmd_purge(&skills_dir, dry_run).await,

        Commands::AstExtract { file } => cmd_ast_extract(&file).await,
    }
}

async fn cmd_compile(skills_dir: &str, skills: &str) -> Result<()> {
    commands::compiler::cmd_compile(skills_dir, skills)
}

async fn cmd_purge(skills_dir: &str, dry_run: bool) -> Result<()> {
    commands::purge::cmd_purge(skills_dir, dry_run)
}

async fn cmd_ast_extract(file: &str) -> Result<()> {
    match commands::ast_extractor::extract_ast(file) {
        Ok(json_output) => {
            println!("{json_output}");
            Ok(())
        }
        Err(e) => {
            eprintln!("✖ AST extraction failed: {e:#}");
            std::process::exit(1);
        }
    }
}

async fn cmd_sdd(action: SddAction, quiet: bool) -> Result<()> {
    match action {
        SddAction::Workspace { plan } => {
            let ws = commands::sdd::sdd_workspace(&plan)?;
            if !quiet {
                println!("{}", ws.display());
            }
            Ok(())
        }
        SddAction::Brief { plan, task, out } => {
            let path = commands::sdd::sdd_brief(&plan, task, out.as_deref())?;
            if !quiet {
                println!("{}", path.display());
            }
            Ok(())
        }
        SddAction::Scratchpad { plan, task, out } => {
            let path = commands::sdd::sdd_scratchpad(&plan, task, out.as_deref())?;
            if !quiet {
                println!("{}", path.display());
            }
            Ok(())
        }
        SddAction::Diff {
            plan,
            base,
            head,
            out,
        } => {
            let path = commands::sdd::sdd_diff(&plan, &base, &head, out.as_deref())?;
            if !quiet {
                println!("{}", path.display());
            }
            Ok(())
        }
    }
}

// ── Sovereign Intelligence Drop 1 Command Handlers ──────────────────────────

async fn cmd_fitness(
    skills_dir: &str,
    skill: Option<&str>,
    repo_path: &str,
    write: bool,
    dry_run: bool,
    quiet: bool,
) -> Result<()> {
    if let Some(skill_path) = skill {
        match commands::fitness_scorer::score_skill(skill_path) {
            Ok(json_output) => {
                println!("{json_output}");
                Ok(())
            }
            Err(e) => {
                if !quiet {
                    eprintln!("✖ Fitness scoring failed: {e:#}");
                }
                std::process::exit(1);
            }
        }
    } else {
        let should_write = !dry_run || write;
        match commands::fitness_scorer::score_all_skills_with_write(
            skills_dir,
            repo_path,
            should_write && !dry_run,
        ) {
            Ok(json_output) => {
                if !quiet {
                    if let Ok(summary) = serde_json::from_str::<serde_json::Value>(&json_output) {
                        let total = summary["total_skills"].as_u64().unwrap_or(0);
                        let avg = summary["average_fitness"].as_f64().unwrap_or(0.0);
                        eprintln!("\n{}", "⚡ Skill Fitness Scoring Complete".bold());
                        eprintln!("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
                        eprintln!("  Total Skills Scored: {}", total.to_string().bold());
                        eprintln!("  Average Fitness:     {avg:.3}");
                        eprintln!("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n");
                    }
                }
                println!("{json_output}");
                Ok(())
            }
            Err(e) => {
                if !quiet {
                    eprintln!("✖ Fitness scoring failed: {e:#}");
                }
                std::process::exit(1);
            }
        }
    }
}

async fn cmd_telemetry_record(event_json: &str, repo_path: &str) -> Result<()> {
    match commands::telemetry::record_dispatch(event_json, repo_path) {
        Ok(json_output) => {
            println!("{json_output}");
            Ok(())
        }
        Err(e) => {
            eprintln!("✖ Telemetry record failed: {e:#}");
            std::process::exit(1);
        }
    }
}

async fn cmd_telemetry_summary(repo_path: &str, write: bool) -> Result<()> {
    match commands::telemetry::summarize_telemetry_with_write(repo_path, write) {
        Ok(json_output) => {
            println!("{json_output}");
            Ok(())
        }
        Err(e) => {
            eprintln!("✖ Telemetry summary failed: {e:#}");
            std::process::exit(1);
        }
    }
}

async fn cmd_resolve_skills(skills_dir: &str, skills_str: &str) -> Result<()> {
    let requested: Vec<String> = skills_str
        .split(',')
        .map(|s| s.trim().to_string())
        .collect();
    match commands::skill_resolver::resolve_skills(skills_dir, &requested) {
        Ok(json_output) => {
            println!("{json_output}");
            Ok(())
        }
        Err(e) => {
            eprintln!("✖ Skill resolution failed: {e:#}");
            std::process::exit(1);
        }
    }
}

async fn cmd_heatmap(repo_path: &str, json: bool) -> Result<()> {
    match commands::heatmap::generate_heatmap(repo_path) {
        Ok(json_output) => {
            if json {
                println!("{json_output}");
                return Ok(());
            }
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&json_output) {
                if let Some(ansi) = v["ansi_output"].as_str() {
                    println!("{ansi}");
                    return Ok(());
                }
            }
            println!("{json_output}");
            Ok(())
        }
        Err(e) => {
            eprintln!("✖ Heatmap generation failed: {e:#}");
            std::process::exit(1);
        }
    }
}

async fn cmd_pollinate(skills_dir: &str, dry_run: bool) -> Result<()> {
    match commands::pollinator::pollinate_skills_with_dry_run(skills_dir, dry_run) {
        Ok(json_output) => {
            println!("{json_output}");
            Ok(())
        }
        Err(e) => {
            eprintln!("✖ Pollination failed: {e:#}");
            std::process::exit(1);
        }
    }
}

async fn cmd_leaderboard(skills_dir: &str, repo_path: &str, limit: usize) -> Result<()> {
    match commands::leaderboard::render_leaderboard(skills_dir, repo_path, limit) {
        Ok(output) => {
            println!("{output}");
            Ok(())
        }
        Err(e) => {
            eprintln!("✖ Leaderboard generation failed: {e:#}");
            std::process::exit(1);
        }
    }
}

async fn cmd_benchmark(
    skills_dir: &str,
    repo_path: &str,
    publish: bool,
    json: bool,
    quiet: bool,
) -> Result<()> {
    match commands::benchmark::run_benchmark_with_options(
        skills_dir,
        repo_path,
        publish,
        quiet || json,
    ) {
        Ok(json_output) => {
            if json || !publish {
                println!("{json_output}");
            }
            Ok(())
        }
        Err(e) => {
            if !quiet {
                eprintln!("✖ Benchmark generation failed: {e:#}");
            }
            std::process::exit(1);
        }
    }
}

async fn cmd_genome(skills_dir: &str, repo_path: &str, quiet: bool) -> Result<()> {
    match commands::genome::generate_genome_svg_with_options(skills_dir, repo_path, quiet) {
        Ok(_) => Ok(()),
        Err(e) => {
            if !quiet {
                eprintln!("✖ Genome generation failed: {e:#}");
            }
            std::process::exit(1);
        }
    }
}

async fn cmd_graph(path: &str) -> Result<()> {
    match commands::graph::generate_graph(path) {
        Ok(json_output) => {
            println!("{json_output}");
            Ok(())
        }
        Err(e) => {
            eprintln!("✖ Graph generation failed: {e:#}");
            std::process::exit(1);
        }
    }
}

async fn cmd_impact_tier(
    files_str: &str,
    lines: Option<i64>,
    task: &str,
    diff: &str,
    quiet: bool,
) -> Result<()> {
    let parsed_lines = match lines {
        Some(n) if n < 0 => {
            if !quiet {
                eprintln!("✖ Invalid --lines value ({n}): must be a non-negative integer");
            }
            std::process::exit(1);
        }
        Some(n) => Some(n as usize),
        None => None,
    };
    let files: Vec<String> = if files_str.is_empty() {
        Vec::new()
    } else {
        files_str.split(',').map(|s| s.trim().to_string()).collect()
    };
    let res = commands::impact_tier::classify_impact_with_diff(&files, parsed_lines, task, diff);
    let json = serde_json::to_string_pretty(&res)?;
    println!("{json}");
    Ok(())
}

async fn cmd_context_broker(repo_path: &str, target_file: Option<&str>) -> Result<()> {
    match commands::context_broker::resolve_context(repo_path, target_file) {
        Ok(json_output) => {
            println!("{json_output}");
            Ok(())
        }
        Err(e) => {
            eprintln!("✖ Context broker failed: {e:#}");
            std::process::exit(1);
        }
    }
}

async fn cmd_dag_schedule(tasks_json: &str, quiet: bool) -> Result<()> {
    match commands::dag_scheduler::schedule_dag(tasks_json) {
        Ok(json_output) => {
            if !quiet {
                if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&json_output) {
                    if parsed.get("is_cyclic").and_then(|v| v.as_bool()) == Some(true) {
                        eprintln!("⚠ Dependency cycle detected.");
                    }
                }
            }
            println!("{json_output}");
            Ok(())
        }
        Err(e) => {
            eprintln!("✖ DAG scheduling failed: {e:#}");
            std::process::exit(1);
        }
    }
}

async fn cmd_context_compress(file: &str, max_lines: Option<usize>, quiet: bool) -> Result<()> {
    match commands::context_compress::compress_context(file, max_lines) {
        Ok(json_output) => {
            println!("{json_output}");
            Ok(())
        }
        Err(e) => {
            if !quiet {
                eprintln!("✖ Context compression failed: {e:#}");
            }
            std::process::exit(1);
        }
    }
}

// ── Command Implementations ─────────────────────────────────────────────────

fn print_banner(quiet: bool) {
    if quiet {
        return;
    }
    let caps = tui::TermCaps::probe();
    tui::render_banner(&caps, env!("CARGO_PKG_VERSION"));
}

async fn cmd_init(
    path: &str,
    force: bool,
    dry_run: bool,
    quiet: bool,
    minimal: bool,
    source_dir: &str,
) -> Result<()> {
    print_banner(quiet);

    if path.contains('\0') || source_dir.contains('\0') {
        anyhow::bail!("Security Violation: Null byte detected in init path argument.");
    }

    let target = PathBuf::from(path);
    let agent_dest = target.join(".agent");
    let source_path = PathBuf::from(source_dir);

    // ── Self-Install Guard ──
    let target_pkg = target.join("package.json");
    if target_pkg.exists() {
        if let Ok(content) = tokio::fs::read_to_string(&target_pkg).await {
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(&content) {
                if json["name"] == "tribunal-kit" {
                    eprintln!("✖ Cannot run init/update inside the tribunal-kit package itself.");
                    std::process::exit(1);
                }
            }
        }
    }
    if let (Ok(canon_target), Ok(canon_src_parent)) = (
        target.canonicalize(),
        source_path
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .canonicalize(),
    ) {
        if canon_target == canon_src_parent {
            eprintln!("✖ Cannot run init/update inside the tribunal-kit package itself.");
            std::process::exit(1);
        }
    }

    // Check if already exists
    if agent_dest.exists() && !force {
        let result = InitResult {
            status: InitStatus::AlreadyExists,
            path: target.display().to_string(),
            files_copied: 0,
            agents_count: 0,
            workflows_count: 0,
            skills_count: 0,
            scripts_count: 0,
        };
        println!("{}", serde_json::to_string(&result)?);
        if !quiet {
            eprintln!("⚠ .agent/ already exists. Use --force to overwrite.");
        }
        return Ok(());
    }

    if dry_run {
        let result = InitResult {
            status: InitStatus::DryRun,
            path: target.display().to_string(),
            files_copied: 0,
            agents_count: 0,
            workflows_count: 0,
            skills_count: 0,
            scripts_count: 0,
        };
        if !quiet {
            eprintln!(
                "[DRY RUN] Would initialize .agent/ at: {}",
                target.display()
            );
        }
        println!("{}", serde_json::to_string(&result)?);
        return Ok(());
    }

    // ── Backup Existing ──
    if agent_dest.exists() && force {
        let timestamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        let backup_dir = agent_dest
            .join(".backups")
            .join(format!("backup-{timestamp}"));
        tokio::fs::create_dir_all(&backup_dir).await?;

        let subdirs = [
            "agents",
            "workflows",
            "skills",
            "scripts",
            ".shared",
            "rules",
        ];
        for sub in subdirs {
            let sub_path = agent_dest.join(sub);
            if sub_path.exists() {
                copy_dir_all(&sub_path, &backup_dir.join(sub), false, false).await?;
            }
        }
        if !quiet {
            eprintln!("✦ Backed up existing configurations to .agent/.backups/");
        }
    }

    // ── Execute with Spinner ──
    let pb = if !quiet {
        let pb = ProgressBar::new_spinner();
        pb.set_style(
            ProgressStyle::default_spinner()
                .tick_strings(&["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏", "✔"])
                .template("{spinner:.green} {msg}")
                .unwrap(),
        );
        pb.set_message("Establishing Anti-Hallucination Barrier...");
        pb.enable_steady_tick(std::time::Duration::from_millis(80));
        Some(pb)
    } else {
        None
    };

    let files_copied = copy_dir_all(&source_path, &agent_dest, minimal, true).await?;

    // ── History Dirs ──
    let case_dir = agent_dest.join("history").join("case-law").join("cases");
    let evo_dir = agent_dest.join("history").join("skill-evolution");
    let memory_dir = agent_dest.join("history").join("memory");
    tokio::fs::create_dir_all(&case_dir).await?;
    tokio::fs::create_dir_all(&evo_dir).await?;
    tokio::fs::create_dir_all(&memory_dir).await?;
    let _ = tokio::fs::File::create(case_dir.join(".gitkeep")).await;
    let _ = tokio::fs::File::create(evo_dir.join(".gitkeep")).await;

    // Seed empty memory index atomically under ownership lock
    let empty_index = commands::memory::MemoryIndex::new();
    let idx_path = memory_dir.join(".memory.idx");
    if !idx_path.exists() {
        let mut mem_lock = commands::memory::acquire_memory_lock(&agent_dest)?;
        commands::memory::save_index_with_lock(&agent_dest, &empty_index, Some(&mem_lock))?;
        let _ = mem_lock.release();
    }

    // ── IDE Bridges ──
    if let Some(pb) = &pb {
        pb.set_message("Generating IDE bridge files...");
    }
    generate_ide_bridges(&target, &agent_dest).await?;

    // ── Design System Templates (DEF-012 Parity) ──
    let design_md_src = source_path.join("templates").join("DESIGN.md");
    let design_tokens_src = source_path.join("templates").join("design-tokens.json");
    let design_md_dest = target.join("DESIGN.md");
    let design_tokens_dest = target.join("design-tokens.json");
    if design_md_src.exists() && !design_md_dest.exists() {
        let _ = tokio::fs::copy(&design_md_src, &design_md_dest).await;
    }
    if design_tokens_src.exists() && !design_tokens_dest.exists() {
        let _ = tokio::fs::copy(&design_tokens_src, &design_tokens_dest).await;
    }

    if let Some(pb) = pb {
        pb.finish_and_clear();
    }

    let agents = count_dir_entries(&agent_dest.join("agents"));
    let workflows = count_dir_entries(&agent_dest.join("workflows"));
    let skills = count_dir_entries(&agent_dest.join("skills"));
    let scripts = count_dir_entries(&agent_dest.join("scripts"));

    let result = InitResult {
        status: InitStatus::Success,
        path: target.display().to_string(),
        files_copied,
        agents_count: agents,
        workflows_count: workflows,
        skills_count: skills,
        scripts_count: scripts,
    };

    // Machine-readable JSON on stdout (for Node wrapper consumption)
    println!("{}", serde_json::to_string(&result)?);

    // Human-readable status on stderr (visible to user)
    if !quiet {
        let caps = tui::TermCaps::probe();
        let tree = tui::ActionTree::new(&caps);
        tree.action(
            "Initializing Anti-Hallucination Barrier",
            Some(&target.display().to_string()),
        );
        tree.branch(&format!("{agents} Core Specialists active in registry"));
        tree.branch(&format!("{skills} Agentic Skills mapped via lazy routing"));
        tree.branch(&format!(
            "{workflows} Workflows and {scripts} enforcement scripts installed"
        ));
        tree.branch("IDE Bridges synthesized (.cursorrules, .windsurfrules, CLAUDE.md)");
        tree.complete(&format!(
            "Tribunal-Kit v{} initialized successfully at {}",
            env!("CARGO_PKG_VERSION"),
            target.display()
        ));
    }

    Ok(())
}

fn validate_micro_worker_payload(parsed: &MicroWorkerPayload) -> Result<()> {
    if parsed.dispatch_micro_workers.is_empty() {
        anyhow::bail!("MicroWorker payload validation failed: dispatch_micro_workers must be a non-empty array");
    }
    for (idx, worker) in parsed.dispatch_micro_workers.iter().enumerate() {
        if worker.target_agent.trim().is_empty() {
            anyhow::bail!("MicroWorker payload validation failed: worker at index {idx} missing non-empty target_agent");
        }
    }
    Ok(())
}

fn is_valid_agent_slug(name: &str) -> bool {
    !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

fn validate_dag_payload(parsed: &DagPayloadSchema) -> Result<()> {
    if parsed.tasks.is_empty() {
        anyhow::bail!("DAG payload validation failed: tasks must contain at least 1 task");
    }
    if parsed.tasks.len() > 50 {
        anyhow::bail!("DAG payload validation failed: tasks cannot exceed maximum of 50");
    }
    for (idx, task) in parsed.tasks.iter().enumerate() {
        if task.id.trim().is_empty() {
            anyhow::bail!(
                "DAG payload validation failed: task at index {idx} must have a non-empty id"
            );
        }
        if let Some(ref agent) = task.agent {
            if !is_valid_agent_slug(agent) {
                anyhow::bail!("DAG payload validation failed: invalid agent identifier '{agent}'");
            }
        }
        if let Some(ref target_agent) = task.target_agent {
            if !is_valid_agent_slug(target_agent) {
                anyhow::bail!("DAG payload validation failed: invalid target_agent identifier '{target_agent}'");
            }
        }
    }
    Ok(())
}

fn validate_payload_or_agent_dir(
    verified_path: &Path,
    verified_file: Option<(&Path, &str)>,
    schema: Option<&SchemaType>,
) -> Result<(serde_json::Value, String)> {
    match verified_file {
        None => {
            let agent_dir = verified_path.join(".agent");
            commands::security::assert_no_symlink(&agent_dir)?;
            if !agent_dir.exists() {
                anyhow::bail!("No .agent/ directory found. Run tk init first.");
            }
            let subdirs = ["agents", "workflows", "skills", "scripts", "rules"];
            let mut missing = Vec::new();
            for sub in &subdirs {
                let sub_path = agent_dir.join(sub);
                commands::security::assert_no_symlink(&sub_path)?;
                if !sub_path.exists() {
                    missing.push(*sub);
                }
            }
            if !missing.is_empty() {
                anyhow::bail!(
                    "Missing required .agent/ subdirectories: {}",
                    missing.join(", ")
                );
            }
            let rules_gemini = agent_dir.join("rules").join("GEMINI.md");
            let rules_kernel = agent_dir.join("rules").join("kernel.md");
            if !rules_gemini.exists() && !rules_kernel.exists() {
                anyhow::bail!("No master rules found in .agent/rules/ (GEMINI.md or kernel.md).");
            }
            let output = serde_json::json!({
                "valid": true,
                "target": agent_dir.display().to_string(),
                "subdirectories": subdirs,
                "reviewersExecuted": 0,
                "reviewerVerification": "NOT_RUN",
            });
            Ok((
                output,
                ".agent/ payload structure verified successfully".to_string(),
            ))
        }
        Some((file_path, file_display)) => {
            let content = std::fs::read_to_string(file_path)
                .with_context(|| format!("Failed to read file: {file_display}"))?;

            let (resolved_schema_name, message) = match schema {
                Some(SchemaType::Agent) => {
                    let _parsed: AgentSchema = serde_json::from_str(&content)
                        .with_context(|| "Agent schema validation failed")?;
                    ("Agent".to_string(), "Valid agent schema".to_string())
                }
                Some(SchemaType::CaseLaw) => {
                    let _parsed: CaseLawEntry = serde_json::from_str(&content)
                        .with_context(|| "Case law schema validation failed")?;
                    ("CaseLaw".to_string(), "Valid case law entry".to_string())
                }
                Some(SchemaType::Marathon) => {
                    let _parsed: MarathonFeature = serde_json::from_str(&content)
                        .with_context(|| "Marathon feature schema validation failed")?;
                    ("Marathon".to_string(), "Valid marathon feature".to_string())
                }
                Some(SchemaType::Memory) => {
                    let _parsed: commands::memory::MemoryEntry = serde_json::from_str(&content)
                        .with_context(|| "Memory entry schema validation failed")?;
                    ("Memory".to_string(), "Valid memory entry".to_string())
                }
                Some(SchemaType::Swarm) => {
                    let parsed: SwarmPayload = serde_json::from_str(&content)
                        .with_context(|| "Swarm payload schema validation failed")?;
                    if parsed.workers.is_empty() && parsed.dispatch_micro_workers.is_empty() {
                        anyhow::bail!("Swarm payload validation failed: workers must not be empty");
                    }
                    for (idx, w) in parsed.dispatch_micro_workers.iter().enumerate() {
                        if w.target_agent.trim().is_empty() {
                            anyhow::bail!("Swarm payload validation failed: micro-worker at index {idx} missing target_agent");
                        }
                    }
                    ("Swarm".to_string(), "Valid swarm payload".to_string())
                }
                Some(SchemaType::MicroWorker) => {
                    let parsed: MicroWorkerPayload = serde_json::from_str(&content)
                        .with_context(|| "MicroWorker payload schema validation failed")?;
                    validate_micro_worker_payload(&parsed)?;
                    (
                        "MicroWorker".to_string(),
                        "Valid micro-worker payload".to_string(),
                    )
                }
                Some(SchemaType::Dag) => {
                    let parsed: DagPayloadSchema = serde_json::from_str(&content)
                        .with_context(|| "DAG payload schema validation failed")?;
                    validate_dag_payload(&parsed)?;
                    ("DAG".to_string(), "Valid DAG payload".to_string())
                }
                Some(SchemaType::Workflow) | Some(SchemaType::Skill) => {
                    anyhow::bail!(
                        "Fail-closed: Workflow/Skill schema validation is not supported by native validator; use governed JS validator."
                    );
                }
                None => {
                    let value: serde_json::Value = serde_json::from_str(&content)
                        .with_context(|| format!("File is not valid JSON: {file_display}"))?;
                    if value.get("dispatch_micro_workers").is_some() {
                        let parsed: MicroWorkerPayload = serde_json::from_value(value)
                            .with_context(|| {
                                "Auto-detected MicroWorker schema validation failed"
                            })?;
                        validate_micro_worker_payload(&parsed)?;
                        (
                            "MicroWorker (auto-detected)".to_string(),
                            "Valid micro-worker payload (auto-detected)".to_string(),
                        )
                    } else if value.get("workers").is_some() {
                        let parsed: SwarmPayload = serde_json::from_value(value)
                            .with_context(|| "Auto-detected Swarm schema validation failed")?;
                        if parsed.workers.is_empty() && parsed.dispatch_micro_workers.is_empty() {
                            anyhow::bail!("Auto-detected Swarm schema validation failed: workers must not be empty");
                        }
                        (
                            "Swarm (auto-detected)".to_string(),
                            "Valid swarm payload (auto-detected)".to_string(),
                        )
                    } else if value.get("tasks").is_some() {
                        let parsed: DagPayloadSchema = serde_json::from_value(value)
                            .with_context(|| "Auto-detected DAG schema validation failed")?;
                        validate_dag_payload(&parsed)?;
                        (
                            "DAG (auto-detected)".to_string(),
                            "Valid DAG payload (auto-detected)".to_string(),
                        )
                    } else if value.get("violation").is_some() {
                        let _parsed: CaseLawEntry = serde_json::from_value(value)
                            .with_context(|| "Auto-detected CaseLaw schema validation failed")?;
                        (
                            "CaseLaw (auto-detected)".to_string(),
                            "Valid case law entry (auto-detected)".to_string(),
                        )
                    } else if value.get("category").is_some() && value.get("steps").is_some() {
                        let _parsed: MarathonFeature = serde_json::from_value(value)
                            .with_context(|| "Auto-detected Marathon schema validation failed")?;
                        (
                            "Marathon (auto-detected)".to_string(),
                            "Valid marathon feature (auto-detected)".to_string(),
                        )
                    } else if value.get("memory_type").is_some() && value.get("content").is_some() {
                        let _parsed: commands::memory::MemoryEntry = serde_json::from_value(value)
                            .with_context(|| "Auto-detected Memory schema validation failed")?;
                        (
                            "Memory (auto-detected)".to_string(),
                            "Valid memory entry (auto-detected)".to_string(),
                        )
                    } else if value.get("name").is_some()
                        && value.get("description").is_some()
                        && (value.get("skills").is_some() || value.get("triggers").is_some())
                    {
                        let _parsed: AgentSchema = serde_json::from_value(value)
                            .with_context(|| "Auto-detected Agent schema validation failed")?;
                        (
                            "Agent (auto-detected)".to_string(),
                            "Valid agent schema (auto-detected)".to_string(),
                        )
                    } else {
                        (
                            "JSON (generic)".to_string(),
                            format!("Valid JSON payload: {file_display}"),
                        )
                    }
                }
            };

            let output = serde_json::json!({
                "valid": true,
                "file": file_display,
                "schema": resolved_schema_name,
            });
            Ok((output, message))
        }
    }
}

async fn cmd_validate(
    file: Option<&str>,
    schema: Option<&SchemaType>,
    path: &str,
    json: bool,
    quiet: bool,
) -> Result<()> {
    let outcome: Result<(serde_json::Value, String)> = (|| {
        let verified_path = commands::security::contain_cli_path(path)?;
        let verified_file = match file {
            Some(f) => Some((commands::security::contain_cli_path(f)?, f)),
            None => None,
        };
        let file_ref = verified_file.as_ref().map(|(p, d)| (p.as_path(), *d));
        validate_payload_or_agent_dir(&verified_path, file_ref, schema)
    })();

    match outcome {
        Ok((output, message)) => {
            if json {
                println!("{}", serde_json::to_string(&output)?);
            } else if !quiet {
                eprintln!("{} {}", "✔".green(), message.bold());
                println!("{}", serde_json::to_string(&output)?);
            }
            Ok(())
        }
        Err(e) => {
            if json {
                let err_out = serde_json::json!({
                    "valid": false,
                    "error": format!("{e:#}"),
                });
                println!("{}", serde_json::to_string(&err_out)?);
            } else if !quiet {
                eprintln!(
                    "{} {}",
                    "✖".red(),
                    format!("Validation failed: {e:#}").bold()
                );
            }
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
fn min_context_in_root(
    root: &Path,
    file: &str,
    max_lines: Option<usize>,
) -> Result<serde_json::Value> {
    let verified_path = commands::security::contain_path_in_root(root, file)?;
    min_context_verified(&verified_path, file, max_lines)
}

fn min_context_verified(
    path: &Path,
    display_file: &str,
    max_lines: Option<usize>,
) -> Result<serde_json::Value> {
    let content = std::fs::read_to_string(path)
        .with_context(|| format!("Failed to read file for minification: {display_file}"))?;

    let original_lines = content.lines().count();
    let mut minified_lines: Vec<&str> = content
        .lines()
        .map(|l| l.trim_end())
        .filter(|l| !l.trim().is_empty())
        .collect();

    if let Some(limit) = max_lines {
        if minified_lines.len() > limit {
            minified_lines.truncate(limit);
        }
    }

    let minified_text = minified_lines.join("\n");
    let result_lines = minified_lines.len();

    Ok(serde_json::json!({
        "file": display_file,
        "original_lines": original_lines,
        "minified_lines": result_lines,
        "lines_reduced": original_lines.saturating_sub(result_lines),
        "minified": minified_text
    }))
}

async fn cmd_min_context(file: &str, max_lines: Option<usize>, quiet: bool) -> Result<()> {
    let outcome = commands::security::contain_cli_path(file)
        .and_then(|verified| min_context_verified(&verified, file, max_lines));
    match outcome {
        Ok(output) => {
            println!("{}", serde_json::to_string(&output)?);
            Ok(())
        }
        Err(e) => {
            if !quiet {
                eprintln!("✖ Min-context failed: {e:#}");
            }
            std::process::exit(1);
        }
    }
}

/// The native dashboard reads no reviewer results, so it must not claim any.
fn cockpit_payload(path: &str) -> serde_json::Value {
    serde_json::json!({
        "command": "cockpit",
        "path": path,
        "swarm_status": "UNAVAILABLE",
        "reviewers_total": tui::ALL_REVIEWERS.len(),
        "reviewers_passed": 0,
        "reviewer_verification": "NOT_RUN",
        "zero_hallucination_index": "UNAVAILABLE",
    })
}

async fn cmd_cockpit(path: &str, json: bool, quiet: bool) -> Result<()> {
    if json {
        let payload = cockpit_payload(path);
        println!("{}", serde_json::to_string_pretty(&payload)?);
        return Ok(());
    }

    let caps = tui::TermCaps::probe();
    if !quiet {
        tui::render_banner(&caps, env!("CARGO_PKG_VERSION"));
    }
    tui::render_section_header(&caps, "TRIBUNAL NATIVE SWARM COCKPIT & RUNTIME MONITOR");
    tui::render_reviewer_grid(&caps, 0);
    Ok(())
}

fn count_markdown_agents(dir: &Path) -> u32 {
    if !dir.exists() || !dir.is_dir() {
        return 0;
    }
    let mut count: u32 = 0;
    let walker = walkdir::WalkDir::new(dir)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| !e.path_is_symlink());
    for entry in walker.filter_map(|e| e.ok()) {
        if entry.file_type().is_file() {
            let lower = entry.file_name().to_string_lossy().to_ascii_lowercase();
            if lower.ends_with(".md") && lower != "readme.md" && lower != "index.md" {
                count += 1;
            }
        }
    }
    count
}

fn count_non_symlink_files_with_ext(dir: &Path, ext: &str) -> u32 {
    if !dir.exists() || !dir.is_dir() {
        return 0;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut count: u32 = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        if let Ok(meta) = std::fs::symlink_metadata(&path) {
            if !meta.file_type().is_symlink()
                && meta.file_type().is_file()
                && path
                    .extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case(ext))
            {
                count += 1;
            }
        }
    }
    count
}

fn count_non_symlink_dirs(dir: &Path) -> u32 {
    if !dir.exists() || !dir.is_dir() {
        return 0;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut count: u32 = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        if let Ok(meta) = std::fs::symlink_metadata(&path) {
            if !meta.file_type().is_symlink() && meta.file_type().is_dir() {
                count += 1;
            }
        }
    }
    count
}

type StatusReport = (
    serde_json::Value,
    Vec<String>,
    bool,
    PathBuf,
    u32,
    u32,
    u32,
    u32,
    usize,
    usize,
    usize,
    usize,
    usize,
    u32,
    usize,
    u32,
    u32,
);

fn build_status_report(target: &Path) -> Result<StatusReport> {
    let agent_dir = target.join(".agent");
    commands::security::assert_no_symlink(&agent_dir)?;

    let installed = agent_dir.exists();

    let (agents, workflows, skills, scripts) = if installed {
        (
            count_markdown_agents(&agent_dir.join("agents")),
            count_non_symlink_files_with_ext(&agent_dir.join("workflows"), "md"),
            count_non_symlink_dirs(&agent_dir.join("skills")),
            count_non_symlink_files_with_ext(&agent_dir.join("scripts"), "js"),
        )
    } else {
        (0, 0, 0, 0)
    };

    // ── Memory Stats ──
    let (mem_total, mem_sem, mem_proc, mem_ep, mem_work, mem_tokens) = if installed {
        let mem_index = commands::memory::load_index(&agent_dir)
            .unwrap_or_else(|_| commands::memory::MemoryIndex::new());
        commands::memory::get_stats(&mem_index)
    } else {
        (0, 0, 0, 0, 0, 0)
    };

    // ── IDE Bridge Health ──
    let bridge_defs = vec![
        ("Cursor", ".cursorrules"),
        ("Windsurf", ".windsurfrules"),
        ("Gemini", ".gemini/GEMINI.md"),
        ("Gemini Cfg", ".gemini/settings.json"),
        ("Copilot", ".github/copilot-instructions.md"),
        ("Claude", ".claude/CLAUDE.md"),
        ("Claude Root", "CLAUDE.md"),
        ("Codex", "AGENTS.md"),
    ];

    let rules_mtime = if installed {
        let rules_path = agent_dir.join("rules").join("GEMINI.md");
        std::fs::metadata(&rules_path)
            .ok()
            .and_then(|m| m.modified().ok())
    } else {
        None
    };

    let mut bridge_statuses: Vec<serde_json::Value> = Vec::new();
    let mut bridge_lines: Vec<String> = Vec::new();
    for (ide_name, rel_path) in &bridge_defs {
        let bridge_path = target.join(rel_path);
        let (status_icon, status_label) = if bridge_path.exists() {
            let bridge_mtime = std::fs::metadata(&bridge_path)
                .ok()
                .and_then(|m| m.modified().ok());
            match (bridge_mtime, rules_mtime) {
                (Some(b), Some(r)) if b >= r => ("✔", "fresh"),
                (Some(_), Some(_)) => ("⚠", "stale"),
                _ => ("✔", "exists"),
            }
        } else {
            ("✖", "missing")
        };
        bridge_statuses.push(serde_json::json!({
            "ide": ide_name,
            "path": rel_path,
            "status": status_label,
        }));
        if installed {
            let colored_icon = match status_label {
                "fresh" | "exists" => format!("{}", status_icon.green()),
                "stale" => format!("{}", status_icon.yellow()),
                _ => format!("{}", status_icon.red()),
            };
            bridge_lines.push(format!(
                "│  {}  {:>11}:  {}",
                colored_icon,
                ide_name.dimmed(),
                rel_path
            ));
        }
    }

    // ── Context Token Stats ──
    let context_tokens: usize = if installed {
        match commands::context_broker::resolve_context_in_root(target, ".", None) {
            Ok(json_str) => serde_json::from_str::<serde_json::Value>(&json_str)
                .ok()
                .and_then(|v| v["total_tokens_estimate"].as_u64())
                .unwrap_or(0) as usize,
            Err(_) => 0,
        }
    } else {
        0
    };

    // ── Reviewer Readiness ──
    let known_reviewers = [
        "logic-reviewer",
        "security-auditor",
        "complexity-reviewer",
        "frontend-specialist",
        "type-safety-reviewer",
        "ui-ux-auditor",
        "resilience-reviewer",
        "schema-reviewer",
        "dependency-reviewer",
        "performance-optimizer",
        "mobile-reviewer",
        "frontend-reviewer",
        "ai-code-reviewer",
        "precedence-reviewer",
        "ui-visual-auditor",
        "documentation-writer",
        "test-engineer",
        "debugger",
        "explorer-agent",
    ];
    let mut reviewers_ready: u32 = 0;
    if installed {
        let agents_dir = agent_dir.join("agents");
        for reviewer in &known_reviewers {
            let reviewer_file = agents_dir.join(format!("{reviewer}.md"));
            if reviewer_file.exists() {
                reviewers_ready += 1;
            }
        }
    }
    let total_reviewers = known_reviewers.len() as u32;

    let output = serde_json::json!({
        "installed": installed,
        "path": agent_dir.display().to_string(),
        "agents": agents,
        "workflows": workflows,
        "skills": skills,
        "scripts": scripts,
        "memory": {
            "total": mem_total,
            "semantic": mem_sem,
            "procedural": mem_proc,
            "episodic": mem_ep,
            "working": mem_work,
            "total_tokens": mem_tokens,
        },
        "bridges": bridge_statuses,
        "context_tokens_estimate": context_tokens,
        "reviewers": {
            "ready": reviewers_ready,
            "total": total_reviewers,
        },
    });

    Ok((
        output,
        bridge_lines,
        installed,
        agent_dir,
        agents,
        workflows,
        skills,
        scripts,
        mem_total,
        mem_sem,
        mem_proc,
        mem_ep,
        mem_work,
        mem_tokens,
        context_tokens,
        reviewers_ready,
        total_reviewers,
    ))
}

#[cfg(test)]
fn status_in_root(root: &Path, path: &str) -> Result<serde_json::Value> {
    let target = commands::security::contain_path_in_root(root, path)?;
    let (output, ..) = build_status_report(&target)?;
    Ok(output)
}

async fn cmd_status(path: &str, json: bool, quiet: bool) -> Result<()> {
    let target = match commands::security::contain_cli_path(path) {
        Ok(t) => t,
        Err(e) => {
            if !quiet {
                eprintln!("✖ Status failed: {e:#}");
            }
            std::process::exit(1);
        }
    };

    let (
        output,
        bridge_lines,
        installed,
        agent_dir,
        agents,
        workflows,
        skills,
        scripts,
        mem_total,
        mem_sem,
        mem_proc,
        mem_ep,
        mem_work,
        mem_tokens,
        context_tokens,
        reviewers_ready,
        total_reviewers,
    ) = build_status_report(&target)?;

    if json {
        println!("{}", serde_json::to_string(&output)?);
        return Ok(());
    }

    if !quiet {
        if installed {
            eprintln!(
                "\n╭─ {} ──────────────────",
                format!("Tribunal-Kit v{}", env!("CARGO_PKG_VERSION")).bold()
            );
            eprintln!("│");
            eprintln!(
                "│  ● {}:    {}",
                "Status".dimmed(),
                "Active & Guarded".green().bold()
            );
            eprintln!("│  ● {}:      {}", "Path".dimmed(), agent_dir.display());
            eprintln!("│");
            eprintln!("│  ◇ {:>11}:  {:>3}", "Agents".magenta(), agents);
            eprintln!("│  ◇ {:>11}:  {:>3}", "Workflows".yellow(), workflows);
            eprintln!("│  ◇ {:>11}:  {:>3}", "Skills".blue(), skills);
            eprintln!("│  ◇ {:>11}:  {:>3}", "Scripts".green(), scripts);
            eprintln!("│");
            eprintln!(
                "│  ◆ {:>11}:  {:>3}  {}",
                "Memories".cyan(),
                mem_total,
                format!("({mem_sem}S {mem_proc}P {mem_ep}E {mem_work}W | ~{mem_tokens}tok)")
                    .dimmed()
            );
            eprintln!("│");
            eprintln!("│  ─── IDE Bridges ───");
            for line in &bridge_lines {
                eprintln!("{line}");
            }
            eprintln!("│");
            eprintln!("│  ◆ {:>11}:  ~{} tokens", "Context".cyan(), context_tokens);
            let readiness_color = if reviewers_ready == total_reviewers {
                format!("{reviewers_ready}/{total_reviewers} ready")
                    .green()
                    .to_string()
            } else {
                format!("{reviewers_ready}/{total_reviewers} ready")
                    .yellow()
                    .to_string()
            };
            eprintln!("│  ◆ {:>11}:  {}", "Reviewers".magenta(), readiness_color);
            eprintln!("│");
            eprintln!("╰────────────────────────────────────────\n");
        } else {
            eprintln!("\n╭─ {} ──────────────────", "Tribunal-Kit Status".bold());
            eprintln!("│");
            eprintln!("│  ● {} in this project", "Not installed".red().bold());
            eprintln!("│  ● Run: {}", "npx tribunal-kit init".cyan());
            eprintln!("│");
            eprintln!("╰────────────────────────────────────────\n");
        }
    }

    Ok(())
}

// ── Placeholder Commands (Restored) ─────────────────────────────────────────

async fn cmd_sync(path: &str, quiet: bool) -> Result<()> {
    let target = PathBuf::from(path);
    let agent_dir = target.join(".agent");

    if !agent_dir.exists() {
        let error_json = serde_json::json!({
            "success": false,
            "error": ".agent/ directory not found. Run: npx tribunal-kit init"
        });
        println!("{}", serde_json::to_string(&error_json)?);
        if !quiet {
            eprintln!(
                "{} {}",
                "✖".red(),
                ".agent/ not found. Run: npx tribunal-kit init".bold()
            );
        }
        std::process::exit(1);
    }

    let kernel_file = agent_dir.join("rules").join("kernel.md");
    let gemini_file = agent_dir.join("rules").join("GEMINI.md");
    if !kernel_file.exists() && !gemini_file.exists() {
        let error_json = serde_json::json!({
            "success": false,
            "error": ".agent/rules/kernel.md (or GEMINI.md) not found. Cannot sync bridges without governance rules."
        });
        println!("{}", serde_json::to_string(&error_json)?);
        if !quiet {
            eprintln!(
                "{} {}",
                "✖".red(),
                ".agent/rules/kernel.md (or GEMINI.md) not found.".bold()
            );
        }
        std::process::exit(1);
    }

    if !quiet {
        eprintln!("\n╭─ {} ──────────────────", "Tribunal IDE Sync".bold());
        eprintln!("│");
        eprintln!("│  {} Regenerating IDE bridge files...", "✦".dimmed());
    }

    // Sync bridges (force-overwrite, unlike init which skips existing)
    sync_ide_bridges(&target, &agent_dir).await?;

    // Collect bridge status for JSON output
    let bridge_files = vec![
        (".cursorrules", target.join(".cursorrules")),
        (".windsurfrules", target.join(".windsurfrules")),
        (
            ".gemini/settings.json",
            target.join(".gemini").join("settings.json"),
        ),
        (
            ".gemini/GEMINI.md",
            target.join(".gemini").join("GEMINI.md"),
        ),
        (
            ".github/copilot-instructions.md",
            target.join(".github").join("copilot-instructions.md"),
        ),
        (
            ".claude/CLAUDE.md",
            target.join(".claude").join("CLAUDE.md"),
        ),
        ("CLAUDE.md", target.join("CLAUDE.md")),
        ("AGENTS.md", target.join("AGENTS.md")),
    ];

    let mut bridges_written = Vec::new();
    for (name, path) in &bridge_files {
        let exists = path.exists();
        bridges_written.push(serde_json::json!({
            "bridge": name,
            "written": exists,
        }));
        if !quiet {
            if exists {
                eprintln!("│  {} {}", "✔".green(), name);
            } else {
                eprintln!("│  {} {} (write failed)", "✖".red(), name);
            }
        }
    }

    if !quiet {
        eprintln!("│");
        eprintln!("│  {} {}", "✔".green(), "Sync complete.".bold());
        eprintln!("╰────────────────────────────────────────\n");
    }

    let output = serde_json::json!({
        "success": true,
        "bridges_synced": bridge_files.len(),
        "bridges": bridges_written,
    });
    println!("{}", serde_json::to_string(&output)?);

    Ok(())
}

/// Sync IDE bridges by force-writing all 8 bridge files from .agent/rules/kernel.md (or GEMINI.md fallback).
/// Unlike `generate_ide_bridges` (used during init, which skips existing files),
/// this always overwrites to ensure bridge content stays fresh with the source rules.
async fn sync_ide_bridges(target: &std::path::Path, agent_dir: &std::path::Path) -> Result<()> {
    let kernel_file = agent_dir.join("rules").join("kernel.md");
    let gemini_file = agent_dir.join("rules").join("GEMINI.md");
    let (rules_file, bridge_source) = if kernel_file.exists() {
        (kernel_file, ".agent/rules/kernel.md")
    } else {
        (gemini_file, ".agent/rules/GEMINI.md")
    };
    let rules_content = tokio::fs::read_to_string(&rules_file).await?;

    async fn force_write_bridge(file_path: PathBuf, content: String) -> Result<()> {
        commands::security::assert_no_symlink(&file_path)?;
        if let Some(p) = file_path.parent() {
            commands::security::assert_no_symlink(p)?;
            tokio::fs::create_dir_all(p).await?;
        }
        tokio::fs::write(&file_path, content).await?;
        Ok(())
    }

    // Pre-create parent directories concurrently
    tokio::try_join!(
        tokio::fs::create_dir_all(target.join(".gemini")),
        tokio::fs::create_dir_all(target.join(".github")),
        tokio::fs::create_dir_all(target.join(".claude")),
    )?;

    let cursor_rules = format!(
        "# Tribunal Kit — Cursor Bridge\n# Auto-generated by tribunal-kit sync. Do not edit manually.\n# Source: {bridge_source}\n\n{rules_content}"
    );
    let windsurf_rules = format!(
        "# Tribunal Kit — Windsurf Bridge\n# Auto-generated by tribunal-kit sync. Do not edit manually.\n# Source: {bridge_source}\n\n{rules_content}"
    );
    let gemini_settings = serde_json::json!({
        "rules": [
            { "path": format!("../{bridge_source}"), "trigger": "always_on" }
        ],
        "agents": { "directory": "../.agent/agents" },
        "skills": { "directory": "../.agent/skills" },
        "workflows": { "directory": "../.agent/workflows" }
    });
    let gemini_md = format!(
        "---\ntrigger: always_on\n---\n\n# Tribunal Kit — Gemini Bridge\n# Auto-generated by tribunal-kit sync.\n\n{rules_content}"
    );
    let copilot_instructions = format!(
        "# Tribunal Kit — Copilot Bridge\n# Auto-generated by tribunal-kit sync.\n\n{rules_content}"
    );
    let claude_rules = format!(
        "# Tribunal Kit \u{2014} Claude Bridge\n# Auto-generated by tribunal-kit sync.\n# Source: {bridge_source}\n\n{rules_content}"
    );

    let codex_rules = format!(
        "# Tribunal Kit — Codex Bridge\n# Auto-generated by tribunal-kit sync.\n# Source: {bridge_source}\n\n{rules_content}"
    );

    // Fire ALL bridge writes concurrently and propagate any I/O or symlink errors
    tokio::try_join!(
        force_write_bridge(target.join(".cursorrules"), cursor_rules),
        force_write_bridge(target.join(".windsurfrules"), windsurf_rules),
        force_write_bridge(
            target.join(".gemini").join("settings.json"),
            serde_json::to_string_pretty(&gemini_settings)?
        ),
        force_write_bridge(target.join(".gemini").join("GEMINI.md"), gemini_md),
        force_write_bridge(
            target.join(".github").join("copilot-instructions.md"),
            copilot_instructions
        ),
        force_write_bridge(
            target.join(".claude").join("CLAUDE.md"),
            claude_rules.clone()
        ),
        force_write_bridge(target.join("CLAUDE.md"), claude_rules),
        force_write_bridge(target.join("AGENTS.md"), codex_rules),
    )?;

    Ok(())
}

async fn cmd_hook(_path: &str) -> Result<()> {
    Err(anyhow::anyhow!(
        "Fail-closed: Native `hook` subcommand is quarantined in Rust core; invoke via JS tribunal-kit wrapper."
    ))
}

async fn cmd_uninstall(_path: &str, _dry_run: bool, _quiet: bool) -> Result<()> {
    Err(anyhow::anyhow!(
        "Fail-closed: Native `uninstall` subcommand is quarantined in Rust core; invoke via JS tribunal-kit wrapper."
    ))
}

// ── Memory Engine Command ───────────────────────────────────────────────────

fn enforce_native_memory_read_only(action: &MemoryAction) -> Result<()> {
    let is_read_only = matches!(
        action,
        MemoryAction::Stats
            | MemoryAction::Get { .. }
            | MemoryAction::Recall {
                no_access_stats: true,
                ..
            }
    );
    if !is_read_only {
        return Err(anyhow::anyhow!(
            "Security/Data-Integrity Quarantine: Native memory mutation (store/recall/gc/delete/clear-working/export) is permanently blocked in Rust CLI runtime because it lacks JS ledger coordination. Use JS memory engine via CLI/wrapper (or pass `--no-access-stats` for read-only recall)."
        ));
    }
    Ok(())
}

async fn cmd_memory(path: &str, action: MemoryAction, quiet: bool) -> Result<()> {
    if path.contains('\0') {
        anyhow::bail!("Security Violation: Null byte detected in memory path.");
    }
    let target = PathBuf::from(path);
    let agent_dir = target.join(".agent");
    commands::security::assert_no_symlink(&target)?;
    commands::security::assert_no_symlink(&agent_dir)?;

    if !agent_dir.exists() {
        eprintln!(
            "{} {}",
            "✖".red(),
            ".agent/ not found. Run: npx tribunal-kit init".bold()
        );
        std::process::exit(1);
    }

    enforce_native_memory_read_only(&action)?;

    match action {
        MemoryAction::Store {
            r#type,
            content,
            tags,
            session_id,
        } => {
            let mut mem_lock = commands::memory::acquire_memory_lock(&agent_dir)?;
            let mut index = commands::memory::load_index(&agent_dir)?;
            let tag_list: Vec<String> = tags
                .split(',')
                .map(|t| t.trim().to_string())
                .filter(|t| !t.is_empty())
                .collect();

            let source = match r#type {
                commands::memory::MemoryType::Working => commands::memory::MemorySource::Session,
                _ => commands::memory::MemorySource::Manual,
            };

            let outcome = commands::memory::store_entry_with_options(
                &mut index,
                r#type.clone(),
                content.clone(),
                tag_list.clone(),
                source,
                session_id,
                commands::memory::StoreOptions::default(),
            )?;

            commands::memory::save_index_with_lock(&agent_dir, &index, Some(&mem_lock))?;
            if !outcome.evicted_ids.is_empty() {
                commands::memory::record_tombstones_with_lock(
                    &agent_dir,
                    &outcome.evicted_ids,
                    "auto_capacity_gc",
                    Some(&mem_lock),
                )?;
            }

            // Auto-regenerate projection atomically under ownership lock
            let projection = commands::memory::generate_projection(&index);
            commands::memory::save_projection_with_lock(&agent_dir, &projection, Some(&mem_lock))?;
            mem_lock.release()?;

            let id = outcome.id;
            if !quiet {
                eprintln!(
                    "{} {} #{} ({})",
                    "✔".green(),
                    "Memory stored".bold(),
                    id,
                    r#type
                );
                eprintln!("  {} {}", "▶".dimmed(), content.dimmed());
                if !tag_list.is_empty() {
                    eprintln!("  {} Tags: {}", "▶".dimmed(), tag_list.join(", ").dimmed());
                }
            }

            // Machine-readable JSON
            let output = serde_json::json!({
                "action": "store",
                "id": id,
                "memory_type": format!("{}", r#type),
                "token_estimate": commands::memory::estimate_tokens_pub(&content),
            });
            println!("{}", serde_json::to_string(&output)?);
        }

        MemoryAction::Recall {
            query,
            positional_query,
            budget,
            session_id,
            no_access_stats,
        } => {
            let query = query.or(positional_query).unwrap_or_default();
            let results = if no_access_stats {
                let mut index = commands::memory::load_index(&agent_dir)?;
                commands::memory::recall_entries_with_options(
                    &mut index,
                    &query,
                    budget,
                    session_id.as_deref(),
                    false,
                )
            } else {
                let mut mem_lock = commands::memory::acquire_memory_lock(&agent_dir)?;
                let mut index = commands::memory::load_index(&agent_dir)?;
                let recalled = commands::memory::recall_entries_with_options(
                    &mut index,
                    &query,
                    budget,
                    session_id.as_deref(),
                    true,
                );
                if !recalled.is_empty() {
                    commands::memory::save_index_with_lock(&agent_dir, &index, Some(&mem_lock))?;
                }
                mem_lock.release()?;
                recalled
            };

            if !quiet {
                if results.is_empty() {
                    eprintln!("{} No memories match query: \"{}\"", "⚠".yellow(), query);
                } else {
                    eprintln!(
                        "{} {} memories recalled (budget: {} tokens)",
                        "✔".green(),
                        results.len(),
                        budget
                    );
                    let mut total_tokens: u32 = 0;
                    for (entry, score) in &results {
                        total_tokens += entry.token_estimate;
                        eprintln!(
                            "  {} [{}] #{}: {} {}",
                            "▶".dimmed(),
                            entry.memory_type.to_string().to_uppercase().cyan(),
                            entry.id,
                            entry.content,
                            format!("(score: {:.2}, ~{}tok)", score, entry.token_estimate).dimmed(),
                        );
                    }
                    eprintln!(
                        "  {} Total: ~{} tokens used of {} budget",
                        "▶".dimmed(),
                        total_tokens,
                        budget
                    );
                }
            }

            // Machine-readable JSON — this is what agents consume
            let entries_json: Vec<serde_json::Value> = results
                .iter()
                .map(|(e, score)| {
                    serde_json::json!({
                        "id": e.id,
                        "memory_type": format!("{}", e.memory_type),
                        "content": e.content,
                        "tags": e.tags,
                        "source": e.source.as_str(),
                        "session_id": e.session_id,
                        "confidence": e.confidence,
                        "access_count": e.access_count,
                        "created_at": e.created_at,
                        "score": score,
                        "token_estimate": e.token_estimate,
                    })
                })
                .collect();

            let total_tokens: u32 = results.iter().map(|(e, _)| e.token_estimate).sum();
            let output = serde_json::json!({
                "action": "recall",
                "query": query,
                "budget": budget,
                "tokens_used": total_tokens,
                "count": results.len(),
                "entries": entries_json,
            });
            println!("{}", serde_json::to_string(&output)?);
        }

        MemoryAction::Get { id, positional_id } => {
            let target_id = id.or(positional_id).ok_or_else(|| {
                anyhow::anyhow!("Missing required entry ID (`--id <ID>` or `<ID>`)")
            })?;
            let index = commands::memory::load_index(&agent_dir)?;
            let entry = commands::memory::get_entry(&index, target_id);
            let output = serde_json::json!({
                "action": "get",
                "found": entry.is_some(),
                "entry": entry,
            });
            println!("{}", serde_json::to_string(&output)?);
        }

        MemoryAction::Delete { id, positional_id } => {
            let target_id = id.or(positional_id).ok_or_else(|| {
                anyhow::anyhow!("Missing required entry ID (`--id <ID>` or `<ID>`)")
            })?;
            let mut mem_lock = commands::memory::acquire_memory_lock(&agent_dir)?;
            let mut index = commands::memory::load_index(&agent_dir)?;
            let deleted = commands::memory::delete_entry(&mut index, target_id);
            if deleted {
                commands::memory::save_index_with_lock(&agent_dir, &index, Some(&mem_lock))?;
                commands::memory::record_tombstones_with_lock(
                    &agent_dir,
                    &[target_id],
                    "delete",
                    Some(&mem_lock),
                )?;
                let projection = commands::memory::generate_projection(&index);
                commands::memory::save_projection_with_lock(
                    &agent_dir,
                    &projection,
                    Some(&mem_lock),
                )?;
            }
            mem_lock.release()?;

            if !quiet {
                if deleted {
                    eprintln!("{} Deleted memory #{}", "✔".green(), target_id);
                } else {
                    eprintln!("{} Memory #{} not found", "⚠".yellow(), target_id);
                }
            }
            let output = serde_json::json!({
                "action": "delete",
                "id": target_id,
                "deleted": deleted,
            });
            println!("{}", serde_json::to_string(&output)?);
        }

        MemoryAction::ClearWorking => {
            let mut mem_lock = commands::memory::acquire_memory_lock(&agent_dir)?;
            let mut index = commands::memory::load_index(&agent_dir)?;
            let removed_ids = commands::memory::clear_working(&mut index);
            if !removed_ids.is_empty() {
                commands::memory::save_index_with_lock(&agent_dir, &index, Some(&mem_lock))?;
                commands::memory::record_tombstones_with_lock(
                    &agent_dir,
                    &removed_ids,
                    "clear_working",
                    Some(&mem_lock),
                )?;
                let projection = commands::memory::generate_projection(&index);
                commands::memory::save_projection_with_lock(
                    &agent_dir,
                    &projection,
                    Some(&mem_lock),
                )?;
            }
            mem_lock.release()?;

            if !quiet {
                eprintln!(
                    "{} Cleared {} working memory entries",
                    "✔".green(),
                    removed_ids.len()
                );
            }
            let output = serde_json::json!({
                "action": "clear_working",
                "removed": removed_ids.len(),
            });
            println!("{}", serde_json::to_string(&output)?);
        }

        MemoryAction::Gc => {
            let mut mem_lock = commands::memory::acquire_memory_lock(&agent_dir)?;
            let mut index = commands::memory::load_index(&agent_dir)?;
            let before = index.entries.len();
            let (working_removed, episodic_removed, removed_ids) =
                commands::memory::garbage_collect_with_ids(&mut index);
            commands::memory::save_index_with_lock(&agent_dir, &index, Some(&mem_lock))?;
            if !removed_ids.is_empty() {
                commands::memory::record_tombstones_with_lock(
                    &agent_dir,
                    &removed_ids,
                    "gc",
                    Some(&mem_lock),
                )?;
            }

            // Regenerate projection atomically under ownership lock
            let projection = commands::memory::generate_projection(&index);
            commands::memory::save_projection_with_lock(&agent_dir, &projection, Some(&mem_lock))?;
            mem_lock.release()?;

            if !quiet {
                eprintln!("{} {}", "✔".green(), "Garbage collection complete".bold());
                eprintln!("  {} Working removed: {}", "▶".dimmed(), working_removed);
                eprintln!("  {} Episodic expired: {}", "▶".dimmed(), episodic_removed);
                eprintln!(
                    "  {} Entries: {} → {}",
                    "▶".dimmed(),
                    before,
                    index.entries.len()
                );
            }

            let output = serde_json::json!({
                "action": "gc",
                "working_removed": working_removed,
                "episodic_removed": episodic_removed,
                "entries_before": before,
                "entries_after": index.entries.len(),
            });
            println!("{}", serde_json::to_string(&output)?);
        }

        MemoryAction::Stats => {
            let index = commands::memory::load_index(&agent_dir)?;
            let (total, sem, proc_, ep, work, tokens) = commands::memory::get_stats(&index);

            if !quiet {
                eprintln!("\n🧠  {}", "Tribunal Memory Index".bold());
                eprintln!("  {} Total entries: {}", "▶".dimmed(), total);
                eprintln!("  {} Semantic:      {} (permanent)", "▶".dimmed(), sem);
                eprintln!("  {} Procedural:    {} (permanent)", "▶".dimmed(), proc_);
                eprintln!("  {} Episodic:      {} (30-day TTL)", "▶".dimmed(), ep);
                eprintln!(
                    "  {} Working:       {} (session-scoped)",
                    "▶".dimmed(),
                    work
                );
                eprintln!(
                    "  {} Token budget:  ~{} tokens indexed",
                    "▶".dimmed(),
                    tokens
                );
                eprintln!("  {} Capacity:      {}/{}\n", "▶".dimmed(), total, 500);
            }

            let output = serde_json::json!({
                "action": "stats",
                "total": total,
                "semantic": sem,
                "procedural": proc_,
                "episodic": ep,
                "working": work,
                "total_tokens": tokens,
                "capacity": 500,
            });
            println!("{}", serde_json::to_string(&output)?);
        }

        MemoryAction::Export => {
            let mut mem_lock = commands::memory::acquire_memory_lock(&agent_dir)?;
            let index = commands::memory::load_index(&agent_dir)?;
            let projection = commands::memory::generate_projection(&index);
            commands::memory::save_projection_with_lock(&agent_dir, &projection, Some(&mem_lock))?;
            mem_lock.release()?;
            let proj_path = agent_dir.join("history").join("memory").join("MEMORY.md");

            if !quiet {
                eprintln!(
                    "{} {} → {}",
                    "✔".green(),
                    "MEMORY.md exported".bold(),
                    proj_path.display()
                );
            }

            let output = serde_json::json!({
                "action": "export",
                "path": proj_path.display().to_string(),
                "entries": index.entries.len(),
            });
            println!("{}", serde_json::to_string(&output)?);
        }
    }

    Ok(())
}

// ── Utilities ───────────────────────────────────────────────────────────────

fn count_dir_entries(dir: &PathBuf) -> u32 {
    if !dir.exists() {
        return 0;
    }
    match std::fs::read_dir(dir) {
        Ok(entries) => entries.count() as u32,
        Err(_) => 0,
    }
}

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use tokio::sync::Semaphore;

/// Maximum concurrent file copy operations to avoid fd exhaustion.
const COPY_CONCURRENCY: usize = 64;

const CORE_AGENTS: &[&str] = &[
    "backend-specialist.md",
    "frontend-specialist.md",
    "database-architect.md",
    "debugger.md",
    "security-auditor.md",
    "logic-reviewer.md",
    "dependency-reviewer.md",
    "type-safety-reviewer.md",
    "performance-reviewer.md",
    "orchestrator.md",
    "explorer-agent.md",
    "project-planner.md",
    "test-engineer.md",
    "ui-ux-auditor.md",
    "ui-visual-auditor.md",
    "accessibility-reviewer.md",
    "ux-reviewer.md",
    "visual-reviewer.md",
    "interaction-reviewer.md",
    "anti-pattern-reviewer.md",
    "product-reviewer.md",
];

const CORE_SKILLS: &[&str] = &[
    "clean-code",
    "architecture",
    "testing-patterns",
    "systematic-debugging",
    "frontend-design",
    "database-design",
    "api-patterns",
    "nodejs-best-practices",
    "vulnerability-scanner",
    "typescript-advanced",
    "python-pro",
    "nextjs-react-expert",
    "react-specialist",
    "performance-profiling",
    "lint-and-validate",
    "ui-ux-pro-max",
    "ui-reasoning-engine",
    "product-aware-heuristics",
    "web-design-guidelines",
];

fn copy_dir_all<'a>(
    src: &'a Path,
    dst: &'a Path,
    minimal: bool,
    skip_history: bool,
) -> Pin<Box<dyn Future<Output = Result<u32>> + Send + 'a>> {
    // Create a shared semaphore for the top-level call
    let sem = Arc::new(Semaphore::new(COPY_CONCURRENCY));
    Box::pin(copy_dir_all_inner(
        src.to_path_buf(),
        dst.to_path_buf(),
        sem,
        minimal,
        skip_history,
    ))
}

fn copy_dir_all_inner(
    src: PathBuf,
    dst: PathBuf,
    sem: Arc<Semaphore>,
    minimal: bool,
    skip_history: bool,
) -> Pin<Box<dyn Future<Output = Result<u32>> + Send>> {
    Box::pin(async move {
        if !src.exists() {
            return Err(anyhow::anyhow!(
                "Source directory does not exist: {}",
                src.display()
            ));
        }
        tokio::fs::create_dir_all(&dst).await?;

        let mut entries = tokio::fs::read_dir(&src).await?;
        let mut file_tasks = tokio::task::JoinSet::new();
        let mut dir_tasks = tokio::task::JoinSet::new();

        let parent_name = src
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();

        while let Ok(Some(entry)) = entries.next_entry().await {
            let file_type = entry.file_type().await?;
            if file_type.is_symlink() {
                continue;
            }
            let src_path = entry.path();
            let file_name = entry.file_name();
            let file_name_str = file_name.to_string_lossy();
            if skip_history && file_name_str == "history" {
                continue;
            }
            if file_type.is_dir() {
                if matches!(
                    file_name_str.as_ref(),
                    ".tribunal"
                        | ".backups"
                        | "history"
                        | "cache"
                        | "plans"
                        | "evolution"
                        | "controlled-writes"
                        | "transactions"
                        | "correction-runs"
                        | "evidence"
                        | "memory"
                        | "sessions"
                        | "logs"
                        | "intelligence"
                        | "__pycache__"
                        | "wal"
                ) {
                    continue;
                }
            } else if file_name_str.ends_with(".bak")
                || file_name_str.ends_with(".key")
                || file_name_str.ends_with(".pem")
                || file_name_str.ends_with(".pyc")
                || file_name_str.ends_with(".pyo")
                || file_name_str.ends_with(".pyd")
                || file_name_str.ends_with(".wal.json")
                || file_name_str.ends_with(".lock")
                || file_name_str.starts_with(".custody_key")
                || (file_name_str.starts_with("consumed_") && file_name_str.ends_with(".json"))
                || file_name_str.starts_with(".memory.")
                || file_name_str == "skill_certification_ledger.jsonl"
            {
                continue;
            }
            let dst_path = dst.join(&file_name);

            if minimal {
                if file_type.is_dir() {
                    if parent_name == "skills" && !CORE_SKILLS.contains(&file_name_str.as_ref()) {
                        continue;
                    }
                } else if parent_name == "agents" && !CORE_AGENTS.contains(&file_name_str.as_ref())
                {
                    continue;
                }
            }

            if file_type.is_dir() {
                let sem_clone = sem.clone();
                dir_tasks.spawn(copy_dir_all_inner(
                    src_path, dst_path, sem_clone, minimal, false,
                ));
            } else {
                let sem_clone = sem.clone();
                file_tasks.spawn(async move {
                    let _permit = sem_clone.acquire().await.expect("semaphore closed");
                    tokio::fs::copy(&src_path, &dst_path).await?;
                    Ok::<u32, anyhow::Error>(1)
                });
            }
        }

        let mut count: u32 = 0;

        // Collect file copy results
        while let Some(result) = file_tasks.join_next().await {
            count += result??;
        }

        // Collect directory copy results
        while let Some(result) = dir_tasks.join_next().await {
            count += result??;
        }

        Ok(count)
    })
}

async fn generate_ide_bridges(
    target: &std::path::Path,
    agent_dest: &std::path::Path,
) -> Result<()> {
    let kernel_file = agent_dest.join("rules").join("kernel.md");
    let gemini_file = agent_dest.join("rules").join("GEMINI.md");
    let (rules_file, bridge_source) = if kernel_file.exists() {
        (kernel_file, ".agent/rules/kernel.md")
    } else {
        (gemini_file, ".agent/rules/GEMINI.md")
    };
    let rules_content = tokio::fs::read_to_string(&rules_file)
        .await
        .unwrap_or_default();

    /// Write a bridge file if it doesn't already exist and is not a symlink.
    async fn write_bridge(file_path: PathBuf, content: String) {
        if commands::security::assert_no_symlink(&file_path).is_err() {
            return;
        }
        if !file_path.exists() {
            if let Some(p) = file_path.parent() {
                if commands::security::assert_no_symlink(p).is_err() {
                    return;
                }
                let _ = tokio::fs::create_dir_all(p).await;
            }
            let _ = tokio::fs::write(file_path, content).await;
        }
    }

    // Pre-create all parent directories concurrently
    let _ = tokio::join!(
        tokio::fs::create_dir_all(target.join(".gemini")),
        tokio::fs::create_dir_all(target.join(".github")),
        tokio::fs::create_dir_all(target.join(".claude")),
    );

    // Build all content strings (zero-cost, just formatting)
    let cursor_rules = format!(
        "# Tribunal Kit — Cursor Bridge\n# Auto-generated by tribunal-kit init. Do not edit manually.\n# Source: {bridge_source}\n\n{rules_content}"
    );
    let windsurf_rules = format!(
        "# Tribunal Kit — Windsurf Bridge\n# Auto-generated by tribunal-kit init. Do not edit manually.\n# Source: {bridge_source}\n\n{rules_content}"
    );
    let gemini_settings = serde_json::json!({
        "rules": [
            { "path": format!("../{bridge_source}"), "trigger": "always_on" }
        ],
        "agents": { "directory": "../.agent/agents" },
        "skills": { "directory": "../.agent/skills" },
        "workflows": { "directory": "../.agent/workflows" }
    });
    let gemini_md = format!(
        "---\ntrigger: always_on\n---\n\n# Tribunal Kit — Gemini Bridge\n# Auto-generated by tribunal-kit init.\n\n{rules_content}"
    );
    let copilot_instructions = format!(
        "# Tribunal Kit — Copilot Bridge\n# Auto-generated by tribunal-kit init.\n\n{rules_content}"
    );
    let claude_rules = format!(
        "# Tribunal Kit \u{2014} Claude Bridge\n# Auto-generated by tribunal-kit init.\n# Source: {bridge_source}\n\n{rules_content}"
    );
    let codex_rules = format!(
        "# Tribunal Kit \u{2014} Codex Bridge\n# Auto-generated by tribunal-kit init.\n# Source: {bridge_source}\n\n{rules_content}"
    );

    // Fire ALL bridge writes concurrently via tokio::join!
    tokio::join!(
        write_bridge(target.join(".cursorrules"), cursor_rules),
        write_bridge(target.join(".windsurfrules"), windsurf_rules),
        write_bridge(
            target.join(".gemini").join("settings.json"),
            serde_json::to_string_pretty(&gemini_settings).unwrap()
        ),
        write_bridge(target.join(".gemini").join("GEMINI.md"), gemini_md),
        write_bridge(
            target.join(".github").join("copilot-instructions.md"),
            copilot_instructions
        ),
        write_bridge(
            target.join(".claude").join("CLAUDE.md"),
            claude_rules.clone()
        ),
        write_bridge(target.join("CLAUDE.md"), claude_rules),
        write_bridge(target.join("AGENTS.md"), codex_rules),
    );

    Ok(())
}

async fn cmd_optimize_step(
    skill_path: &str,
    edits_json: &str,
    budget: u32,
    cwd: Option<&str>,
) -> Result<()> {
    match commands::optimize::optimize_skill_step_with_cwd(skill_path, edits_json, budget, cwd) {
        Ok(report) => {
            println!("{report}");
            Ok(())
        }
        Err(e) => {
            let error_json = serde_json::json!({
                "success": false,
                "error": e.to_string()
            });
            println!("{}", serde_json::to_string(&error_json)?);
            Err(e)
        }
    }
}

// ── Tests ───────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cockpit_does_not_claim_reviews_that_did_not_run() {
        let payload = cockpit_payload("x");
        assert_eq!(payload["reviewers_total"], 28);
        assert_eq!(payload["reviewers_passed"], 0);
        assert_eq!(payload["reviewer_verification"], "NOT_RUN");
        assert_eq!(payload["swarm_status"], "UNAVAILABLE");
        assert_eq!(payload["zero_hallucination_index"], "UNAVAILABLE");
    }

    #[test]
    fn test_init_result_serialization() {
        let result = InitResult {
            status: InitStatus::Success,
            path: "/test/path".to_string(),
            files_copied: 42,
            agents_count: 10,
            workflows_count: 5,
            skills_count: 20,
            scripts_count: 7,
        };

        let json = serde_json::to_string(&result).unwrap();
        let parsed: InitResult = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed.files_copied, 42);
        assert_eq!(parsed.path, "/test/path");
    }

    #[test]
    fn test_hallucinated_agent_schema_rejected() {
        // Unknown/hallucinated fields must be strictly rejected by deny_unknown_fields
        let hallucinated =
            r#"{"name": "test-agent", "description": "test", "hallucinated_field": true}"#;
        let result: Result<AgentSchema, _> = serde_json::from_str(hallucinated);
        assert!(
            result.is_err(),
            "Hallucinated unknown field must be strictly rejected"
        );

        // Missing required field must also fail
        let missing = r#"{"description": "test"}"#;
        let result_missing: Result<AgentSchema, _> = serde_json::from_str(missing);
        assert!(
            result_missing.is_err(),
            "Missing required 'name' field should be rejected"
        );
    }

    #[test]
    fn test_valid_agent_schema_accepted() {
        let valid = r#"{"name": "test-agent", "description": "A test agent"}"#;
        let result: Result<AgentSchema, _> = serde_json::from_str(valid);
        assert!(result.is_ok(), "Valid schema should be accepted");
    }

    #[test]
    fn test_case_law_strict_severity() {
        // Hallucinated severity "super_critical" should be rejected
        let invalid = r#"{
            "id": 1,
            "domain": "frontend",
            "violation": "any type",
            "rejected_code": "const x: any = 5;",
            "corrected_code": "const x: number = 5;",
            "reason": "No any",
            "severity": "super_critical",
            "timestamp": "2026-01-01T00:00:00Z"
        }"#;
        let result: Result<CaseLawEntry, _> = serde_json::from_str(invalid);
        assert!(
            result.is_err(),
            "Hallucinated severity 'super_critical' must be rejected"
        );
    }

    #[test]
    fn test_valid_case_law_accepted() {
        let valid = r#"{
            "id": 1,
            "domain": "frontend",
            "violation": "any type usage",
            "rejected_code": "const x: any = 5;",
            "corrected_code": "const x: number = 5;",
            "reason": "No untyped variables",
            "severity": "high",
            "timestamp": "2026-01-01T00:00:00Z"
        }"#;
        let result: Result<CaseLawEntry, _> = serde_json::from_str(valid);
        assert!(result.is_ok(), "Valid case law entry should pass");
    }

    #[test]
    fn test_dag_schedule_quiet_cli_flag() {
        let cli =
            Cli::try_parse_from(["tribunal-core", "dag-schedule", "--tasks", "[]", "--quiet"])
                .expect("dag-schedule must accept --quiet");
        let Commands::DagSchedule { tasks, quiet } = cli.command else {
            panic!("Expected DagSchedule command");
        };
        assert_eq!(tasks, "[]");
        assert!(quiet);
    }

    #[test]
    fn test_stage6_cli_flags_parsed() {
        let it = Cli::try_parse_from([
            "tribunal-core",
            "impact-tier",
            "--files",
            "a.ts",
            "--diff",
            "+const x = 1;",
            "--quiet",
        ])
        .expect("impact-tier must accept --diff and --quiet");
        assert!(matches!(
            it.command,
            Commands::ImpactTier { quiet: true, .. }
        ));

        let opt = Cli::try_parse_from([
            "tribunal-core",
            "optimize-step",
            "--skill-path",
            "demo/SKILL.md",
            "--edits-json",
            "[]",
            "--cwd",
            "/tmp/ws",
        ])
        .expect("optimize-step must accept --cwd");
        assert!(matches!(
            opt.command,
            Commands::OptimizeStep { cwd: Some(_), .. }
        ));

        let sdd = Cli::try_parse_from([
            "tribunal-core",
            "sdd",
            "--quiet",
            "scratchpad",
            "--plan",
            "plan.md",
            "--task",
            "1",
        ])
        .expect("sdd must accept --quiet and scratchpad subcommand");
        assert!(matches!(
            sdd.command,
            Commands::Sdd {
                action: SddAction::Scratchpad { .. },
                quiet: true
            }
        ));

        let poll = Cli::try_parse_from([
            "tribunal-core",
            "pollinate",
            "--skills-dir",
            ".agent/skills",
            "--dry-run",
        ])
        .expect("pollinate must accept --dry-run");
        assert!(matches!(
            poll.command,
            Commands::Pollinate { dry_run: true, .. }
        ));

        let mem_recall = Cli::try_parse_from([
            "tribunal-core",
            "memory",
            "recall",
            "--query",
            "db",
            "--session-id",
            "s1",
            "--no-access-stats",
        ])
        .expect("memory recall must accept --session-id and --no-access-stats");
        assert!(matches!(
            mem_recall.command,
            Commands::Memory {
                action: MemoryAction::Recall {
                    session_id: Some(_),
                    no_access_stats: true,
                    ..
                },
                ..
            }
        ));

        let mem_del = Cli::try_parse_from(["tribunal-core", "memory", "delete", "--id", "42"])
            .expect("memory delete must parse");
        assert!(matches!(
            mem_del.command,
            Commands::Memory {
                action: MemoryAction::Delete { id: Some(42), .. },
                ..
            }
        ));

        let mem_cw = Cli::try_parse_from(["tribunal-core", "memory", "clear-working"])
            .expect("memory clear-working must parse");
        assert!(matches!(
            mem_cw.command,
            Commands::Memory {
                action: MemoryAction::ClearWorking,
                ..
            }
        ));
    }

    #[test]
    fn test_wave2_cli_flag_parity() {
        let val = Cli::try_parse_from([
            "tribunal-core",
            "validate",
            "--target",
            "dag.json",
            "--type",
            "dag",
            "--path",
            ".",
            "--json",
            "--quiet",
        ])
        .expect("validate must accept --target, --type dag, --path, --json, --quiet");
        assert!(matches!(
            val.command,
            Commands::Validate {
                file: Some(_),
                schema: Some(SchemaType::Dag),
                json: true,
                quiet: true,
                ..
            }
        ));

        let mc = Cli::try_parse_from([
            "tribunal-core",
            "min-context",
            "--file",
            "src/a.ts",
            "--quiet",
        ])
        .expect("min-context must accept --quiet");
        assert!(matches!(
            mc.command,
            Commands::MinContext { quiet: true, .. }
        ));

        let cc = Cli::try_parse_from([
            "tribunal-core",
            "context-compress",
            "--file",
            "src/a.ts",
            "--quiet",
        ])
        .expect("context-compress must accept --quiet");
        assert!(matches!(
            cc.command,
            Commands::ContextCompress { quiet: true, .. }
        ));

        let fit = Cli::try_parse_from([
            "tribunal-core",
            "fitness",
            "--skill",
            "clean-code",
            "--write",
        ])
        .expect("fitness must default --skills-dir when --skill is passed");
        match fit.command {
            Commands::Fitness {
                skills_dir,
                skill,
                write,
                dry_run,
                ..
            } => {
                assert_eq!(skills_dir, ".agent/skills");
                assert_eq!(skill.as_deref(), Some("clean-code"));
                assert!(write);
                assert!(!dry_run);
            }
            _ => panic!("expected Fitness command"),
        }

        let ts = Cli::try_parse_from(["tribunal-core", "telemetry-summary", "--write"])
            .expect("telemetry-summary must accept --write");
        assert!(matches!(
            ts.command,
            Commands::TelemetrySummary { write: true, .. }
        ));

        let hm = Cli::try_parse_from(["tribunal-core", "heatmap", "--json"])
            .expect("heatmap must accept --json");
        assert!(matches!(hm.command, Commands::Heatmap { json: true, .. }));

        let bm = Cli::try_parse_from([
            "tribunal-core",
            "benchmark",
            "--skills-dir",
            ".agent/skills",
            "--json",
            "--quiet",
        ])
        .expect("benchmark must accept --json and --quiet");
        assert!(matches!(
            bm.command,
            Commands::Benchmark {
                json: true,
                quiet: true,
                ..
            }
        ));

        let gn = Cli::try_parse_from([
            "tribunal-core",
            "genome",
            "--skills-dir",
            ".agent/skills",
            "--quiet",
        ])
        .expect("genome must accept --quiet");
        assert!(matches!(gn.command, Commands::Genome { quiet: true, .. }));
    }

    #[test]
    fn test_enforce_native_memory_read_only_matrix() {
        assert!(enforce_native_memory_read_only(&MemoryAction::Stats).is_ok());
        assert!(enforce_native_memory_read_only(&MemoryAction::Get {
            id: Some(1),
            positional_id: None,
        })
        .is_ok());
        assert!(enforce_native_memory_read_only(&MemoryAction::Recall {
            query: Some("q".to_string()),
            positional_query: None,
            budget: 500,
            session_id: None,
            no_access_stats: true,
        })
        .is_ok());

        let blocked_actions = vec![
            MemoryAction::Store {
                r#type: commands::memory::MemoryType::Episodic,
                content: "secret".to_string(),
                tags: String::new(),
                session_id: None,
            },
            MemoryAction::Recall {
                query: Some("q".to_string()),
                positional_query: None,
                budget: 500,
                session_id: None,
                no_access_stats: false,
            },
            MemoryAction::Delete {
                id: Some(1),
                positional_id: None,
            },
            MemoryAction::ClearWorking,
            MemoryAction::Gc,
            MemoryAction::Export,
        ];
        for action in &blocked_actions {
            let err = enforce_native_memory_read_only(action)
                .expect_err("mutating or write-side-effect memory action must fail closed");
            assert!(err
                .to_string()
                .contains("Security/Data-Integrity Quarantine"));
        }
    }

    #[test]
    fn validating_the_agent_folder_reports_that_no_reviewer_ran() {
        let dir = std::env::temp_dir().join(format!("tribunal_validate_{}", std::process::id()));
        for name in ["agents", "workflows", "skills", "scripts", "rules"] {
            std::fs::create_dir_all(dir.join(".agent").join(name)).expect("create folder");
        }
        std::fs::write(dir.join(".agent/rules/GEMINI.md"), "# Rules").expect("write rules");
        let result = validate_payload_or_agent_dir(&dir, None, None);
        std::fs::remove_dir_all(&dir).expect("remove temp dir");
        let (report, _) = result.expect("a complete folder is valid");
        assert_eq!(report["reviewersExecuted"], 0);
        assert_eq!(report["reviewerVerification"], "NOT_RUN");
    }

    #[test]
    fn test_validate_fail_closed_and_dag() {
        let dir = std::env::temp_dir().join(format!(
            "tribunal_main_validate_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock")
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");

        let wf_file = dir.join("workflow.json");
        std::fs::write(&wf_file, r#"{"name":"demo"}"#).expect("write workflow json");
        let wf_err = validate_payload_or_agent_dir(
            &dir,
            Some((&wf_file, "workflow.json")),
            Some(&SchemaType::Workflow),
        )
        .expect_err("workflow schema validation must fail closed until implemented");
        assert!(wf_err.to_string().contains("Fail-closed"));

        let skill_err = validate_payload_or_agent_dir(
            &dir,
            Some((&wf_file, "workflow.json")),
            Some(&SchemaType::Skill),
        )
        .expect_err("skill schema validation must fail closed until implemented");
        assert!(skill_err.to_string().contains("Fail-closed"));

        let empty_mw_file = dir.join("empty_mw.json");
        std::fs::write(&empty_mw_file, r#"{"dispatch_micro_workers":[]}"#).expect("write empty mw");
        assert!(validate_payload_or_agent_dir(
            &dir,
            Some((&empty_mw_file, "empty_mw.json")),
            Some(&SchemaType::MicroWorker),
        )
        .is_err());

        let valid_dag = dir.join("valid_dag.json");
        std::fs::write(
            &valid_dag,
            r#"{"tasks":[{"id":"t1","agent":"security-auditor","goal":"audit","deps":[]}]}"#,
        )
        .expect("write valid dag");
        let (dag_val, _) = validate_payload_or_agent_dir(
            &dir,
            Some((&valid_dag, "valid_dag.json")),
            Some(&SchemaType::Dag),
        )
        .expect("valid DAG payload should pass");
        assert_eq!(dag_val["valid"], true);

        let bad_dag = dir.join("bad_dag.json");
        std::fs::write(
            &bad_dag,
            r#"{"tasks":[{"id":"t1","agent":"Bad Agent!","goal":"audit"}]}"#,
        )
        .expect("write bad dag");
        assert!(validate_payload_or_agent_dir(
            &dir,
            Some((&bad_dag, "bad_dag.json")),
            Some(&SchemaType::Dag),
        )
        .is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_status_in_root_containment_and_markdown_counting() {
        let root = std::env::temp_dir().join(format!(
            "tribunal_main_status_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock")
                .as_nanos()
        ));
        let agent_dir = root.join(".agent");
        for sub in ["workflows", "skills", "scripts", "rules"] {
            std::fs::create_dir_all(agent_dir.join(sub)).expect("create subdir");
        }
        std::fs::create_dir_all(agent_dir.join("agents").join("nested"))
            .expect("create nested agents");
        std::fs::write(agent_dir.join("rules").join("GEMINI.md"), "# Rules").expect("write GEMINI");
        std::fs::write(agent_dir.join("agents").join("README.md"), "# Ignore")
            .expect("write README");
        std::fs::write(agent_dir.join("agents").join("index.md"), "# Ignore").expect("write index");
        std::fs::write(agent_dir.join("agents").join("orchestrator.md"), "# A1").expect("write A1");
        std::fs::write(
            agent_dir.join("agents").join("nested").join("reviewer.md"),
            "# A2",
        )
        .expect("write A2");

        let status = status_in_root(&root, ".").expect("status inside root should succeed");
        assert_eq!(status["installed"], true);
        assert_eq!(status["agents"], 2);
        assert!(status_in_root(&root, "../outside").is_err());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn test_min_context_in_root_containment() {
        let root = std::env::temp_dir().join(format!(
            "tribunal_main_minctx_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock")
                .as_nanos()
        ));
        std::fs::create_dir_all(&root).expect("create root");
        std::fs::write(root.join("sample.txt"), "line1  \n\nline2\n").expect("write sample");

        let val = min_context_in_root(&root, "sample.txt", None).expect("contained file succeeds");
        assert_eq!(val["minified_lines"], 2);
        assert!(min_context_in_root(&root, "../escape.txt", None).is_err());

        let _ = std::fs::remove_dir_all(&root);
    }
}
