#!/usr/bin/env node
/**
 * swarm_dispatcher.js
 * Validate Orchestrator micro-worker payloads (legacy) and Swarm payloads.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const {
  WorkerRequestSchema: _WorkerRequestSchema,
  WorkerResultSchema: _WorkerResultSchema,
  SwarmPayloadSchema,
  validatePayloadOrThrow,
} = require('./payload_schemas');
const { assertWithinRoot } = require('../../src/utils/path_containment');
const { validateResourceId } = require('../../src/security/boundary');

// ─── ANSI TUI Renderer ────────────────────────────────────────────────────────
class SwarmDashboard {
  constructor(workers) {
    this.workers = workers.map(w => ({
      name: w.target_agent || w.agent || 'Worker',
      task: (w.task_description || w.goal || '').slice(0, 40) + '...',
      status: '⏳ Pending',
      color: '\x1b[33m', // Yellow
    }));
    this.spinnerFrames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
    this.frameIdx = 0;
    this.linesRendered = 0;
    this.timer = null;
  }

  render() {
    if (this.linesRendered > 0) {
      process.stdout.write(`\x1b[${this.linesRendered}A`);
    }

    let output = '\n\x1b[1m\x1b[36m━━━ Tribunal Swarm Dispatcher ━━━━━━━━━━━━━━━━━━━━━\x1b[0m\n\n';
    const frame = this.spinnerFrames[this.frameIdx];

    this.workers.forEach(w => {
      const icon = w.status.includes('Pending')
        ? `\x1b[36m${frame}\x1b[0m`
        : w.status.includes('Done')
          ? '\x1b[32m✔\x1b[0m'
          : '\x1b[31m✖\x1b[0m';
      output += `  ${icon}  \x1b[1m${w.name.padEnd(25)}\x1b[0m \x1b[2m|\x1b[0m ${w.color}${w.status.padEnd(12)}\x1b[0m \x1b[2m|\x1b[0m \x1b[3m${w.task}\x1b[0m\n`;
    });

    output += '\n\x1b[1m\x1b[36m━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\x1b[0m\n';

    process.stdout.write(output);
    this.linesRendered = this.workers.length + 5;
    this.frameIdx = (this.frameIdx + 1) % this.spinnerFrames.length;
  }

  start() {
    this.render();
    this.timer = setInterval(() => this.render(), 80);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.render(); // Final render
  }

  updateStatus(index, status, color) {
    if (this.workers[index]) {
      this.workers[index].status = status;
      this.workers[index].color = color;
    }
  }
}
// ─────────────────────────────────────────────────────────────────────────────

const VALID_WORKER_TYPES = new Set([
  'research',
  'generate_code',
  'review_code',
  'debug',
  'plan',
  'design_schema',
  'write_docs',
  'security_audit',
  'optimize',
  'test',
]);

const VALID_RESULT_STATUSES = new Set(['success', 'failure', 'escalate']);

const MAX_GOAL_LENGTH = 200;
const MAX_CONTEXT_LENGTH = 800;
const _MAX_WORKERS_PER_SWARM = 10;

function getBinaryPath(command = 'validate') {
  try {
    const wrapperPath = path.resolve(__dirname, '..', '..', 'bin', 'wrapper.js');
    let wrapper = null;
    if (fs.existsSync(wrapperPath)) {
      wrapper = require(wrapperPath);
    } else {
      try {
        wrapper = require('tribunal-kit/bin/wrapper.js');
      } catch (_) {}
    }
    if (
      wrapper &&
      ((typeof wrapper.isCommandQuarantined === 'function' &&
        wrapper.isCommandQuarantined(command)) ||
        (wrapper.QUARANTINED_NATIVE_COMMANDS &&
          wrapper.QUARANTINED_NATIVE_COMMANDS.has(command)) ||
        (wrapper.RUST_COMMANDS && !wrapper.RUST_COMMANDS.has(command)))
    ) {
      return null;
    }
  } catch {
    // Standalone .agent/ installation without bin/wrapper.js
  }
  try {
    const { getBinaryPath: resolvedGetBinaryPath } = require('./_utils');
    return resolvedGetBinaryPath();
  } catch {
    return null;
  }
}

function nativeValidate(file, schemaType) {
  const bin = getBinaryPath('validate');
  if (!bin || !file || !fs.existsSync(file)) return null;
  try {
    const { spawnSync } = require('child_process');
    const res = spawnSync(bin, ['validate', '--file', file, '--schema', schemaType], {
      encoding: 'utf-8',
      timeout: 30000,
    });
    if (res.status === 0) {
      return true;
    }
  } catch {
    // fallback to JS engine
  }
  return null;
}

function findAgentDir(startPath) {
  let current = path.resolve(startPath);
  const root = path.parse(current).root;
  while (current !== root) {
    const agentDir = path.join(current, '.agent');
    if (fs.existsSync(agentDir) && fs.statSync(agentDir).isDirectory()) {
      return agentDir;
    }
    current = path.dirname(current);
  }
  return null;
}

// ─── Retry Policy Configuration ───────────────────────────────────────────────
const MAX_RETRIES = 3;
const RETRY_DELAYS = [1000, 3000, 10000]; // Exponential backoff: 1s, 3s, 10s

/**
 * Execute a function with 3-strike retry policy
 * @param {Function} fn - Function to execute
 * @param {Object} context - Context for error reporting
 * @returns {Promise<any>} Result of the function or throws error after max retries
 */
async function executeWithRetry(fn, _context = {}) {
  let lastError;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;

      // If this was the last attempt, don't delay
      if (attempt === MAX_RETRIES) {
        break;
      }

      // Wait before retrying (exponential backoff)
      const delay = RETRY_DELAYS[attempt - 1];
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }

  // If we got here, all retries failed
  throw new Error(
    `Operation failed after ${MAX_RETRIES} attempts. Last error: ${lastError.message}`,
  );
}

// ─── Legacy mode: validate orchestrator micro-worker payloads ──────────────────

function validatePayload(payloadData, workspaceRoot, agentsDir, payloadFile = null) {
  if (payloadFile) {
    nativeValidate(payloadFile, 'micro-worker');
    // TK-SEC-001: Do not skip JS validation on native status 0
  }

  if (!payloadData.dispatch_micro_workers) {
    console.error("ERROR: Payload missing required 'dispatch_micro_workers' array.");
    return false;
  }

  const workers = payloadData.dispatch_micro_workers;
  if (!Array.isArray(workers)) {
    console.error("ERROR: 'dispatch_micro_workers' must be a list.");
    return false;
  }

  let allValid = true;
  for (let i = 0; i < workers.length; i++) {
    const worker = workers[i];
    const agentName = worker.target_agent;
    if (!agentName) {
      console.error(`ERROR: Worker ${i}: missing 'target_agent'.`);
      allValid = false;
      continue;
    }

    const agentFile = path.join(agentsDir, `${agentName}.md`);
    if (!fs.existsSync(agentFile)) {
      console.error(`ERROR: Worker ${i}: target_agent '${agentName}' not found at ${agentFile}.`);
      allValid = false;
    }

    const filesAttached = worker.files_attached || [];
    if (!Array.isArray(filesAttached)) {
      console.error(`ERROR: Worker ${i}: 'files_attached' must be a list.`);
      allValid = false;
      continue;
    }

    for (const f of filesAttached) {
      const filePath = path.resolve(workspaceRoot, f);
      if (!fs.existsSync(filePath)) {
        console.warn(
          `WARN: Worker ${i}: attached file '${f}' does not exist (might be a new file to create).`,
        );
      }
    }
  }

  return allValid;
}

function buildWorkerPrompts(payloadData, workspaceRoot) {
  const prompts = [];
  const astContext = '';

  const workers = payloadData.dispatch_micro_workers || [];
  for (const worker of workers) {
    const agent = worker.target_agent;
    const ctx = worker.context_summary || '';
    const task = worker.task_description || '';
    const files = worker.files_attached || [];
    const skills = worker.skills_required || [];

    let compiledSkills = '';
    if (skills.length > 0) {
      try {
        const { execFileSync } = require('child_process');
        const res = execFileSync(
          'node',
          [
            'bin/wrapper.js',
            'compile',
            '--skills-dir',
            '.agent/skills',
            '--skills',
            skills.join(','),
          ],
          {
            cwd: workspaceRoot,
            stdio: 'pipe',
            encoding: 'utf8',
          },
        ).trim();
        if (res) {
          compiledSkills = `\n\n[Super-Prompt (Compiled Skills)]:\n${res}`;
        }
      } catch (e) {
        compiledSkills = `\n\n[Skill Compilation Failed]: ${e.message}`;
      }
    }

    let prompt = `--- MICRO-WORKER DISPATCH ---\n`;
    prompt += `Agent: ${agent}\n`;
    prompt += `Context: ${ctx}${astContext}${compiledSkills}\n`;
    prompt += `Task: ${task}\n`;
    prompt += `Attached Files: ${files.length ? files.join(', ') : 'None'}\n`;
    prompt += `-----------------------------`;
    prompts.push(prompt);
  }
  return prompts;
}

// ─── Swarm Orchestrator (Wave-Based Execution) ───────────────────────────────

const TRIBUNAL_WAVES = {
  'wave-1-core': {
    reviewers: ['precedence-reviewer', 'logic-reviewer', 'schema-reviewer', 'resilience-reviewer'],
    maxParallel: 4,
    timeout: 30000,
    failureMode: 'halt',
  },
  'wave-2-security': {
    reviewers: [
      'security-auditor',
      'dependency-reviewer',
      'type-safety-reviewer',
      'complexity-reviewer',
      'sql-reviewer',
      'pipeline-reviewer',
    ],
    maxParallel: 6,
    timeout: 45000,
    failureMode: 'continue-warn',
  },
  'wave-3-domain': {
    reviewers: [
      'frontend-reviewer',
      'performance-reviewer',
      'mobile-reviewer',
      'ai-code-reviewer',
      'test-coverage-reviewer',
      'accessibility-reviewer',
      'anti-slop-auditor',
      'agent-shield-auditor',
      'vitals-reviewer',
      'db-latency-auditor',
      'throughput-optimizer',
      'architecture-auditor',
    ],
    maxParallel: 8,
    timeout: 60000,
    failureMode: 'continue',
  },
};

class SwarmOrchestrator {
  constructor(dashboard = null, options = {}) {
    if (
      dashboard &&
      typeof dashboard === 'object' &&
      typeof dashboard.start !== 'function' &&
      typeof dashboard.updateStatus !== 'function' &&
      ('workspaceRoot' in dashboard || 'dashboard' in dashboard)
    ) {
      this.dashboard = dashboard.dashboard || null;
      this.workspaceRoot = dashboard.workspaceRoot
        ? path.resolve(dashboard.workspaceRoot)
        : undefined;
    } else {
      this.dashboard = dashboard;
      this.workspaceRoot =
        options && options.workspaceRoot ? path.resolve(options.workspaceRoot) : undefined;
    }
    this.workers = [];
    this.results = [];
  }

  async executeTribunal(payload, waveName = 'full') {
    const wavesToRun =
      waveName === 'full' ? ['wave-1-core', 'wave-2-security', 'wave-3-domain'] : [waveName];

    const workers =
      typeof payload === 'object' && payload !== null && payload.workers
        ? payload.workers
        : Array.isArray(payload)
          ? payload
          : [payload];

    // Intercept low confidence tasks to inject Socratic Gate reasoning prompts
    this.workers = workers.map(w => {
      if (w.confidence_score !== undefined && w.confidence_score < 70) {
        const socraticPrompt =
          `\n\n[SOCRATIC GATE INTERCEPT - LOW CONFIDENCE ROUTING]\n` +
          `Confidence Score: ${w.confidence_score}/100\n` +
          `Reasoning Prompt: You have been routed this task with low confidence. Before taking action, you MUST ask 1-2 clarifying questions about the underlying assumptions or architectural boundaries. Do NOT execute implementation until ambiguity is resolved.`;
        return { ...w, context: (w.context || '') + socraticPrompt };
      }
      return w;
    });

    this.results = [];

    if (this.dashboard) {
      this.dashboard.workers = this.workers.map(w => ({
        name: w.target_agent || w.agent || 'Worker',
        task: (w.task_description || w.goal || '').slice(0, 40) + '...',
        status: '⏳ Pending',
        color: '\x1b[33m', // Yellow
      }));
      this.dashboard.start();
    }

    for (const wave of wavesToRun) {
      const config = TRIBUNAL_WAVES[wave] || {
        maxParallel: 4,
        timeout: 30000,
        failureMode: 'continue',
      };
      // Filter workers belonging to this wave
      let waveWorkers = [];
      if (waveName === 'full') {
        // If it's a full run, we only pick the reviewers designated for this wave
        const allowedReviewers = new Set(config.reviewers || []);
        waveWorkers = this.workers.filter(w => allowedReviewers.has(w.agent || w.target_agent));
      } else {
        waveWorkers = this.workers;
      }

      if (waveWorkers.length === 0) continue;

      const waveResults = await this.executeWave(wave, config, waveWorkers);
      this.results.push(...waveResults);

      if (config.failureMode === 'halt' && waveResults.some(r => r.status === 'failure')) {
        if (this.dashboard) this.dashboard.stop();
        console.error(
          `\n\x1b[31m✖ HALT: Core wave '${wave}' encountered a failure. Aborting subsequent waves.\x1b[0m`,
        );
        return this.results;
      }
    }

    if (this.dashboard) {
      this.dashboard.stop();
    }
    return this.results;
  }

  async executeWave(waveName, config, workers) {
    const results = [];
    const { maxParallel } = config;

    // Batch workers by maxParallel
    for (let i = 0; i < workers.length; i += maxParallel) {
      const batch = workers.slice(i, i + maxParallel);
      const batchPromises = batch.map(worker => this.executeWorker(worker, config.timeout));
      const batchResults = await Promise.allSettled(batchPromises);
      results.push(...batchResults.map(r => r.value || r.reason));
    }
    return results;
  }

  async executeDAG(payload) {
    const tasks = typeof payload === 'object' && payload.tasks ? payload.tasks : [];
    if (tasks.length === 0) {
      return [];
    }
    if (tasks.length > 50) {
      throw new Error(`Task limit exceeded: Maximum 50 DAG tasks allowed, got ${tasks.length}`);
    }

    // Validate agent names and path containment across all tasks
    const agentsDir = path.resolve(__dirname, '..', 'agents');
    for (const t of tasks) {
      const agentName = t.agent || t.target_agent;
      if (agentName) {
        validateResourceId(agentName);
        const agentFile = path.join(agentsDir, `${agentName}.md`);
        assertWithinRoot(agentsDir, agentFile);
        if (!fs.existsSync(agentFile)) {
          throw new Error(`Unauthorized or unregistered agent: "${agentName}"`);
        }
      }
      const dagRoot = this.workspaceRoot || process.cwd();
      const files = [...(t.files || []), ...(t.files_attached || [])];
      for (const f of files) {
        assertWithinRoot(dagRoot, f);
      }
    }

    this.workers = tasks;
    this.results = [];

    if (this.dashboard) {
      this.dashboard.workers = this.workers.map(w => ({
        name: w.agent || w.id || 'Worker',
        task: (w.goal || w.task_description || '').slice(0, 40) + '...',
        status: '⏳ Pending',
        color: '\x1b[33m',
      }));
      this.dashboard.start();
    }

    const succeeded = new Set();
    const failed = new Set();
    const skipped = new Set();
    const inProgress = new Set();
    const activePromises = new Map();
    const MAX_CONCURRENCY = 4;

    const settledCount = () => succeeded.size + failed.size + skipped.size;
    const isWorkerSucceeded = result =>
      Boolean(
        result &&
          (result.status === 'success' || result.status === 'SUCCEEDED') &&
          result.executionClass !== 'EXECUTION_ERROR',
      );

    const cascadeSkippedTasks = () => {
      let marked;
      do {
        marked = false;
        for (const t of tasks) {
          if (succeeded.has(t.id) || failed.has(t.id) || skipped.has(t.id) || inProgress.has(t.id)) {
            continue;
          }
          const failedDep = (t.deps || []).find(dep => failed.has(dep) || skipped.has(dep));
          if (failedDep) {
            skipped.add(t.id);
            this.results.push({
              id: t.id,
              taskId: t.id,
              agent: t.agent || t.target_agent || 'Unknown',
              status: 'SKIPPED_UPSTREAM_FAILED',
              authoritative: false,
              reason: `Upstream dependency "${failedDep}" failed or skipped`,
            });
            marked = true;
          }
        }
      } while (marked);
    };

    while (settledCount() < tasks.length) {
      cascadeSkippedTasks();
      if (settledCount() >= tasks.length) {
        break;
      }

      const availableTasks = tasks.filter(
        t =>
          !succeeded.has(t.id) &&
          !failed.has(t.id) &&
          !skipped.has(t.id) &&
          !inProgress.has(t.id) &&
          (t.deps || []).every(dep => succeeded.has(dep)),
      );

      const capacity = Math.max(0, MAX_CONCURRENCY - inProgress.size);
      const tasksToRun = availableTasks.slice(0, capacity);

      for (const t of tasksToRun) {
        inProgress.add(t.id);
        const promise = Promise.resolve()
          .then(() => this.executeWorker(t, 60000))
          .then(
            result => {
              const normalized =
                result && typeof result === 'object'
                  ? result
                  : { status: 'failure', executionClass: 'EXECUTION_ERROR', error: 'Invalid worker result' };
              if (isWorkerSucceeded(normalized)) {
                succeeded.add(t.id);
              } else {
                failed.add(t.id);
              }
              this.results.push(normalized);
              return normalized;
            },
            err => {
              failed.add(t.id);
              const errResult = {
                id: t.id,
                taskId: t.id,
                agent: t.agent || t.target_agent || 'Unknown',
                status: 'failure',
                executionClass: 'EXECUTION_ERROR',
                authoritative: false,
                error: err && err.message ? err.message : String(err),
              };
              this.results.push(errResult);
              return errResult;
            },
          )
          .finally(() => {
            inProgress.delete(t.id);
            activePromises.delete(t.id);
          });
        activePromises.set(t.id, promise);
      }

      if (activePromises.size === 0) {
        if (settledCount() < tasks.length) {
          if (this.dashboard) this.dashboard.stop();
          throw new Error('DAG deadlock detected.');
        }
        break;
      }

      await Promise.race(activePromises.values());
    }

    if (this.dashboard) this.dashboard.stop();
    return this.results;
  }

  async executeWorker(worker, timeout) {
    const workerIndex = this.workers.indexOf(worker);
    if (this.dashboard && workerIndex !== -1) {
      this.dashboard.updateStatus(workerIndex, 'Working', '\x1b[36m'); // Cyan
    }

    const agentName = worker.agent || worker.target_agent || 'Unknown';

    try {
      const structured = await executeWithRetry(
        async () => {
          return this.invokeReviewer(worker, timeout);
        },
        { agentName },
      );

      const normalized =
        structured && typeof structured === 'object' && !Array.isArray(structured)
          ? structured
          : {
              status: 'success',
              executionClass: 'DETERMINISTIC_LOCAL',
              authoritative: true,
              output: String(structured || ''),
            };

      const workerStatus = normalized.status || 'success';
      if (this.dashboard && workerIndex !== -1) {
        this.dashboard.updateStatus(
          workerIndex,
          workerStatus === 'success' ? '✔ Success' : `✖ ${workerStatus}`,
          workerStatus === 'success' ? '\x1b[32m' : '\x1b[31m',
        );
      }

      return {
        agent: agentName,
        status: workerStatus,
        executionClass: normalized.executionClass || 'DETERMINISTIC_LOCAL',
        authoritative: normalized.authoritative === true,
        output: normalized.output || '',
        ...(normalized.error ? { error: normalized.error } : {}),
      };
    } catch (error) {
      if (this.dashboard && workerIndex !== -1) {
        this.dashboard.updateStatus(workerIndex, '✖ Failed', '\x1b[31m'); // Red
      }
      return {
        agent: agentName,
        status: 'failure',
        executionClass: 'EXECUTION_ERROR',
        authoritative: false,
        error: error.message,
      };
    }
  }

  /**
   * Deterministic reviewer execution mapping domain specialists to real static validators.
   * Never converts errors or traversal violations into clean/passing summaries.
   */
  async invokeReviewer(worker, _timeout) {
    const agentName = worker.agent || worker.target_agent || 'general-reviewer';
    const agentLower = String(agentName).toLowerCase();
    const files = Array.isArray(worker.files || worker.files_attached)
      ? worker.files || worker.files_attached
      : [];
    const cwd = this.workspaceRoot || process.cwd();

    if (worker.command) {
      throw new Error(
        `Security Exception: Arbitrary worker.command execution is strictly forbidden. Disallowed command on agent "${agentName}".`,
      );
    }

    // Strict containment validation across every attached file path BEFORE any branch executes
    const containedFiles = [];
    try {
      for (const f of files) {
        containedFiles.push(assertWithinRoot(cwd, f));
      }
    } catch (err) {
      return {
        status: 'EXECUTION_ERROR',
        executionClass: 'EXECUTION_ERROR',
        authoritative: false,
        error: err.message,
        output: `Path containment error for ${agentName}: ${err.message}`,
      };
    }

    if (worker.syscall) {
      const { executeSyscall } = require('./syscall_registry.js');
      const res = executeSyscall(worker.syscall, worker.args || []);
      if (res.exitCode !== 0) {
        return {
          status: 'EXECUTION_ERROR',
          executionClass: 'EXECUTION_ERROR',
          authoritative: false,
          error: `Syscall ${worker.syscall} failed: ${res.stderr || res.stdout}`,
          output: `Syscall ${worker.syscall} failed with exitCode=${res.exitCode}`,
        };
      }
      return {
        status: 'success',
        executionClass: 'DETERMINISTIC_LOCAL',
        authoritative: true,
        output: res.stdout || `Syscall ${worker.syscall} completed for ${agentName}`,
      };
    }

    // 2. Security Auditor & Penetration Tester
    if (
      agentLower.includes('security') ||
      agentLower.includes('penetration') ||
      agentLower.includes('vuln')
    ) {
      if (containedFiles.length === 0) {
        return {
          status: 'SKIPPED',
          executionClass: 'SKIPPED',
          authoritative: false,
          error: 'No target files supplied for deterministic security scan.',
          output: `Security audit skipped for ${agentName}: no files supplied.`,
        };
      }
      try {
        const secScan = require('./security_scan.js');
        if (!Array.isArray(secScan.PATTERNS)) {
          throw new Error('security_scan.js PATTERNS registry unavailable');
        }
        let issuesFound = 0;
        for (const abs of containedFiles) {
          if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
            throw new Error(`Target file not readable or missing: ${path.relative(cwd, abs)}`);
          }
          const content = fs.readFileSync(abs, 'utf8');
          for (const [regex] of secScan.PATTERNS) {
            if (regex.test(content)) issuesFound++;
          }
        }
        return {
          status: 'success',
          executionClass: 'DETERMINISTIC_LOCAL',
          authoritative: true,
          output: `Security audit completed across ${containedFiles.length} attached file(s) (${issuesFound} vulnerability heuristic warnings).`,
        };
      } catch (err) {
        return {
          status: 'EXECUTION_ERROR',
          executionClass: 'EXECUTION_ERROR',
          authoritative: false,
          error: err.message,
          output: `Security audit execution error for ${agentName}: ${err.message}`,
        };
      }
    }

    // 3. Schema Reviewer & Database Architect
    if (
      agentLower.includes('schema') ||
      agentLower.includes('database') ||
      agentLower.includes('sql')
    ) {
      try {
        const schemaVal = require('./schema_validator.js');
        if (typeof schemaVal.validateSchemas !== 'function') {
          return {
            status: 'UNSUPPORTED',
            executionClass: 'UNSUPPORTED_AGENT',
            authoritative: false,
            error: 'Deterministic validateSchemas entrypoint unavailable.',
            output: `Schema validator unavailable for ${agentName}.`,
          };
        }
        const res = schemaVal.validateSchemas(cwd);
        return {
          status: res && res.passed !== false ? 'success' : 'failure',
          executionClass: 'DETERMINISTIC_LOCAL',
          authoritative: true,
          output: `Schema validation completed: ${res && res.passed !== false ? 'All schemas valid' : 'Advisories flagged'}.`,
        };
      } catch (err) {
        return {
          status: 'EXECUTION_ERROR',
          executionClass: 'EXECUTION_ERROR',
          authoritative: false,
          error: err.message,
          output: `Schema validation error for ${agentName}: ${err.message}`,
        };
      }
    }

    // 4. Dependency Reviewer
    if (agentLower.includes('dependency')) {
      try {
        const depAnalyzer = require('./dependency_analyzer.js');
        if (typeof depAnalyzer.analyzeDependencies !== 'function') {
          return {
            status: 'UNSUPPORTED',
            executionClass: 'UNSUPPORTED_AGENT',
            authoritative: false,
            error: 'Deterministic analyzeDependencies entrypoint unavailable.',
            output: `Dependency analyzer unavailable for ${agentName}.`,
          };
        }
        const res = depAnalyzer.analyzeDependencies(cwd);
        return {
          status: res && res.passed !== false ? 'success' : 'failure',
          executionClass: 'DETERMINISTIC_LOCAL',
          authoritative: true,
          output: `Dependency audit completed: ${res && res.passed !== false ? 'clean' : 'advisory warnings'}.`,
        };
      } catch (err) {
        return {
          status: 'EXECUTION_ERROR',
          executionClass: 'EXECUTION_ERROR',
          authoritative: false,
          error: err.message,
          output: `Dependency audit error for ${agentName}: ${err.message}`,
        };
      }
    }

    // 5. Lint Runner & Type Safety
    if (
      agentLower.includes('lint') ||
      agentLower.includes('format') ||
      agentLower.includes('type-safety')
    ) {
      try {
        const lintRunner = require('./lint_runner.js');
        if (typeof lintRunner.runLint !== 'function') {
          return {
            status: 'UNSUPPORTED',
            executionClass: 'UNSUPPORTED_AGENT',
            authoritative: false,
            error: 'Deterministic runLint entrypoint unavailable.',
            output: `Lint runner unavailable for ${agentName}.`,
          };
        }
        const res = lintRunner.runLint(cwd);
        return {
          status: res && res.passed !== false ? 'success' : 'failure',
          executionClass: 'DETERMINISTIC_LOCAL',
          authoritative: true,
          output: `Code quality lint completed: ${res && res.passed !== false ? 'passed' : 'warnings'}.`,
        };
      } catch (err) {
        return {
          status: 'EXECUTION_ERROR',
          executionClass: 'EXECUTION_ERROR',
          authoritative: false,
          error: err.message,
          output: `Lint execution error for ${agentName}: ${err.message}`,
        };
      }
    }

    // 6. Explicitly mark non-deterministic / LLM-required agents as UNSUPPORTED (unless explicit non-auth mock mode)
    if (worker.allowMock === true || this.allowMock === true) {
      return {
        status: 'MOCK_SIMULATED',
        executionClass: 'MOCK_SIMULATED',
        authoritative: false,
        output: `[NON-AUTHORITATIVE MOCK] Simulated inspection for ${agentName} (${containedFiles.length} file(s)).`,
      };
    }

    return {
      status: 'UNSUPPORTED',
      executionClass: 'UNSUPPORTED_AGENT',
      authoritative: false,
      error: `Agent "${agentName}" requires live LLM/provider execution and has no deterministic local analyzer.`,
      output: `UNSUPPORTED: "${agentName}" cannot be evaluated deterministically without a live provider.`,
    };
  }

  static evaluateTribunalQuorum(results = []) {
    const items = Array.isArray(results) ? results : [];
    if (items.length === 0) {
      return { passed: false, reason: 'No worker results executed.' };
    }
    const invalid = items.filter(
      r =>
        !r ||
        r.status !== 'success' ||
        r.authoritative !== true ||
        r.executionClass !== 'DETERMINISTIC_LOCAL',
    );
    if (invalid.length > 0) {
      return {
        passed: false,
        reason: `Quorum failed: ${invalid.map(r => `${r?.agent || 'unknown'}(${r?.executionClass || r?.status})`).join(', ')}`,
        failedWorkers: invalid,
      };
    }
    return { passed: true, reason: 'All workers verified deterministically.' };
  }

  // Legacy simulation helper (explicitly non-authoritative mock marker)
  async invokeReviewerMock(worker, timeout) {
    return this.invokeReviewer({ ...worker, allowMock: true }, timeout);
  }
}
// ─────────────────────────────────────────────────────────────────────────────

// ─── Swarm mode: validate WorkerRequest / WorkerResult payloads ───────────────

function validateWorkerRequest(req, index, agentsDir) {
  const errors = [];

  const taskId = req.task_id;
  if (!taskId || typeof taskId !== 'string') {
    errors.push(`WorkerRequest[${index}]: 'task_id' must be a non-empty string.`);
  }

  const reqType = req.type;
  if (!VALID_WORKER_TYPES.has(reqType)) {
    errors.push(
      `WorkerRequest[${index}]: 'type' must be one of ${[...VALID_WORKER_TYPES].sort()}, got '${reqType}'.`,
    );
  }

  const agent = req.agent;
  if (!agent || typeof agent !== 'string') {
    errors.push(`WorkerRequest[${index}]: 'agent' must be a non-empty string.`);
  } else {
    const agentFile = path.join(agentsDir, `${agent}.md`);
    if (!fs.existsSync(agentFile)) {
      errors.push(
        `WorkerRequest[${index}]: agent '${agent}' not found at ${agentFile}. Only agents that exist in .agent/agents/ are valid.`,
      );
    }
  }

  const goal = req.goal;
  if (!goal || typeof goal !== 'string') {
    errors.push(`WorkerRequest[${index}]: 'goal' must be a non-empty string.`);
  } else if (goal.length > MAX_GOAL_LENGTH) {
    errors.push(
      `WorkerRequest[${index}]: 'goal' exceeds ${MAX_GOAL_LENGTH} characters (${goal.length} chars). Keep it to a single, focused sentence.`,
    );
  }

  const context = req.context;
  if (!context || typeof context !== 'string') {
    errors.push(`WorkerRequest[${index}]: 'context' must be a non-empty string.`);
  } else if (context.length > MAX_CONTEXT_LENGTH) {
    errors.push(
      `WorkerRequest[${index}]: 'context' exceeds ${MAX_CONTEXT_LENGTH} characters (${context.length} chars). Trim to minimal required context only.`,
    );
  }

  const maxRetries = req.max_retries;
  if (maxRetries !== undefined) {
    if (
      typeof maxRetries !== 'number' ||
      !Number.isInteger(maxRetries) ||
      maxRetries < 1 ||
      maxRetries > 3
    ) {
      errors.push(
        `WorkerRequest[${index}]: 'max_retries' must be an integer between 1 and 3, got '${maxRetries}'.`,
      );
    }
  }

  return errors;
}

function validateWorkerResult(res, index) {
  const errors = [];

  const taskId = res.task_id;
  if (!taskId || typeof taskId !== 'string') {
    errors.push(`WorkerResult[${index}]: 'task_id' must be a non-empty string.`);
  }

  const agent = res.agent;
  if (!agent || typeof agent !== 'string') {
    errors.push(`WorkerResult[${index}]: 'agent' must be a non-empty string.`);
  }

  const status = res.status;
  if (!VALID_RESULT_STATUSES.has(status)) {
    errors.push(
      `WorkerResult[${index}]: 'status' must be one of ${[...VALID_RESULT_STATUSES].sort()}, got '${status}'.`,
    );
  }

  const output = res.output;
  const error = res.error;
  if (status === 'success' && !output) {
    errors.push(`WorkerResult[${index}]: 'output' is required when status is 'success'.`);
  }
  if ((status === 'failure' || status === 'escalate') && !error) {
    errors.push(
      `WorkerResult[${index}]: 'error' is required when status is '${status}'. Be specific — 'Something went wrong' is not acceptable.`,
    );
  }

  const attempts = res.attempts;
  if (attempts !== undefined) {
    if (typeof attempts !== 'number' || !Number.isInteger(attempts) || attempts < 1) {
      errors.push(`WorkerResult[${index}]: 'attempts' must be an integer >= 1, got '${attempts}'.`);
    }
  }

  return errors;
}

function validateSwarmPayload(payloadData, agentsDir, payloadFile = null, opts = {}) {
  let resolvedAgentsDir = agentsDir;
  let quiet = false;

  if (typeof agentsDir === 'object' && agentsDir !== null && typeof agentsDir !== 'string') {
    quiet = !!(agentsDir.quiet || agentsDir.silent);
    resolvedAgentsDir = agentsDir.agentsDir || null;
  }
  if (opts && (opts.quiet || opts.silent)) quiet = true;

  if (payloadFile) {
    nativeValidate(payloadFile, 'swarm');
    // TK-SEC-001: Do not skip JS validation on native status 0
  }

  // Validate using Zod schema
  try {
    // Convert payloadData to the expected format for SwarmPayloadSchema
    let swarmPayload;
    if (Array.isArray(payloadData)) {
      swarmPayload = { workers: payloadData };
    } else if (payloadData.workers && Array.isArray(payloadData.workers)) {
      swarmPayload = payloadData;
    } else {
      swarmPayload = { workers: [payloadData] };
    }

    // Add default wave if not provided
    if (!swarmPayload.wave) {
      swarmPayload.wave = 'full';
    }

    // Validate using Zod schema
    validatePayloadOrThrow(swarmPayload, SwarmPayloadSchema);

    // Additional validation: check that agents exist
    const workers = swarmPayload.workers;
    for (let i = 0; i < workers.length; i++) {
      const worker = workers[i];
      const agent = worker.agent;
      if (agent && typeof agent === 'string') {
        const agentFile = path.join(resolvedAgentsDir, `${agent}.md`);
        if (!fs.existsSync(agentFile)) {
          if (!quiet) {
            console.error(
              `ERROR: Worker ${i}: agent '${agent}' not found at ${agentFile}. Only agents that exist in .agent/agents/ are valid.`,
            );
          }
          return false;
        }
      }

      // Validate attached files exist (warning only, not error)
      const filesAttached = worker.files_attached || [];
      if (Array.isArray(filesAttached)) {
        for (const f of filesAttached) {
          const filePath = path.resolve(process.cwd(), f);
          if (!fs.existsSync(filePath)) {
            if (!quiet) {
              console.warn(
                `WARN: Worker ${i}: attached file '${f}' does not exist (might be a new file to create).`,
              );
            }
          }
        }
      }
    }

    return true;
  } catch (error) {
    if (!quiet) {
      console.error(`ERROR: Swarm payload validation failed: ${error.message}`);
    }
    return false;
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

function main() {
  const args = process.argv.slice(2);
  let payload = null;
  let file = null;
  let workspace = '.';
  let mode = 'legacy';
  let useTui = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--payload' && i + 1 < args.length) {
      payload = args[++i];
    } else if (arg === '--file' && i + 1 < args.length) {
      file = args[++i];
    } else if (arg === '--workspace' && i + 1 < args.length) {
      workspace = args[++i];
    } else if (arg === '--mode' && i + 1 < args.length) {
      mode = args[++i];
    } else if (arg === '--tui') {
      useTui = true;
    } else if (arg === '-h' || arg === '--help') {
      console.log(
        'Usage: swarm_dispatcher.js [--payload <json>] [--file <path>] [--workspace <dir>] [--mode legacy|swarm|dag] [--tui]',
      );
      process.exit(0);
    }
  }

  if (!payload && !file) {
    console.error('ERROR: Must provide either --payload or --file');
    process.exit(1);
  }

  const workspaceRoot = path.resolve(workspace);
  const agentDir = findAgentDir(workspaceRoot);

  if (!agentDir) {
    console.error(`ERROR: Could not find .agent directory starting from ${workspaceRoot}`);
    process.exit(1);
  }

  const agentsDir = path.join(agentDir, 'agents');
  if (!fs.existsSync(agentsDir)) {
    console.error(`ERROR: Could not find 'agents' directory inside ${agentDir}`);
    process.exit(1);
  }

  let payloadData;
  try {
    if (file) {
      payloadData = JSON.parse(fs.readFileSync(file, 'utf8'));
    } else {
      payloadData = JSON.parse(payload);
    }
  } catch (e) {
    console.error(`ERROR: Failed to parse payload as JSON: ${e.message}`);
    process.exit(1);
  }

  if (mode === 'swarm') {
    if (!validateSwarmPayload(payloadData, agentsDir, file)) {
      console.error('ERROR: Swarm payload validation failed.');
      process.exit(1);
    }

    const astContext = '';

    if (astContext) {
      const items =
        typeof payloadData === 'object' && payloadData !== null && payloadData.workers
          ? payloadData.workers
          : Array.isArray(payloadData)
            ? payloadData
            : [payloadData];

      for (const item of items) {
        if (item && 'context' in item) {
          item.context += astContext;
        }
      }
    }

    const orchestrator = new SwarmOrchestrator(useTui ? new SwarmDashboard([]) : null);

    // We must run in an async context since SwarmOrchestrator uses async/await.
    const wave =
      typeof payloadData === 'object' && payloadData !== null && payloadData.wave
        ? payloadData.wave
        : 'full';

    orchestrator
      .executeTribunal(payloadData, wave)
      .then(results => {
        if (!useTui) {
          console.log('INFO: Swarm payload validation and orchestration successful.');
          if (astContext) {
            console.log('--- ENRICHED SWARM PAYLOAD ---');
            console.log(JSON.stringify(payloadData, null, 2));
          }
          console.log('--- EXECUTION TELEMETRY ---');
          console.log(JSON.stringify(results, null, 2));
        } else {
          console.log('\n\x1b[32m✔ Swarm orchestration complete.\x1b[0m\n');
        }
        const quorum = SwarmOrchestrator.evaluateTribunalQuorum(results);
        if (!quorum.passed) {
          console.error(`ERROR: ${quorum.reason}`);
          process.exit(1);
        }
      })
      .catch(err => {
        console.error(`ERROR: Swarm orchestration failed: ${err.message}`);
        process.exit(1);
      });
  } else if (mode === 'dag') {
    const { DAGPayloadSchema, validatePayloadOrThrow } = require('./payload_schemas');
    try {
      validatePayloadOrThrow(payloadData, DAGPayloadSchema);
    } catch (valErr) {
      console.error(`ERROR: DAG payload validation failed: ${valErr.message}`);
      process.exit(1);
    }

    const orchestrator = new SwarmOrchestrator(useTui ? new SwarmDashboard([]) : null);
    orchestrator
      .executeDAG(payloadData)
      .then(results => {
        if (!useTui) {
          console.log('INFO: DAG orchestration complete.');
          console.log('--- EXECUTION TELEMETRY ---');
          console.log(JSON.stringify(results, null, 2));
        } else {
          console.log('\n\x1b[32m✔ DAG orchestration complete.\x1b[0m\n');
        }
        const quorum = SwarmOrchestrator.evaluateTribunalQuorum(results);
        if (!quorum.passed) {
          console.error(`ERROR: ${quorum.reason}`);
          process.exit(1);
        }
      })
      .catch(err => {
        console.error(`ERROR: DAG orchestration failed: ${err.message}`);
        process.exit(1);
      });
  } else {
    if (!validatePayload(payloadData, workspaceRoot, agentsDir, file)) {
      console.error('ERROR: Payload validation failed.');
      process.exit(1);
    }

    if (useTui) {
      const workers = payloadData.dispatch_micro_workers || [];
      const dashboard = new SwarmDashboard(workers);
      dashboard.start();

      // Simulate parallel execution for demo/UX purposes
      setTimeout(() => dashboard.updateStatus(0, 'Researching', '\x1b[36m'), 1000);
      setTimeout(() => {
        if (workers.length > 1) dashboard.updateStatus(1, 'Generating', '\x1b[35m');
      }, 1500);

      setTimeout(() => {
        workers.forEach((w, i) => dashboard.updateStatus(i, '✔ Done', '\x1b[32m'));
        dashboard.stop();
        console.log('\n\x1b[32m✔ All workers successfully dispatched.\x1b[0m\n');
      }, 3000);
    } else {
      console.log('INFO: Payload validation successful.');
      const prompts = buildWorkerPrompts(payloadData, workspaceRoot);

      for (let i = 0; i < prompts.length; i++) {
        console.log(`\n[Worker ${i + 1} Ready]`);
        console.log(prompts[i]);
      }
    }
  }
}

module.exports = {
  SwarmDashboard,
  SwarmOrchestrator,
  validateWorkerRequest,
  validateWorkerResult,
  validateSwarmPayload,
  validatePayload,
  findAgentDir,
};

if (require.main === module) {
  main();
}
