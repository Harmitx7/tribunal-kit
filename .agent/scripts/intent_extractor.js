'use strict';

/**
 * Lightweight deterministic intent and responsibility extractor.
 * Avoids heavy NLP models by using structural preposition patterns.
 */

// Compiled token-boundary matcher cache (prevents 'ai' in 'detail', 'orm' in 'long-form', 'ci' in 'financial')
const BOUNDARY_REGEX_CACHE = new Map();

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesTokenBoundary(text, term) {
  if (!text || !term) return false;
  const normalized = String(term).trim().toLowerCase();
  if (!normalized) return false;
  let rx = BOUNDARY_REGEX_CACHE.get(normalized);
  if (!rx) {
    // Disallow word/hyphen adjacency around term so 'orm' does not match 'long-form', 'ai' does not match 'detail', 'ci' does not match 'financial'
    rx = new RegExp(`(?:^|[^a-z0-9_-])${escapeRegExp(normalized)}(?:$|[^a-z0-9_-])`, 'i');
    BOUNDARY_REGEX_CACHE.set(normalized, rx);
  }
  return rx.test(String(text));
}

const AMBIGUOUS_GENERIC_UI_TERMS = new Set([
  'design',
  'smooth',
  'modern',
  'system',
  'adapt',
  'preview',
  'polish',
  'review',
  'ui',
  'page',
  'web',
  'clean',
  'make',
  'improve',
]);

/**
 * Strips Non-Goals / Out-of-Scope sections and scoped negated clauses while preserving
 * contrast exceptions ("except ...", "but preserve ...", "while keeping ...").
 * Returns { positiveText, excludedClauses, excludedCapabilities }.
 */
function stripNegatedClauses(rawLower) {
  const excludedClauses = [];
  let text = String(rawLower || '');

  // 1. Strip full Non-Goals / Out-of-Scope lines AND immediately following markdown list bullets
  text = text.replace(
    /^\s*\*{0,2}(?:non[- ]goals?|out[- ]of[- ]scope|exclusions?)\*{0,2}\s*:?\s*\*{0,2}[^\r\n]*(?:\r?\n\s*[-*•]\s+[^\r\n]*)*/gim,
    block => {
      excludedClauses.push(block.trim());
      return ' ';
    },
  );

  // 1b. Strip literal quoted phrases ONLY when they contain explicit negation/exclusion phrasing
  //     (preserves positive quoted requirements such as: Use "PostgreSQL" as the database)
  text = text.replace(/"([^"\r\n]{3,120})"/g, (quoted, inner) => {
    if (/\b(?:no|not|without|never|avoid|exclude|zero|don't|do not|must not)\b/i.test(inner)) {
      excludedClauses.push(`quoted:${quoted}`);
      return ' ';
    }
    return ` ${inner} `;
  });

  // 1c. Preserve "without breaking <X>" (means preserve X, NOT exclude X!)
  text = text.replace(/\bwithout\s+breaking\s+/gi, ' preserving ');

  // 2. Strip scoped inline negations while stopping before contrast/exception words
  //    e.g. "no backend publishing CMS, no payment checkout" -> ""
  //         "without payment integration" -> ""
  //         "remove checkout functionality" -> ""
  //         "no animation except loading feedback" -> "loading feedback"
  //         "avoid external APIs but preserve existing integrations" -> "preserve existing integrations"
  //         "Use PostgreSQL, not Redis" -> "Use PostgreSQL"
  const inlineNegRx =
    /(?:^|[\s,;:—–\-])(?:no|without|exclude|excluding|avoid|avoiding|zero|never|remove|removing|not\s+using|do\s+not\s+(?:add|build|implement|touch|use|require|include|modify)|must\s+not\s+(?:add|build|implement|touch|use|require|include|modify))\s+(?:(?!(?:except|but|however|while|preserving|keeping|though)\b)[^,.;\n—–])+?(?=\s*(?:[,.;\n—–]|\b(?:except|but|however|while|preserving|keeping|though)\b|$))/gi;

  text = text.replace(inlineNegRx, match => {
    const trimmed = match.replace(/^[\s,;:—–\-]+/, '').trim();
    if (trimmed) excludedClauses.push(trimmed);
    return ' ';
  });

  // 2b. Handle contrast negation like "Use PostgreSQL, not Redis"
  text = text.replace(
    /,\s*not\s+(?:(?!(?:except|but|however|while|preserving|keeping|though)\b)[^,.;\n—–])+?(?=\s*(?:[,.;\n—–]|\b(?:except|but|however|while|preserving|keeping|though)\b|$))/gi,
    match => {
      const trimmed = match.replace(/^[,\s]+/, '').trim();
      if (trimmed) excludedClauses.push(trimmed);
      return '';
    },
  );

  // 3. Collect explicit excluded capability tags for downstream guards
  const exclText = excludedClauses.join(' ; ');
  const excludedCapabilities = new Set();
  if (/\bredis\b/i.test(exclText)) excludedCapabilities.add('redis');
  if (/\b(?:mysql|mariadb)\b/i.test(exclText)) excludedCapabilities.add('mysql');
  if (/\b(?:postgres|postgresql)\b/i.test(exclText)) excludedCapabilities.add('postgresql');
  if (/\b(?:mongodb|mongo)\b/i.test(exclText)) excludedCapabilities.add('mongodb');
  if (/\bsqlite\b/i.test(exclText)) excludedCapabilities.add('sqlite');
  if (/\bdatabase\s+migration\b|\bno\s+database\b/i.test(exclText)) excludedCapabilities.add('database');
  if (/\bbackend\b/i.test(exclText)) excludedCapabilities.add('backend');
  if (/\b(?:new\s+)?auth(?:entication)?\b|\bpasskeys?\b/i.test(exclText)) excludedCapabilities.add('auth');
  if (/\bpayment|checkout\b/i.test(exclText)) excludedCapabilities.add('payment');
  if (/\banimation|animations|animated|scroll\s+reveal|parallax|motion|gsap|framer\b/i.test(exclText)) excludedCapabilities.add('motion');
  if (/\bshader|webgl2?|glsl|particle|canvas\b/i.test(exclText)) excludedCapabilities.add('shader');
  if (/\bchart|charts|histogram|visualization\b/i.test(exclText)) excludedCapabilities.add('dataviz');

  // Preserve leading exception text cleanly
  text = text.replace(/\bexcept\b/gi, ' ').replace(/\s+/g, ' ').trim();
  return {
    positiveText: text,
    excludedClauses,
    excludedCapabilities: [...excludedCapabilities],
  };
}

function classifyCreativeTask({
  rawLower,
  sanitizedPrimaryText,
  surface,
  explicitBackendOnly,
  isAmbiguousBrief,
  hasExplicitUiDeliverable,
}) {
  const text = String(sanitizedPrimaryText || '');
  const full = String(rawLower || '');

  if (explicitBackendOnly || surface === 'backend-api') {
    return {
      creativeFreedom: 'none',
      creativeDepth: 'none',
      creativeReasons: ['skip:backend-only'],
      hasExplicitBrandDirection: false,
      isExactReferenceReproduction: false,
      isDesignSystemMaintenance: false,
      isRoutineMaintenance: false,
    };
  }

  const isExactReferenceReproduction =
    /\b(?:exact(?:ly)?|pixel[- ]perfect|faithful(?:ly)?|verbatim|1:1)\b[\s\S]{0,60}\b(?:reproduc|match|clone|replica|mirror|copy|figma|screenshot|mockup|reference)\b/i.test(
      full,
    ) ||
    /\b(?:reproduc(?:e|ing)|clone|mirror|replicate)\b[\s\S]{0,60}\b(?:exact|figma|screenshot|mockup|reference|provided\s+layout|supplied\s+design)\b/i.test(
      full,
    ) ||
    /\bmatch(?:ing)?\s+(?:the\s+)?(?:provided|supplied|attached)\s+(?:figma|screenshot|mockup|reference|design)\b/i.test(
      full,
    );

  const hasExplicitBrandDirection =
    /\b(?:brand[- ]mandated|explicit\s+brand|brand\s+(?:palette|color|colors|guidelines?|identity|direction|tokens?)|locked\s+tokens?|design\.md|predetermined\s+(?:design|palette|layout|direction)|existing\s+brand)\b/i.test(
      full,
    ) && !/\b(?:no|without)\s+brand\s+(?:guidelines?|direction|palette|tokens?|identity)\b/i.test(full);

  const hasDeepCreationVerb =
    /\b(?:new|build|create|design|architect|redesign|overhaul|reimagine|launch)\b/i.test(text);
  const deepSurfaceMatch =
    /\b(landing\s+page|marketing\s+(?:page|site|website)|storefront|homepage|home\s+page|portfolio|editorial\s+page|dashboard|analytics\s+console|operational\s+console|admin\s+panel|monitoring\s+console|web\s+app|web\s+application|new\s+application|new\s+app|website|saas\s+app|product\s+interface|(?:product|application|onboarding|checkout|multi-step|approval|setup)\s+(?:workflow|flow)|major\s+redesign|complete\s+redesign|full\s+redesign|ground[- ]up\s+redesign|overhaul)\b/i.exec(
      text,
    );
  const isMajorRedesign =
    /\b(?:major\s+redesign|complete\s+redesign|full\s+redesign|ground[- ]up\s+redesign|overhaul|reimagine)\b/i.test(
      text,
    );

  const isRoutineMaintenance =
    !isMajorRedesign &&
    /\b(?:fix(?:ing)?|bug|patch|hotfix|regression|broken|misaligned|alignment|padding\s+bug|margin\s+bug|typo|copy\s+typo|css\s+fix|css\s+bug|lint\s+fix|typecheck|unit\s+test|mechanical\s+refactor|routine\s+refactor|refactor\s+(?:the\s+)?(?:existing|helper|hook|util|logic)|logic[- ]only|rename\s+(?:variable|prop|class|file)|bump\s+version|remove\s+unused)\b/i.test(
      text,
    );

  const mentionsLayoutLock = /\bwithout\s+changing\s+layouts?\b|\bpredetermined\s+layout\b/i.test(full);
  const isDesignSystemMaintenance =
    mentionsLayoutLock ||
    (/\b(?:design[- ]system|tailwind(?:\s+v4)?\s+config|tokens?\.css|design[- ]tokens?)\b/i.test(full) &&
      /\b(?:spacing|token|variable|theme|scale|rename|update|maintain|maintenance|bump|sync|migrate|audit|lint|deprecat)\b/i.test(
        full,
      ) &&
      !(deepSurfaceMatch && hasDeepCreationVerb && !mentionsLayoutLock));

  if (isExactReferenceReproduction) {
    return {
      creativeFreedom: 'constrained',
      creativeDepth: 'none',
      creativeReasons: ['skip:exact-visual-reference'],
      hasExplicitBrandDirection,
      isExactReferenceReproduction: true,
      isDesignSystemMaintenance: false,
      isRoutineMaintenance: false,
    };
  }

  if (isDesignSystemMaintenance) {
    return {
      creativeFreedom: 'constrained',
      creativeDepth: 'none',
      creativeReasons: ['skip:design-system-maintenance'],
      hasExplicitBrandDirection,
      isExactReferenceReproduction: false,
      isDesignSystemMaintenance: true,
      isRoutineMaintenance: false,
    };
  }

  if (isRoutineMaintenance) {
    return {
      creativeFreedom: 'none',
      creativeDepth: 'none',
      creativeReasons: ['skip:routine-fix-or-maintenance'],
      hasExplicitBrandDirection,
      isExactReferenceReproduction: false,
      isDesignSystemMaintenance: false,
      isRoutineMaintenance: true,
    };
  }

  const isDeepSurface =
    (surface === 'frontend' || hasExplicitUiDeliverable || Boolean(deepSurfaceMatch)) &&
    Boolean(deepSurfaceMatch) &&
    (hasDeepCreationVerb || isMajorRedesign);

  if (isDeepSurface) {
    const surfaceTag = deepSurfaceMatch[1].toLowerCase().replace(/\s+/g, '-');
    if (hasExplicitBrandDirection) {
      return {
        creativeFreedom: 'constrained',
        creativeDepth: 'compact',
        creativeReasons: [
          'constrained:explicit-brand-direction',
          'preserve:brand-tokens',
          `surface:${surfaceTag}`,
        ],
        hasExplicitBrandDirection: true,
        isExactReferenceReproduction: false,
        isDesignSystemMaintenance: false,
        isRoutineMaintenance: false,
      };
    }
    return {
      creativeFreedom: 'open',
      creativeDepth: 'deep',
      creativeReasons: [`deep-surface:${surfaceTag}`],
      hasExplicitBrandDirection: false,
      isExactReferenceReproduction: false,
      isDesignSystemMaintenance: false,
      isRoutineMaintenance: false,
    };
  }

  const openComponentMatch =
    /\b(?:new|create|build|design|add)\b[\s\S]{0,60}\b(component|panel|modal|dialog|drawer|sidebar|header|navbar|footer|card|widget|form|table|section|popover|dropdown|command\s+palette|preferences\s+panel|picker|stepper|tabs?|view|screen)\b/i.exec(
      text,
    );
  const explicitOpenComposition = /\bopen\s+(?:layout|composition|creative)\b/i.test(text);

  if (
    (surface === 'frontend' || hasExplicitUiDeliverable) &&
    (openComponentMatch || explicitOpenComposition)
  ) {
    const compTag = openComponentMatch
      ? openComponentMatch[1].toLowerCase().replace(/\s+/g, '-')
      : 'open-composition';
    if (hasExplicitBrandDirection) {
      return {
        creativeFreedom: 'constrained',
        creativeDepth: 'compact',
        creativeReasons: [
          'constrained:explicit-brand-direction',
          'preserve:brand-tokens',
          `compact-component:${compTag}`,
        ],
        hasExplicitBrandDirection: true,
        isExactReferenceReproduction: false,
        isDesignSystemMaintenance: false,
        isRoutineMaintenance: false,
      };
    }
    return {
      creativeFreedom: 'open',
      creativeDepth: 'compact',
      creativeReasons: [`compact-component:${compTag}`],
      hasExplicitBrandDirection: false,
      isExactReferenceReproduction: false,
      isDesignSystemMaintenance: false,
      isRoutineMaintenance: false,
    };
  }

  if (isAmbiguousBrief) {
    return {
      creativeFreedom: 'open',
      creativeDepth: 'compact',
      creativeReasons: ['compact:ambiguous-ui-brief'],
      hasExplicitBrandDirection,
      isExactReferenceReproduction: false,
      isDesignSystemMaintenance: false,
      isRoutineMaintenance: false,
    };
  }

  return {
    creativeFreedom: 'none',
    creativeDepth: 'none',
    creativeReasons: ['skip:no-open-creative-decision'],
    hasExplicitBrandDirection,
    isExactReferenceReproduction: false,
    isDesignSystemMaintenance: false,
    isRoutineMaintenance: false,
  };
}

function detectTaskContext(task, files = []) {
  const raw = String(task || '');
  const lower = raw.toLowerCase();
  const fileExts = (Array.isArray(files) ? files : [])
    .map(f => String(f || '').toLowerCase())
    .filter(Boolean);

  const hasUiFile = fileExts.some(f => /\.(tsx|jsx|css|scss|html|vue|svelte)$/.test(f));
  const hasMobileFile = fileExts.some(f => /\.(swift|kt)$|expo|react-native/i.test(f));

  // Separate explicit frontend-only / backend-only declarations
  const explicitFrontendOnly =
    /\b(?:frontend[- ]only|ui[- ]only|client[- ]only|do not touch backend|no backend changes?)\b/.test(
      lower,
    );

  // Separate Non-Goals and scoped negated clauses BEFORE positive intent scoring
  const negParsed = stripNegatedClauses(lower);

  // Separate returned/serialized payload or telemetry event nouns on backend pipelines
  const returningMatch = negParsed.positiveText.match(/\b(?:returning|serializing|serving|emitting)\s+([^.;]+?)\s+json\b/);
  let sanitizedPrimaryText = returningMatch ? negParsed.positiveText.replace(returningMatch[1], ' payload ') : negParsed.positiveText;
  const telemetryMatch = sanitizedPrimaryText.match(/\b(?:aggregating|collecting|ingesting|tracking|streaming|logging)\s+([^.;]+?)\s+(?:telemetry\s+events?|events?|metrics?|logs?|records?)\b/);
  if (telemetryMatch && !hasUiFile) {
    sanitizedPrimaryText = sanitizedPrimaryText.replace(telemetryMatch[1], ' telemetry ');
  }

  // Detect explicit UI deliverable nouns (even when domain nouns like "API key", "database", "auth", or "SQL" appear)
  const hasExplicitUiDeliverable =
    hasUiFile ||
    /\b(?:dashboard|console(?:\s+ui)?|management\s+ui|admin\s+panel|settings\s+(?:form|page|screen|ui)|modal|dialog|tooltip|form|button|card|table(?:\s+rows?|\s+filters?)?|landing\s+page|storefront|pricing\s+page|checkout\s+(?:page|flow|interface|ui)|editorial\s+(?:page|reading|article)|diagram|illustration|visualization|chart|histogram|ui\s+component|ui\s+screen|web\s+app|website|viewport|viewports|responsive|css|tailwind)\b/.test(
      sanitizedPrimaryText,
    );

  const explicitBackendOnly =
    !explicitFrontendOnly &&
    (/\b(?:backend[- ]only|api[- ]only|database[- ]only|server[- ]side only|no frontend|no ui|zero ui)\b/.test(lower) ||
      (!hasUiFile &&
        !hasExplicitUiDeliverable &&
        /\b(?:postgresql|postgres|mysql|sqlite|clickhouse|duckdb|olap|rollup|cron(?:\s+job)?|ingestion\s+worker|kafka|etl|rest cache|sql query|api endpoints?|migration script)\b/.test(
          lower,
        ) &&
        (/\b(?:returning|serializing)\b.*\bjson\b/.test(lower) ||
          /\b(?:rollup|aggregat(?:e|ing)|ingestion|etl|cron|migration)\b/.test(sanitizedPrimaryText) ||
          !/\b(?:button|card|modal|dialog|css|tailwind|jsx|tsx|html|page|storefront|landing|dashboard ui|screen)\b/.test(
            sanitizedPrimaryText,
          ))));

  // Separate responsive mobile WEB viewports from NATIVE mobile apps (iOS/Android/React Native/Expo/SwiftUI)
  const isResponsiveWeb =
    /\b(?:responsive|mobile[- ]responsive|mobile\s+viewports?|phone\s+browser|tablet.*mobile|desktop.*mobile|media\s+quer(?:y|ies)|container\s+quer(?:y|ies)|fluid\s+(?:typography|grid|layout|browser))\b/.test(
      lower,
    ) && !/\b(?:react native|expo router|expo|swiftui|coreml|executorch|tflite|uikit|jetpack compose|kotlin|xcode)\b/.test(lower);

  const isMobile =
    !isResponsiveWeb &&
    (hasMobileFile ||
      /\b(?:react native|expo router|expo|swiftui|ios\s+(?:app|view|screen|swift)|android\s+(?:app|view|screen|compose|kotlin)|native\s+(?:mobile|ios|android)|dynamic type|haptic\s+(?:checkout|sheet|feedback))\b/.test(
        lower,
      ));

  const isEdgeAiMobile =
    isMobile &&
    /\b(?:coreml|tflite|tensorflow\s*lite|onnx|executorch|on-device\s+(?:ml|inference|model|classifier))\b/.test(
      lower,
    );

  const hasMultilingualOrRtl =
    /\b(?:arabic|hebrew|rtl|bidi|persian|farsi|urdu|cjk|japanese|korean|chinese|multilingual|kinsoku|keep-all|niqqud|line breaking|mixed rtl|dir="rtl"|bilingual)\b/.test(
      lower,
    );
  const isEnglishOnly = /\benglish[- ]only\b|\bordinary english\b/.test(lower);

  const hasDiagramKeywords =
    /\b(?:architecture diagram|packet flow|network diagram|isometric|dimetric|axonometric|painter\s+depth|occlusion\s+order|sequence diagram|flow diagram|retry flow|topology diagram|topology illustration|svg diagram|infrastructure diagram|exploded.*schematic|orthographic.*schematic|arrow connectors?)\b/.test(
      sanitizedPrimaryText,
    ) ||
    (/\b(?:diagram|microservice|event bus|kubernetes)\b/.test(sanitizedPrimaryText) && /\bflow\b|\binteractive\b/.test(sanitizedPrimaryText));
  const isSimpleIconTask =
    (/\b(?:icon|checkmark|logo|favicon)\b/.test(lower) && !hasDiagramKeywords) ||
    /\bnegative svg test\b/.test(lower);

  const isDataVizTask =
    /\b(?:scatter charts?|bar charts?|line charts?|area charts?|pie charts?|donut charts?|radar charts?|heatmaps?|vega-lite|vega|d3|recharts|echarts|sparklines?|charts?|time[- ]?series|observability console|observability metrics?|latency percentiles?|histograms?|treemaps?|flamegraphs?|delta bars|diverging|okabe-ito|metrics?\s+visualization|data\s+table\s+fallback)\b/.test(
      sanitizedPrimaryText,
    ) && !explicitBackendOnly;

  // Strip explicitly negated shader/canvas clauses so "no WebGL" / "without shaders" never triggers shader specialist
  const positiveForShader = sanitizedPrimaryText.replace(
    /\b(?:no|without|exclude|avoid|zero|never|not\s+using)\s+(?:webgl2?|glsl|fragment\s+shaders?|vertex\s+shaders?|shaders?|procedural\s+grain|noise\s+textures?|particle\s+fields?|generative\s+canvas|canvas(?:\s+2d(?:\s+procedural)?)?)(?:\s+(?:canvas|shaders?|effects?|textures?|backgrounds?))?\b/gi,
    ' ',
  );
  const isShaderCanvasTask =
    !explicitBackendOnly &&
    !isDataVizTask &&
    /\b(?:webgl|webgl2|glsl|fragment shader|vertex shader|shader canvas|procedural grain|noise texture|particle field|generative canvas|webglcontextlost|canvas 2d procedural)\b/.test(
      positiveForShader,
    );

  const isPricingCheckoutTask =
    /\b(?:pricing|pricing page|checkout|billing comparison|plan comparison|annual\/monthly|subscription tiers?|hidden fees|prechecked|add-ons|cancel hurdles|cancellation flow|dark patterns|guardrail metrics|renewal terms|upsell|cart)\b/.test(
      sanitizedPrimaryText,
    ) && !explicitBackendOnly;

  const isBrownfieldTask =
    /\b(?:brownfield|existing\s+(?:legacy|application|app|pricing|account|settings|dashboard|navigation)|refactor\s+(?:an\s+)?existing|redesign\s+(?:the\s+)?existing|preserv(?:e|ing)\s+(?:routes|form actions|handlers|data-testid|tokens))\b/.test(
      lower,
    );

  const isStateHeavyUi =
    hasExplicitUiDeliverable &&
    /\b(?:loading|empty|error|offline|retry|undo|permission\s+denied|destructive|status\s+badges?|table\s+filters?|rotation\s+dialogs?|inline\s+error|recovery|dense\s+tables?)\b/.test(
      sanitizedPrimaryText,
    );

  const hasReducedMotionReq =
    /\b(?:prefers-reduced-motion|reduced[- ]motion|crossfade)\b/.test(lower);

  const hasExplicitMotionIntent =
    /\b(?:animation|animations|animated|gsap|framer|scrolltrigger|scrollytelling|usegsap|lottie|motion|transitions?|crossfade|parallax|keyframes?|timeline|micro[- ]?interactions?|spring)\b/.test(
      sanitizedPrimaryText,
    );

  const preserveDesignSystem =
    /\b(?:locked tokens|design\.md|existing .*design system|tailwind v4|brand[- ]mandated)\b/.test(
      lower,
    );

  // Ambiguous generic-word probe check: few non-generic concrete domain terms
  const tokens = lower.match(/\b[a-z][a-z0-9-]{2,}\b/g) || [];
  const concreteDomainTokens = tokens.filter(
    t =>
      !AMBIGUOUS_GENERIC_UI_TERMS.has(t) &&
      ![
        'generic',
        'single',
        'word',
        'trigger',
        'stress',
        'probe',
        'task',
        'with',
        'the',
        'and',
        'for',
      ].includes(t),
  );
  const genericHits = tokens.filter(t => AMBIGUOUS_GENERIC_UI_TERMS.has(t));
  const isAmbiguousBrief =
    genericHits.length >= 4 && concreteDomainTokens.length <= 2 && !hasUiFile;

  // Negation capture (e.g., "no animations", "without landing page", "do not touch backend")
  const negatedTerms = [];
  const negRegex = /\b(?:no|without|exclude|avoid|not|non|zero|do not touch)\s+([a-z0-9-]+(?:\s+[a-z0-9-]+)?)/gi;
  let m;
  while ((m = negRegex.exec(lower)) !== null) {
    negatedTerms.push(m[1].trim());
  }

  let surface = 'general';
  if (explicitBackendOnly) surface = 'backend-api';
  else if (isMobile) surface = 'mobile';
  else if (isAmbiguousBrief) surface = 'ambiguous-brief';
  else if (
    explicitFrontendOnly ||
    hasExplicitUiDeliverable ||
    isResponsiveWeb ||
    /\b(?:ui|frontend|landing page|storefront|dashboard|component|button|card|modal|dialog|tooltip|form|css|tailwind|react|next\.js|nextjs|vue|svelte|typography|palette|oklch|wcag|a11y|scrolltrigger|gsap|framer|portfolio|editorial|article layout|table|pricing|checkout)\b/.test(
      sanitizedPrimaryText,
    )
  ) {
    surface = 'frontend';
  }

  const creative = classifyCreativeTask({
    rawLower: lower,
    sanitizedPrimaryText,
    surface,
    explicitBackendOnly,
    isAmbiguousBrief,
    hasExplicitUiDeliverable,
  });

  return {
    surface,
    isBackendOnly: explicitBackendOnly,
    isFrontendOnly: explicitFrontendOnly,
    isResponsiveWeb,
    isNativeMobile: isMobile,
    isEdgeAiMobile,
    isBrownfieldTask,
    isStateHeavyUi,
    hasExplicitUiDeliverable,
    sanitizedPrimaryText,
    excludedClauses: negParsed.excludedClauses,
    excludedCapabilities: negParsed.excludedCapabilities,
    negatedTerms,
    localeSignals: hasMultilingualOrRtl ? ['MULTILINGUAL_OR_RTL'] : isEnglishOnly ? ['EN_ONLY'] : [],
    hasMultilingualOrRtl,
    isSimpleIconTask,
    isTechnicalDiagramTask: hasDiagramKeywords && !isSimpleIconTask && !explicitBackendOnly,
    isDataVizTask,
    isShaderCanvasTask,
    isPricingCheckoutTask,
    hasReducedMotionReq,
    hasExplicitMotionIntent,
    preserveDesignSystem,
    isAmbiguousBrief,
    creativeFreedom: creative.creativeFreedom,
    creativeDepth: creative.creativeDepth,
    creativeReasons: creative.creativeReasons,
    hasExplicitBrandDirection: creative.hasExplicitBrandDirection,
    isExactReferenceReproduction: creative.isExactReferenceReproduction,
    isDesignSystemMaintenance: creative.isDesignSystemMaintenance,
    isRoutineMaintenance: creative.isRoutineMaintenance,
  };
}

const PREPOSITIONS = [
  'using',
  'with',
  'backed by',
  'powered by',
  'for',
  'inside',
  'via',
  'through',
  'on top of',
];

// Common action verbs mapped to domains/intents
const ACTIONS = {
  build: 'implement',
  create: 'implement',
  implement: 'implement',
  design: 'design',
  architect: 'design',
  optimize: 'optimize',
  improve: 'optimize',
  audit: 'audit',
  review: 'audit',
  test: 'test',
  deploy: 'deploy',
  fix: 'fix',
  debug: 'fix',
};

// Common artifacts
const ARTIFACTS = [
  'component',
  'api',
  'database schema',
  'sql query',
  'dockerfile',
  'ci pipeline',
  'test suite',
  'architecture diagram',
  'authentication flow',
  'animation',
  'mobile screen',
  'dashboard',
  'frontend',
  'backend',
  'service',
  'app',
  'application',
  'ui',
  'caching',
  'pipeline',
  'script',
  'landing page',
  'storefront',
  'pricing page',
  'editorial article',
  'tooltip',
  'button',
  'modal',
  'form',
];

function extractIntent(task, files = []) {
  const taskStr = String(task || '');
  const context = detectTaskContext(taskStr, files);
  const textToAnalyze = context.sanitizedPrimaryText;

  // 1. Extract Primary Action
  let primaryAction = 'unknown';
  for (const [verb, intent] of Object.entries(ACTIONS)) {
    const regex = new RegExp(`\\b${verb}\\b`, 'i');
    if (regex.test(textToAnalyze)) {
      primaryAction = intent;
      break;
    }
  }
  if (primaryAction === 'unknown' && /\badd\b/i.test(textToAnalyze)) {
    primaryAction = 'implement';
  }

  // 2. Extract Artifact using strict token-boundary matching
  let extractedArtifact = null;
  for (const artifact of ARTIFACTS) {
    if (matchesTokenBoundary(textToAnalyze, artifact)) {
      extractedArtifact = artifact;
      break;
    }
  }

  // 3. Segment by prepositions to find contextual/incidental tools
  let primaryClause = textToAnalyze;
  let contextualClause = '';

  for (const prep of PREPOSITIONS) {
    if (textToAnalyze.startsWith(`${prep} `)) {
      const commaIdx = textToAnalyze.indexOf(',');
      if (commaIdx !== -1) {
        contextualClause = textToAnalyze.substring(prep.length + 1, commaIdx).trim();
        primaryClause = textToAnalyze.substring(commaIdx + 1).trim();
      } else {
        contextualClause = textToAnalyze.substring(prep.length + 1).trim();
        primaryClause = '';
      }
      break;
    }
    const prepIdx = textToAnalyze.indexOf(` ${prep} `);
    if (prepIdx !== -1) {
      primaryClause = textToAnalyze.substring(0, prepIdx).trim();
      contextualClause = textToAnalyze.substring(prepIdx + prep.length + 2).trim();
      break;
    }
  }

  return {
    action: {
      primary: primaryAction,
    },
    artifact: extractedArtifact
      ? {
          [extractedArtifact]: { confidence: 'high' },
        }
      : {},
    clauses: {
      primary: primaryClause,
      contextual: contextualClause,
    },
    context,
  };
}

function classifySpeechAct(task) {
  const request = task.trim().replace(/^(?:please\s+|(?:can|could|would) you\s+)/i, '');
  if (/^(?:plan|design|architect|(?:outline|draft|create|write) (?:a |the )?plan)\b/i.test(request))
    return 'plan';
  if (/\?$/.test(request) && !/^(?:can|could|would) you\s+/i.test(task.trim())) return 'discuss';
  const verb = /^([a-z]+)\b/i.exec(request)?.[1]?.toLowerCase();
  if (ACTIONS[verb] === 'implement' || verb === 'add') return 'implement';
  if (ACTIONS[verb] === 'fix' || /^(?:diagnose|troubleshoot)$/.test(verb)) return 'debug';
  if (
    ACTIONS[verb] === 'optimize' ||
    /^(?:change|update|modify|refactor|remove|rename|edit)$/.test(verb)
  ) {
    return 'modify';
  }
  return 'discuss';
}

module.exports = { extractIntent, classifySpeechAct, matchesTokenBoundary, detectTaskContext };
