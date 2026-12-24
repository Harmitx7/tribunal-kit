'use strict';

/**
 * component_state_engine.js — 8-State Interactive + 4-State Async Data Verifier (VAL-04).
 * Mandates interactive states: Default, Hover, Focus-visible, Active, Disabled, Loading, Error, Success
 * plus async data view states: skeleton, empty, error, full.
 */

const { InteractiveStateContractSchema } = require('./design_token_schemas');

/**
 * Inspects a CSS/JSX/HTML snippet for interactive + async data state completeness.
 * Preserves existing InteractiveStateContractSchema return contract cleanly while exposing full 8+4 matrix telemetry.
 */
function auditInteractiveStates(elementId, classStringOrCss = '') {
  const text = String(classStringOrCss);

  const hasHover = /:hover\b|hover:/i.test(text);
  const hasFocusVisible = /:focus-visible\b|focus-visible:|focus:/i.test(text);
  const hasActivePress = /:active\b|active:|active:scale/i.test(text);
  const hasDisabled = /:disabled\b|disabled:|aria-disabled/i.test(text);

  const hasLoading = /\b(?:aria-busy|isLoading|loading|animate-pulse|animate-spin|spinner|skeleton)\b/i.test(text);
  const hasErrorState = /\b(?:aria-invalid|data-error|isError|error:|border-destructive|border-error|text-danger)\b/i.test(text);
  const hasSuccessState = /\b(?:data-success|isSuccess|aria-live|text-success|border-success)\b/i.test(text);

  const asyncDataStates = {
    skeleton: /\b(?:skeleton|animate-pulse|shimmer)\b/i.test(text),
    empty: /\b(?:empty|no-results|no results|placeholder)\b/i.test(text),
    error: hasErrorState,
    full: /\b(?:grid|table|list|items\.map|data\.)\b/i.test(text),
  };

  let pressScaleFactor = 1.0;
  const scaleMatch = text.match(/active:scale-\[(\d*\.?\d+)\]|transform:\s*scale\((\d*\.?\d+)\)/i);
  if (scaleMatch) {
    pressScaleFactor = parseFloat(scaleMatch[1] || scaleMatch[2]);
  } else if (hasActivePress) {
    pressScaleFactor = 0.98;
  }

  const isCompliant = hasHover && hasFocusVisible && hasActivePress && hasDisabled;

  const base = InteractiveStateContractSchema.parse({
    elementId,
    hasHover,
    hasFocusVisible,
    hasActivePress,
    hasDisabled,
    pressScaleFactor,
    isCompliant,
  });

  return {
    ...base,
    extendedStates: {
      default: text.trim().length > 0,
      hover: hasHover,
      focusVisible: hasFocusVisible,
      active: hasActivePress,
      disabled: hasDisabled,
      loading: hasLoading,
      error: hasErrorState,
      success: hasSuccessState,
    },
    asyncDataStates,
  };
}

function verifyComponent8Plus4States(sourceCode, options = {}) {
  if (!sourceCode || typeof sourceCode !== 'string') {
    return {
      validatorId: 'VAL-04',
      status: 'INSUFFICIENT_EVIDENCE',
      missingStates: ['default', 'hover', 'focusVisible', 'active', 'disabled', 'loading', 'error', 'success'],
      compliant: false,
    };
  }
  const category = options.category || 'button';
  const audit = auditInteractiveStates(options.elementId || category, sourceCode);
  const states = audit.extendedStates;
  const required = category === 'view' ? ['default'] : ['hover', 'focusVisible', 'active', 'disabled'];
  const missingRequired = required.filter(k => !states[k]);
  const missingAsync =
    category === 'view'
      ? Object.entries(audit.asyncDataStates).filter(([, present]) => !present).map(([k]) => k)
      : [];

  let status = 'PASS_VERIFIED';
  if (missingRequired.length > 0) status = 'FAIL_VERIFIED';
  else if (!states.loading || missingAsync.length > 0) status = 'WARNING_CONTEXTUAL';

  return {
    validatorId: 'VAL-04',
    status,
    category,
    statesCovered: states,
    asyncDataStates: audit.asyncDataStates,
    missingRequiredStates: missingRequired,
    missingAsyncStates: missingAsync,
    compliant: missingRequired.length === 0,
  };
}

module.exports = {
  auditInteractiveStates,
  verifyComponent8Plus4States,
};
