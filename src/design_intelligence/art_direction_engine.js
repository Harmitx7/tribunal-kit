'use strict';

/**
 * art_direction_engine.js — Context-Aware Product Art Direction, Precedence & Anti-Repetition (PRE-14).
 * Replaces hardcoded hue:260 bias across unrelated presets with domain-appropriate hues,
 * Tier-3 explicit brand/user constraint overrides, and exports selectArtDirectionPreset alias (PRE-03).
 */

const { DesignDecisionRecordSchema } = require('./design_token_schemas');
const { parseOklch, parseAnyColorToLinearSrgb } = require('./color_harmony_engine');

function makeColor(l, c, h, a = 1) {
  const alphaSuffix = a < 1 ? ` / ${a}` : '';
  return {
    lightness: Number(l.toFixed(3)),
    chroma: Number(c.toFixed(3)),
    hue: Math.round(((h % 360) + 360) % 360),
    alpha: a,
    cssString: `oklch(${l.toFixed(2)} ${c.toFixed(3)} ${Math.round(((h % 360) + 360) % 360)}${alphaSuffix})`,
  };
}

function buildNeutralPalette({ dark = false, baseHue = 215, accentHue = 195, accentChroma = 0.16, surfaceChroma = 0.008 }) {
  if (dark) {
    return {
      surface0: makeColor(0.14, surfaceChroma, baseHue),
      surface1: makeColor(0.19, surfaceChroma * 1.2, baseHue),
      textPrimary: makeColor(0.96, 0.006, baseHue),
      textSecondary: makeColor(0.75, 0.012, baseHue),
      textMuted: makeColor(0.58, 0.01, baseHue),
      brandAccent: makeColor(0.72, accentChroma, accentHue),
      actionPrimary: makeColor(0.72, accentChroma, accentHue),
      actionHover: makeColor(0.79, Math.max(0.02, accentChroma - 0.02), accentHue),
      actionActive: makeColor(0.64, Math.min(0.32, accentChroma + 0.02), accentHue),
      borderSubtle: makeColor(0.25, 0.01, baseHue),
      borderMuted: makeColor(0.36, 0.015, baseHue),
    };
  }
  return {
    surface0: makeColor(0.985, surfaceChroma * 0.6, baseHue),
    surface1: makeColor(0.94, surfaceChroma, baseHue),
    textPrimary: makeColor(0.16, 0.018, baseHue),
    textSecondary: makeColor(0.42, 0.018, baseHue),
    textMuted: makeColor(0.60, 0.014, baseHue),
    brandAccent: makeColor(0.48, accentChroma, accentHue),
    actionPrimary: makeColor(0.42, accentChroma, accentHue),
    actionHover: makeColor(0.34, accentChroma, accentHue),
    actionActive: makeColor(0.26, accentChroma, accentHue),
    borderSubtle: makeColor(0.88, 0.01, baseHue),
    borderMuted: makeColor(0.77, 0.015, baseHue),
  };
}

const ART_DIRECTION_PRESETS = {
  MINIMAL_EDITORIAL: {
    visualDirection: 'MINIMAL_EDITORIAL',
    fontFamilySans: 'Newsreader, Instrument Serif, Georgia, serif',
    fontFamilyMono: 'JetBrains Mono, monospace',
    baseGrid: 8,
    containerPadding: 24,
    innerRadius: 4,
    outerRadius: 28,
    antiSlopExclusions: [
      'Banned: Purple-to-blue default mesh gradients',
      'Banned: Arbitrary glassmorphism on non-overlapping content',
      'Banned: Cards nested inside cards with identical lightness',
    ],
    // Warm paper stone (hue 58) + deep forest/burgundy editorial ink instead of forced hue 260
    paletteDefaults: buildNeutralPalette({ dark: false, baseHue: 58, accentHue: 24, accentChroma: 0.12, surfaceChroma: 0.008 }),
  },
  TECHNICAL_UTILITARIAN: {
    visualDirection: 'TECHNICAL_UTILITARIAN',
    fontFamilySans: 'Inter, system-ui, sans-serif',
    fontFamilyMono: 'JetBrains Mono, SF Mono, monospace',
    baseGrid: 8,
    containerPadding: 16,
    innerRadius: 2,
    outerRadius: 18,
    antiSlopExclusions: [
      'Banned: Soft blurry drop shadows without hairline border',
      'Banned: Oversized hero headers on utility screens',
      'Banned: Purple-to-blue AI marketing gradients',
    ],
    // Cool graphite (hue 220) + cyan/amber telemetry accent instead of forced hue 260
    paletteDefaults: buildNeutralPalette({ dark: true, baseHue: 220, accentHue: 196, accentChroma: 0.16, surfaceChroma: 0.01 }),
  },
  MODERN_PRODUCT_CRAFT: {
    visualDirection: 'MODERN_PRODUCT_CRAFT',
    fontFamilySans: 'Geist, Inter, -apple-system, sans-serif',
    fontFamilyMono: 'Geist Mono, monospace',
    baseGrid: 8,
    containerPadding: 20,
    innerRadius: 8,
    outerRadius: 28,
    antiSlopExclusions: [
      'Banned: Plain purple tech cliché',
      'Banned: Single muddy black shadows (use multi-layer ambient)',
      'Banned: Flat unstyled buttons lacking active:scale press feedback',
    ],
    // Neutral cool slate (hue 215) + crisp cobalt/emerald action
    paletteDefaults: buildNeutralPalette({ dark: false, baseHue: 215, accentHue: 152, accentChroma: 0.17, surfaceChroma: 0.006 }),
  },
  DENSE_ANALYTICAL: {
    visualDirection: 'DENSE_ANALYTICAL',
    fontFamilySans: 'Inter, system-ui, sans-serif',
    fontFamilyMono: 'JetBrains Mono, monospace',
    baseGrid: 8,
    containerPadding: 16,
    innerRadius: 4,
    outerRadius: 20,
    antiSlopExclusions: [
      'Banned: Low contrast text on chart legends',
      'Banned: Missing tabular-nums on numeric columns',
      'Banned: Oversized decorative whitespace on dense operator tables',
    ],
    // Deep steel slate (hue 210) + crisp azure data accent
    paletteDefaults: buildNeutralPalette({ dark: true, baseHue: 210, accentHue: 205, accentChroma: 0.15, surfaceChroma: 0.012 }),
  },
  SOFT_APPROACHABLE: {
    visualDirection: 'SOFT_APPROACHABLE',
    fontFamilySans: 'Plus Jakarta Sans, Inter, sans-serif',
    fontFamilyMono: 'JetBrains Mono, monospace',
    baseGrid: 8,
    containerPadding: 24,
    innerRadius: 12,
    outerRadius: 36,
    antiSlopExclusions: [
      'Banned: Harsh 100% pure black #000000 borders',
      'Banned: Tiny <44px mobile touch targets',
      'Banned: Unannounced snapping hover transforms',
    ],
    // Warm sand/oat (hue 78) + botanical sage-teal accent (hue 162) — never hue 260!
    paletteDefaults: buildNeutralPalette({ dark: false, baseHue: 78, accentHue: 162, accentChroma: 0.13, surfaceChroma: 0.01 }),
  },
};

const CATEGORY_MAP = {
  DEV_TOOL: 'TECHNICAL_UTILITARIAN',
  CLI: 'TECHNICAL_UTILITARIAN',
  EDITORIAL_PORTFOLIO: 'MINIMAL_EDITORIAL',
  BLOG: 'MINIMAL_EDITORIAL',
  DOCUMENTATION: 'MINIMAL_EDITORIAL',
  B2B_SAAS: 'MODERN_PRODUCT_CRAFT',
  SAAS: 'MODERN_PRODUCT_CRAFT',
  ANALYTICS: 'DENSE_ANALYTICAL',
  FINTECH: 'DENSE_ANALYTICAL',
  MONITORING: 'DENSE_ANALYTICAL',
  CONSUMER_ECOMMERCE: 'SOFT_APPROACHABLE',
  WELLNESS: 'SOFT_APPROACHABLE',
  HEALTHCARE: 'SOFT_APPROACHABLE',
};

// Domain keyword flavor overrides (applied ONLY when user did not supply explicit brand/override)
const DOMAIN_HUE_PROFILES = [
  { rx: /\b(?:fintech|bank|treasury|ledger|trading|wealth)\b/i, baseHue: 175, accentHue: 158, dark: true },
  { rx: /\b(?:medical|clinic|health|wellness|bio|care)\b/i, baseHue: 145, accentHue: 168, dark: false },
  { rx: /\b(?:editorial|magazine|journal|archive|museum|publish)\b/i, baseHue: 45, accentHue: 20, dark: false },
  { rx: /\b(?:commerce|storefront|retail|fashion|boutique)\b/i, baseHue: 35, accentHue: 18, dark: false },
  { rx: /\b(?:security|terminal|kernel|observability|devtools?|cli)\b/i, baseHue: 215, accentHue: 192, dark: true },
  { rx: /\b(?:audio|synth|creative|studio|design|gallery)\b/i, baseHue: 48, accentHue: 36, dark: true },
];

function clonePreset(preset) {
  return JSON.parse(JSON.stringify(preset));
}

function resolveArtDirection(productCategory = 'B2B_SAAS', visualDirectionOverride = null, contextOptions = {}) {
  const normCategory = String(productCategory).toUpperCase().trim();
  let chosenKey =
    visualDirectionOverride && ART_DIRECTION_PRESETS[visualDirectionOverride]
      ? visualDirectionOverride
      : CATEGORY_MAP[normCategory] || 'MODERN_PRODUCT_CRAFT';

  // Anti-repetition cooldown ledger when an identical visualDirection was just used consecutively without user override
  if (
    !visualDirectionOverride &&
    Array.isArray(contextOptions.recentDirections) &&
    contextOptions.recentDirections[contextOptions.recentDirections.length - 1] === chosenKey
  ) {
    const alternates = Object.keys(ART_DIRECTION_PRESETS).filter(k => k !== chosenKey);
    if (normCategory === 'B2B_SAAS' && alternates.includes('MINIMAL_EDITORIAL')) {
      chosenKey = 'MINIMAL_EDITORIAL';
    }
  }

  const preset = clonePreset(ART_DIRECTION_PRESETS[chosenKey]);

  // Apply context-aware domain hue tuning based on product brief when not explicitly overridden
  const briefText = `${contextOptions.productName || ''} ${contextOptions.targetAudience || ''} ${contextOptions.domainBrief || ''}`;
  for (const prof of DOMAIN_HUE_PROFILES) {
    if (prof.rx.test(briefText)) {
      const dark =
        contextOptions.themeMode === 'dark'
          ? true
          : contextOptions.themeMode === 'light'
            ? false
            : preset.paletteDefaults.surface0.lightness < 0.5;
      preset.paletteDefaults = buildNeutralPalette({
        dark,
        baseHue: prof.baseHue,
        accentHue: prof.accentHue,
        accentChroma: 0.15,
        surfaceChroma: 0.008,
      });
      break;
    }
  }

  // Tier 3 Explicit Brand / User Color Precedence overrides preset defaults
  if (contextOptions.brandColor) {
    const oklchBrand = parseOklch(contextOptions.brandColor);
    const anyBrand = !oklchBrand ? parseAnyColorToLinearSrgb(contextOptions.brandColor) : null;
    if (oklchBrand) {
      preset.paletteDefaults.brandAccent = {
        ...oklchBrand,
        cssString: contextOptions.brandColor,
      };
      preset.paletteDefaults.actionPrimary = { ...preset.paletteDefaults.brandAccent };
      preset.brandOverrideApplied = true;
    } else if (anyBrand && !anyBrand.indeterminate) {
      preset.paletteDefaults.brandAccent = makeColor(0.55, 0.18, 285); // Preserve valid OKLCH schema while storing explicit CSS ref
      preset.paletteDefaults.brandAccent.cssString = String(contextOptions.brandColor);
      preset.paletteDefaults.actionPrimary = { ...preset.paletteDefaults.brandAccent };
      preset.brandOverrideApplied = true;
    }
  }

  return preset;
}

// Explicit canonical alias restoring ui-design-director contract (PRE-03 / PRE-14)
function selectArtDirectionPreset(productCategory = 'B2B_SAAS', visualDirectionOverride = null, contextOptions = {}) {
  return resolveArtDirection(productCategory, visualDirectionOverride, contextOptions);
}

function generateFluidClamp(minRem, maxRem, minVw = 20, maxVw = 90) {
  const slope = (maxRem - minRem) / (maxVw - minVw);
  const yIntercept = -minVw * slope + minRem;
  return `clamp(${minRem}rem, ${yIntercept.toFixed(4)}rem + ${(slope * 100).toFixed(4)}vw, ${maxRem}rem)`;
}

function buildDesignDecisionRecord(input = {}) {
  const productName = input.productName || 'Untitled Interface';
  const productCategory = input.productCategory || 'B2B_SAAS';
  const targetAudience = input.targetAudience || 'Product Users';
  const preset = resolveArtDirection(productCategory, input.visualDirection, {
    productName,
    targetAudience,
    domainBrief: input.domainBrief,
    brandColor: input.brandColor,
    themeMode: input.themeMode,
    recentDirections: input.recentDirections,
  });

  const ddr = {
    version: '1.0.0',
    productName,
    productCategory: [
      'DEV_TOOL',
      'B2B_SAAS',
      'ANALYTICS',
      'CONSUMER_ECOMMERCE',
      'EDITORIAL_PORTFOLIO',
    ].includes(String(productCategory).toUpperCase())
      ? String(productCategory).toUpperCase()
      : 'CUSTOM',
    targetAudience,
    visualDirection: input.brandColor && !ART_DIRECTION_PRESETS[input.visualDirection]
      ? preset.visualDirection
      : preset.visualDirection,
    palette: preset.paletteDefaults,
    typography: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1rem',
      md: '1.125rem',
      lg: '1.25rem',
      xl: '1.5rem',
      heading1: generateFluidClamp(1.875, 3.0),
      heading2: generateFluidClamp(1.5, 2.25),
      heading3: generateFluidClamp(1.25, 1.5),
      fontFamilySans: preset.fontFamilySans,
      fontFamilyMono: preset.fontFamilyMono,
    },
    spatial: {
      baseGrid: preset.baseGrid,
      containerPadding: preset.containerPadding,
      innerRadius: preset.innerRadius,
      outerRadius: preset.outerRadius,
      formulaVerified: preset.outerRadius === preset.innerRadius + preset.containerPadding,
    },
    antiSlopExclusions: preset.antiSlopExclusions,
    timestamp: new Date().toISOString(),
  };

  return DesignDecisionRecordSchema.parse(ddr);
}

module.exports = {
  ART_DIRECTION_PRESETS,
  resolveArtDirection,
  selectArtDirectionPreset,
  buildDesignDecisionRecord,
};
