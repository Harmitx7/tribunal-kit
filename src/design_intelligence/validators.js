'use strict';

/**
 * validators.js — Unified 7-State Executable Design Intelligence Validators (VAL-01..VAL-12).
 * Every validator emits standardized resultState in:
 * ['PASS_VERIFIED', 'FAIL_VERIFIED', 'WARNING_CONTEXTUAL', 'NOT_APPLICABLE', 'BLOCKED', 'ERROR', 'INSUFFICIENT_EVIDENCE'].
 * Enforces anti-aesthetic-creep: only objective DOM/CSS/contrast/overflow/timing/graph invariants emit FAIL_VERIFIED.
 */

const { analyzeVisualDefects } = require('./visual_defect_analyzer');
const { evaluateContrastContract } = require('./color_harmony_engine');
const { verifyComponent8Plus4States } = require('./component_state_engine');
const { verifyBrowserRendering } = require('./browser_verification_bridge');
const { resolveTypedSkillGraph } = require('../execution/skill_graph_resolver');
const { countTokens } = require('../context/token_accounting');
const { stripBoilerplateLossless } = require('../context/markdown_section_parser');

const VALIDATOR_STATES = Object.freeze({
  PASS_VERIFIED: 'PASS_VERIFIED',
  FAIL_VERIFIED: 'FAIL_VERIFIED',
  WARNING_CONTEXTUAL: 'WARNING_CONTEXTUAL',
  NOT_APPLICABLE: 'NOT_APPLICABLE',
  BLOCKED: 'BLOCKED',
  ERROR: 'ERROR',
  INSUFFICIENT_EVIDENCE: 'INSUFFICIENT_EVIDENCE',
});

// VAL-01: AST / Token / RTL / IME Linter
function runVal01AstTokenRtlLinter(sourceCode, options = {}) {
  if (typeof sourceCode !== 'string' || !sourceCode.trim()) {
    return { validatorId: 'VAL-01', status: VALIDATOR_STATES.NOT_APPLICABLE, violations: [] };
  }
  const defects = analyzeVisualDefects(sourceCode, { ...options, checkRtl: options.checkRtl !== false });
  const hardFails = defects.filter(
    d => d.severity === 'P0_FATAL' || d.severity === 'P1_CRITICAL' || d.severity === 'P3_HIGH',
  );
  const warnings = defects.filter(d => !hardFails.includes(d));
  const status =
    hardFails.length > 0
      ? VALIDATOR_STATES.FAIL_VERIFIED
      : warnings.length > 0
        ? VALIDATOR_STATES.WARNING_CONTEXTUAL
        : VALIDATOR_STATES.PASS_VERIFIED;
  return {
    validatorId: 'VAL-01',
    status,
    hardCount: hardFails.length,
    warningCount: warnings.length,
    violations: defects,
  };
}

// VAL-02: Tailwind v4 @theme Namespace Guard
function runVal02TailwindV4ThemeGuard(cssText = '', options = {}) {
  if (!cssText || typeof cssText !== 'string') {
    return { validatorId: 'VAL-02', status: VALIDATOR_STATES.NOT_APPLICABLE, collisions: [] };
  }
  if (options.tailwindMajorVersion && Number(options.tailwindMajorVersion) < 4) {
    return {
      validatorId: 'VAL-02',
      status: VALIDATOR_STATES.NOT_APPLICABLE,
      reason: 'Project configured on Tailwind < v4',
      collisions: [],
    };
  }
  const collisions = [];
  const blockRx = /@theme\s*(?:inline|static)?\s*\{([\s\S]*?)\}/gi;
  let m;
  let hasThemeBlock = false;
  while ((m = blockRx.exec(cssText)) !== null) {
    hasThemeBlock = true;
    const baseLine = cssText.slice(0, m.index).split('\n').length;
    const lines = m[1].split('\n');
    for (let i = 0; i < lines.length; i++) {
      const prop = lines[i].match(/(--(?:spacing|text|ease)-[a-z0-9-]+)\s*:/i);
      if (prop) {
        collisions.push({
          token: prop[1],
          line: baseLine + i,
          hazard: 'Overwrites Tailwind v4 built-in utility namespace',
          remedy: 'Use custom token prefix outside --spacing-*/--text-*/--ease-* inside @theme',
        });
      }
    }
  }
  if (!hasThemeBlock) {
    return { validatorId: 'VAL-02', status: VALIDATOR_STATES.NOT_APPLICABLE, collisions: [] };
  }
  return {
    validatorId: 'VAL-02',
    status: collisions.length > 0 ? VALIDATOR_STATES.FAIL_VERIFIED : VALIDATOR_STATES.PASS_VERIFIED,
    collisions,
  };
}

// VAL-03: OKLCH -> sRGB Relative Luminance & 1.4.11 Suppression Check
function runVal03ContrastCheck(fgColor, bgColor, options = {}) {
  const res = evaluateContrastContract(fgColor, bgColor, options);
  return { validatorId: 'VAL-03', ...res };
}

// VAL-04: Component 8+4 State Matrix
function runVal04ComponentStateMatrix(sourceCode, options = {}) {
  return verifyComponent8Plus4States(sourceCode, options);
}

// VAL-05: Live Chromium Render Sloplint & Pixel Contrast
async function runVal05ChromiumRender(targetUrl, options = {}) {
  const res = await verifyBrowserRendering(targetUrl, { ...options, fullViewportSweep: options.fullViewportSweep !== false });
  return { validatorId: 'VAL-05', ...res };
}

// VAL-06: Redesign --before / --kept Semantic Diff Guard
function runVal06RedesignDiffGuard(beforeHtml, afterHtml, options = {}) {
  if (typeof beforeHtml !== 'string' || !beforeHtml.trim()) {
    return { validatorId: 'VAL-06', status: VALIDATOR_STATES.BLOCKED, reason: 'Missing before baseline HTML snapshot' };
  }
  if (typeof afterHtml !== 'string') {
    return { validatorId: 'VAL-06', status: VALIDATOR_STATES.ERROR, reason: 'Invalid after HTML snapshot' };
  }
  const waivers = new Set(Array.isArray(options.waivedSelectors) ? options.waivedSelectors : []);
  const extractAttr = (html, rx) => {
    const out = new Set();
    let m;
    while ((m = rx.exec(html)) !== null) out.add(m[1]);
    return out;
  };
  const beforeHrefs = extractAttr(beforeHtml, /<a\b[^>]*href=["']([^"']+)["']/gi);
  const afterHrefs = extractAttr(afterHtml, /<a\b[^>]*href=["']([^"']+)["']/gi);
  const beforeFields = extractAttr(beforeHtml, /<(?:input|select|textarea)\b[^>]*name=["']([^"']+)["']/gi);
  const afterFields = extractAttr(afterHtml, /<(?:input|select|textarea)\b[^>]*name=["']([^"']+)["']/gi);
  const beforeTestIds = extractAttr(beforeHtml, /data-testid=["']([^"']+)["']/gi);
  const afterTestIds = extractAttr(afterHtml, /data-testid=["']([^"']+)["']/gi);

  const droppedLinks = [...beforeHrefs].filter(h => !afterHrefs.has(h) && !waivers.has(h));
  const droppedFields = [...beforeFields].filter(f => !afterFields.has(f) && !waivers.has(f));
  const droppedTestIds = [...beforeTestIds].filter(t => !afterTestIds.has(t) && !waivers.has(t));

  const failed = droppedLinks.length > 0 || droppedFields.length > 0 || droppedTestIds.length > 0;
  return {
    validatorId: 'VAL-06',
    status: failed ? VALIDATOR_STATES.FAIL_VERIFIED : VALIDATOR_STATES.PASS_VERIFIED,
    droppedLinks,
    droppedFields,
    droppedTestIds,
    keptPass: !failed,
  };
}

// VAL-07: RTL Optical Geometry D1-D9 Verifier (CDP-powered or static dir/logical audit fallback)
async function runVal07RtlGeometry(targetUrl, options = {}) {
  const discovery = require('../browser/discovery');
  const { launchBrowser } = require('../browser/launcher');
  const { CdpClient, createNewTab, closeTab } = require('../browser/cdp');
  const { validateBrowserUrl } = require('../security/boundary');

  if (!targetUrl) {
    return { validatorId: 'VAL-07', status: VALIDATOR_STATES.NOT_APPLICABLE };
  }
  try {
    validateBrowserUrl(targetUrl, { allowLoopback: options.allowLoopback === true });
  } catch (err) {
    return { validatorId: 'VAL-07', status: VALIDATOR_STATES.BLOCKED, error: err.message };
  }
  const found = discovery.findBrowser();
  if (!found || !found.path) {
    return { validatorId: 'VAL-07', status: VALIDATOR_STATES.BLOCKED, reason: 'Chromium unavailable' };
  }
  let browser, tab, client;
  try {
    browser = await launchBrowser({ allowLoopback: options.allowLoopback === true });
    tab = await createNewTab(browser.port);
    client = new CdpClient();
    await client.connect(tab.webSocketDebuggerUrl);
    await client.initDomains();
    await client.navigate(targetUrl, {
      timeout: options.timeoutMs || 8000,
      allowLoopback: options.allowLoopback === true,
      allowPrivateNetwork: options.allowPrivateNetwork === true,
    });

    const rtlAudit = await client.evaluate(`(() => {
      const dir = document.documentElement.getAttribute('dir') || getComputedStyle(document.documentElement).direction;
      const bodyDir = getComputedStyle(document.body).direction;
      const overflowsRtl = document.documentElement.scrollWidth > window.innerWidth + 1;
      const headings = Array.from(document.querySelectorAll('h1, h2, p')).slice(0, 6).map(el => ({
        textAlign: getComputedStyle(el).textAlign,
        letterSpacing: getComputedStyle(el).letterSpacing,
        hasArabic: /[\\u0600-\\u06FF]/.test(el.textContent || '')
      }));
      const badArabicTracking = headings.filter(h => h.hasArabic && h.letterSpacing !== 'normal' && parseFloat(h.letterSpacing) > 0);
      return { dir, bodyDir, overflowsRtl, badArabicTrackingCount: badArabicTracking.length };
    })()`);

    const failed = rtlAudit.dir !== 'rtl' || rtlAudit.overflowsRtl || rtlAudit.badArabicTrackingCount > 0;
    return {
      validatorId: 'VAL-07',
      status: failed ? VALIDATOR_STATES.FAIL_VERIFIED : VALIDATOR_STATES.PASS_VERIFIED,
      rtlAudit,
    };
  } catch (err) {
    return { validatorId: 'VAL-07', status: VALIDATOR_STATES.BLOCKED, error: err.message };
  } finally {
    if (client) try { client.close(); } catch {}
    if (tab && browser) try { await closeTab(tab.id, browser.port); } catch {}
    if (browser) try { await browser.close(); } catch {}
  }
}

// VAL-08: CDP Compositor Layout Trace Verifier
async function runVal08CompositorTrace(targetUrl, options = {}) {
  const discovery = require('../browser/discovery');
  const { launchBrowser } = require('../browser/launcher');
  const { CdpClient, createNewTab, closeTab } = require('../browser/cdp');
  const { validateBrowserUrl } = require('../security/boundary');

  if (!targetUrl) return { validatorId: 'VAL-08', status: VALIDATOR_STATES.NOT_APPLICABLE };
  try {
    validateBrowserUrl(targetUrl, { allowLoopback: options.allowLoopback === true });
  } catch (err) {
    return { validatorId: 'VAL-08', status: VALIDATOR_STATES.BLOCKED, error: err.message };
  }
  if (!discovery.findBrowser()) {
    return { validatorId: 'VAL-08', status: VALIDATOR_STATES.BLOCKED, reason: 'Chromium unavailable' };
  }

  let browser, tab, client;
  try {
    browser = await launchBrowser({ allowLoopback: options.allowLoopback === true });
    tab = await createNewTab(browser.port);
    client = new CdpClient();
    await client.connect(tab.webSocketDebuggerUrl);
    await client.initDomains();
    await client.navigate(targetUrl, {
      timeout: options.timeoutMs || 8000,
      allowLoopback: options.allowLoopback === true,
      allowPrivateNetwork: options.allowPrivateNetwork === true,
    });
    await new Promise(r => setTimeout(r, 150));

    // Record animation window via CDP Tracing (devtools.timeline) while triggering class/hover transition
    const chunks = [];
    client.on('Tracing.dataCollected', params => {
      if (Array.isArray(params?.value)) chunks.push(...params.value);
    });
    const traceComplete = new Promise(resolve => {
      client.on('Tracing.tracingComplete', resolve);
      setTimeout(resolve, 2500);
    });

    await client.send('Tracing.start', { categories: 'devtools.timeline' });
    if (options.triggerScript) {
      await client.evaluate(options.triggerScript);
    } else {
      await client.evaluate(`(() => { const el = document.querySelector('[data-animate], button, .anim-target'); if (el) el.classList.add('active'); })()`);
    }
    await new Promise(r => setTimeout(r, 350));
    await client.send('Tracing.end');
    await traceComplete;

    const layoutEvents = chunks.filter(e => e.name === 'Layout' || e.name === 'UpdateLayoutTree');
    return {
      validatorId: 'VAL-08',
      status: layoutEvents.length > 0 ? VALIDATOR_STATES.FAIL_VERIFIED : VALIDATOR_STATES.PASS_VERIFIED,
      layoutEventCount: layoutEvents.length,
      totalTraceEvents: chunks.length,
    };
  } catch (err) {
    return { validatorId: 'VAL-08', status: VALIDATOR_STATES.BLOCKED, error: err.message };
  } finally {
    if (client) try { client.close(); } catch {}
    if (tab && browser) try { await closeTab(tab.id, browser.port); } catch {}
    if (browser) try { await browser.close(); } catch {}
  }
}

// VAL-09: Diagram Static JS Safety + Untrusted SVG Script Injection Check
function runVal09DiagramSafetyCheck(svgOrHtmlText = '', options = {}) {
  if (!svgOrHtmlText || typeof svgOrHtmlText !== 'string') {
    return { validatorId: 'VAL-09', status: VALIDATOR_STATES.NOT_APPLICABLE };
  }
  const unsafeSvg = /<script\b|javascript:|on(?:load|error|click)\s*=|innerHTML\s*=|<!ENTITY\b/i.test(svgOrHtmlText);
  const hasSvgOrCanvas = /<(?:svg|canvas)\b/i.test(svgOrHtmlText);
  if (!hasSvgOrCanvas) {
    return { validatorId: 'VAL-09', status: VALIDATOR_STATES.NOT_APPLICABLE, reason: 'No SVG/Canvas diagram found' };
  }
  const hasViewBox = /\bviewBox\s*=/.test(svgOrHtmlText);
  const staticSafetyPass = !unsafeSvg && hasViewBox;
  return {
    validatorId: 'VAL-09',
    status: unsafeSvg
      ? VALIDATOR_STATES.FAIL_VERIFIED
      : hasViewBox
        ? options.interactiveClaimed && !options.browserInkVerified
          ? VALIDATOR_STATES.WARNING_CONTEXTUAL
          : VALIDATOR_STATES.PASS_VERIFIED
        : VALIDATOR_STATES.WARNING_CONTEXTUAL,
    staticSafetyPass,
    unsafeScriptDetected: unsafeSvg,
    hasViewBox,
  };
}

// VAL-10: Ethical Dark-Pattern Check (Pricing / Checkout / Cancel Flows)
function runVal10DarkPatternAudit(htmlOrJsx = '') {
  if (!htmlOrJsx || typeof htmlOrJsx !== 'string') {
    return { validatorId: 'VAL-10', status: VALIDATOR_STATES.NOT_APPLICABLE, findings: [] };
  }
  const findings = [];
  if (/<input\b[^>]*type=["']checkbox["'][^>]*\bchecked\b/i.test(htmlOrJsx)) {
    findings.push({
      id: 'PRECHECKED_CONSENT_OR_ADDON',
      severity: 'FAIL_VERIFIED',
      message: 'Pre-checked checkbox detected; consent and paid add-ons must be explicit opt-in.',
    });
  }
  if (/(?:text-(?:\[?(?:8|9|10)px\]?|xs)|opacity-(?:25|30|40))[^<]{0,120}(?:cancel|decline|skip|no\s+thanks)/i.test(htmlOrJsx) || /<(?:button|a)\b[^>]*class=["'][^"']*(?:text-(?:\[?(?:8|9|10)px\]?|xs)|opacity-(?:25|30|40))[^"']*["'][^>]*>[\s\S]{0,80}(?:cancel|decline|skip|no\s+thanks)/i.test(htmlOrJsx)) {
    findings.push({
      id: 'ASYMMETRIC_CANCEL_PROMINENCE',
      severity: 'FAIL_VERIFIED',
      message: 'Low-visibility/subdued cancel control detected compared to primary accept button.',
    });
  }
  if (/\bno thanks,?\s*i (?:hate|prefer paying more|don't want to save|like wasting)/i.test(htmlOrJsx)) {
    findings.push({
      id: 'CONFIRMSHAMING_COPY',
      severity: 'WARNING_CONTEXTUAL',
      message: 'Manipulative confirmshaming decline wording detected.',
    });
  }
  const hasHardFail = findings.some(f => f.severity === 'FAIL_VERIFIED');
  return {
    validatorId: 'VAL-10',
    status: hasHardFail
      ? VALIDATOR_STATES.FAIL_VERIFIED
      : findings.length > 0
        ? VALIDATOR_STATES.WARNING_CONTEXTUAL
        : VALIDATOR_STATES.PASS_VERIFIED,
    findings,
    auditPass: !hasHardFail,
  };
}

// VAL-11: Skill Dependency DAG & Cycle Check
function runVal11SkillDagLint(requestedSkills = ['tribunal-frontend'], options = {}, repoRoot = process.cwd()) {
  if (!Array.isArray(requestedSkills) || requestedSkills.length === 0) {
    return {
      validatorId: 'VAL-11',
      status: VALIDATOR_STATES.INSUFFICIENT_EVIDENCE,
      reason: 'No requested skills supplied to VAL-11 skill DAG lint.',
      wrongTypeEdges: [],
      missingTargets: [],
      unresolvedSkills: [],
    };
  }
  const res = resolveTypedSkillGraph(requestedSkills, { ...options, failOnHardCycle: true }, repoRoot);
  const resolvedSet = new Set(res.resolvedSkills || []);
  const scopedWrongTypeEdges = (res.wrongTypeEdges || []).filter(e => resolvedSet.has(e.from));
  const hasUnresolved = (res.unresolvedSkills || []).length > 0;
  const hasMissing = (res.missingTargets || []).length > 0;
  const failed =
    res.status === 'CYCLE_DETECTED' ||
    res.status === 'BUDGET_EXCEEDED_MANDATORY' ||
    res.status === 'FAIL_VERIFIED' ||
    hasUnresolved ||
    hasMissing ||
    scopedWrongTypeEdges.length > 0;
  return {
    validatorId: 'VAL-11',
    status: failed ? VALIDATOR_STATES.FAIL_VERIFIED : VALIDATOR_STATES.PASS_VERIFIED,
    graphStatus: res.status,
    hardTarjanSccCount: res.graphInvariants?.hardTarjanSccCount ?? 0,
    complementaryDepth: res.complementaryTraversalDepth ?? 0,
    wrongTypeEdges: scopedWrongTypeEdges,
    unresolvedSkills: res.unresolvedSkills || [],
    missingTargets: res.missingTargets || [],
  };
}

// VAL-12: Design Intelligence Budget & Lossless MCP Check
function runVal12BudgetAndLosslessMcpCheck(skillMarkdown, options = {}) {
  if (!skillMarkdown || typeof skillMarkdown !== 'string') {
    return { validatorId: 'VAL-12', status: VALIDATOR_STATES.NOT_APPLICABLE };
  }
  const stripped = stripBoilerplateLossless(skillMarkdown);
  const droppedEdgeMatrix =
    skillMarkdown.includes('Edge-Case & Failure Mode Matrix') &&
    !stripped.includes('Edge-Case & Failure Mode Matrix');
  const tok = countTokens(stripped, { model: options.model || 'gpt-4o' });
  const overBudget = typeof options.maxTokens === 'number' && tok.tokens > options.maxTokens;
  return {
    validatorId: 'VAL-12',
    status:
      droppedEdgeMatrix || overBudget
        ? VALIDATOR_STATES.FAIL_VERIFIED
        : !tok.isExactNativeTokenizer
          ? VALIDATOR_STATES.WARNING_CONTEXTUAL
          : VALIDATOR_STATES.PASS_VERIFIED,
    droppedEdgeMatrix,
    estimatedTokens: tok.tokens,
    accuracy: tok.accuracy,
    uncertaintyBoundPct: tok.uncertaintyBoundPct,
  };
}

module.exports = {
  VALIDATOR_STATES,
  runVal01AstTokenRtlLinter,
  runVal02TailwindV4ThemeGuard,
  runVal03ContrastCheck,
  runVal04ComponentStateMatrix,
  runVal05ChromiumRender,
  runVal06RedesignDiffGuard,
  runVal07RtlGeometry,
  runVal08CompositorTrace,
  runVal09DiagramSafetyCheck,
  runVal10DarkPatternAudit,
  runVal11SkillDagLint,
  runVal12BudgetAndLosslessMcpCheck,
};
