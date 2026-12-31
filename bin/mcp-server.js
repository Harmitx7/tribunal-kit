#!/usr/bin/env node

/**
 * Tribunal-Kit MCP Server (Performance-Optimized)
 *
 * This file exposes tribunal-kit tools via the Model Context Protocol (MCP)
 * over standard I/O, allowing AI clients (Cursor, Windsurf, Claude) to natively
 * invoke tribunal checks.
 *
 * In-process tools load reusable modules directly. Commands that depend on a
 * standalone CLI process remain isolated deliberately.
 *
 * Protocol: MCP 2024-11-05 over JSON-RPC 2.0 / stdio
 */

const path = require('path');
const { spawnSync } = require('child_process');
const { formatActivity } = require('../src/activity');

const { serializeResponse, formatErrorResponse } = require('../src/mcp/response_optimizer');
const { buildSemanticGraph } = require('../src/mcp/semantic_graph');

const PACKAGE_ROOT = path.resolve(__dirname, '..');
const PACKAGE_AGENT_DIR = path.join(PACKAGE_ROOT, '.agent');
const PKG = require(path.join(PACKAGE_ROOT, 'package.json'));

// Timeout for intentionally isolated child processes (30 seconds).
const SPAWN_TIMEOUT_MS = 30000;
const GENERAL_TOOL_TIMEOUT_MS = 60000;

// --- DSH Guard: Cooperative Timeout ---
async function withToolTimeout(fn, timeoutMs) {
  let timeoutId;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error('TOOL_TIMEOUT'));
    }, timeoutMs);
  });

  try {
    const result = await Promise.race([Promise.resolve().then(fn), timeoutPromise]);
    return result;
  } finally {
    clearTimeout(timeoutId);
  }
}

// --- DSH Guard: Loop Detection ---
class ToolRepeatGuard {
  constructor(options = {}) {
    this.maxWindow = options.maxWindow || 20;
    this.history = new Map();
    this.callHistory = [];
  }

  canonicalizeArgs(argsObj) {
    const seen = new WeakSet();
    const canonicalize = (obj, depth = 0) => {
      if (depth > 10) return '[MaxDepth]';
      if (Array.isArray(obj)) {
        if (seen.has(obj)) return '[Circular]';
        seen.add(obj);
        return obj.map(item => canonicalize(item, depth + 1));
      }
      if (obj !== null && typeof obj === 'object') {
        if (seen.has(obj)) return '[Circular]';
        seen.add(obj);
        const sorted = {};
        for (const key of Object.keys(obj).sort()) {
          sorted[key] = canonicalize(obj[key], depth + 1);
        }
        return sorted;
      }
      if (typeof obj === 'string') {
        return obj.trim().toLowerCase().replace(/\s+/g, ' ');
      }
      return obj;
    };

    try {
      return JSON.stringify(canonicalize(argsObj) || {});
    } catch {
      return '{}';
    }
  }

  detectCycles() {
    const history = this.callHistory;
    const len = history.length;
    // Check cycle periods from 2 to 5 (e.g., A-B-A-B is period 2; A-B-C-A-B-C is period 3)
    for (let period = 2; period <= 5; period++) {
      if (len < period * 2) continue;

      // Extract candidate cycle from the tail
      const candidate = history.slice(len - period);
      // Ensure the candidate isn't just identical elements (which is handled by consecutive check)
      const allIdentical = candidate.every(item => item === candidate[0]);
      if (allIdentical) continue;

      // Count how many consecutive repetitions of this candidate pattern appear at tail
      let repetitions = 0;
      let pos = len;
      while (pos >= period) {
        let match = true;
        for (let i = 0; i < period; i++) {
          if (history[pos - period + i] !== candidate[i]) {
            match = false;
            break;
          }
        }
        if (match) {
          repetitions++;
          pos -= period;
        } else {
          break;
        }
      }

      // If pattern repeats 2 or more times (e.g. A-B-A-B is 2 repetitions of period 2)
      if (repetitions >= 2) {
        return {
          detected: true,
          period,
          repetitions,
          pattern: candidate.map(k => k.split('::')[0]),
        };
      }
    }

    return { detected: false };
  }

  observe(toolName, argsObj) {
    const canonicalArgs = this.canonicalizeArgs(argsObj);
    const key = `${toolName || 'unknown'}::${canonicalArgs}`;

    // Add to sliding call history
    this.callHistory.push(key);
    while (this.callHistory.length > this.maxWindow) {
      const evicted = this.callHistory.shift();
      const count = this.history.get(evicted);
      if (count !== undefined) {
        if (count <= 1) {
          this.history.delete(evicted);
        } else {
          this.history.set(evicted, count - 1);
        }
      }
    }

    // Maintain window frequency map
    const windowCount = (this.history.get(key) || 0) + 1;
    this.history.set(key, windowCount);

    // 1. Check for identical consecutive calls at tail (A -> A -> A)
    let consecutiveCount = 0;
    for (let i = this.callHistory.length - 1; i >= 0; i--) {
      if (this.callHistory[i] === key) {
        consecutiveCount++;
      } else {
        break;
      }
    }

    if (consecutiveCount === 3) {
      return 'SYSTEM NOTIFICATION: You are repeating the exact same tool call with identical arguments. Carefully analyze the previous result before calling again: if the task is not complete, try a different approach or different arguments instead of repeating the call.';
    }
    if (consecutiveCount >= 5) {
      return `SYSTEM NOTIFICATION: Repeated tool call detected:\n- tool: ${toolName}\n- consecutive_calls: ${consecutiveCount}\n- arguments: ${canonicalArgs}\nThe repeated calls are not making progress. Do not call this tool with these exact arguments again. Inspect the latest result and choose a different action, different arguments, or finish the task.`;
    }

    // 2. Check for alternating / cyclic repeat loops (A -> B -> A -> B)
    const cycle = this.detectCycles();
    if (cycle.detected) {
      return `SYSTEM NOTIFICATION: Alternating / cyclic tool call loop detected (${cycle.repetitions} repetitions of pattern [${cycle.pattern.join(' -> ')}]). You are alternating between identical tool calls without making progress. Stop repeating this sequence, review the current workspace state, and choose a different action.`;
    }

    return null;
  }
}
const repeatGuard = new ToolRepeatGuard();

// Instantiate ControlledWriteService for MCP
const { ControlledWriteService } = require('../src/execution/controlled_write_service');
const controlledWriteService = new ControlledWriteService({
  workspaceRoot: process.env.TRIBUNAL_AUTOPILOT_ROOT || process.cwd(),
  requireSignedApproval: true,
  approvalPublicKey: process.env.TRIBUNAL_WRITE_APPROVAL_PUBLIC_KEY,
  authorizedApprovers: (process.env.TRIBUNAL_WRITE_APPROVERS || '').split(',').map(id => id.trim()).filter(Boolean),
});
let autopilotService;
function getAutopilotService() {
  autopilotService ||= require('../src/autopilot/service').createAutopilotService({
    root: process.env.TRIBUNAL_AUTOPILOT_ROOT || process.cwd(),
  });
  return autopilotService;
}
const {
  assertWithinRoot,
  validateResourceId,
  sanitizeErrorMessage,
} = require('../src/security/boundary');

// Instantiate CorrectionRunEngine
const { CorrectionRunEngine } = require('../src/execution/correction_run_engine');
const correctionEngine = new CorrectionRunEngine({ controlledWriteService });

class RpcError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.name = 'RpcError';
  }
}

// Minimal JSON-RPC 2.0 over stdio
const readline = require('readline');
let rl = null;

/**
 * Run the workspace integrity audit without invoking the CLI schema validator.
 * The MCP audit is about Tribunal assets, while `tk validate` validates one
 * explicitly supplied payload and schema.
 */
function runTribunalAudit() {
  const fs = require('fs');
  const cwd = process.cwd();
  const agentDir = getAgentDir();
  const localManifest = path.join(cwd, '.agent', 'scripts', 'integrity_manifest.js');
  const projectRoot =
    fs.existsSync(localManifest) && fs.existsSync(path.join(cwd, 'package.json'))
      ? cwd
      : path.dirname(agentDir);
  const manifestScript = path.join(agentDir, 'scripts', 'integrity_manifest.js');

  if (!fs.existsSync(manifestScript)) {
    return 'Error: .agent/scripts/integrity_manifest.js was not found. Run `tk init` first.';
  }

  try {
    const { generateManifest } = require(manifestScript);
    const manifest = generateManifest(projectRoot);
    if (manifest.error) return `Error: ${manifest.error}`;

    const { integrity } = manifest;
    const lines = [
      'Tribunal audit complete.',
      `Agents: ${manifest.agents.total} (${manifest.agents.reviewer_count} reviewers)`,
      'Reviewers run: 0. This audit checks files, references and counts.',
      `Skills: ${manifest.skills.total}`,
      `Scripts: ${manifest.scripts.total}`,
      `Workflows: ${manifest.workflows.total}`,
      `References: ${integrity.total_references}; phantom references: ${integrity.phantom_references}`,
      `Count claims: ${integrity.total_claims}; invalid claims: ${integrity.invalid_claims}`,
    ];

    if (integrity.phantom_references > 0 || integrity.invalid_claims > 0) {
      lines.push(
        'Audit found integrity issues; run `tk guardrail --scan` for remediation details.',
      );
    } else {
      lines.push('All discovered references and global asset-count claims are valid.');
    }
    return lines.join('\n');
  } catch (error) {
    return `Audit failed: ${error.message}`;
  }
}

/**
 * Search case law in an isolated process because its CLI owns persistent state.
 */
function searchCaseLaw(query) {
  const caseLawScript = path.resolve(__dirname, '../.agent/scripts/case_law_manager.js');
  // case_law_manager is a standalone stateful CLI, so retain its process boundary.
  const result = spawnSync(process.execPath, [caseLawScript, 'search-cases', '--query', query], {
    encoding: 'utf8',
    timeout: SPAWN_TIMEOUT_MS,
  });
  if (result.error) {
    if (result.error.code === 'ETIMEDOUT')
      return 'Error: Case law search timed out (exceeded 30s limit)';
    return `Error executing case law search: ${result.error.message}`;
  }
  return result.stdout || result.stderr || 'No results';
}

const { stripBoilerplateLossless } = require('../src/context/markdown_section_parser');

let resolveEntity = null;
let resolveTypedSkillGraph = null;
try {
  ({ resolveEntity } = require('../src/execution/canonical_entity_resolver'));
  ({ resolveTypedSkillGraph } = require('../src/execution/skill_graph_resolver'));
} catch {
  resolveEntity = null;
  resolveTypedSkillGraph = null;
}

function stripBoilerplate(text) {
  return stripBoilerplateLossless(text);
}

const SHARED_GOVERNANCE_CONTRACT_HEADER = [
  '## Shared Governance Contract (1x Central Header)',
  '- Pre-Flight: Inspect target callers, imports, and schemas before editing.',
  '- Anti-Hallucination & VBC: Verify packages/methods against local sources; run checks after edits; never fabricate metrics.',
  '- Security & Human Gate: Parameterize queries, validate boundaries, confirm destructive or remote changes.',
  '',
].join('\n');

function withSharedGovernanceHeader(text, forceInclude = false) {
  if (!text || typeof text !== 'string') return text;
  if (/Shared Governance Contract/i.test(text)) return text;
  return forceInclude ? `${SHARED_GOVERNANCE_CONTRACT_HEADER}\n${text}` : text;
}

function getAgentDir() {
  const fs = require('fs');
  if (fs.existsSync(PACKAGE_AGENT_DIR)) return PACKAGE_AGENT_DIR;
  const local = path.join(process.cwd(), '.agent');
  if (fs.existsSync(local)) return local;
  return PACKAGE_AGENT_DIR;
}

/** Memory belongs to the current project, never to the installed package that projects share. */
function getWorkspaceMemoryDir() {
  const fs = require('fs');
  const agentDir = path.join(process.cwd(), '.agent');
  return fs.existsSync(agentDir) ? agentDir : null;
}

function missingWorkspaceMemory() {
  return {
    content: [
      {
        type: 'text',
        text: 'Error: this project has no .agent/ directory, so it has no memory. Run `tk init` first.',
      },
    ],
    isError: true,
  };
}

function resolveMcpWorkspaceRoot({
  target,
  compareWith,
  requireDocsVault,
  defaultFallbackToPackage,
} = {}) {
  const fs = require('fs');
  const cwd = process.cwd();
  if (requireDocsVault) {
    const cwdVault = path.join(cwd, 'docs', 'context');
    const pkgVault = path.join(PACKAGE_ROOT, 'docs', 'context');
    const hasDossiers = dir =>
      fs.existsSync(dir) &&
      fs.readdirSync(dir).some(f => f.endsWith('.context.md') || f.endsWith('.bridge.md'));
    if (
      fs.existsSync(path.join(cwd, 'package.json')) &&
      fs.existsSync(path.join(cwdVault, 'INDEX.md'))
    ) {
      return cwd;
    }
    if (hasDossiers(cwdVault)) return cwd;
    if (fs.existsSync(path.join(pkgVault, 'INDEX.md')) || hasDossiers(pkgVault)) {
      return PACKAGE_ROOT;
    }
    return cwd;
  }
  if (typeof target === 'string') {
    if (target.includes('..') || path.isAbsolute(target)) {
      return cwd;
    }
    const resolvedCwd = assertWithinRoot(cwd, target);
    const compareCwdOk =
      !compareWith ||
      (!compareWith.includes('..') &&
        !path.isAbsolute(compareWith) &&
        fs.existsSync(assertWithinRoot(cwd, compareWith)));
    if (fs.existsSync(resolvedCwd) && compareCwdOk) {
      return cwd;
    }
    if (
      !fs.existsSync(path.join(cwd, 'package.json')) &&
      fs.existsSync(assertWithinRoot(PACKAGE_ROOT, target))
    ) {
      const comparePkgOk =
        !compareWith ||
        (!compareWith.includes('..') &&
          !path.isAbsolute(compareWith) &&
          fs.existsSync(assertWithinRoot(PACKAGE_ROOT, compareWith)));
      if (comparePkgOk) {
        return PACKAGE_ROOT;
      }
    }
    return cwd;
  }
  if (defaultFallbackToPackage) {
    if (fs.existsSync(path.join(cwd, 'package.json'))) return cwd;
    if (fs.existsSync(path.join(PACKAGE_ROOT, 'package.json'))) return PACKAGE_ROOT;
  }
  return cwd;
}

async function executeSemanticGraphTool(rawTarget, options = {}) {
  if (typeof rawTarget !== 'string' || rawTarget.startsWith('-')) {
    throw new RpcError(-32602, 'Invalid targetPath: argument cannot be an option flag');
  }
  const forceFreshness = Boolean(options && options.forceFreshness);
  const targetPath = assertWithinRoot(process.cwd(), rawTarget);
  const result = await buildSemanticGraph(targetPath);
  const fsMod = require('fs');
  const ledgerManifest = path.join(targetPath, '.tribunal', 'ledger', 'manifest.json');
  const checkpointFile = path.join(
    targetPath,
    '.tribunal',
    'ledger',
    'checkpoints',
    'graph-projection.json',
  );
  if (fsMod.existsSync(ledgerManifest) || fsMod.existsSync(checkpointFile)) {
    try {
      const { GraphProjection } = require('../src/graph/projection');
      const gp = new GraphProjection({ workspaceRoot: targetPath });
      const proj = gp.loadOrRebuildProjection();
      const freshness = forceFreshness ? gp.evaluateFreshness(proj) : gp.evaluateFreshnessFast(proj);
      const mode =
        (freshness && freshness.freshnessMode) ||
        (forceFreshness ? 'FULL_VERIFIED' : 'ADVISORY_FAST_STAT');
      const advisory =
        freshness && typeof freshness.advisory === 'boolean'
          ? freshness.advisory
          : !forceFreshness && (mode === 'FAST_STAT' || String(mode).includes('ADVISORY'));
      result.projection_digest = proj.projectionDigest;
      result.stale_count = freshness && freshness.staleNodes ? freshness.staleNodes.length : 0;
      result.stale = Boolean(freshness && freshness.stale);
      result.freshnessMode = mode;
      result.advisory = advisory;
      result.unverified =
        freshness && typeof freshness.unverified === 'boolean' ? freshness.unverified : advisory;
    } catch (_) {
      result.freshnessMode = 'UNVERIFIED_ERROR';
      result.advisory = true;
      result.unverified = true;
    }
  } else {
    result.freshnessMode = 'UNVERIFIED_NO_LEDGER';
    result.advisory = true;
    result.unverified = true;
  }
  const text =
    typeof result === 'string' ? result : JSON.stringify(result, null, 2);
  return { content: [{ type: 'text', text }] };
}

function executeEvidenceGraphQuery(argsObj = {}) {
  const rawTarget = argsObj.targetPath || process.cwd();
  if (typeof rawTarget !== 'string' || rawTarget.startsWith('-')) {
    throw new RpcError(-32602, 'Invalid targetPath: argument cannot be an option flag');
  }
  const forceFreshness = Boolean(argsObj.forceFreshness);
  const targetPath = assertWithinRoot(process.cwd(), rawTarget);
  const { GraphProjection } = require('../src/graph/projection');
  const gp = new GraphProjection({ workspaceRoot: targetPath });
  const sub = gp.querySubgraph({
    seedNodeId: argsObj.seedNodeId,
    targetFile: argsObj.targetFile,
    domains: argsObj.domains,
    maxDepth: argsObj.maxDepth,
    maxNodes: argsObj.maxNodes,
    maxEdges: argsObj.maxEdges,
    deadlineMs: argsObj.deadlineMs,
    forceRebuild: Boolean(argsObj.forceRebuild),
    forceFreshness,
  });
  const freshness = sub && sub.freshness && typeof sub.freshness === 'object' ? sub.freshness : {};
  const freshnessMode =
    freshness.freshnessMode || (forceFreshness ? 'FULL_VERIFIED' : 'ADVISORY_FAST_STAT');
  const advisory =
    typeof freshness.advisory === 'boolean'
      ? freshness.advisory
      : !forceFreshness &&
        (freshnessMode === 'FAST_STAT' || String(freshnessMode).includes('ADVISORY'));
  const unverified = typeof freshness.unverified === 'boolean' ? freshness.unverified : advisory;
  const payload = {
    ...sub,
    freshnessMode,
    advisory,
    unverified,
  };
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

async function handleRequest(req) {
  const fs = require('fs');
  if (req.method === 'notifications/initialized' || req.method === 'notifications/cancelled') {
    return null;
  }
  if (req.method === 'ping') {
    return {};
  }

  // MCP spec: method names follow path-style convention
  if (req.method === 'initialize') {
    return {
      protocolVersion: '2025-03-26',
      capabilities: {
        tools: {},
        resources: { subscribe: false, listChanged: false },
        prompts: { listChanged: false },
      },
      serverInfo: {
        name: 'tribunal-kit-mcp',
        version: PKG.version,
      },
    };
  }

  if (req.method === 'resources/list') {
    const agentDir = getAgentDir();
    const resources = [];

    // Agents
    const agentsDir = path.join(agentDir, 'agents');
    if (fs.existsSync(agentsDir)) {
      const files = fs.readdirSync(agentsDir).filter(f => f.endsWith('.md'));
      for (const f of files) {
        const name = path.basename(f, '.md');
        resources.push({
          uri: `tribunal://agent/${name}`,
          name: `Agent: ${name}`,
          description: `Tribunal Specialist Agent rule file for ${name}`,
          mimeType: 'text/markdown',
        });
      }
    }

    // Skills
    const skillsDir = path.join(agentDir, 'skills');
    if (fs.existsSync(skillsDir)) {
      const dirs = fs.readdirSync(skillsDir, { withFileTypes: true });
      for (const d of dirs) {
        if (d.isDirectory()) {
          const skillFile = path.join(skillsDir, d.name, 'SKILL.md');
          if (fs.existsSync(skillFile)) {
            resources.push({
              uri: `tribunal://skill/${d.name}`,
              name: `Skill: ${d.name}`,
              description: `Tribunal Skill instruction file for ${d.name}`,
              mimeType: 'text/markdown',
            });
          }
        }
      }
    }

    // Workflows
    const workflowsDir = path.join(agentDir, 'workflows');
    if (fs.existsSync(workflowsDir)) {
      const files = fs.readdirSync(workflowsDir).filter(f => f.endsWith('.md'));
      for (const f of files) {
        const name = path.basename(f, '.md');
        resources.push({
          uri: `tribunal://workflow/${name}`,
          name: `Workflow: ${name}`,
          description: `Tribunal Workflow guide for ${name}`,
          mimeType: 'text/markdown',
        });
      }
    }

    return { resources };
  }

  if (req.method === 'resources/read') {
    const uri = req.params && req.params.uri;
    if (!uri) throw new Error('Missing uri parameter');
    const agentDir = getAgentDir();
    let filePath = null;

    if (uri.startsWith('tribunal://agent/')) {
      const name = uri.replace('tribunal://agent/', '');
      validateResourceId(name);
      filePath = assertWithinRoot(
        path.join(agentDir, 'agents'),
        path.join(agentDir, 'agents', `${name}.md`),
      );
    } else if (uri.startsWith('tribunal://skill/')) {
      const name = uri.replace('tribunal://skill/', '');
      validateResourceId(name);
      filePath = assertWithinRoot(
        path.join(agentDir, 'skills'),
        path.join(agentDir, 'skills', name, 'SKILL.md'),
      );
    } else if (uri.startsWith('tribunal://workflow/')) {
      const name = uri.replace('tribunal://workflow/', '');
      validateResourceId(name);
      filePath = assertWithinRoot(
        path.join(agentDir, 'workflows'),
        path.join(agentDir, 'workflows', `${name}.md`),
      );
    } else {
      throw new Error(`Security Violation: Invalid or unsupported resource URI: ${uri}`);
    }

    if (!filePath || !fs.existsSync(filePath)) {
      throw new Error(`Resource not found: ${uri}`);
    }

    const text = fs.readFileSync(filePath, 'utf8');
    return {
      contents: [
        {
          uri,
          mimeType: 'text/markdown',
          text,
        },
      ],
    };
  }

  if (req.method === 'prompts/list') {
    const agentDir = getAgentDir();
    const prompts = [];
    const workflowsDir = path.join(agentDir, 'workflows');

    if (fs.existsSync(workflowsDir)) {
      const files = fs.readdirSync(workflowsDir).filter(f => f.endsWith('.md'));
      for (const f of files) {
        const name = path.basename(f, '.md');
        prompts.push({
          name,
          description: `Execute tribunal workflow /${name}`,
          arguments: [
            {
              name: 'task',
              description: 'The task or target file to execute the workflow against',
              required: false,
            },
          ],
        });
      }
    }

    return { prompts };
  }

  if (req.method === 'prompts/get') {
    const name = req.params && req.params.name;
    const task = (req.params && req.params.arguments && req.params.arguments.task) || '';
    if (!name) throw new Error('Missing prompt name parameter');
    validateResourceId(name);
    if (name.startsWith('-')) {
      throw new Error(`Security Violation: Invalid prompt identifier: ${name}`);
    }

    const agentDir = getAgentDir();
    const workflowPath = assertWithinRoot(
      path.join(agentDir, 'workflows'),
      path.join(agentDir, 'workflows', `${name}.md`),
    );
    if (!fs.existsSync(workflowPath)) {
      throw new Error(`Prompt workflow not found: ${name}`);
    }

    const content = fs.readFileSync(workflowPath, 'utf8');
    const promptText = task ? `${content}\n\nTarget Task/File: ${task}` : content;

    return {
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: promptText,
          },
        },
      ],
    };
  }

  if (req.method === 'tools/list') {
    return {
      tools: [
        {
          name: 'tribunal_autopilot_plan',
          description: 'Plan scoped capabilities against the current workspace.',
          inputSchema: {
            type: 'object', additionalProperties: false, required: ['task'],
            properties: {
              task: { type: 'string', minLength: 1, maxLength: 4096 },
              targets: { type: 'array', maxItems: 6, items: { type: 'string', minLength: 1, maxLength: 256 } },
              turnId: { type: 'string', maxLength: 128, pattern: '^[\\w.-]+$' },
              budget: { type: 'object', additionalProperties: false, properties: {
                capabilities: { type: 'integer', minimum: 0, maximum: 6 },
                tokens: { type: 'integer', minimum: 0, maximum: 2000 },
                milliseconds: { type: 'integer', minimum: 0, maximum: 30000 },
              } },
            },
          },
        },
        {
          name: 'tribunal_autopilot_execute',
          description: 'Execute eligible bounded inspections using a server-issued Autopilot plan ID.',
          inputSchema: { type: 'object', additionalProperties: false, required: ['planId'], properties: {
            planId: { type: 'string', format: 'uuid' },
          } },
        },
        {
          name: 'tribunal_autopilot_cancel',
          description: 'Cancel a pending or active Autopilot plan.',
          inputSchema: { type: 'object', additionalProperties: false, required: ['planId'], properties: {
            planId: { type: 'string', format: 'uuid' },
          } },
        },
        {
          name: 'tribunal_request_write',
          description: 'Request a repository mutation. Generates a preview and token.',
          inputSchema: {
            type: 'object',
            properties: {
              files: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    path: { type: 'string' },
                    operation: { type: 'string', enum: ['CREATE', 'MODIFY', 'DELETE'] },
                    content: { type: 'string' },
                    expectedHash: { type: 'string' },
                  },
                  required: ['path', 'operation'],
                },
              },
              reason: { type: 'string' },
              dryRun: { type: 'boolean' },
            },
            required: ['files', 'reason'],
            additionalProperties: false,
          },
        },
        {
          name: 'tribunal_preview_write',
          description: 'Preview an approved or pending write transaction.',
          inputSchema: {
            type: 'object',
            properties: { token: { type: 'string' } },
            required: ['token'],
            additionalProperties: false,
          },
        },
        {
          name: 'tribunal_commit_write',
          description: 'Commit an approved write transaction.',
          inputSchema: {
            type: 'object',
            properties: { token: { type: 'string' } },
            required: ['token'],
            additionalProperties: false,
          },
        },
        {
          name: 'tribunal_approve_write',
          description:
            'Approve a transaction requiring human approval with explicit approver ID and signature.',
          inputSchema: {
            type: 'object',
            properties: {
              token: { type: 'string', description: 'Write transaction token' },
              approverId: {
                type: 'string',
                description: 'Identity of the human approver (AI agents cannot self-approve)',
              },
              signature: { type: 'string', description: 'Human confirmation approval signature' },
            },
            required: ['token', 'approverId', 'signature'],
            additionalProperties: false,
          },
        },
        {
          name: 'run_tribunal_audit',
          description: 'Checks the files, references and counts in .agent/ for invented entries. Runs no reviewers.',
          inputSchema: {
            type: 'object',
            properties: {},
            additionalProperties: false,
          },
        },
        {
          name: 'sync_ide_bridges',
          description: 'Synchronize IDE bridge files with the current GEMINI.md rules.',
          inputSchema: {
            type: 'object',
            properties: {},
            additionalProperties: false,
          },
        },
        {
          name: 'tribunal_analyze_finding',
          description: 'Initializes a correction run for a finding.',
          inputSchema: {
            type: 'object',
            properties: {
              finding: { type: 'object' },
              workspaceId: { type: 'string' },
            },
            required: ['finding'],
          },
        },
        {
          name: 'tribunal_plan_correction',
          description: 'Generates a correction plan and proposals.',
          inputSchema: {
            type: 'object',
            properties: {
              runId: { type: 'string' },
              proposalContext: { type: 'object' },
            },
            required: ['runId'],
          },
        },
        {
          name: 'tribunal_execute_correction',
          description: 'Executes the correction plan via ControlledWriteService.',
          inputSchema: {
            type: 'object',
            properties: {
              runId: { type: 'string' },
              files: { type: 'array' },
            },
            required: ['runId', 'files'],
          },
        },
        {
          name: 'tribunal_verify_correction',
          description: 'Verifies the executed correction.',
          inputSchema: {
            type: 'object',
            properties: {
              runId: { type: 'string' },
            },
            required: ['runId'],
          },
        },
        {
          name: 'tribunal_run_validation',
          description:
            "Runs the project's own npm test or lint script. Arguments cannot turn on fixing, snapshot updates or other output, but the project's own code runs with normal permissions and can still change files.",
          inputSchema: {
            type: 'object',
            properties: {
              validationId: { type: 'string', enum: ['unit_tests', 'lint'] },
              customArgs: {
                type: 'array',
                items: { type: 'string' },
                description:
                  'Relative workspace paths and, for unit_tests, -t <test name>. Other options are refused.',
              },
            },
            required: ['validationId'],
          },
        },
        {
          name: 'tribunal_get_resolution_certificate',
          description: 'Get the cryptographically signed resolution certificate for a run.',
          inputSchema: {
            type: 'object',
            properties: {
              runId: { type: 'string' },
            },
            required: ['runId'],
          },
        },
        {
          name: 'search_case_law',
          description:
            'Search historical code rejections and legal precedent. Use this before writing code to avoid past mistakes.',
          inputSchema: {
            type: 'object',
            properties: {
              query: {
                type: 'string',
                description: "Search query (e.g. 'useEffect state')",
              },
            },
            required: ['query'],
            additionalProperties: false,
          },
        },
        {
          name: 'list_tribunal_agents',
          description: 'List all available Tribunal Kit agents.',
          inputSchema: {
            type: 'object',
            properties: {},
            additionalProperties: false,
          },
        },
        {
          name: 'get_tribunal_agent',
          description: 'Get the full markdown rules for a specific Tribunal agent.',
          inputSchema: {
            type: 'object',
            properties: {
              name: { type: 'string', description: "The agent name (e.g. 'frontend-specialist')" },
            },
            required: ['name'],
            additionalProperties: false,
          },
        },
        {
          name: 'list_tribunal_skills',
          description: 'List all available Tribunal Kit skills.',
          inputSchema: {
            type: 'object',
            properties: {},
            additionalProperties: false,
          },
        },
        {
          name: 'get_tribunal_skill',
          description: 'Get the full markdown instructions for a specific Tribunal skill.',
          inputSchema: {
            type: 'object',
            properties: {
              name: { type: 'string', description: "The skill name (e.g. 'react-specialist')" },
            },
            required: ['name'],
            additionalProperties: false,
          },
        },
        {
          name: 'recall_memory',
          description:
            'Budget-constrained memory recall from the 4-Type Taxonomy Persistent Memory Engine. Returns the most relevant memories that fit within the token budget, ranked by relevance × recency × priority. Use this BEFORE writing code to recall project guidelines without bloating context.',
          inputSchema: {
            type: 'object',
            properties: {
              query: {
                type: 'string',
                description: "Search query (e.g. 'database', 'auth', 'deploy')",
              },
              budget: {
                type: 'number',
                description:
                  'Maximum token budget for recall (default: 2000). Only the top-ranked memories that fit within this budget are returned.',
              },
            },
            required: ['query'],
            additionalProperties: false,
          },
        },
        {
          name: 'store_memory',
          description:
            'Store a new memory entry in the 4-Type Taxonomy Persistent Memory Engine. Memories are schema-validated and persisted across sessions. Types: semantic (permanent facts), procedural (how-to recipes), episodic (30-day TTL events), working (session scratch).',
          inputSchema: {
            type: 'object',
            properties: {
              type: {
                type: 'string',
                enum: ['semantic', 'procedural', 'episodic', 'working'],
                description:
                  'Memory type: semantic (facts), procedural (recipes), episodic (events), working (scratch)',
              },
              content: {
                type: 'string',
                description: 'The memory content to store',
              },
              tags: {
                type: 'array',
                items: { type: 'string' },
                description: 'Searchable tags for this memory',
              },
            },
            required: ['type', 'content'],
            additionalProperties: false,
          },
        },
        {
          name: 'get_sparse_context',
          description:
            'Get a JIT, token-optimized context prompt tailored to the active task and files. Uses the Context Density Broker to score and select relevant skills, stripping duplicate boilerplate and saving up to 85% in prompt tokens.',
          inputSchema: {
            type: 'object',
            properties: {
              task: {
                type: 'string',
                description: "The user task description (e.g. 'JWT auth API')",
              },
              files: {
                type: 'array',
                items: { type: 'string' },
                description: "List of files being touched (e.g. ['src/auth.js'])",
              },
              model: {
                type: 'string',
                enum: ['large', 'small'],
                description:
                  'Model tier: large (default, includes key rules of supplementary skills) or small (essential skills only)',
              },
            },
            required: ['task'],
            additionalProperties: false,
          },
        },
        {
          name: 'align_output',
          description:
            'Align model outputs to Fabel-5 constraints: strips conversational introductions and conclusions, collapses single/double bullet items to prose, and checks for code traps (unawaited dynamic functions in Next.js 15, deprecated hooks in React 19, or non-existent models).',
          inputSchema: {
            type: 'object',
            properties: {
              text: {
                type: 'string',
                description: 'The raw output text generated by the model to be aligned.',
              },
            },
            required: ['text'],
            additionalProperties: false,
          },
        },
        {
          name: 'verify_contracts',
          description:
            'Verify proposed code changes against project behavioral contracts. Use BEFORE writing code to ensure compliance with team conventions.',
          inputSchema: {
            type: 'object',
            properties: {
              file: {
                type: 'string',
                description: "Relative or absolute file path to verify (e.g. 'src/api/user.ts')",
              },
              content: {
                type: 'string',
                description: 'Proposed file content to verify against loaded contracts',
              },
            },
            required: ['file', 'content'],
            additionalProperties: false,
          },
        },
        {
          name: 'query_semantic_graph',
          description:
            'Query the Ahead-of-Time (AOT) Semantic Context Graph to quickly resolve function signatures, dependencies, and file structures without inflating context windows.',
          inputSchema: {
            type: 'object',
            properties: {
              targetPath: {
                type: 'string',
                description: 'The directory to query (defaults to current workspace).',
              },
              forceFreshness: {
                type: 'boolean',
                description:
                  'Verify projection freshness strictly against content digests instead of advisory stat heuristics.',
              },
            },
            additionalProperties: false,
          },
        },
        {
          name: 'exit_plan_mode',
          description:
            'Present your finished plan for human reviewed designing your approach. Execution will suspend until the user approves or requests changes.',
          inputSchema: {
            type: 'object',
            properties: {
              plan_content: {
                type: 'string',
                description: 'The markdown content of your proposed plan.',
              },
            },
            required: ['plan_content'],
            additionalProperties: false,
          },
        },
        {
          name: 'tk_browser_navigate',
          description:
            'Token-efficient browser navigation. Navigates headlessly to a URL, prunes HTML using htmltrim (< 4,000 bytes / ~1,000 tokens), enforces IDPI prompt injection defense, and returns compact semantic markdown with an interactive elements tree.',
          inputSchema: {
            type: 'object',
            properties: {
              url: {
                type: 'string',
                description:
                  'The target URL to inspect (e.g. http://localhost:3000 or https://example.com)',
              },
            },
            required: ['url'],
            additionalProperties: false,
          },
        },
        {
          name: 'tk_browser_audit',
          description:
            'Live web quality, accessibility, console error, and Core Web Vitals auditor. Navigates headlessly to a URL, checks WCAG 2.2 contrast/aria, network failures, uncaught exceptions, and security headers. Returns structured audit report.',
          inputSchema: {
            type: 'object',
            properties: {
              url: {
                type: 'string',
                description: 'The target URL to audit (e.g. http://localhost:3000)',
              },
            },
            required: ['url'],
            additionalProperties: false,
          },
        },
        {
          name: 'tk_browser_compare',
          description:
            'Visual regression differ. Captures synchronized screenshots of two URLs (e.g. localhost dev server vs production) and computes pixel mismatch percentage to verify layout integrity before release.',
          inputSchema: {
            type: 'object',
            properties: {
              url1: {
                type: 'string',
                description: 'Baseline or staging URL (e.g. http://localhost:3000)',
              },
              url2: {
                type: 'string',
                description: 'Production or target URL to compare against',
              },
              maxDiffPercent: {
                type: 'number',
                description:
                  'Maximum allowable difference percentage before failing (default: 1.0)',
              },
            },
            required: ['url1', 'url2'],
            additionalProperties: false,
          },
        },
        {
          name: 'tk_browser_screenshot',
          description: 'Captures a viewport screenshot of a target URL as base64 PNG data.',
          inputSchema: {
            type: 'object',
            properties: {
              url: {
                type: 'string',
                description: 'The URL to screenshot',
              },
            },
            required: ['url'],
            additionalProperties: false,
          },
        },
        {
          name: 'tk_deconstruct_component',
          description:
            'Reverse-engineers a live web element into a production React TSX component with Tailwind CSS classes by inspecting computed CSSOM (geometry, typography, elevation, transitions).',
          inputSchema: {
            type: 'object',
            properties: {
              url: {
                type: 'string',
                description: 'The URL hosting the target element',
              },
              selector: {
                type: 'string',
                description:
                  'CSS selector matching the element (e.g. button.primary or #pricing-card)',
              },
              name: {
                type: 'string',
                description: 'Optional PascalCase component name (e.g. PricingCard)',
              },
            },
            required: ['url', 'selector'],
            additionalProperties: false,
          },
        },
        {
          name: 'tk_heal_runtime_errors',
          description:
            'Runtime Sentinel error hunter. Scans a live web page or dev server for uncaught exceptions, React boundary errors, and framework overlays, localizing them to workspace source files.',
          inputSchema: {
            type: 'object',
            properties: {
              url: {
                type: 'string',
                description: 'The dev server or web page URL (e.g. http://localhost:3000)',
              },
              verify: {
                type: 'boolean',
                description:
                  'If true, verifies whether previously reported runtime errors have cleared',
              },
            },
            required: ['url'],
            additionalProperties: false,
          },
        },
        {
          name: 'tk_codify_browser_audit',
          description:
            'Audits a target URL and automatically codifies detected WCAG accessibility failures, missing security headers, and console errors into binding Case Law precedents.',
          inputSchema: {
            type: 'object',
            properties: {
              url: {
                type: 'string',
                description: 'The URL to audit and codify',
              },
            },
            required: ['url'],
            additionalProperties: false,
          },
        },
        {
          name: 'tribunal_get_context',
          description:
            "Generate or retrieve an elite Flight Data HUD context dossier for any file, multi-file pair, or directory. Automatically extracts public API contracts, callers, Chesterton's Fences, invariants, and test recipes. Supports drift checking and living vault sync.",
          inputSchema: {
            type: 'object',
            properties: {
              target: {
                type: 'string',
                description: 'File path, folder path, or primary file to analyze.',
              },
              compareWith: {
                type: 'string',
                description: 'Optional secondary file for multi-file interface bridge analysis.',
              },
              write: {
                type: 'boolean',
                description:
                  'Whether to write the generated dossier to docs/context/ and update INDEX.md (default: true).',
              },
              check: {
                type: 'boolean',
                description: 'Run vault-wide semantic drift check instead of analyzing a target.',
              },
            },
            additionalProperties: false,
          },
        },
        {
          name: 'tk_format_activity',
          description:
            'Formats an operational state, agent activation, progress update, or completion into the premium Tribunal-Kit activity presentation format.',
          inputSchema: {
            type: 'object',
            properties: {
              state: {
                type: 'string',
                description:
                  'Operational state: operation_started, agent_activated, skill_activated, analysis_in_progress, tool_executing, tests_running, evidence_collecting, validation_passed, validation_failed, warning_detected, human_approval_required, operation_blocked, retry_in_progress, operation_completed, operation_cancelled',
              },
              title: { type: 'string', description: 'Crisp title or headline' },
              summary: { type: 'string', description: 'Concise 1-2 sentence context or mandate' },
              agent: {
                type: 'string',
                description: 'Optional agent name (e.g. resilience-reviewer)',
              },
              skill: { type: 'string', description: 'Optional skill name (e.g. error-resilience)' },
              domain: { type: 'string', description: 'Optional domain focus' },
              current: { type: 'number', description: 'Authoritative completed count' },
              total: { type: 'number', description: 'Authoritative total count' },
              unit: { type: 'string', description: 'Unit of progress (e.g. suites, tests, files)' },
              nextAction: { type: 'string', description: 'Actionable next step' },
              evidence: { description: 'Verified evidence string, object, or array' },
              error: { type: 'string', description: 'Failure or error message' },
              warning: { type: 'string', description: 'Warning message' },
              format: {
                type: 'string',
                enum: ['markdown', 'terminal', 'plaintext', 'json'],
                default: 'markdown',
              },
            },
            required: ['state', 'title'],
            additionalProperties: false,
          },
        },
        {
          name: 'tribunal_understand',
          description:
            'Execute deterministic, read-only architectural exploration, feature tracing, dependency analysis, impact estimation, dead-code detection, guided onboarding, and change preparation.',
          inputSchema: {
            type: 'object',
            properties: {
              subcommand: {
                type: 'string',
                description:
                  'Operation to execute: overview, trace, dependencies, relevant-files, impact, dead-code, onboard, prepare (default: overview).',
                enum: [
                  'overview',
                  'trace',
                  'dependencies',
                  'relevant-files',
                  'impact',
                  'dead-code',
                  'onboard',
                  'prepare',
                  'change-impact',
                  'investigate',
                ],
              },
              target: {
                type: 'string',
                description: 'Target feature, symbol, file path, route, or task description.',
              },
              depth: {
                type: 'integer',
                description: 'Traversal depth limit (default: 3).',
              },
              focus: {
                type: 'string',
                description: 'Restricts analysis scope to a specific subdirectory.',
              },
              json: {
                type: 'boolean',
                description:
                  'Whether to return machine-readable JSON result envelope instead of markdown dossier.',
              },
            },
            additionalProperties: false,
          },
        },
        {
          name: 'tribunal_run_audit',
          description: 'Executes the Tribunal Kit run_audit script securely.',
          inputSchema: {
            type: 'object',
            properties: {
              args: { type: 'array', items: { type: 'string' }, description: 'Arguments to pass.' },
            },
          },
        },
        {
          name: 'tribunal_security_scan',
          description: 'Executes the Tribunal Kit security_scan script securely.',
          inputSchema: {
            type: 'object',
            properties: {
              args: { type: 'array', items: { type: 'string' }, description: 'Arguments to pass.' },
            },
          },
        },
        {
          name: 'tribunal_lint_runner',
          description: 'Executes the Tribunal Kit lint_runner script securely.',
          inputSchema: {
            type: 'object',
            properties: {
              args: { type: 'array', items: { type: 'string' }, description: 'Arguments to pass.' },
            },
          },
        },
        {
          name: 'tribunal_schema_validator',
          description: 'Executes the Tribunal Kit schema_validator script securely.',
          inputSchema: {
            type: 'object',
            properties: {
              args: { type: 'array', items: { type: 'string' }, description: 'Arguments to pass.' },
            },
          },
        },
        {
          name: 'tribunal_test_runner',
          description: 'Executes the Tribunal Kit test_runner script securely.',
          inputSchema: {
            type: 'object',
            properties: {
              args: { type: 'array', items: { type: 'string' }, description: 'Arguments to pass.' },
            },
          },
        },
        {
          name: 'tribunal_dependency_analyzer',
          description: 'Executes the Tribunal Kit dependency_analyzer script securely.',
          inputSchema: {
            type: 'object',
            properties: {
              args: { type: 'array', items: { type: 'string' }, description: 'Arguments to pass.' },
            },
          },
        },
        {
          name: 'tribunal_dispatch_dag',
          description: 'Dispatch a Dynamic Directed Acyclic Graph (DAG) for parallel, staged execution.',
          inputSchema: {
            type: 'object',
            properties: {
              payloadFile: {
                type: 'string',
                description: 'Path to the JSON payload file containing the DAG',
              },
            },
            required: ['payloadFile'],
          },
        },
        {
          name: 'query_evidence_graph',
          description:
            'Query the typed 6-domain GraphProjection materialized from Canonical Evidence Ledger + AST/Dependency extractors with bounded depth/node/edge budgets and ADR-05 freshness status.',
          inputSchema: {
            type: 'object',
            properties: {
              targetPath: { type: 'string', description: 'Workspace directory to query.' },
              seedNodeId: { type: 'string', description: 'Optional canonical seed node ID.' },
              targetFile: { type: 'string', description: 'Optional repo-relative file path seed.' },
              domains: { type: 'array', items: { type: 'string' }, description: 'Optional domain filter.' },
              maxDepth: { type: 'integer', description: 'Maximum BFS depth (capped at 4).' },
              maxNodes: { type: 'integer', description: 'Maximum nodes returned (capped at 250).' },
              maxEdges: { type: 'integer', description: 'Maximum edges returned (capped at 1000).' },
              forceRebuild: { type: 'boolean', description: 'Force fresh projection rebuild.' },
              forceFreshness: {
                type: 'boolean',
                description:
                  'Verify projection freshness strictly against content hashes instead of fast advisory stat checks.',
              },
            },
            additionalProperties: false,
          },
        },
      ],
    };
  }

  if (req.method === 'tools/call') {
    const toolName = req.params && req.params.name;
    const argsObj = req.params && req.params.arguments;
    if (!toolName) {
      throw new RpcError(-32602, 'Missing required parameter: params.name');
    }

    const reminder = repeatGuard.observe(toolName, argsObj);

    const executeTool = async () => {
      if (toolName === 'tribunal_autopilot_plan') {
        return serializeResponse(getAutopilotService().plan(req.params?.arguments));
      }
      if (toolName === 'tribunal_autopilot_execute') {
        return serializeResponse(await getAutopilotService().execute(req.params?.arguments));
      }
      if (toolName === 'tribunal_autopilot_cancel') {
        return serializeResponse(getAutopilotService().cancel(req.params?.arguments));
      }
      if (toolName === 'tribunal_request_write') {
        const files = req.params?.arguments?.files;
        const reason = req.params?.arguments?.reason;
        const dryRun = req.params?.arguments?.dryRun;
        try {
          const result = await controlledWriteService.requestWrite(
            {
              requestId: `req_${Date.now()}`,
              workspaceId: 'mcp-workspace',
              agentId: 'MCP_CLIENT',
              files,
              reason,
            },
            { dryRun },
          );
          return serializeResponse(result, { compact: req.params?.arguments?.compact });
        } catch (e) {
          return formatErrorResponse(e, { prefix: 'Write request error' });
        }
      }

      if (toolName === 'tribunal_preview_write') {
        try {
          const result = controlledWriteService.previewWrite(req.params?.arguments?.token);
          return serializeResponse(result, { compact: req.params?.arguments?.compact });
        } catch (e) {
          return formatErrorResponse(e, { prefix: 'Preview error' });
        }
      }

      if (toolName === 'tribunal_commit_write') {
        try {
          const result = await controlledWriteService.commitWrite(req.params?.arguments?.token);
          return serializeResponse(result, { compact: req.params?.arguments?.compact });
        } catch (e) {
          return formatErrorResponse(e, { prefix: 'Commit error' });
        }
      }

      if (toolName === 'tribunal_approve_write') {
        const token = req.params?.arguments?.token;
        const approverId = req.params?.arguments?.approverId;
        const signature = req.params?.arguments?.signature;

        if (!approverId) {
          return formatErrorResponse(
            new Error(
              'Security Violation: Human approval via MCP requires explicit approverId (AI clients cannot self-approve).',
            ),
            { prefix: 'Approve error' },
          );
        }

        try {
          const result = controlledWriteService.approveWrite(token, approverId, signature);
          return serializeResponse(result, { compact: req.params?.arguments?.compact });
        } catch (e) {
          return formatErrorResponse(e, { prefix: 'Approve error' });
        }
      }

      if (toolName === 'tribunal_get_context') {
        const target = req.params?.arguments?.target;
        const compareWith = req.params?.arguments?.compareWith;
        const write = req.params?.arguments?.write !== false;
        const check = req.params?.arguments?.check;

        try {
          const contextCompilerPath = path.join(
            __dirname,
            '../.agent/scripts/context_compiler.js',
          );

          if (check) {
            const workspaceRoot = resolveMcpWorkspaceRoot({ requireDocsVault: true });
            const { spawn } = require('child_process');
            const result = await new Promise((resolve, reject) => {
              const child = spawn(
                process.execPath,
                [contextCompilerPath, '--check', '--json'],
                { cwd: workspaceRoot, encoding: 'utf8' },
              );
              let out = '';
              child.stdout.on('data', d => (out += d));
              child.stderr.on('data', d => (out += d));
              child.on('close', _code => resolve(out));
              child.on('error', reject);
            });
            return {
              content: [
                {
                  type: 'text',
                  text: result,
                },
              ],
            };
          }

          if (!target) {
            throw new RpcError(
              -32602,
              'Missing required argument: target (file or directory path)',
            );
          }

          if (typeof target !== 'string' || target.startsWith('-')) {
            return {
              content: [
                {
                  type: 'text',
                  text: "Security Violation: Invalid target argument: target cannot start with '-'",
                },
              ],
              isError: true,
            };
          }

          if (compareWith && (typeof compareWith !== 'string' || compareWith.startsWith('-'))) {
            return {
              content: [
                {
                  type: 'text',
                  text: "Security Violation: Invalid compareWith argument: argument cannot start with '-'",
                },
              ],
              isError: true,
            };
          }

          let workspaceRoot;
          try {
            workspaceRoot = resolveMcpWorkspaceRoot({ target, compareWith });
            if (target.replace(/\\/g, '/').split('/').includes('..')) {
              throw new Error(`Parent directory traversal rejected: "${target}"`);
            }
            assertWithinRoot(workspaceRoot, target);
            if (compareWith) {
              if (compareWith.replace(/\\/g, '/').split('/').includes('..')) {
                throw new Error(`Parent directory traversal rejected: "${compareWith}"`);
              }
              assertWithinRoot(workspaceRoot, compareWith);
            }
          } catch (err) {
            return {
              content: [
                {
                  type: 'text',
                  text: `Security Violation: Path outside authorized workspace: ${err.message}`,
                },
              ],
              isError: true,
            };
          }

          // Use the packaged .agent/scripts/context_compiler.js to parse AST out-of-process.
          const { spawn } = require('child_process');
          const args = [contextCompilerPath];

          if (compareWith) {
            args.push('--multi', target, compareWith);
          } else {
            const fsMod = require('fs');
            try {
              const resolved = path.resolve(workspaceRoot, target);
              if (fsMod.existsSync(resolved) && fsMod.statSync(resolved).isDirectory()) {
                args.push('--dir', target);
              } else {
                args.push('--file', target);
              }
            } catch {
              args.push(target);
            }
          }

          if (write) {
            args.push('--write');
          }

          const result = await new Promise((resolve, reject) => {
            const child = spawn(process.execPath, args, { cwd: workspaceRoot, encoding: 'utf8' });
            let out = '';
            child.stdout.on('data', d => (out += d));
            child.stderr.on('data', d => (out += d));
            child.on('close', _code => {
              resolve(out);
            });
            child.on('error', reject);
          });

          return {
            content: [{ type: 'text', text: result }],
          };
        } catch (e) {
          return {
            content: [{ type: 'text', text: `Context Compiler Error: ${e.message}` }],
            isError: true,
          };
        }
      }

      if (toolName === 'tk_format_activity') {
        const args = req.params?.arguments || {};
        const progress =
          args.current !== undefined && args.total !== undefined
            ? {
                current: args.current,
                total: args.total,
                unit: args.unit || 'steps',
                isAuthoritative: true,
              }
            : null;

        const eventPayload = {
          eventType: args.state,
          title: args.title,
          summary: args.summary || null,
          agent: args.agent || null,
          skill: args.skill || null,
          domain: args.domain || null,
          progress,
          nextAction: args.nextAction || null,
          evidence: args.evidence || null,
          error: args.error ? { message: args.error } : null,
          warning: args.warning ? { message: args.warning } : null,
        };

        const rendered = formatActivity(eventPayload, args.format || 'markdown');
        return {
          content: [{ type: 'text', text: rendered }],
        };
      }

      if (toolName === 'tribunal_understand') {
        const subcommand = req.params?.arguments?.subcommand || 'overview';
        const target = req.params?.arguments?.target;
        const depth = req.params?.arguments?.depth;
        const focus = req.params?.arguments?.focus;
        const asJson = req.params?.arguments?.json;

        try {
          const workspaceRoot = resolveMcpWorkspaceRoot({
            target: typeof target === 'string' ? target : undefined,
            defaultFallbackToPackage: true,
          });
          if (focus) {
            assertWithinRoot(workspaceRoot, focus);
          }
          if (target && typeof target === 'string' && target.includes('..')) {
            throw new RpcError(-32602, 'Path traversal detected in target argument');
          }

          const { runCodebaseIntelligence } = require('../.agent/scripts/codebase_intelligence');
          const flags = {
            depth: depth !== undefined ? depth : undefined,
            focus: focus || undefined,
            json: !!asJson,
          };

          const result = await runCodebaseIntelligence({
            subcommand,
            target,
            flags,
            repoRoot: workspaceRoot,
          });

          if (asJson) {
            const resp = serializeResponse(result.data, {
              compact: req.params?.arguments?.compact,
            });
            if (result.status === 'FAILED' || result.status === 'UNSUPPORTED') {
              resp.isError = true;
            }
            return resp;
          }

          return {
            content: [{ type: 'text', text: result.markdown }],
            isError: result.status === 'FAILED' || result.status === 'UNSUPPORTED',
          };
        } catch (e) {
          if (e instanceof RpcError) throw e;
          return formatErrorResponse(e, { prefix: 'Codebase intelligence error' });
        }
      }

      if (toolName === 'exit_plan_mode') {
        const planContent = req.params?.arguments?.plan_content;
        if (typeof planContent !== 'string') {
          throw new RpcError(-32602, 'Missing or invalid required argument: plan_content (string)');
        }
        // The wrapper CLI can intercept this, but for the LLM context, we explicitly tell it to wait.
        return {
          content: [
            {
              type: 'text',
              text: 'PLAN_SUBMITTED_FOR_REVIEW: The plan has been presented to the human. Please suspend execution and wait for the human to approve or provide feedback in the next turn. Do not call any further tools until you receive a response.',
            },
          ],
        };
      }

      if (toolName === 'tk_browser_navigate') {
        const url = req.params?.arguments?.url;
        if (!url || typeof url !== 'string') {
          throw new RpcError(-32602, 'Missing required argument: url (string)');
        }
        try {
          const { browse } = require('../src/browser');
          const result = await browse(url);
          return {
            content: [
              {
                type: 'text',
                text: result.sandboxed,
              },
            ],
          };
        } catch (e) {
          return {
            content: [{ type: 'text', text: `Browser navigation error: ${e.message}` }],
            isError: true,
          };
        }
      }

      if (toolName === 'tk_browser_audit') {
        const url = req.params?.arguments?.url;
        if (!url || typeof url !== 'string') {
          throw new RpcError(-32602, 'Missing required argument: url (string)');
        }
        try {
          const { auditURL } = require('../src/browser');
          const report = await auditURL(url);
          return serializeResponse(report, { compact: req.params?.arguments?.compact });
        } catch (e) {
          return formatErrorResponse(e, { prefix: 'Browser audit error' });
        }
      }

      if (toolName === 'tk_browser_compare') {
        const url1 = req.params?.arguments?.url1;
        const url2 = req.params?.arguments?.url2;
        const maxDiffPercent = req.params?.arguments?.maxDiffPercent;
        if (!url1 || !url2) {
          throw new RpcError(-32602, 'Missing required arguments: url1 and url2 (strings)');
        }
        try {
          const { compareURLs } = require('../src/browser');
          const result = await compareURLs(url1, url2, { maxDiffPercent });
          return serializeResponse(result, { compact: req.params?.arguments?.compact });
        } catch (e) {
          return formatErrorResponse(e, { prefix: 'Browser compare error' });
        }
      }

      if (toolName === 'tk_browser_screenshot') {
        const url = req.params?.arguments?.url;
        if (!url || typeof url !== 'string') {
          throw new RpcError(-32602, 'Missing required argument: url (string)');
        }
        try {
          const { launchBrowser, CdpClient, createNewTab, closeTab } = require('../src/browser');
          const browser = await launchBrowser();
          let client = null;
          let tab = null;
          try {
            tab = await createNewTab(browser.port);
            client = new CdpClient();
            await client.connect(tab.webSocketDebuggerUrl);
            await client.initDomains();
            await client.navigate(url);
            const shot = await client.captureScreenshot('png');
            return {
              content: [
                {
                  type: 'text',
                  text: `Screenshot captured successfully for ${url} (${Buffer.byteLength(shot, 'base64')} bytes base64 PNG).`,
                },
              ],
            };
          } finally {
            if (client) client.close();
            if (tab && browser) await closeTab(tab.id, browser.port);
            await browser.close();
          }
        } catch (e) {
          return {
            content: [{ type: 'text', text: `Screenshot error: ${e.message}` }],
            isError: true,
          };
        }
      }

      if (toolName === 'tk_deconstruct_component') {
        const url = req.params?.arguments?.url;
        const selector = req.params?.arguments?.selector;
        const name = req.params?.arguments?.name;
        if (!url || !selector) {
          throw new RpcError(-32602, 'Missing required arguments: url and selector (strings)');
        }
        try {
          const { deconstructElement } = require('../src/browser');
          const result = await deconstructElement(url, selector, { name });
          return {
            content: [
              {
                type: 'text',
                text: result.code,
              },
            ],
          };
        } catch (e) {
          return {
            content: [{ type: 'text', text: `Component deconstruction error: ${e.message}` }],
            isError: true,
          };
        }
      }

      if (toolName === 'tk_heal_runtime_errors') {
        const url = req.params?.arguments?.url;
        const verify = req.params?.arguments?.verify;
        if (!url) {
          throw new RpcError(-32602, 'Missing required argument: url (string)');
        }
        try {
          const { captureRuntimeErrors, verifyRuntimeFix } = require('../src/browser');
          const result = verify ? await verifyRuntimeFix(url) : await captureRuntimeErrors(url);
          return serializeResponse(result, { compact: req.params?.arguments?.compact });
        } catch (e) {
          return formatErrorResponse(e, { prefix: 'Runtime Sentinel error' });
        }
      }

      if (toolName === 'tk_codify_browser_audit') {
        const url = req.params?.arguments?.url;
        if (!url) {
          throw new RpcError(-32602, 'Missing required argument: url (string)');
        }
        try {
          const { auditURL, codifyAuditViolations } = require('../src/browser');
          const report = await auditURL(url);
          const codified = codifyAuditViolations(report);
          return serializeResponse(
            { report, codified },
            { compact: req.params?.arguments?.compact },
          );
        } catch (e) {
          return formatErrorResponse(e, { prefix: 'Audit & codify error' });
        }
      }

      if (toolName === 'dispatch_swarm') {
        const payload = req.params?.arguments?.payload;
        const file = req.params?.arguments?.file;
        const workspace = req.params?.arguments?.workspace || '.';
        const mode = req.params?.arguments?.mode || 'legacy';
        const useTui = req.params?.arguments?.use_tui || false;

        if (!payload && !file) {
          throw new RpcError(
            -32602,
            'Missing required argument: either payload or file must be provided',
          );
        }

        if (payload && file) {
          throw new RpcError(-32602, 'Invalid arguments: provide either payload or file, not both');
        }

        const agentDir = getAgentDir();
        const fs = require('fs');
        if (!fs.existsSync(agentDir)) {
          return {
            content: [
              { type: 'text', text: 'Error: .agent/ directory not found. Run `tk init` first.' },
            ],
          };
        }

        try {
          let _payloadData;
          if (file) {
            const workspaceRoot = process.cwd();
            const filePath = assertWithinRoot(workspaceRoot, path.resolve(workspace, file));
            if (!fs.existsSync(filePath)) {
              throw new Error(`File not found: ${filePath}`);
            }
            try {
              _payloadData = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            } catch (err) {
              const sanitized = sanitizeErrorMessage(err);
              throw new Error(sanitized);
            }
          } else {
            try {
              _payloadData = JSON.parse(payload);
            } catch (err) {
              const sanitized = sanitizeErrorMessage(err);
              throw new Error(sanitized);
            }
          }

          if (mode === 'dag') {
            const { DAGPayloadSchema, validatePayload } = require(
              path.join(agentDir, 'scripts', 'payload_schemas.js'),
            );
            const val = validatePayload(_payloadData, DAGPayloadSchema);
            if (!val.valid) {
              const errMsgs = val.errors
                ? val.errors.map(e => e.message).join(', ')
                : 'Validation failed';
              return {
                content: [
                  {
                    type: 'text',
                    text: `Swarm dispatch failed: Invalid DAG payload: ${errMsgs}`,
                  },
                ],
              };
            }
          }

          // Import swarm dispatcher functions
          const _swarmDispatcher = require(path.join(agentDir, 'scripts', 'swarm_dispatcher.js'));

          // Construct an isolated local spawn argument vector (never mutate global process.argv)
          const spawnArgs = [
            path.join(agentDir, 'scripts', 'swarm_dispatcher.js'),
            '--mode',
            mode,
            '--workspace',
            workspace,
          ];

          if (useTui) {
            spawnArgs.push('--tui');
          }

          if (file) {
            spawnArgs.push('--file', file);
          } else if (payload) {
            spawnArgs.push('--payload', payload);
          }

          const { spawnSync } = require('child_process');
          const result = spawnSync(process.execPath, spawnArgs, {
            encoding: 'utf8',
            timeout: 30000,
          });

          if (result.error) {
            throw result.error;
          }
          if (typeof result.status === 'number' && result.status !== 0) {
            throw new Error(
              `Swarm dispatcher exited non-zero (${result.status}): ${result.stderr || result.stdout || 'Execution error'}`,
            );
          }

          return {
            content: [
              { type: 'text', text: result.stdout || result.stderr || 'Swarm dispatch completed' },
            ],
          };
        } catch (e) {
          return formatErrorResponse(e, { prefix: 'Swarm dispatch failed' });
        }
      }

      if (toolName === 'get_ast_context') {
        const rawTarget = req.params?.arguments?.targetPath || process.cwd();
        try {
          return await executeSemanticGraphTool(rawTarget);
        } catch (e) {
          if (e instanceof RpcError) throw e;
          return formatErrorResponse(e, { prefix: 'Failed to query graph' });
        }
      }

      if (toolName === 'validate_payload') {
        const payloadStr = req.params?.arguments?.payload;
        const schemaType = req.params?.arguments?.schemaType;

        if (!payloadStr || typeof payloadStr !== 'string') {
          throw new RpcError(-32602, 'Missing or invalid required argument: payload (string)');
        }
        if (!schemaType || typeof schemaType !== 'string') {
          throw new RpcError(-32602, 'Missing or invalid required argument: schemaType (string)');
        }

        const agentDir = getAgentDir();
        const fs = require('fs');
        if (!fs.existsSync(agentDir)) {
          return {
            content: [
              { type: 'text', text: 'Error: .agent/ directory not found. Run `tk init` first.' },
            ],
          };
        }

        try {
          const payloadData = JSON.parse(payloadStr);
          const {
            WorkerRequestSchema,
            WorkerResultSchema,
            SwarmPayloadSchema,
            validatePayloadOrThrow,
          } = require(path.join(agentDir, 'scripts', 'payload_schemas.js'));

          let schema;
          switch (schemaType) {
            case 'worker-request':
              schema = WorkerRequestSchema;
              break;
            case 'worker-result':
              schema = WorkerResultSchema;
              break;
            case 'swarm-payload':
              schema = SwarmPayloadSchema;
              break;
            default:
              throw new RpcError(
                -32602,
                `Invalid schemaType: ${schemaType}. Must be one of: worker-request, worker-result, swarm-payload`,
              );
          }

          const validatedData = validatePayloadOrThrow(payloadData, schema);
          const formattedPayload =
            req.params?.arguments?.compact === false
              ? JSON.stringify(validatedData, null, 2)
              : JSON.stringify(validatedData);
          return {
            content: [
              {
                type: 'text',
                text: `Payload validation successful.\n\nValidated payload:\n${formattedPayload}`,
              },
            ],
          };
        } catch (e) {
          const prefix =
            e instanceof SyntaxError ? 'Invalid JSON payload' : 'Payload validation failed';
          return formatErrorResponse(e, { prefix });
        }
      }

      if (toolName === 'tribunal_analyze_finding') {
        const runId = correctionEngine.createRun(argsObj.finding, {
          workspaceId: argsObj.workspaceId,
        });
        return serializeResponse({ runId, status: 'INITIALIZED' }, { compact: argsObj?.compact });
      }

      if (toolName === 'tribunal_plan_correction') {
        const result = await correctionEngine.planCorrection(
          argsObj.runId,
          argsObj.proposalContext,
        );
        return serializeResponse(result, { compact: argsObj?.compact });
      }

      if (toolName === 'tribunal_execute_correction') {
        const result = await correctionEngine.executeCorrection(argsObj.runId, argsObj.files);
        return serializeResponse(result, { compact: argsObj?.compact });
      }

      if (toolName === 'tribunal_verify_correction') {
        const result = await correctionEngine.verifyCorrection(argsObj.runId);
        return serializeResponse(result, { compact: argsObj?.compact });
      }

      if (toolName === 'tribunal_run_validation') {
        const { ValidationRunner } = require('../src/execution/validation_runner');
        const runner = new ValidationRunner({ workspaceRoot: process.cwd() });
        const result = await runner.run(argsObj.validationId, argsObj.customArgs);
        return serializeResponse(result, { compact: argsObj?.compact });
      }

      if (toolName === 'tribunal_get_resolution_certificate') {
        const runState = correctionEngine.activeRuns.get(argsObj.runId);
        if (!runState || !runState.certificate) {
          return formatErrorResponse('Certificate not found or run incomplete.');
        }
        return serializeResponse(runState.certificate, { compact: argsObj?.compact });
      }

      if (toolName === 'run_tribunal_audit') {
        const text = runTribunalAudit();
        return { content: [{ type: 'text', text }] };
      }

      if (toolName === 'sync_ide_bridges') {
        const fs = require('fs');
        const cwd = process.cwd();
        const agentDest = path.join(cwd, '.agent');
        if (!fs.existsSync(agentDest)) {
          return {
            content: [
              {
                type: 'text',
                text: 'Error: .agent/ directory not found. Run `tk init` first.',
              },
            ],
          };
        }
        try {
          const { generateIDEBridges } = require(
            path.resolve(__dirname, '../src/commands/init.js'),
          );
          // generateIDEBridges is async
          const written = await generateIDEBridges(cwd, agentDest, false, false, {
            force: true,
            quiet: true,
          });
          const saved = written.filter(bridge => bridge.backup);
          const keptAs = kind => written.filter(b => b.kept === kind).map(b => b.relPath);
          const own = keptAs('user');
          const damaged = keptAs('damaged');
          const older = written.filter(b => b.isOlder).map(b => b.relPath);
          const text = ['Sync complete']
            .concat(saved.map(b => `Previous ${b.relPath} saved to ${b.backup}`))
            .concat(
              own.length
                ? `Not changed, because it has no Tribunal part and counts as written by the user: ${own.join(', ')}`
                : [],
            )
            .concat(
              damaged.length
                ? `Not changed, because the start or end of its Tribunal part is missing: ${damaged.join(', ')}`
                : [],
            )
            .concat(
              older.length
                ? `Updated from an older version: ${older.join(', ')}. Text of the user between the old rules is only in the saved versions. Text above and below them was kept if their end was clear, and can hold old rules.`
                : [],
            )
            .join('\n');
          return { content: [{ type: 'text', text }] };
        } catch (e) {
          return {
            content: [
              {
                type: 'text',
                text: `Sync failed: ${e.message}`,
              },
            ],
            isError: true,
          };
        }
      }

      if (toolName === 'search_case_law') {
        const query = req.params && req.params.arguments && req.params.arguments.query;
        if (!query || typeof query !== 'string') {
          throw new RpcError(-32602, 'Missing or invalid required argument: query (string)');
        }
        const text = searchCaseLaw(query);
        return { content: [{ type: 'text', text }] };
      }

      if (toolName === 'list_tribunal_agents') {
        const fs = require('fs');
        const agentDir = path.join(getAgentDir(), 'agents');
        if (!fs.existsSync(agentDir))
          return {
            content: [{ type: 'text', text: 'No agents found or .agent directory missing.' }],
          };
        const agents = fs
          .readdirSync(agentDir)
          .filter(f => f.endsWith('.md'))
          .map(f => f.replace('.md', ''));
        return { content: [{ type: 'text', text: 'Available Agents:\n- ' + agents.join('\n- ') }] };
      }

      if (toolName === 'get_tribunal_agent') {
        const fs = require('fs');
        const name = req.params?.arguments?.name;
        if (!name || typeof name !== 'string')
          throw new RpcError(-32602, 'Missing or invalid argument: name (string)');
        let sanitizedName;
        try {
          sanitizedName = validateResourceId(name);
        } catch {
          throw new RpcError(-32602, 'Invalid agent name: path traversal detected');
        }
        const agentsDir = path.resolve(getAgentDir(), 'agents');
        let agentPath;
        try {
          agentPath = assertWithinRoot(agentsDir, `${sanitizedName}.md`);
        } catch {
          throw new RpcError(-32602, 'Invalid agent name: path traversal detected');
        }
        if (!fs.existsSync(agentPath))
          return { content: [{ type: 'text', text: `Agent '${sanitizedName}' not found.` }] };
        const text = fs.readFileSync(agentPath, 'utf8');
        return { content: [{ type: 'text', text: stripBoilerplate(text) }] };
      }

      if (toolName === 'list_tribunal_skills') {
        const fs = require('fs');
        const skillsDir = path.join(getAgentDir(), 'skills');
        if (!fs.existsSync(skillsDir))
          return {
            content: [{ type: 'text', text: 'No skills found or .agent directory missing.' }],
          };
        const skills = fs
          .readdirSync(skillsDir, { withFileTypes: true })
          .filter(d => d.isDirectory())
          .map(d => d.name);
        return { content: [{ type: 'text', text: 'Available Skills:\n- ' + skills.join('\n- ') }] };
      }

      if (toolName === 'get_tribunal_skill') {
        const fs = require('fs');
        const name = req.params?.arguments?.name;
        if (!name || typeof name !== 'string')
          throw new RpcError(-32602, 'Missing or invalid argument: name (string)');
        let sanitizedName;
        try {
          sanitizedName = validateResourceId(name);
        } catch {
          throw new RpcError(-32602, 'Invalid skill name: path traversal detected');
        }
        const skillsDir = path.resolve(getAgentDir(), 'skills');
        let skillPath;
        try {
          skillPath = assertWithinRoot(skillsDir, path.join(sanitizedName, 'SKILL.md'));
        } catch {
          throw new RpcError(-32602, 'Invalid skill name: path traversal detected');
        }
        if (!fs.existsSync(skillPath)) {
          if (resolveEntity) {
            const ent = resolveEntity(sanitizedName, {}, PACKAGE_ROOT);
            if (ent && ent.entityType === 'proposed_specialist') {
              return {
                content: [
                  {
                    type: 'text',
                    text: `Proposed specialist '${sanitizedName}' is not installed (status=${ent.status}). Use fallback owner '${ent.fallbackOwner}' instead.`,
                  },
                ],
              };
            }
            if (ent && ent.entityType === 'deprecated_alias') {
              return {
                content: [
                  {
                    type: 'text',
                    text: `Skill '${sanitizedName}' is deprecated; use canonical target '${ent.canonicalName}'.`,
                  },
                ],
              };
            }
          }
          return { content: [{ type: 'text', text: `Skill '${sanitizedName}' not found.` }] };
        }
        const text = fs.readFileSync(skillPath, 'utf8');
        const stripped = stripBoilerplate(text);
        const includeGov = stripped.length < text.length;
        return { content: [{ type: 'text', text: withSharedGovernanceHeader(stripped, includeGov) }] };
      }

      if (toolName === 'get_sparse_context') {
        const task = req.params?.arguments?.task;
        const files = req.params?.arguments?.files || [];
        const model = req.params?.arguments?.model || 'large';

        if (!task) throw new RpcError(-32602, 'Missing required argument: task');

        const agentDest = getAgentDir();
        const fs = require('fs');
        if (!fs.existsSync(agentDest)) {
          return {
            content: [
              { type: 'text', text: 'Error: .agent/ directory not found. Run `tk init` first.' },
            ],
          };
        }

        try {
          const workspaceRoot = process.cwd();
          const { spawn } = require('child_process');
          const safeFiles = Array.isArray(files) ? files : [files];
          for (let idx = 0; idx < safeFiles.length; idx += 1) {
            const targetFile = safeFiles[idx];
            if (typeof targetFile !== 'string' || targetFile.startsWith('-')) {
              return {
                content: [
                  {
                    type: 'text',
                    text: `Security Violation: Invalid files[${idx}] argument: target cannot start with '-'`,
                  },
                ],
                isError: true,
              };
            }
            assertWithinRoot(workspaceRoot, targetFile);
          }

          const args = [
            path.join(__dirname, 'wrapper.js'),
            'context-broker',
            '--repo-path',
            workspaceRoot,
          ];
          if (safeFiles.length > 0) {
            args.push('--target-file');
            args.push(safeFiles[0]);
          }

          const nativeResult = await new Promise(resolve => {
            try {
              const child = spawn(process.execPath, args, { cwd: workspaceRoot, encoding: 'utf8' });
              let stdout = '';
              let stderr = '';
              if (child.stdout && typeof child.stdout.on === 'function') {
                child.stdout.on('data', d => (stdout += d));
              }
              if (child.stderr && typeof child.stderr.on === 'function') {
                child.stderr.on('data', d => (stderr += d));
              }
              child.on('close', code => {
                resolve({ code: code === null || code === undefined ? 1 : code, stdout, stderr });
              });
              child.on('error', err => {
                resolve({ code: 1, stdout, stderr, error: err });
              });
            } catch (spawnErr) {
              resolve({ code: 1, stdout: '', stderr: '', error: spawnErr });
            }
          });

          let finalOutput = '';
          let usedNative = false;
          if (!nativeResult.error && nativeResult.code === 0 && nativeResult.stdout.trim()) {
            try {
              const parsed = JSON.parse(nativeResult.stdout);
              if (parsed && !parsed.error && parsed.available !== false && parsed.context_snapshot) {
                usedNative = true;
                finalOutput = `# Tribunal Context Broker\n\nTask: ${task}\n\n${parsed.context_snapshot}\n\n`;
              }
            } catch (_e) {}
          }

          const brokerCandidates = [
            path.join(agentDest, 'scripts', 'context_broker.js'),
            path.resolve(__dirname, '..', '.agent', 'scripts', 'context_broker.js'),
          ];
          const brokerPath = brokerCandidates.find(p => fs.existsSync(p));
          if (brokerPath) {
            const { broker } = require(brokerPath);
            const selection = broker(task, safeFiles, model, agentDest);
            const promptBody =
              selection && selection.promptText ? selection.promptText : '';
            let graphNotes = '';
            if (resolveTypedSkillGraph && selection && Array.isArray(selection.essential) && selection.essential.length > 0) {
              const repoRoot = path.resolve(agentDest, '..');
              const gr = resolveTypedSkillGraph(selection.essential.map(s => s.name), {}, repoRoot);
              graphNotes = `\n\n## Typed Dependency Summary\n- Status: ${gr.status} | Closure Skills: ${gr.totalResolved} | Complementary Depth: ${gr.complementaryTraversalDepth} | Estimated Tokens: ${gr.estimatedTokens}\n`;
            }
            if (promptBody) {
              finalOutput = usedNative
                ? `${finalOutput}${promptBody}${graphNotes}`
                : `# Tribunal Context Broker (JS Engine)\n\nTask: ${task}\n\n${promptBody}${graphNotes}`;
            }
          } else if (!usedNative) {
            finalOutput =
              nativeResult.stdout ||
              nativeResult.stderr ||
              'Context broker unavailable in current environment.';
          }

          return {
            content: [
              {
                type: 'text',
                text: withSharedGovernanceHeader(stripBoilerplate(finalOutput), true),
              },
            ],
          };
        } catch (e) {
          return formatErrorResponse(e, { prefix: 'Failed to retrieve sparse context' });
        }
      }

      if (toolName === 'recall_memory') {
        const query = req.params?.arguments?.query;
        if (!query || typeof query !== 'string') {
          throw new RpcError(-32602, 'Missing or invalid required argument: query (string)');
        }
        const budget = req.params?.arguments?.budget || 2000;
        const agentDest = getWorkspaceMemoryDir();
        if (!agentDest) return missingWorkspaceMemory();
        try {
          const { _memoryRecall } = require('../src/commands/memory.js');
          const readOnly = Boolean(
            req.params?.arguments?.read_only || req.params?.arguments?.no_access_stats,
          );
          const { results, tokens_used } = _memoryRecall(agentDest, query, budget, {
            updateAccessStats: !readOnly,
            readOnly,
          });
          if (results.length === 0) {
            return { content: [{ type: 'text', text: `No memories match query: "${query}"` }] };
          }
          let text = `## Memory Recall (${results.length} results, ~${tokens_used}/${budget} tokens)\n\n`;
          for (const entry of results) {
            text += `- **[${entry.memory_type.toUpperCase()}]** #${entry.id}: ${entry.content}`;
            if (entry.tags.length > 0) text += ` _(${entry.tags.join(', ')})_`;
            text += `\n`;
          }
          return { content: [{ type: 'text', text }] };
        } catch (e) {
          return formatErrorResponse(e, { prefix: 'Memory recall failed' });
        }
      }

      if (toolName === 'store_memory') {
        const memType = req.params?.arguments?.type;
        const content = req.params?.arguments?.content;
        const tags = req.params?.arguments?.tags || [];
        if (!memType || !content) {
          throw new RpcError(-32602, 'Missing required arguments: type (string), content (string)');
        }
        const validTypes = ['semantic', 'procedural', 'episodic', 'working'];
        if (!validTypes.includes(memType)) {
          throw new RpcError(
            -32602,
            `Invalid memory type: "${memType}". Must be one of: ${validTypes.join(', ')}`,
          );
        }
        const agentDest = getWorkspaceMemoryDir();
        if (!agentDest) return missingWorkspaceMemory();
        try {
          const { _memoryStore } = require('../src/commands/memory.js');
          const result = _memoryStore(agentDest, memType, content, tags, null);
          return {
            content: [
              {
                type: 'text',
                text: `Memory stored: #${result.id} (${memType}, ~${result.token_estimate} tokens)`,
              },
            ],
          };
        } catch (e) {
          return { content: [{ type: 'text', text: `Memory store failed: ${e.message}` }] };
        }
      }

      if (toolName === 'query_semantic_graph') {
        const rawTarget = req.params?.arguments?.targetPath || process.cwd();
        const forceFreshness = Boolean(req.params?.arguments?.forceFreshness);
        try {
          return await executeSemanticGraphTool(rawTarget, { forceFreshness });
        } catch (e) {
          if (e instanceof RpcError) throw e;
          return { content: [{ type: 'text', text: `Failed to query graph: ${e.message}` }] };
        }
      }

      if (toolName === 'query_evidence_graph') {
        try {
          return executeEvidenceGraphQuery(req.params?.arguments || {});
        } catch (e) {
          if (e instanceof RpcError) throw e;
          return { content: [{ type: 'text', text: `Failed to query evidence graph: ${e.message}` }] };
        }
      }

      if (toolName === 'align_output') {
        const text = req.params?.arguments?.text;
        if (typeof text !== 'string') {
          throw new RpcError(-32602, 'Missing or invalid required argument: text (string)');
        }
        try {
          const { alignText, validateCodeContent } = require('../src/commands/align.js');
          const aligned = alignText(text);
          const warnings = validateCodeContent(aligned);

          let outputText = aligned;
          if (warnings.length > 0) {
            outputText += '\n\n⚠️  OCAE Alignment Validator Warnings:\n';
            for (const warnMsg of warnings) {
              outputText += `● ${warnMsg}\n`;
            }
          }
          return { content: [{ type: 'text', text: outputText }] };
        } catch (e) {
          return { content: [{ type: 'text', text: `Output alignment failed: ${e.message}` }] };
        }
      }

      if (toolName === 'verify_contracts') {
        const file = req.params?.arguments?.file;
        const content = req.params?.arguments?.content;

        if (!file || typeof file !== 'string' || typeof content !== 'string') {
          throw new RpcError(
            -32602,
            'Missing or invalid required arguments: file (string), content (string)',
          );
        }

        try {
          const projectRoot = process.cwd();
          assertWithinRoot(projectRoot, file);
          const contractEnginePath = path.join(getAgentDir(), 'scripts', 'contract_engine.js');

          if (!require('fs').existsSync(contractEnginePath)) {
            return {
              content: [
                { type: 'text', text: 'Error: contract_engine.js not found. Run `tk init` first.' },
              ],
            };
          }

          const contractEngine = require(contractEnginePath);
          const contracts = contractEngine.loadContracts(projectRoot);

          if (contracts.length === 0) {
            return {
              content: [
                {
                  type: 'text',
                  text: 'No active behavioral contracts found in .tribunal/contracts/.',
                },
              ],
            };
          }

          const relativePath = path.relative(projectRoot, file).replace(/\\/g, '/');
          const allViolations = [];

          for (const contract of contracts) {
            const vList = contractEngine.evaluateContract(contract, relativePath, content);
            if (vList.length > 0) {
              allViolations.push(...vList);
            }
          }

          if (allViolations.length === 0) {
            return {
              content: [
                {
                  type: 'text',
                  text: '✅ Contract check passed. Zero behavioral violations detected.',
                },
              ],
            };
          }

          let report = `📜 Contract Verification Results (${allViolations.length} violations):\n`;
          for (const v of allViolations) {
            report += `● [${v.severity.toUpperCase()}] ${v.contract}: ${v.message}\n`;
            if (v.line) report += `   Line ${v.line}: ${v.snippet || ''}\n`;
          }

          return { content: [{ type: 'text', text: report }] };
        } catch (e) {
          return formatErrorResponse(e, { prefix: 'Contract verification failed' });
        }
      }

      if (toolName === 'tribunal_run_audit') {
        return executeLegacySyscall('run_audit', argsObj);
      }
      if (toolName === 'tribunal_security_scan') {
        return executeLegacySyscall('security_scan', argsObj);
      }
      if (toolName === 'tribunal_lint_runner') {
        return executeLegacySyscall('lint_runner', argsObj);
      }
      if (toolName === 'tribunal_schema_validator') {
        return executeLegacySyscall('schema_validator', argsObj);
      }
      if (toolName === 'tribunal_test_runner') {
        return executeLegacySyscall('test_runner', argsObj);
      }
      if (toolName === 'tribunal_dependency_analyzer') {
        return executeLegacySyscall('dependency_analyzer', argsObj);
      }
      if (toolName === 'tribunal_dispatch_dag') {
        return executeLegacyDispatchDag(argsObj);
      }

      throw new RpcError(-32601, `Unknown tool: ${toolName}`);
    };

    try {
      const result = await withToolTimeout(executeTool, GENERAL_TOOL_TIMEOUT_MS);
      if (reminder) {
        result.content.push({ type: 'text', text: '\n\n' + reminder });
      }
      return result;
    } catch (e) {
      if (e.message === 'TOOL_TIMEOUT') {
        const errorMsg = `Error: Tool execution timed out after ${GENERAL_TOOL_TIMEOUT_MS}ms`;
        const result = { content: [{ type: 'text', text: errorMsg }], isError: true };
        if (reminder) result.content.push({ type: 'text', text: '\n\n' + reminder });
        return result;
      }
      throw e;
    }
  }

  throw new RpcError(-32601, `Unknown method: ${req.method}`);
}

async function processSingleRequest(req) {
  try {
    const result = await handleRequest(req);
    // If it's a notification, do not send a response
    if (req && (req.id === undefined || req.id === null)) {
      return null;
    }
    return { jsonrpc: '2.0', id: req.id, result };
  } catch (e) {
    // JSON-RPC 2.0 §4.1: The Server MUST NOT reply to a Notification
    if (req && (req.id === undefined || req.id === null)) {
      return null;
    }
    const code = e && typeof e.code === 'number' ? e.code : -32603;
    const message = e && e.message ? e.message : 'Internal server error';
    return {
      jsonrpc: '2.0',
      id: req ? req.id : null,
      error: { code, message },
    };
  }
}

async function handleLineInput(line) {
  if (line.length > 1048576) {
    // 1MB limit
    const errorRes = {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error: input line too long (exceeds 1MB limit)' },
    };
    console.log(JSON.stringify(errorRes));
    return;
  }
  if (!line.trim()) return;

  let req;
  try {
    req = JSON.parse(line);
  } catch (parseErr) {
    // Invalid JSON — send a parse error
    const errorRes = {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error: ' + parseErr.message },
    };
    console.log(JSON.stringify(errorRes));
    return;
  }

  if (Array.isArray(req)) {
    const responses = [];
    for (const singleReq of req) {
      const response = await processSingleRequest(singleReq);
      if (response) {
        responses.push(response);
      }
    }
    if (responses.length > 0) {
      console.log(JSON.stringify(responses));
    }
  } else {
    const response = await processSingleRequest(req);
    if (response) {
      console.log(JSON.stringify(response));
    }
  }
}

function startServer() {
  if (rl) return rl;
  rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false,
  });
  rl.on('line', handleLineInput);
  return rl;
}

function stopServer() {
  if (rl) {
    rl.close();
    rl = null;
  }
}

function executeLegacySyscall(syscall, argsObj) {
  const { executeSyscall } = require(path.join(PACKAGE_AGENT_DIR, 'scripts', 'syscall_registry.js'));
  const syscallArgs = (argsObj && argsObj.args) || [];
  // Nothing sent over MCP can prove that a human approved this change, so it is always refused.
  if (syscallArgs.includes('--fix')) {
    throw new RpcError(
      -32001,
      'Approval Required: --fix changes files, and human approval cannot be verified for this tool. Ask the user to run the command with --fix in their own terminal.',
    );
  }
  const result = executeSyscall(syscall, syscallArgs);
  if (result.exitCode === 0) {
    return { content: [{ type: 'text', text: result.stdout || '' }] };
  }
  return {
    content: [{ type: 'text', text: `Error: ${result.stderr || ''}\n${result.stdout || ''}` }],
    isError: true,
  };
}

function executeLegacyDispatchDag(argsObj) {
  const payloadFile = argsObj && argsObj.payloadFile;
  if (!payloadFile || typeof payloadFile !== 'string') {
    throw new RpcError(-32602, 'Missing or invalid payloadFile argument');
  }
  let safePayloadPath;
  try {
    safePayloadPath = assertWithinRoot(process.cwd(), payloadFile);
  } catch (pathErr) {
    throw new RpcError(-32602, `Path security violation: ${pathErr.message}`);
  }
  const scriptPath = path.join(PACKAGE_AGENT_DIR, 'scripts', 'swarm_dispatcher.js');
  const result = spawnSync(
    process.execPath,
    [scriptPath, '--mode', 'dag', '--file', safePayloadPath],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      timeout: 120000,
      shell: false,
    },
  );
  return {
    content: [
      {
        type: 'text',
        text: result.stdout || (result.stderr ? `Error: ${result.stderr}` : 'Executed.'),
      },
    ],
  };
}

class McpServer {
  constructor(options = {}) {
    this._ownsStdin = !options.input;
    this._input = options.input || process.stdin;
    this._output = options.output || process.stdout;
    this.tools = [];
    this.rl = readline.createInterface({
      input: this._input,
      output: this._output,
      terminal: false,
    });
    this.rl.on('line', line => {
      if (line.length > 1048576) {
        this.sendError(
          null,
          -32600,
          'Payload Too Large: Maximum stdin frame size is 1MB (1048576 bytes).',
        );
        return;
      }
      if (!line.trim()) return;
      try {
        const req = JSON.parse(line);
        this.handleMessage(req);
      } catch (_err) {
        this.sendError(null, -32700, 'Parse error');
      }
    });
  }

  send(response) {
    this._output.write(JSON.stringify(response) + '\n');
  }

  sendError(id, code, message) {
    this.send({
      jsonrpc: '2.0',
      id: id ?? null,
      error: { code, message },
    });
  }

  handleMessage(req) {
    if (!req || typeof req !== 'object') {
      this.sendError(null, -32600, 'Invalid Request');
      return;
    }
    const syncSyscallTools = {
      tribunal_run_audit: 'run_audit',
      tribunal_security_scan: 'security_scan',
      tribunal_lint_runner: 'lint_runner',
      tribunal_schema_validator: 'schema_validator',
      tribunal_test_runner: 'test_runner',
      tribunal_dependency_analyzer: 'dependency_analyzer',
    };
    const toolName = req.method === 'tools/call' ? req.params?.name : null;
    if (
      toolName &&
      (Object.prototype.hasOwnProperty.call(syncSyscallTools, toolName) ||
        toolName === 'tribunal_dispatch_dag')
    ) {
      const isNotification = req.id === undefined || req.id === null;
      try {
        const argsObj = (req.params && req.params.arguments) || {};
        const result =
          toolName === 'tribunal_dispatch_dag'
            ? executeLegacyDispatchDag(argsObj)
            : executeLegacySyscall(syncSyscallTools[toolName], argsObj);
        if (!isNotification) {
          this.send({ jsonrpc: '2.0', id: req.id, result });
        }
      } catch (err) {
        if (!isNotification) {
          const code = err instanceof RpcError ? err.code : -32603;
          this.sendError(req.id, code, err && err.message ? err.message : 'Internal error');
        }
      }
      return;
    }
    processSingleRequest(req)
      .then(response => {
        if (response) this.send(response);
      })
      .catch(err => {
        this.sendError(req.id ?? null, -32603, err && err.message ? err.message : 'Internal error');
      });
  }

  close() {
    if (this.rl) {
      this.rl.close();
      this.rl = null;
    }
    if (this._ownsStdin && this._input && typeof this._input.pause === 'function') {
      this._input.pause();
      if (typeof this._input.unref === 'function') {
        this._input.unref();
      }
    }
  }
}

// Auto-start when executed directly as CLI script or non-module
if (require.main === module || (process.env.NODE_ENV !== 'test' && !module.parent)) {
  startServer();
}

module.exports = {
  McpServer,
  handleRequest,
  processSingleRequest,
  handleLineInput,
  stripBoilerplate,
  runTribunalAudit,
  getAgentDir,
  startServer,
  stopServer,
  ToolRepeatGuard,
  repeatGuard,
};
