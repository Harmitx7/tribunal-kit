'use strict';

/**
 * index.js — System-1 Capability Suite for Tribunal Kit
 * =======================================================
 * Unified export interface for all five System-1 capability layers:
 *
 * 1. Evidence Intelligence (`evidence_engine.js`)
 * 2. Cross-Capability Decision Engine (`decision_engine.js`)
 * 3. Adaptive Reviewer Orchestration (`reviewer_orchestrator.js`)
 * 4. Self-Evolution Pipeline (`evolution_pipeline.js`)
 * 5. Browser / Interaction Intelligence (`browser_intelligence.js`)
 * 6. Decision Plan (`decision_plan.js`)
 * + Laya Local ONNX Provider (`provider.js`)
 */

const { System1Provider, getLayaDir, getConfigPath } = require('./provider');
const {
  collectAndRankEvidence,
  extractChangedSymbols,
  extractBoundedSnippet,
  redactSecrets,
  TYPE_PRIORITY,
  SECURITY_BOUNDARIES,
} = require('./evidence_engine');
const {
  evaluateDecision,
  planAutopilot,
  resolveMonotonicImpactTier,
  HIGH_RISK_PATTERNS,
  HIGH_RISK_EXTENSIONS,
  TIER_NAMES,
  ROUTING_NAMES,
} = require('./decision_engine');
const {
  buildDecisionPlan,
  buildDecisionPlanAsync,
  classifyLayaTierAsync,
  validateDecisionPlan,
} = require('./decision_plan');
const { dynamicReviewerSelection } = require('./reviewer_selection');
const { progressiveContextExpansion } = require('./progressive_context');
const { executeWithEvidenceRequests, resolveEvidenceRequests } = require('./evidence_resolver');
const { evaluateConfidence, executeWithConfidenceEscalation } = require('./confidence_evaluator');
const {
  orchestrateReviewers,
  detectRequiredDomains,
  REVIEWER_CATALOG,
} = require('./reviewer_orchestrator');
const {
  createCandidateFromOutcome,
  validateCandidateAgainstCorpus,
  buildCandidateApprovalPayload,
  approveCandidate,
  promoteCandidate,
  rollbackCandidate,
  saveCandidate,
  loadCandidate,
  loadAllCandidates,
  getActiveEvolutionsPath,
  acquireEvolutionLock,
  releaseEvolutionLock,
  writeFileSyncAtomic,
  VALID_SOURCES,
  CANDIDATE_STATES,
} = require('./evolution_pipeline');
const { evaluateBrowserRequirement, extractAffectedRoutes } = require('./browser_intelligence');

module.exports = {
  // Provider
  System1Provider,
  getLayaDir,
  getConfigPath,

  // Capability 1: Evidence Intelligence
  collectAndRankEvidence,
  extractChangedSymbols,
  extractBoundedSnippet,
  redactSecrets,
  TYPE_PRIORITY,
  SECURITY_BOUNDARIES,

  // Capability 2: Decision Engine
  evaluateDecision,
  planAutopilot,
  collectWorkspaceEvidence(root, targets, topology) {
    return require('../autopilot/workspace_evidence').collectWorkspaceEvidence(
      root,
      targets,
      topology,
    );
  },
  resolveMonotonicImpactTier,
  HIGH_RISK_PATTERNS,
  HIGH_RISK_EXTENSIONS,
  TIER_NAMES,
  ROUTING_NAMES,

  // Capability 2.1: Decision Plan
  buildDecisionPlan,
  buildDecisionPlanAsync,
  classifyLayaTierAsync,
  validateDecisionPlan,

  // Capability 2.2: Dynamic Reviewer Selection
  dynamicReviewerSelection,

  // Capability 2.3: Progressive Context Expansion
  progressiveContextExpansion,

  // Capability 2.4: Evidence Requests
  executeWithEvidenceRequests,
  resolveEvidenceRequests,

  // Capability 2.5: Confidence Evaluation
  evaluateConfidence,
  executeWithConfidenceEscalation,

  // Capability 3: Reviewer Orchestration
  orchestrateReviewers,
  detectRequiredDomains,
  REVIEWER_CATALOG,

  // Capability 4: Self-Evolution
  createCandidateFromOutcome,
  validateCandidateAgainstCorpus,
  buildCandidateApprovalPayload,
  approveCandidate,
  promoteCandidate,
  rollbackCandidate,
  saveCandidate,
  loadCandidate,
  loadAllCandidates,
  getActiveEvolutionsPath,
  acquireEvolutionLock,
  releaseEvolutionLock,
  writeFileSyncAtomic,
  VALID_SOURCES,
  CANDIDATE_STATES,

  // Capability 5: Browser Intelligence
  evaluateBrowserRequirement,
  extractAffectedRoutes,
};
