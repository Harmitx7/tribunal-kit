'use strict';

/**
 * src/context/adaptive_profiles.js — Phase 6 Dynamic Context Profiles,
 * Composition Accounting & Stateful Progressive Expansion Helper.
 *
 * Used directly by the canonical `.agent/scripts/context_broker.js` and
 * `src/context/portable_exporter.js` (NOT a competing broker or parallel registry).
 *
 * All numeric profile ranges are PROVISIONAL ENGINEERING HYPOTHESES,
 * not empirically established optimal token budgets.
 */

const TOKEN_PROVENANCE = Object.freeze({
  EXACT_LOCAL_TOKENIZER: 'EXACT_LOCAL_TOKENIZER',
  PROVIDER_REPORTED_USAGE: 'PROVIDER_REPORTED_USAGE',
  HEURISTIC_ESTIMATE: 'HEURISTIC_ESTIMATE',
  HISTORICAL_UNREPRODUCED_MEASUREMENT: 'HISTORICAL_UNREPRODUCED_MEASUREMENT',
  UNAVAILABLE: 'UNAVAILABLE',
});

const CONTEXT_PROFILES = Object.freeze({
  micro: { name: 'micro', minTokens: 500, maxTokens: 800, defaultTarget: 750, maxEssentialSkills: 1, includeSupplementary: false, includeL3: false, label: 'PROVISIONAL_HYPOTHESIS' },
  compact: { name: 'compact', minTokens: 800, maxTokens: 1500, defaultTarget: 1350, maxEssentialSkills: 2, includeSupplementary: false, includeL3: false, label: 'PROVISIONAL_HYPOTHESIS' },
  standard: { name: 'standard', minTokens: 1500, maxTokens: 2500, defaultTarget: 2200, maxEssentialSkills: 3, includeSupplementary: true, includeL3: false, label: 'PROVISIONAL_HYPOTHESIS' },
  advanced: { name: 'advanced', minTokens: 2500, maxTokens: 4000, defaultTarget: 3500, maxEssentialSkills: 4, includeSupplementary: true, includeL3: true, label: 'PROVISIONAL_HYPOTHESIS' },
  expert: { name: 'expert', minTokens: 4000, maxTokens: 8000, defaultTarget: 6000, maxEssentialSkills: 6, includeSupplementary: true, includeL3: true, label: 'PROVISIONAL_HYPOTHESIS' },
  unrestricted: { name: 'unrestricted', minTokens: 0, maxTokens: null, defaultTarget: null, maxEssentialSkills: 12, includeSupplementary: true, includeL3: true, label: 'EXPLICIT_UNRESTRICTED' },
});

const EXPANSION_TRIGGER_SPECS = Object.freeze({
  validation_failure: {
    skills: ['ui-quality-gate-auditor', 'ui-component-state-engineer'],
    refs: [],
    reason: 'Functional validation failure detected; load quality-gate & state recovery rules.',
  },
  a11y_defect: {
    skills: ['ui-accessibility-engineer', 'web-accessibility-auditor'],
    refs: ['domains/frontend/accessibility-apg.md'],
    reason: 'Accessibility defect detected; load WCAG 2.2 AA & APG focus/ARIA guidance.',
  },
  responsive_defect: {
    skills: ['ui-responsive-engineer', 'ui-layout-and-composition-engineer'],
    refs: [],
    reason: 'Responsive layout/overflow defect detected; load fluid clamp, container query & media ratio rules.',
  },
  motion_complexity: {
    skills: ['accessible-animation', 'ui-interaction-motion-engineer'],
    refs: ['domains/motion/motion-performance.md'],
    reason: 'Complex interaction/motion detected; load compositor & reduced-motion invariants.',
  },
  multilingual_escalation: {
    skills: ['ui-multilingual-typography'],
    refs: ['domains/frontend/typography-multilingual-deep.md'],
    reason: 'RTL/bidi/CJK typography requirement encountered during execution.',
  },
  technical_diagram_escalation: {
    skills: ['ui-technical-illustration-engineer'],
    refs: ['domains/frontend/technical-illustration-geometry.md'],
    reason: 'Isometric/orthographic technical illustration requirement encountered.',
  },
  dataviz_escalation: {
    skills: ['ui-data-visualization-engineer'],
    refs: ['domains/frontend/data-visualization-integrity.md'],
    reason: 'Quantitative visualization honesty/CVD/fallback requirement encountered.',
  },
  conversion_ethics_escalation: {
    skills: ['ui-conversion-psychology'],
    refs: ['domains/frontend/conversion-ethics-and-experiments.md'],
    reason: 'Pricing/consent/cancellation ethics requirement encountered.',
  },
});

function estimateHeuristicTokens(text) {
  const s = String(text || '').replace(/\r\n/g, '\n');
  if (!s.length) return 0;
  return Math.ceil(s.length / 3.8);
}

/**
 * Selects a provisional adaptive context profile from task complexity signals,
 * preservation requirements, and optional explicit profile/budget override.
 */
function selectContextProfile(taskCtx = {}, options = {}) {
  const explicitProfile =
    typeof options.profile === 'string' && CONTEXT_PROFILES[options.profile.toLowerCase()]
      ? options.profile.toLowerCase()
      : null;
  if (explicitProfile) {
    const p = CONTEXT_PROFILES[explicitProfile];
    return {
      ...p,
      selectionReason: `EXPLICIT_PROFILE:${explicitProfile}`,
      complexityScore: null,
      provenance: 'PROVISIONAL_ENGINEERING_HYPOTHESIS',
    };
  }

  // Compute deterministic task complexity score from non-keyword intent signals
  let complexity = 1;
  if (taskCtx.isBrownfieldTask) complexity += 2;
  if (taskCtx.hasMultilingualOrRtl) complexity += 2;
  if (taskCtx.isTechnicalDiagramTask) complexity += 2;
  if (taskCtx.isDataVizTask) complexity += 2;
  if (taskCtx.isPricingCheckoutTask) complexity += 1;
  if (taskCtx.isStateHeavyUi) complexity += 1;
  if (taskCtx.hasExplicitMotionIntent) complexity += 1;
  if (taskCtx.hasReducedMotionReq) complexity += 1;
  if (taskCtx.preserveDesignSystem) complexity += 1;

  // Map complexity to provisional profile
  let chosen = 'standard';
  if (options.model === 'small' && complexity <= 2) chosen = 'compact';
  else if (complexity <= 1) chosen = 'compact';
  else if (complexity <= 3) chosen = 'standard';
  else if (complexity <= 5) chosen = 'advanced';
  else chosen = 'expert';

  // Cap target if caller provided an explicit positive numeric budget
  if (typeof options.maxTokenLimit === 'number' && Number.isFinite(options.maxTokenLimit) && options.maxTokenLimit > 0) {
    const cap = options.maxTokenLimit;
    if (cap <= 800) chosen = 'micro';
    else if (cap <= 1500) chosen = 'compact';
    else if (cap <= 2500) chosen = 'standard';
    else if (cap <= 4000) chosen = 'advanced';
    else if (cap <= 8000) chosen = 'expert';
    else chosen = 'unrestricted';
  }

  return {
    ...CONTEXT_PROFILES[chosen],
    selectionReason: `ADAPTIVE_COMPLEXITY_SCORE:${complexity}`,
    complexityScore: complexity,
    provenance: 'PROVISIONAL_ENGINEERING_HYPOTHESIS',
  };
}

/**
 * Ensures any balanced code fence state holds after assembling atomic sections.
 */
function ensureBalancedFences(md) {
  const lines = String(md || '').split(/\r?\n/);
  let open = null;
  for (const line of lines) {
    const m = line.match(/^[ ]{0,3}(`{3,})/);
    if (m) {
      if (!open) open = m[1];
      else if (m[1].length >= open.length) open = null;
    }
  }
  if (open) lines.push(open);
  return lines.join('\n');
}

/**
 * Computes transparent component-level token composition across a serialized context payload.
 */
function measureComposition(parts = {}) {
  const fields = {
    discovery_header_tokens: estimateHeuristicTokens(parts.discoveryHeader || ''),
    governance_tokens: estimateHeuristicTokens(parts.governance || ''),
    essential_skills_tokens: estimateHeuristicTokens(parts.essentialSkills || ''),
    supplementary_skills_tokens: estimateHeuristicTokens(parts.supplementarySkills || ''),
    available_inventory_tokens: estimateHeuristicTokens(parts.availableInventory || ''),
    l3_references_tokens: estimateHeuristicTokens(parts.l3References || ''),
    diagnostic_footer_tokens: estimateHeuristicTokens(parts.diagnosticFooter || ''),
    formatting_overhead_tokens: Math.max(
      0,
      estimateHeuristicTokens(parts.fullSerialized || '') -
        (estimateHeuristicTokens(parts.discoveryHeader || '') +
          estimateHeuristicTokens(parts.governance || '') +
          estimateHeuristicTokens(parts.essentialSkills || '') +
          estimateHeuristicTokens(parts.supplementarySkills || '') +
          estimateHeuristicTokens(parts.availableInventory || '') +
          estimateHeuristicTokens(parts.l3References || '') +
          estimateHeuristicTokens(parts.diagnosticFooter || '')),
    ),
  };
  const totalSerialized = estimateHeuristicTokens(parts.fullSerialized || '');
  return {
    ...fields,
    total_serialized_tokens: totalSerialized,
    token_provenance: TOKEN_PROVENANCE.HEURISTIC_ESTIMATE,
    exact_tokenizer_status: TOKEN_PROVENANCE.UNAVAILABLE,
  };
}

/**
 * Creates a mutable session state for progressive context expansion (prevents duplicate retrieval).
 */
function createExpansionState(initialSkills = [], initialRefs = []) {
  return {
    deliveredSkills: new Set(initialSkills.map(s => String(s).toLowerCase())),
    deliveredRefs: new Set(initialRefs.map(r => String(r).toLowerCase())),
    history: [],
  };
}

/**
 * Expands context incrementally on demand without duplicating already-delivered skills/references.
 */
function planExpansion(state, triggerKey) {
  const key = String(triggerKey || '').trim().toLowerCase();
  const spec = EXPANSION_TRIGGER_SPECS[key];
  if (!spec) {
    return { status: 'UNKNOWN_TRIGGER', trigger: key, newSkills: [], newRefs: [], skippedDuplicateSkills: [], skippedDuplicateRefs: [] };
  }
  const newSkills = [];
  const skippedDuplicateSkills = [];
  for (const s of spec.skills) {
    const k = s.toLowerCase();
    if (state.deliveredSkills.has(k)) skippedDuplicateSkills.push(s);
    else {
      newSkills.push(s);
      state.deliveredSkills.add(k);
    }
  }
  const newRefs = [];
  const skippedDuplicateRefs = [];
  for (const r of spec.refs) {
    const k = r.toLowerCase();
    if (state.deliveredRefs.has(k)) skippedDuplicateRefs.push(r);
    else {
      newRefs.push(r);
      state.deliveredRefs.add(k);
    }
  }
  const record = {
    trigger: key,
    reason: spec.reason,
    newSkills,
    newRefs,
    skippedDuplicateSkills,
    skippedDuplicateRefs,
    status: newSkills.length === 0 && newRefs.length === 0 ? 'ALREADY_DELIVERED_NOOP' : 'EXPANDED',
  };
  state.history.push(record);
  return record;
}

module.exports = {
  TOKEN_PROVENANCE,
  CONTEXT_PROFILES,
  EXPANSION_TRIGGER_SPECS,
  estimateHeuristicTokens,
  selectContextProfile,
  ensureBalancedFences,
  measureComposition,
  createExpansionState,
  planExpansion,
};
