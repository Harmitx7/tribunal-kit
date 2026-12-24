'use strict';

/**
 * color_harmony_engine.js — Exact OKLCH -> Linear sRGB Luminance, Alpha Compositing,
 * WCAG 2.2 (1.4.3 Text / 1.4.11 Non-Text UI + Suppression Cue), and APCA Lc Contrast (PRE-13 / VAL-03).
 */

function clamp01(x) {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/**
 * Parses an OKLCH CSS string into component numbers.
 * Supports: oklch(0.65 0.18 145) or oklch(65% 0.18 145 / 0.8) or oklch(65% 0.18 145deg / 80%)
 */
function parseOklch(str) {
  if (str && typeof str === 'object' && typeof str.lightness === 'number') {
    return {
      lightness: str.lightness,
      chroma: str.chroma ?? 0,
      hue: str.hue ?? 0,
      alpha: str.alpha ?? 1,
    };
  }
  if (typeof str !== 'string') return null;
  const match = str.match(
    /oklch\(\s*([\d.]+%?)\s+([\d.]+)\s+([\d.]+)(?:deg)?(?:\s*\/\s*([\d.]+%?))?\s*\)/i,
  );
  if (!match) return null;

  const l = match[1].endsWith('%') ? parseFloat(match[1]) / 100 : parseFloat(match[1]);
  const c = parseFloat(match[2]);
  const h = parseFloat(match[3]);
  const a = match[4]
    ? match[4].endsWith('%')
      ? parseFloat(match[4]) / 100
      : parseFloat(match[4])
    : 1;

  if (![l, c, h, a].every(Number.isFinite)) return null;
  return { lightness: l, chroma: c, hue: h, alpha: clamp01(a) };
}

function srgbChannelToLinear(c) {
  const v = clamp01(c);
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function linearToSrgbChannel(c) {
  const v = clamp01(c);
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

/**
 * Exact Ottosson OKLab -> linear sRGB matrix transform without clipping.
 */
function oklchToRawLinearSrgb(L, C, hDeg) {
  const hRad = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(hRad);
  const b = C * Math.sin(hRad);

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const r = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bl = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  return { r, g, b: bl };
}

function isInLinearSrgbGamut({ r, g, b }, eps = -1e-4) {
  return r >= eps && g >= eps && b >= eps && r <= 1 - eps && g <= 1 - eps && b <= 1 - eps;
}

/**
 * Converts OKLCH to linear sRGB with binary-search chroma gamut mapping when wide-gamut colors exceed sRGB.
 */
function oklchToLinearSrgb(colorInput) {
  const parsed = parseOklch(colorInput);
  if (!parsed) return null;

  const { lightness: L, chroma: C, hue: H, alpha } = parsed;
  if (L <= 0) return { r: 0, g: 0, b: 0, alpha, gamutClipped: false };
  if (L >= 1) return { r: 1, g: 1, b: 1, alpha, gamutClipped: false };

  const raw = oklchToRawLinearSrgb(L, C, H);
  if (isInLinearSrgbGamut(raw)) {
    return {
      r: clamp01(raw.r),
      g: clamp01(raw.g),
      b: clamp01(raw.b),
      alpha,
      gamutClipped: false,
    };
  }

  // Binary search maximum in-gamut chroma at same (L, H) — CSS Color 4 gamut reduction
  let lo = 0;
  let hi = C;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) * 0.5;
    const probe = oklchToRawLinearSrgb(L, mid, H);
    if (isInLinearSrgbGamut(probe, 0)) lo = mid;
    else hi = mid;
  }
  const mapped = oklchToRawLinearSrgb(L, lo, H);
  return {
    r: clamp01(mapped.r),
    g: clamp01(mapped.g),
    b: clamp01(mapped.b),
    alpha,
    gamutClipped: true,
  };
}

/**
 * Parses OKLCH, #hex, rgb/rgba(), or object {r, g, b, a} into linear sRGB [0..1].
 */
function parseAnyColorToLinearSrgb(input) {
  if (!input) return null;
  if (typeof input === 'object' && typeof input.r === 'number' && typeof input.g === 'number') {
    return { r: clamp01(input.r), g: clamp01(input.g), b: clamp01(input.b), alpha: clamp01(input.a ?? input.alpha ?? 1), gamutClipped: false };
  }
  if (typeof input === 'object' && typeof input.lightness === 'number') {
    return oklchToLinearSrgb(input);
  }
  const str = String(input).trim().toLowerCase();
  if (str === 'transparent' || str === 'none' || str.includes('gradient(') || str.includes('url(')) {
    return { indeterminate: true, reason: `Non-solid background token "${str.slice(0, 40)}" requires rendered pixel sampling (VAL-05)` };
  }
  if (str.startsWith('oklch(')) {
    return oklchToLinearSrgb(str);
  }
  const p3Match = str.match(/^color\(\s*display-p3\s+([\d.+-]+%?)\s+([\d.+-]+%?)\s+([\d.+-]+%?)(?:\s*\/\s*([\d.]+%?))?\s*\)$/i);
  if (p3Match) {
    const parseP3Chan = v => (v.endsWith('%') ? parseFloat(v) / 100 : parseFloat(v));
    const pr = srgbChannelToLinear(clamp01(parseP3Chan(p3Match[1])));
    const pg = srgbChannelToLinear(clamp01(parseP3Chan(p3Match[2])));
    const pb = srgbChannelToLinear(clamp01(parseP3Chan(p3Match[3])));
    const alpha = p3Match[4]
      ? p3Match[4].endsWith('%')
        ? parseFloat(p3Match[4]) / 100
        : parseFloat(p3Match[4])
      : 1;
    // CSS Color Level 4: Linear Display-P3 -> CIE XYZ D65 -> Linear sRGB
    const X = 0.4865709486 * pr + 0.2656676932 * pg + 0.1982172852 * pb;
    const Y = 0.2289745641 * pr + 0.6917385218 * pg + 0.0792869141 * pb;
    const Z = 0.0451133819 * pg + 1.0439443689 * pb;
    const r = 3.2409699419 * X - 1.5373831776 * Y - 0.4986107603 * Z;
    const g = -0.9692436363 * X + 1.8759675015 * Y + 0.0415550574 * Z;
    const b = 0.0556300797 * X - 0.2039769589 * Y + 1.0569715142 * Z;
    const gamutClipped = r < 0 || r > 1 || g < 0 || g > 1 || b < 0 || b > 1;
    return {
      r: clamp01(r),
      g: clamp01(g),
      b: clamp01(b),
      alpha: clamp01(alpha),
      gamutClipped,
    };
  }
  const hexMatch = str.match(/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
  if (hexMatch) {
    let hex = hexMatch[1];
    if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
    const r = parseInt(hex.slice(0, 2), 16) / 255;
    const g = parseInt(hex.slice(2, 4), 16) / 255;
    const b = parseInt(hex.slice(4, 6), 16) / 255;
    const alpha = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
    return {
      r: srgbChannelToLinear(r),
      g: srgbChannelToLinear(g),
      b: srgbChannelToLinear(b),
      alpha,
      gamutClipped: false,
    };
  }
  const rgbMatch = str.match(/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i);
  if (rgbMatch) {
    const a = rgbMatch[4]
      ? rgbMatch[4].endsWith('%')
        ? parseFloat(rgbMatch[4]) / 100
        : parseFloat(rgbMatch[4])
      : 1;
    return {
      r: srgbChannelToLinear(parseFloat(rgbMatch[1]) / 255),
      g: srgbChannelToLinear(parseFloat(rgbMatch[2]) / 255),
      b: srgbChannelToLinear(parseFloat(rgbMatch[3]) / 255),
      alpha: clamp01(a),
      gamutClipped: false,
    };
  }
  return null;
}

/**
 * Porter-Duff source-over compositing in sRGB display space (matches Chromium DOM alpha blending).
 */
function compositeAlpha(fgLinear, bgLinear) {
  const a = clamp01(fgLinear.alpha ?? 1);
  if (a >= 0.999) return fgLinear;
  const fgSrgb = [linearToSrgbChannel(fgLinear.r), linearToSrgbChannel(fgLinear.g), linearToSrgbChannel(fgLinear.b)];
  const bgSrgb = [linearToSrgbChannel(bgLinear.r), linearToSrgbChannel(bgLinear.g), linearToSrgbChannel(bgLinear.b)];
  return {
    r: srgbChannelToLinear(a * fgSrgb[0] + (1 - a) * bgSrgb[0]),
    g: srgbChannelToLinear(a * fgSrgb[1] + (1 - a) * bgSrgb[1]),
    b: srgbChannelToLinear(a * fgSrgb[2] + (1 - a) * bgSrgb[2]),
    alpha: 1,
    gamutClipped: Boolean(fgLinear.gamutClipped || bgLinear.gamutClipped),
  };
}

/**
 * IEC 61966-2-1 relative luminance Y = 0.2126 R + 0.7152 G + 0.0722 B
 */
function srgbToRelativeLuminance(lin) {
  return 0.2126 * lin.r + 0.7152 * lin.g + 0.0722 * lin.b;
}

function resolveBackdropStack(bgColor) {
  if (!Array.isArray(bgColor)) {
    return parseAnyColorToLinearSrgb(bgColor);
  }
  if (bgColor.length === 0) return null;
  // Composite CSS background layer stack bottom-up: [topOverlay, ..., baseOpaque]
  let acc = parseAnyColorToLinearSrgb(bgColor[bgColor.length - 1]);
  if (!acc || acc.indeterminate) return acc;
  for (let i = bgColor.length - 2; i >= 0; i--) {
    const layer = parseAnyColorToLinearSrgb(bgColor[i]);
    if (!layer || layer.indeterminate) return layer;
    acc = compositeAlpha(layer, acc);
  }
  return acc;
}

/**
 * Computes true WCAG 2.2 contrast ratio + APCA Lc approximation after alpha compositing.
 */
function computeWcagContrastRatio(fgColor, bgColor) {
  const bg = resolveBackdropStack(bgColor);
  const fgRaw = parseAnyColorToLinearSrgb(fgColor);
  if (!bg || !fgRaw || bg.indeterminate || fgRaw.indeterminate) {
    return {
      status: 'INSUFFICIENT_EVIDENCE',
      wcagRatio: null,
      apcaLc: null,
      gamutClipped: false,
      reason: (bg && bg.reason) || (fgRaw && fgRaw.reason) || 'Unparseable color token',
    };
  }
  const fg = compositeAlpha(fgRaw, bg);
  const lumFg = srgbToRelativeLuminance(fg);
  const lumBg = srgbToRelativeLuminance(bg);
  const lighter = Math.max(lumFg, lumBg);
  const darker = Math.min(lumFg, lumBg);
  const wcagRatio = Number(((lighter + 0.05) / (darker + 0.05)).toFixed(3));

  // Simplified APCA 0.0.98G perceptual Y -> Lc signed contrast estimate
  const txtY = lumFg > 0.022 ? lumFg : lumFg + Math.pow(0.022 - lumFg, 1.414);
  const bgY = lumBg > 0.022 ? lumBg : lumBg + Math.pow(0.022 - lumBg, 1.414);
  let apcaLc = 0;
  if (Math.abs(bgY - txtY) >= 0.0005) {
    if (bgY > txtY) {
      const sapc = (Math.pow(bgY, 0.56) - Math.pow(txtY, 0.57)) * 1.14;
      apcaLc = sapc < 0.1 ? 0 : (sapc - 0.027) * 100;
    } else {
      const sapc = (Math.pow(bgY, 0.65) - Math.pow(txtY, 0.62)) * 1.14;
      apcaLc = sapc > -0.1 ? 0 : (sapc + 0.027) * 100;
    }
  }

  return {
    status: 'COMPUTED',
    wcagRatio,
    apcaLc: Number(apcaLc.toFixed(1)),
    gamutClipped: Boolean(fg.gamutClipped || bg.gamutClipped),
    luminanceFg: Number(lumFg.toFixed(4)),
    luminanceBg: Number(lumBg.toFixed(4)),
  };
}

/**
 * Raw OKLCH lightness difference (retained solely for backward-compatible delta inspection).
 */
function calculateLightnessDelta(colorA, colorB) {
  const parsedA = typeof colorA === 'string' ? parseOklch(colorA) : colorA;
  const parsedB = typeof colorB === 'string' ? parseOklch(colorB) : colorB;
  if (!parsedA || !parsedB) return 0;
  return Math.abs(parsedA.lightness - parsedB.lightness);
}

/**
 * Full WCAG 2.2 compliance evaluator (VAL-03 / PRE-13).
 * Replaces |dL| >= 0.45 heuristic with true relative luminance + alpha compositing + 1.4.11 cue check.
 */
function evaluateContrastContract(fgColor, bgColor, options = {}) {
  const opts = typeof options === 'boolean' ? { isLargeText: options } : options || {};
  const calc = computeWcagContrastRatio(fgColor, bgColor);
  if (calc.status !== 'COMPUTED') {
    return {
      status: 'INSUFFICIENT_EVIDENCE',
      wcagRatio: null,
      apcaLc: null,
      aaPass: false,
      aaaPass: false,
      suppressionPass: false,
      gamutClipped: false,
      reason: calc.reason,
    };
  }

  const isNonTextUi = Boolean(opts.isNonTextUi);
  const isLargeText = Boolean(opts.isLargeText);
  const threshold = isNonTextUi || isLargeText ? 3.0 : 4.5;
  const aaaThreshold = isLargeText ? 4.5 : 7.0;

  const directPass = calc.wcagRatio >= threshold;
  const suppressionPass = isNonTextUi && !directPass && Boolean(opts.independentCuePresent);
  const aaPass = directPass || suppressionPass;

  return {
    status: aaPass ? (suppressionPass ? 'WARNING_CONTEXTUAL' : 'PASS_VERIFIED') : 'FAIL_VERIFIED',
    wcagRatio: calc.wcagRatio,
    threshold,
    apcaLc: calc.apcaLc,
    aaPass,
    aaaPass: calc.wcagRatio >= aaaThreshold,
    suppressionPass,
    gamutClipped: calc.gamutClipped,
  };
}

/**
 * Determines whether text/UI color and background color satisfy WCAG 2.2 AA contrast
 * via exact OKLCH -> linear sRGB relative luminance + Porter-Duff alpha compositing.
 */
function isWcagAaCompliant(textColor, bgColor, isLargeOrOptions = false) {
  const res = evaluateContrastContract(textColor, bgColor, isLargeOrOptions);
  return res.aaPass;
}

/**
 * Generates modern CSS Relative Color Syntax declarations.
 */
function generateRelativeColorTokens(varName = '--color-primary') {
  return {
    base: `var(${varName})`,
    hover: `oklch(from var(${varName}) calc(l - 0.08) c h)`,
    active: `oklch(from var(${varName}) calc(l - 0.14) c h)`,
    subtle: `oklch(from var(${varName}) 0.95 0.03 h)`,
  };
}

module.exports = {
  parseOklch,
  oklchToLinearSrgb,
  parseAnyColorToLinearSrgb,
  compositeAlpha,
  srgbToRelativeLuminance,
  computeWcagContrastRatio,
  evaluateContrastContract,
  calculateLightnessDelta,
  isWcagAaCompliant,
  generateRelativeColorTokens,
};
