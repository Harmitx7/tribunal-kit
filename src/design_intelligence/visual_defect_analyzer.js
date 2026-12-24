'use strict';

/**
 * visual_defect_analyzer.js — AST-Aware Visual Defect, Tailwind v4, RTL & Anti-Slop Analyzer (PRE-15 / VAL-01 / VAL-02).
 * Splits deterministic hard defects from contextual cautions, strips comments to avoid false positives,
 * detects Tailwind v4 @theme collisions, RTL physical properties, IME keydown hazards, and honors brand precedence.
 */

const { VisualDefectSchema } = require('./design_token_schemas');

let JsxParser = null;
try {
  const acorn = require('acorn');
  const jsx = require('acorn-jsx');
  JsxParser = acorn.Parser.extend(jsx());
} catch {
  JsxParser = null;
}

function buildCommentMaskedLines(content) {
  const raw = String(content || '');
  const lines = raw.split(/\r?\n/);
  let inBlockComment = false;

  return lines.map(line => {
    let out = '';
    let i = 0;
    let inSingle = false;
    let inDouble = false;
    let inTemplate = false;

    while (i < line.length) {
      const ch = line[i];
      const next = line[i + 1];

      if (inBlockComment) {
        if (ch === '*' && next === '/') {
          inBlockComment = false;
          out += '  ';
          i += 2;
          continue;
        }
        out += ' ';
        i++;
        continue;
      }

      if (!inSingle && !inDouble && !inTemplate) {
        if (ch === '/' && next === '*') {
          inBlockComment = true;
          out += '  ';
          i += 2;
          continue;
        }
        if (ch === '/' && next === '/') {
          // Mask trailing single-line comment
          break;
        }
      }

      if (ch === "'" && !inDouble && !inTemplate && line[i - 1] !== '\\') inSingle = !inSingle;
      else if (ch === '"' && !inSingle && !inTemplate && line[i - 1] !== '\\') inDouble = !inDouble;
      else if (ch === '`' && !inSingle && !inDouble && line[i - 1] !== '\\') inTemplate = !inTemplate;

      out += ch;
      i++;
    }
    return out;
  });
}

function tryParseJsxAst(content) {
  if (!JsxParser) return null;
  try {
    return JsxParser.parse(content, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      locations: true,
    });
  } catch {
    try {
      return JsxParser.parse(`(<>${content}</>)`, {
        ecmaVersion: 'latest',
        sourceType: 'script',
        locations: true,
      });
    } catch {
      return null;
    }
  }
}

function walkAst(node, visitor) {
  if (!node || typeof node !== 'object') return;
  visitor(node);
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end') continue;
    const val = node[key];
    if (Array.isArray(val)) {
      for (const child of val) walkAst(child, visitor);
    } else if (val && typeof val.type === 'string') {
      walkAst(val, visitor);
    }
  }
}

function analyzeVisualDefects(content = '', options = {}) {
  const defects = [];
  const raw = String(content || '');
  if (!raw.trim()) return defects;

  const maskedLines = buildCommentMaskedLines(raw);
  const maskedText = maskedLines.join('\n');

  // 1. Tailwind v4 @theme reserved namespace collision check (VAL-02)
  const themeBlockRx = /@theme\s*(?:inline|static)?\s*\{([\s\S]*?)\}/gi;
  let tm;
  while ((tm = themeBlockRx.exec(maskedText)) !== null) {
    const blockStartLine = maskedText.slice(0, tm.index).split('\n').length;
    const bodyLines = tm[1].split('\n');
    for (let j = 0; j < bodyLines.length; j++) {
      const l = bodyLines[j];
      const propMatch = l.match(/(--(?:spacing|text|ease)-[a-z0-9-]+)\s*:/i);
      if (propMatch) {
        const lineNum = blockStartLine + j;
        defects.push({
          id: `TAILWIND_V4_THEME_COLLISION_${lineNum}`,
          severity: 'P1_CRITICAL',
          category: 'LAYOUT_SYSTEM_COLLISION',
          line: lineNum,
          message: `Tailwind v4 @theme collision: "${propMatch[1]}" overwrites built-in spacing/text/ease scale.`,
          remedy: 'Prefix custom tokens outside reserved Tailwind v4 namespaces (e.g. --layout-gap-md) or place inside :root.',
        });
      }
    }
  }

  // 2. AST analysis over JSX/TSX when parseable (IME Enter guard, passive handler, etc.)
  const ast = tryParseJsxAst(raw);
  if (ast) {
    walkAst(ast, node => {
      if (node.type === 'JSXAttribute' && node.name && node.name.name === 'onKeyDown' && node.value) {
        const srcSlice = raw.slice(node.value.start, node.value.end);
        if (/\bEnter\b/.test(srcSlice) && !/isComposing|229/.test(srcSlice)) {
          const lineNum = node.loc?.start?.line || 1;
          defects.push({
            id: `IME_COMPOSITION_UNGUARDED_${lineNum}`,
            severity: 'P3_HIGH',
            category: 'ACCESSIBILITY_BARRIER',
            line: lineNum,
            message: `onKeyDown handles Enter without checking "!e.nativeEvent.isComposing && e.keyCode !== 229" (breaks CJK/Japanese IME composition).`,
            remedy: 'Guard Enter submit handlers with `if (e.nativeEvent.isComposing || e.keyCode === 229) return;`.',
          });
        }
      }
    });
  }

  // 3. Per-line comment-masked static structural checks
  for (let i = 0; i < maskedLines.length; i++) {
    const line = maskedLines[i];
    const lineNum = i + 1;
    if (!line.trim()) continue;

    // Raw hex colors (respect explicit ignore flag & Tier-3 brand allowlist)
    if (
      /#([0-9a-fA-F]{3}){1,2}\b/.test(line) &&
      !raw.split(/\r?\n/)[i].includes('// ignore-color') &&
      !options.isThemeDefinitionFile
    ) {
      defects.push({
        id: `HEX_COLOR_FOUND_${lineNum}`,
        severity: 'P6_LOW',
        category: 'SLOP_CLICHE_DETECTED',
        line: lineNum,
        message: `Hardcoded hex color found: "${line.trim()}". Prefer OKLCH tokens or CSS variables.`,
        remedy: 'Replace raw hex with semantic OKLCH CSS variable (e.g. var(--bg-surface-0)).',
      });
    }

    // transition: all
    if (/transition:\s*all\b|transition-all\b/i.test(line)) {
      defects.push({
        id: `TRANSITION_ALL_${lineNum}`,
        severity: 'P5_MEDIUM',
        category: 'COMPONENT_INCONSISTENCY',
        line: lineNum,
        message: `Unbounded "transition: all" detected on line ${lineNum}.`,
        remedy: 'Specify explicit compositor properties (transition: transform 150ms ease, opacity 150ms ease).',
      });
    }

    // Scale from 0
    if (/scale\(0\)|scale-0\b/i.test(line)) {
      defects.push({
        id: `SCALE_ZERO_ENTRANCE_${lineNum}`,
        severity: 'P7_POLISH',
        category: 'COMPONENT_INCONSISTENCY',
        line: lineNum,
        message: `Animation entrance from scale(0) causes popping artifacts on line ${lineNum}.`,
        remedy: 'Animate scale from 0.95 or 0.96 with opacity 0.',
      });
    }

    // Outline none without focus-visible
    if (/outline:\s*none\b|outline-none\b/i.test(line) && !line.includes('focus-visible')) {
      defects.push({
        id: `OUTLINE_NONE_MISSING_RING_${lineNum}`,
        severity: 'P3_HIGH',
        category: 'ACCESSIBILITY_BARRIER',
        line: lineNum,
        message: `Removed default outline without visible focus indicator on line ${lineNum}.`,
        remedy: 'Add focus-visible custom outline ring (outline: 2px solid var(--ring); outline-offset: 2px).',
      });
    }

    // Generic AI purple gradient cliché (honor Tier 3 explicit brand colors via allowPurpleGradient/allowBrandPurple)
    if (
      /#8b5cf6|violet-500|from-purple-|to-indigo-/i.test(line) &&
      !options.allowPurpleGradient &&
      !options.allowBrandPurple
    ) {
      defects.push({
        id: `PURPLE_GRADIENT_CLICHE_${lineNum}`,
        severity: 'P6_LOW',
        category: 'SLOP_CLICHE_DETECTED',
        line: lineNum,
        message: `Generic AI purple/violet gradient cliché detected on line ${lineNum}.`,
        remedy: 'Adopt bespoke brand palette using OKLCH and subtle ambient depth unless explicitly brand-mandated.',
      });
    }

    // Hover effect active on disabled buttons (Astryx AST invariant)
    if (/:hover\b/.test(line) && /:disabled|disabled/.test(line) && !/:not\(:disabled\)/.test(line)) {
      defects.push({
        id: `HOVER_ON_DISABLED_${lineNum}`,
        severity: 'P5_MEDIUM',
        category: 'COMPONENT_INCONSISTENCY',
        line: lineNum,
        message: `Hover style rule missing :not(:disabled) guard on line ${lineNum}.`,
        remedy: 'Gate hover rules cleanly with :not(:disabled):hover so disabled controls remain static.',
      });
    }

    // Physical CSS directional properties when RTL check enabled (Astryx physical property hazard)
    if (
      options.checkRtl &&
      /\b(?:margin-left|margin-right|padding-left|padding-right|text-align:\s*(?:left|right)|(?:ml|mr|pl|pr)-[0-9]+|left:\s*50%|left-1\/2)\b/i.test(line)
    ) {
      defects.push({
        id: `PHYSICAL_DIRECTION_PROPERTY_${lineNum}`,
        severity: 'P5_MEDIUM',
        category: 'RTL_LAYOUT_HAZARD',
        line: lineNum,
        message: `Physical horizontal property detected on line ${lineNum}; fails mirroring under dir="rtl".`,
        remedy: 'Use CSS logical properties (margin-inline-start, padding-inline-end, inset-inline-start, ms-*, me-*, ps-*, pe-*).',
      });
    }

    // Table without overflow-x-auto containment
    if (
      /<table\b/i.test(line) &&
      !maskedText.includes('overflow-x-auto') &&
      !maskedText.includes('overflow-x: auto')
    ) {
      defects.push({
        id: `TABLE_MISSING_OVERFLOW_${lineNum}`,
        severity: 'P1_CRITICAL',
        category: 'MAJOR_LAYOUT_COLLAPSE',
        line: lineNum,
        message: `Table element lacking horizontal overflow containment on line ${lineNum}.`,
        remedy: 'Wrap <table> in a container with "overflow-x-auto" to prevent mobile viewport blowout.',
      });
    }
  }

  // Validate against VisualDefectSchema cleanly when category maps cleanly
  const validCategories = new Set([
    'MAJOR_LAYOUT_COLLAPSE',
    'ACCESSIBILITY_BARRIER',
    'SLOP_CLICHE_DETECTED',
    'COMPONENT_INCONSISTENCY',
    'TYPOGRAPHY_OR_GRID_VIOLATION',
    'LOW_CONTRAST_FAILURE',
  ]);
  return defects.map(d => {
    if (validCategories.has(d.category)) {
      return VisualDefectSchema.parse(d);
    }
    return d;
  });
}

module.exports = {
  analyzeVisualDefects,
  buildCommentMaskedLines,
};
