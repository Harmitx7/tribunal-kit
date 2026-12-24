/**
 * tribunal-kit ESM entry point.
 *
 * This thin wrapper re-exports the CJS modules as ESM using createRequire.
 * The actual implementation remains in CommonJS (src/cli.js) to avoid
 * a full migration while providing ESM compatibility for modern bundlers.
 */

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const cli = require('../cli.js');
const logger = require('../utils/logger.js');
const helpers = require('../utils/helpers.js');
const activityApi = require('../activity/index.js');

// ── CLI Commands ─────────────────────────────────────────
export const main = cli.main;
export const cmdContextRank = cli.cmdContextRank;
export const cmdActivity = cli.cmdActivity;
export const cmdAdapt = cli.cmdAdapt;

// ── Logger Utilities ─────────────────────────────────────
export const C = logger.C;
export const colorize = logger.colorize;
export const c = logger.c;
export const bold = logger.bold;
export const setLogLevels = logger.setLogLevels;
export const log = logger.log;
export const ok = logger.ok;
export const warn = logger.warn;
export const err = logger.err;
export const dim = logger.dim;
export const dbg = logger.dbg;

// ── Helper Utilities ─────────────────────────────────────
export const runShellAsync = helpers.runShellAsync;
export const getKitAgent = helpers.getKitAgent;
export const banner = helpers.banner;
export const activity = activityApi;
export const ActivityTracker = activityApi.ActivityTracker;
export const renderMarkdown = activityApi.renderMarkdown;
export const deepClone = activityApi.deepClone;

// ── Activity Engine & Diagnostics Parity Exports ─────────
export const ACTIVITY_GLYPHS = activityApi.ACTIVITY_GLYPHS;
export const ACTIVITY_STATES = activityApi.ACTIVITY_STATES;
export const ACTIVITY_VERBS = activityApi.ACTIVITY_VERBS;
export const AGENT_SKILL_STATES = activityApi.AGENT_SKILL_STATES;
export const AGGREGATION_POLICIES = activityApi.AGGREGATION_POLICIES;
export const ANNOUNCEMENT_DECISIONS = activityApi.ANNOUNCEMENT_DECISIONS;
export const ANNOUNCEMENT_REASONS = activityApi.ANNOUNCEMENT_REASONS;
export const ASCII_GLYPHS = activityApi.ASCII_GLYPHS;
export const ActivityProgressError = activityApi.ActivityProgressError;
export const ActivityValidationError = activityApi.ActivityValidationError;
export const AnnouncementDeduplicator = activityApi.AnnouncementDeduplicator;
export const AnnouncementIntelligence = activityApi.AnnouncementIntelligence;
export const BASE_HOST_CAPABILITIES = activityApi.BASE_HOST_CAPABILITIES;
export const CORE_AGENT_REGISTRY = activityApi.CORE_AGENT_REGISTRY;
export const CRITICAL_EVENT_TYPES = activityApi.CRITICAL_EVENT_TYPES;
export const DEFAULT_EVENT_STATUS = activityApi.DEFAULT_EVENT_STATUS;
export const DETAIL_LEVELS = activityApi.DETAIL_LEVELS;
export const DiagnosticBuffer = activityApi.DiagnosticBuffer;
export const ENVIRONMENTS = activityApi.ENVIRONMENTS;
export const EVENT_GLYPHS = activityApi.EVENT_GLYPHS;
export const EVENT_TYPES = activityApi.EVENT_TYPES;
export const EVENT_VERBS = activityApi.EVENT_VERBS;
export const FAILURE_CATEGORIES = activityApi.FAILURE_CATEGORIES;
export const HOSTS = activityApi.HOSTS;
export const IllegalStateTransitionError = activityApi.IllegalStateTransitionError;
export const LIFECYCLE_STATES = activityApi.LIFECYCLE_STATES;
export const LIFECYCLE_TRANSITIONS = activityApi.LIFECYCLE_TRANSITIONS;
export const MarkdownRenderer = activityApi.MarkdownRenderer;
export const OperationDiagnosticRecord = activityApi.OperationDiagnosticRecord;
export const OperationRecord = activityApi.OperationRecord;
export const OperationRegistry = activityApi.OperationRegistry;
export const PRIORITY_LEVELS = activityApi.PRIORITY_LEVELS;
export const PROGRESS_STATES = activityApi.PROGRESS_STATES;
export const ParallelProgressAggregator = activityApi.ParallelProgressAggregator;
export const PlainTextRenderer = activityApi.PlainTextRenderer;
export const ProgressCalculator = activityApi.ProgressCalculator;
export const ProgressCoalescer = activityApi.ProgressCoalescer;
export const SCHEMA_VERSION = activityApi.SCHEMA_VERSION;
export const SECRET_PATTERNS = activityApi.SECRET_PATTERNS;
export const STATE_COLORS = activityApi.STATE_COLORS;
export const STATUSES = activityApi.STATUSES;
export const STATUS_TREATMENTS = activityApi.STATUS_TREATMENTS;
export const SkillAgentResolver = activityApi.SkillAgentResolver;
export const StaleEventError = activityApi.StaleEventError;
export const StallDetector = activityApi.StallDetector;
export const StructuredRenderer = activityApi.StructuredRenderer;
export const TERMINAL_STATES = activityApi.TERMINAL_STATES;
export const TOOL_STATES = activityApi.TOOL_STATES;
export const TelemetryError = activityApi.TelemetryError;
export const TerminalRenderer = activityApi.TerminalRenderer;
export const announceAgent = activityApi.announceAgent;
export const announceSkill = activityApi.announceSkill;
export const assertValidActivityEvent = activityApi.assertValidActivityEvent;
export const assertValidTransition = activityApi.assertValidTransition;
export const boundArray = activityApi.boundArray;
export const boundObject = activityApi.boundObject;
export const boundString = activityApi.boundString;
export const canTransition = activityApi.canTransition;
export const classifyFailure = activityApi.classifyFailure;
export const createActivityEvent = activityApi.createActivityEvent;
export const createEvent = activityApi.createEvent;
export const defaultAnnouncementIntelligence = activityApi.defaultAnnouncementIntelligence;
export const defaultDiagnosticBuffer = activityApi.defaultDiagnosticBuffer;
export const defaultRegistry = activityApi.defaultRegistry;
export const detectHost = activityApi.detectHost;
export const escapeHtmlTags = activityApi.escapeHtmlTags;
export const formatActivity = activityApi.formatActivity;
export const formatCompactPath = activityApi.formatCompactPath;
export const formatCompletionSummary = activityApi.formatCompletionSummary;
export const formatDisclosure = activityApi.formatDisclosure;
export const formatDuration = activityApi.formatDuration;
export const formatProgressBar = activityApi.formatProgressBar;
export const formatStagePipeline = activityApi.formatStagePipeline;
export const generateId = activityApi.generateId;
export const getDiagnosticReport = activityApi.getDiagnosticReport;
export const getDiagnostics = activityApi.getDiagnostics;
export const getEventPriority = activityApi.getEventPriority;
export const getHostCapabilities = activityApi.getHostCapabilities;
export const getLegalNextStates = activityApi.getLegalNextStates;
export const isTerminalState = activityApi.isTerminalState;
export const normalizeProgress = activityApi.normalizeProgress;
export const normalizeSummaryData = activityApi.normalizeSummaryData;
export const redactSecrets = activityApi.redactSecrets;
export const renderActivity = activityApi.renderActivity;
export const renderJson = activityApi.renderJson;
export const renderPlainText = activityApi.renderPlainText;
export const renderStructured = activityApi.renderStructured;
export const renderTerminal = activityApi.renderTerminal;
export const resolveDetailLevel = activityApi.resolveDetailLevel;
export const resolveEnvironment = activityApi.resolveEnvironment;
export const sanitizeActivityEvent = activityApi.sanitizeActivityEvent;
export const shouldDisplayEvent = activityApi.shouldDisplayEvent;
export const stripAnsi = activityApi.stripAnsi;
export const validateActivityEvent = activityApi.validateActivityEvent;

// Helper to wrap CommonJS requires in friendly error diagnostics
function loadCommand(modulePath, functionName, ...args) {
  try {
    const mod = require(modulePath);
    return mod[functionName](...args);
  } catch (loadErr) {
    throw new Error(
      `Tribunal ESM wrapper failed to load command '${functionName}' from '${modulePath}': ${loadErr.message}`,
    );
  }
}

// ── Lazy command loaders (imported on demand) ────────────
export async function cmdInit(flags, quiet) {
  return loadCommand('../commands/init.js', 'cmdInit', flags, quiet);
}

export async function cmdUpdate(flags) {
  return loadCommand('../commands/update.js', 'cmdUpdate', flags);
}

export function cmdStatus(flags, quiet) {
  return loadCommand('../commands/status.js', 'cmdStatus', flags, quiet);
}

export async function cmdLearn(flags, quiet) {
  return loadCommand('../commands/learn.js', 'cmdLearn', flags, quiet);
}

export async function cmdCase(flags, argv, quiet) {
  return loadCommand('../commands/case.js', 'cmdCase', flags, argv, quiet);
}

export function cmdHook(flags) {
  return loadCommand('../commands/hook.js', 'cmdHook', flags);
}

export async function cmdGraph(flags, quiet) {
  return loadCommand('../commands/graph.js', 'cmdGraph', flags, quiet);
}

export async function cmdMutate(flags, argv) {
  return loadCommand('../commands/mutate.js', 'cmdMutate', flags, argv);
}

export function cmdContext(flags, argv) {
  return loadCommand('../commands/context.js', 'cmdContext', flags, argv);
}

export async function cmdSync(flags = {}, quiet = false, processArgs = process.argv) {
  return loadCommand('../commands/sync.js', 'cmdSync', flags, quiet, processArgs);
}

export async function cmdAlign(flags, argv, quiet) {
  return loadCommand('../commands/align.js', 'cmdAlign', flags, argv, quiet);
}

export function alignText(text) {
  return loadCommand('../commands/align.js', 'alignText', text);
}

export async function cmdMarathon(flags, argv, quiet) {
  return loadCommand('../commands/marathon.js', 'cmdMarathon', flags, argv, quiet);
}

export async function cmdCompile(flags, quiet) {
  return loadCommand('../commands/compile.js', 'cmdCompile', flags, quiet);
}

export async function cmdMemory(flags, argv, quiet) {
  return loadCommand('../commands/memory.js', 'cmdMemory', flags, argv, quiet);
}

export function cmdUninstall(flags, quiet) {
  return loadCommand('../commands/uninstall.js', 'cmdUninstall', flags, quiet);
}

export async function generateIDEBridges(
  cwd,
  agentDest,
  dryRun = false,
  isMinimal = false,
  options = {},
) {
  return loadCommand(
    '../commands/init.js',
    'generateIDEBridges',
    cwd,
    agentDest,
    dryRun,
    isMinimal,
    options,
  );
}

export async function cmdGuardrail(flags, argv, quiet) {
  return loadCommand('../commands/guardrail.js', 'cmdGuardrail', flags, argv, quiet);
}

export async function cmdOptimizeSkill(flags, argv, quiet) {
  return loadCommand('../commands/optimize.js', 'cmdOptimizeSkill', flags, argv, quiet);
}

export function cmdMinimal(flags, quiet) {
  return loadCommand('../commands/minimal.js', 'cmdMinimal', flags, quiet);
}

export async function cmdValidate(flags, quiet = false) {
  return loadCommand('../commands/validate.js', 'cmdValidate', flags, quiet);
}

export function cmdMinContext(argv, quiet) {
  return loadCommand('../commands/native.js', 'cmdMinContext', argv, quiet);
}

export function cmdDagSchedule(argv, quiet) {
  return loadCommand('../commands/native.js', 'cmdDagSchedule', argv, quiet);
}

export function cmdContextCompress(argv, quiet) {
  return loadCommand('../commands/native.js', 'cmdContextCompress', argv, quiet);
}

export function cmdOptimizeStep(argv, quiet) {
  return loadCommand('../commands/native.js', 'cmdOptimizeStep', argv, quiet);
}

export async function cmdImpactTier(argv, quiet) {
  return loadCommand('../commands/native.js', 'cmdImpactTier', argv, quiet);
}

export async function cmdUnderstand(flags, argv, quiet) {
  return loadCommand('../commands/understand.js', 'cmdUnderstand', flags, argv, quiet);
}
export async function cmdAutopilot(argv) {
  return loadCommand('../commands/autopilot.js', 'cmdAutopilot', argv);
}

export async function cmdCockpit(flags, argv, quiet) {
  return loadCommand('../commands/cockpit.js', 'cmdCockpit', flags, argv, quiet);
}

export async function cmdMcp() {
  return loadCommand('../commands/mcp.js', 'cmdMcp');
}

export async function cmdArch(flags, argv, quiet) {
  return loadCommand('../commands/arch.js', 'cmdArch', flags, argv, quiet);
}

export async function cmdContract(flags, argv, quiet) {
  return loadCommand('../commands/contract.js', 'cmdContract', flags, argv, quiet);
}

export async function cmdSdd(flags, argv, quiet) {
  return loadCommand('../commands/sdd.js', 'cmdSdd', flags, argv, quiet);
}

export async function cmdSystem1(flags, argv, quiet) {
  return loadCommand('../commands/system1.js', 'cmdSystem1', flags, argv, quiet);
}

export async function cmdReview(flags, argv, quiet) {
  return loadCommand('../commands/review.js', 'cmdReview', flags, argv, quiet);
}

export async function cmdBrowse(flags, argv, quiet) {
  return loadCommand('../commands/browse.js', 'cmdBrowse', flags, argv, quiet);
}

export async function cmdAuditWeb(flags, argv, quiet) {
  return loadCommand('../commands/audit-web.js', 'cmdAuditWeb', flags, argv, quiet);
}

export async function cmdCompareWeb(flags, argv, quiet) {
  return loadCommand('../commands/compare-web.js', 'cmdCompareWeb', flags, argv, quiet);
}

export async function cmdDeconstruct(flags, argv, quiet) {
  return loadCommand('../commands/deconstruct.js', 'cmdDeconstruct', flags, argv, quiet);
}

export async function cmdHeal(flags, argv, quiet) {
  return loadCommand('../commands/heal.js', 'cmdHeal', flags, argv, quiet);
}

export function cmdSkillIntel(flags, argv, quiet) {
  return loadCommand('../commands/skill-intelligence.js', 'cmdSkillIntel', flags, argv, quiet);
}

export async function cmdEvalOpt(flags, argv, quiet) {
  return loadCommand('../commands/evalopt.js', 'cmdEvalOpt', flags, argv, quiet);
}

export async function cmdEvolve(flags, argv, quiet) {
  return loadCommand('../commands/evolve.js', 'cmdEvolve', flags, argv, quiet);
}

export async function cmdRsi(flags, argv, quiet) {
  return loadCommand('../commands/rsi.js', 'cmdRsi', flags, argv, quiet);
}
