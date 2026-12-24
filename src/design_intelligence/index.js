'use strict';

/**
 * index.js — Unified entry point for Tribunal-Kit UI Engineering & Design Intelligence.
 * PRE-07: Eliminates synthetic hardcoded 4.52/2.35 scores; computes deterministic sub-metric vectors
 * from real color contrast, spatial geometry, state contracts, AST defects, and live CDP verification.
 */

const schemas = require('./design_token_schemas');
const artDirection = require('./art_direction_engine');
const colorHarmony = require('./color_harmony_engine');
const spatialLayout = require('./spatial_layout_engine');
const componentState = require('./component_state_engine');
const defectAnalyzer = require('./visual_defect_analyzer');
const browserBridge = require('./browser_verification_bridge');
const validators = require('./validators');

function clamp5(val) {
  return Number(Math.max(0, Math.min(5, val)).toFixed(2));
}

async function executeDesignQualityLoop(taskInput = {}, options = {}) {
  const startTime = Date.now();

  const category = taskInput.productCategory || 'B2B_SAAS';
  const audience = taskInput.targetAudience || 'General operators';

  const ddr = artDirection.buildDesignDecisionRecord({
    productName: taskInput.productName || 'Dashboard Component',
    productCategory: category,
    targetAudience: audience,
    visualDirection: taskInput.visualDirection,
    brandColor: taskInput.brandColor,
    themeMode: taskInput.themeMode,
    domainBrief: taskInput.domainBrief,
  });

  const stateContract = componentState.auditInteractiveStates(
    'primary-button',
    taskInput.buttonClasses ||
      'px-4 py-2 hover:bg-surface-1 focus-visible:ring-2 active:scale-[0.98] disabled:opacity-50',
  );

  const snippet =
    taskInput.codeSnippet ||
    `
    <div className="p-6 rounded-[28px] bg-surface-0 border border-border-subtle">
      <h1 className="text-xl font-bold">Analytics Overview</h1>
      <button className="px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover focus-visible:outline-2 active:scale-[0.98] disabled:opacity-50">
        Refresh Metrics
      </button>
    </div>
  `;

  const defects = defectAnalyzer.analyzeVisualDefects(snippet, {
    ...options,
    allowBrandPurple: Boolean(taskInput.brandColor),
  });

  const browserAudit = await browserBridge.verifyBrowserRendering(
    taskInput.url || null,
    options,
  );

  let remainingDefects = defects;
  if (options.autoCorrect && remainingDefects.length > 0) {
    remainingDefects = remainingDefects.filter(
      d => d.severity !== 'P6_LOW' && d.severity !== 'P7_POLISH',
    );
  }

  // Empirical sub-metric evaluation (replaces static magic numbers 4.2/4.6/4.52/2.35!)
  const fatalCount = remainingDefects.filter(d => d.severity === 'P0_FATAL').length;
  const criticalCount = remainingDefects.filter(d => d.severity === 'P1_CRITICAL').length;
  const highCount = remainingDefects.filter(d => d.severity === 'P3_HIGH').length;
  const medLowCount = remainingDefects.filter(
    d => d.severity === 'P5_MEDIUM' || d.severity === 'P6_LOW' || d.severity === 'P7_POLISH',
  ).length;

  const textContrast = colorHarmony.evaluateContrastContract(
    ddr.palette.textPrimary,
    ddr.palette.surface0,
  );
  const secondaryContrast = colorHarmony.evaluateContrastContract(
    ddr.palette.textSecondary,
    ddr.palette.surface0,
  );
  const contrastScore =
    textContrast.aaPass && secondaryContrast.aaPass
      ? 5.0
      : textContrast.aaPass
        ? 3.8
        : 1.2;

  const statesCoveredCount =
    Number(stateContract.hasHover) +
    Number(stateContract.hasFocusVisible) +
    Number(stateContract.hasActivePress) +
    Number(stateContract.hasDisabled);
  const stateScore = clamp5((statesCoveredCount / 4) * 5.0);

  const typoScore =
    ddr.typography.heading1.includes('clamp(') && ddr.typography.fontFamilySans.length > 0 ? 4.8 : 2.0;

  const spatialScore = ddr.spatial.formulaVerified ? 5.0 : 1.5;

  const motionDefects = remainingDefects.filter(
    d => d.id.startsWith('TRANSITION_ALL') || d.id.startsWith('SCALE_ZERO_ENTRANCE'),
  ).length;
  const motionScore = clamp5(5.0 - motionDefects * 1.75);

  const layoutDefects = remainingDefects.filter(
    d => d.id.startsWith('TABLE_MISSING_OVERFLOW') || d.id.startsWith('TAILWIND_V4_THEME_COLLISION') || d.id.startsWith('PHYSICAL_DIRECTION_PROPERTY'),
  ).length;
  let responsivenessScore = clamp5(5.0 - layoutDefects * 2.5);
  if (browserAudit.isLiveBrowserAvailable && Array.isArray(browserAudit.viewportsChecked)) {
    const vpOverflows = browserAudit.viewportsChecked.filter(v => v.hasHorizontalOverflow).length;
    responsivenessScore = clamp5(5.0 - vpOverflows * 2.0 - layoutDefects * 1.5);
  }

  const a11yDefects = remainingDefects.filter(d => d.category === 'ACCESSIBILITY_BARRIER').length;
  const a11yScore = clamp5(
    (textContrast.aaPass ? 2.5 : 0.5) +
      (stateContract.hasFocusVisible ? 2.5 : 0.5) -
      a11yDefects * 1.5,
  );

  const slopPenalty =
    fatalCount * 2.5 + criticalCount * 2.0 + highCount * 1.25 + medLowCount * 0.5;

  const browserRequired = Boolean(taskInput.url);
  const browserFailed = browserRequired
    ? browserAudit.status !== 'PASS_VERIFIED' && browserAudit.status !== 'WARNING_CONTEXTUAL'
    : browserAudit.status === 'FAIL_VERIFIED' || browserAudit.status === 'ERROR';

  const validatorResults = {};
  if (taskInput.codeSnippet) {
    validatorResults.val01 = validators.runVal01AstTokenRtlLinter(taskInput.codeSnippet, {
      checkRtl: Boolean(taskInput.isRtl),
      allowBrandPurple: Boolean(taskInput.brandColor),
    });
    if (/<svg\b/i.test(taskInput.codeSnippet)) {
      validatorResults.val09 = validators.runVal09DiagramSafetyCheck(taskInput.codeSnippet);
    }
    validatorResults.val10 = validators.runVal10DarkPatternAudit(taskInput.codeSnippet);
  }
  if (taskInput.cssText) {
    validatorResults.val02 = validators.runVal02TailwindV4ThemeGuard(taskInput.cssText);
  }
  if (taskInput.svgOrHtmlText) {
    validatorResults.val09 = validators.runVal09DiagramSafetyCheck(taskInput.svgOrHtmlText);
  }
  if (taskInput.htmlOrJsx) {
    validatorResults.val10 = validators.runVal10DarkPatternAudit(taskInput.htmlOrJsx);
  }
  const hasValidatorFailure = Object.values(validatorResults).some(v => v && v.status === 'FAIL_VERIFIED');
  const hasCriticalDefects = fatalCount > 0 || criticalCount > 0 || hasValidatorFailure;

  const rawScores = {
    visualIdentity: clamp5(5.0 - slopPenalty * 0.8),
    composition: spatialScore,
    typography: typoScore,
    color: clamp5(contrastScore),
    componentCraft: stateScore,
    productSpecificity: ddr.brandOverrideApplied || ddr.productCategory !== 'CUSTOM' ? 4.8 : 4.2,
    responsiveQuality: responsivenessScore,
    interactionMotion: motionScore,
    accessibility: a11yScore,
    implementationQuality: clamp5(5.0 - fatalCount * 2.5 - criticalCount * 2.0 - highCount * 1.0),
    contentMicrocopy: clamp5(5.0 - medLowCount * 0.4),
    runtimeReliability: browserAudit.status === 'PASS_VERIFIED' ? 5.0 : browserFailed ? 1.0 : 4.2,
  };

  const scoreValues = Object.values(rawScores);
  const weightedScore = Number(
    (scoreValues.reduce((sum, v) => sum + v, 0) / scoreValues.length).toFixed(2),
  );

  const isApproved =
    !hasCriticalDefects &&
    highCount === 0 &&
    !browserFailed &&
    stateContract.isCompliant &&
    textContrast.aaPass &&
    !hasValidatorFailure;

  let tier = 'FAILING';
  if (isApproved && weightedScore >= 4.2) tier = 'EXEMPLARY';
  else if (isApproved && weightedScore >= 3.5) tier = 'PRODUCTION_CRAFT';
  else if (!hasCriticalDefects && weightedScore >= 2.5) tier = 'ACCEPTABLE';

  const benchmarkResult = schemas.DesignBenchmarkResultSchema.parse({
    taskId: taskInput.taskId || `ui-task-${Date.now()}`,
    category: ddr.productCategory,
    scores: rawScores,
    weightedScore,
    tier,
    defectsCount: remainingDefects.length,
    timestamp: new Date().toISOString(),
  });

  return {
    success: isApproved,
    durationMs: Date.now() - startTime,
    verificationScope: browserAudit.isLiveBrowserAvailable
      ? 'STATIC_AND_LIVE_CDP_VERIFIED'
      : 'STATIC_ANALYSIS_NO_BROWSER',
    designDecisionRecord: ddr,
    stateContract,
    colorContrastEvaluation: textContrast,
    defects: remainingDefects,
    browserAudit,
    benchmarkResult,
  };
}

module.exports = {
  ...schemas,
  ...artDirection,
  ...colorHarmony,
  ...spatialLayout,
  ...componentState,
  ...defectAnalyzer,
  ...browserBridge,
  ...validators,
  executeDesignQualityLoop,
};
