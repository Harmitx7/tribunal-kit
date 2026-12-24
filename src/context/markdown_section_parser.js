'use strict';

/**
 * markdown_section_parser.js — Fence- & Heading-Aware Markdown Section Parser
 * Drives both lossless MCP boilerplate excision (PRE-05) and L0-L4 domain rule extraction (PRE-01).
 */

const BOILERPLATE_EXACT_TITLES = new Set([
  'mandatory pre-flight context inspection',
  'pre-flight context inspection',
  'multi-pass execution protocol',
  'multi-pass art direction protocol',
  'tribunal integration',
  'tribunal verification & guardrails',
  'evidence standard (tri-state verification)',
  'evidence standard',
  'pre-flight self-audit checklist',
  'pre-flight self-audit',
  'vbc protocol (verification-before-completion)',
  'vbc protocol (verify -> build -> confirm)',
  'vbc protocol (verify → build → confirm)',
  'verification-before-completion (vbc) protocol',
  'verification-before-completion',
  'llm-specific traps table',
]);

// Headings stripped at H2 only (or standalone duplicates), NEVER eating H3 domain checklists under domain H2s (e.g. browser-audit ## 5. Tribunal Guardrails)
const BOILERPLATE_H2_ONLY_TITLES = new Set([
  'pre-flight checklist',
  'llm-specific traps',
  'activation boundaries',
]);

const GENERIC_SKIP_FOR_L1 = new Set([
  ...BOILERPLATE_EXACT_TITLES,
  ...BOILERPLATE_H2_ONLY_TITLES,
  'edge-case & failure mode matrix',
]);

const HIGH_PRIORITY_L1_PATTERN =
  /\b(?:key rules?|core rules?|critical rules?|hard gates?|purpose[- ]gates?|liveliness dials?|core principles?|invariants?|hallucination traps?|anti[- ]slop|anti[- ]pattern|rules?|do not|avoid|accessibility|wcag|contrast|typography|spatial|color|motion|state|layout|grid|architecture|selection matrix|directives?|exceptions?|fallbacks?|precedence|overrides?|caution|warnings?)\b/i;

function stripLeadingHeadingDecoration(headingText) {
  return String(headingText || '')
    // Strip leading emojis / decorative glyphs safely using ES2018 unicode property escapes or safe character ranges
    .replace(/^[^a-zA-Z0-9\[]+/, '')
    .trim();
}

function splitFrontmatter(markdown) {
  const text = String(markdown || '');
  const normalized = text.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---')) {
    return { frontmatter: '', body: normalized };
  }
  const match = normalized.match(/^---\n[\s\S]*?\n---(?:\n|$)/);
  if (!match) {
    return { frontmatter: '', body: normalized };
  }
  return {
    frontmatter: match[0],
    body: normalized.slice(match[0].length),
  };
}

/**
 * Splits a Markdown body into ordered structural blocks/sections while respecting fenced code blocks.
 */
function parseMarkdownSections(markdownText) {
  const { frontmatter, body } = splitFrontmatter(markdownText);
  const lines = body.split('\n');
  const sections = [];

  let current = {
    level: 0,
    rawHeading: '',
    cleanTitle: '__preamble__',
    startLine: 0,
    lines: [],
  };

  let activeFence = null; // e.g. { char: '`', len: 3 }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!activeFence) {
        activeFence = { char: marker[0], len: marker.length };
      } else if (marker[0] === activeFence.char && marker.length >= activeFence.len) {
        activeFence = null;
      }
      current.lines.push(line);
      continue;
    }

    if (!activeFence) {
      const hMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
      if (hMatch) {
        if (current.rawHeading || current.lines.some(l => l.trim().length > 0)) {
          sections.push(current);
        }
        const level = hMatch[1].length;
        const rawHeading = line;
        const cleanTitle = stripLeadingHeadingDecoration(hMatch[2]).toLowerCase();
        current = {
          level,
          rawHeading,
          cleanTitle,
          startLine: i,
          lines: [line],
        };
        continue;
      }
    }

    current.lines.push(line);
  }

  if (current.rawHeading || current.lines.some(l => l.trim().length > 0)) {
    sections.push(current);
  }

  return { frontmatter, sections };
}

function isBoilerplateSection(section, { includeGenericEdgeMatrix = false } = {}) {
  const title = section.cleanTitle;
  if (BOILERPLATE_EXACT_TITLES.has(title)) return true;
  if (section.level <= 2 && BOILERPLATE_H2_ONLY_TITLES.has(title)) return true;
  if (includeGenericEdgeMatrix && title === 'edge-case & failure mode matrix') return true;
  return false;
}

function stripInlineBadHabitsProse(lines) {
  const out = [];
  let skippingBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/AI coding assistants often fall into specific bad habits/i.test(line)) {
      skippingBlock = true;
      continue;
    }
    if (skippingBlock) {
      if (line.trim() === '' || /^#{1,6}\s+/.test(line)) {
        if (line.trim() !== '') out.push(line);
        skippingBlock = false;
      }
      continue;
    }
    out.push(line);
  }
  return out;
}

/**
 * Lossless Markdown-AST boilerplate stripper replacing unsafe greedy EOF regexes (PRE-05).
 * Excises ONLY exact Tribunal governance boilerplate sections without deleting subsequent domain headings or fenced code blocks.
 */
function stripBoilerplateLossless(text, options = {}) {
  if (!text) return text;
  const { frontmatter, sections } = parseMarkdownSections(text);

  const keptBlocks = [];
  let skipUntilLevel = null;

  for (const sec of sections) {
    // Subsections under a skipped boilerplate parent (e.g. ### under ## Tribunal Verification & Guardrails) are also skipped
    if (skipUntilLevel !== null) {
      if (sec.level > skipUntilLevel) {
        continue;
      }
      skipUntilLevel = null;
    }

    const preserveActivation = options.preserveActivationBoundaries !== false && sec.cleanTitle === 'activation boundaries';
    if (!preserveActivation && isBoilerplateSection(sec, { includeGenericEdgeMatrix: false })) {
      skipUntilLevel = sec.level;
      continue;
    }

    const cleanedLines = stripInlineBadHabitsProse(sec.lines);
    const block = cleanedLines.join('\n').trim();
    if (block) keptBlocks.push(block);
  }

  // Collapse orphan horizontal rules '---' left at section seams
  const joined = keptBlocks.join('\n\n').replace(/(\n---\s*)+$/g, '').trim();
  if (frontmatter && options.preserveFrontmatter) {
    return `${frontmatter.trim()}\n\n${joined}`.trim();
  }
  return joined;
}

/**
 * Extracts Level-1 essential domain decision intelligence (target: ~200-450 tokens / 800-1800 chars).
 * Strictly skips generic P0/pre-flight boilerplate and guarantees L1 <= L2.
 */
function extractKeyRulesDomain(markdownText, options = {}) {
  const maxChars = typeof options.maxChars === 'number' ? options.maxChars : 1650; // ~350-440 tokens in o200k_base
  const { sections } = parseMarkdownSections(markdownText);

  const candidateSections = [];
  let skipUnderBoilerplateLevel = null;

  for (const sec of sections) {
    if (skipUnderBoilerplateLevel !== null) {
      if (sec.level > skipUnderBoilerplateLevel) continue;
      skipUnderBoilerplateLevel = null;
    }
    if (GENERIC_SKIP_FOR_L1.has(sec.cleanTitle)) {
      skipUnderBoilerplateLevel = sec.level || 2;
      continue;
    }
    // Skip title H1 if it has only whitespace/hr lines under it
    const bodyOnlyLines = sec.rawHeading ? sec.lines.slice(1) : sec.lines;
    const meaningfulLines = bodyOnlyLines.filter(l => {
      const t = l.trim();
      return t.length > 0 && t !== '---';
    });
    if (meaningfulLines.length === 0) continue;
    candidateSections.push({
      ...sec,
      priority: HIGH_PRIORITY_L1_PATTERN.test(sec.cleanTitle) ? 2 : 1,
      bodyText: bodyOnlyLines.join('\n').trim(),
    });
  }

  // Order highest-signal rule/invariant/constraint sections first while preserving document order per priority bucket
  const sorted = [
    ...candidateSections.filter(s => s.priority === 2),
    ...candidateSections.filter(s => s.priority === 1),
  ];

  const assembled = [];
  let usedChars = 0;

  for (const sec of sorted) {
    if (usedChars >= maxChars) break;
    const heading = sec.rawHeading ? `${sec.rawHeading}\n` : '';
    const chunk = `${heading}${sec.bodyText}`.trim();
    if (!chunk) continue;
    if (usedChars + chunk.length <= maxChars) {
      assembled.push(chunk);
      usedChars += chunk.length + 2;
    } else {
      const budgetLeft = maxChars - usedChars;
      if (budgetLeft < 120) break;
      const sliced = closeOpenCodeFences(sliceAtLineBoundary(chunk, budgetLeft));
      assembled.push(sliced);
      usedChars += sliced.length;
      break;
    }
  }

  let l1 = assembled.join('\n\n').trim();
  if (!l1) {
    // Graceful last resort for pure-stub skills with zero domain sections
    const { body } = splitFrontmatter(markdownText);
    l1 = sliceAtLineBoundary(body.trim(), Math.min(800, maxChars));
  }
  return l1;
}

function sliceAtLineBoundary(text, maxLen) {
  if (text.length <= maxLen) return text;
  const sub = text.slice(0, maxLen);
  const lastNewline = sub.lastIndexOf('\n');
  return (lastNewline > maxLen * 0.4 ? sub.slice(0, lastNewline) : sub).trimEnd();
}

function closeOpenCodeFences(text) {
  let fence = null;
  for (const line of String(text).split('\n')) {
    const m = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (m) {
      if (!fence) fence = { char: m[1][0], len: m[1].length };
      else if (m[1][0] === fence.char && m[1].length >= fence.len) fence = null;
    }
  }
  if (fence) {
    return `${text}\n${fence.char.repeat(fence.len)}`;
  }
  return text;
}

/**
 * Progressive L0-L4 skill delivery builder.
 * Enforces L1_tokens <= L2_tokens and preserves domain exceptions/decisions.
 */
function buildProgressiveSkillLayers(skill, options = {}) {
  const rawContent = skill.content || '';
  const l0Text = `${skill.name}: ${skill.description || ''}${
    Array.isArray(skill.triggers) && skill.triggers.length
      ? ` [${skill.triggers.slice(0, 4).join(', ')}]`
      : ''
  }`.trim();
  const l2Text = stripBoilerplateLossless(rawContent, { preserveActivationBoundaries: true });
  let l1Text = extractKeyRulesDomain(rawContent, { maxChars: options.l1MaxChars || 1650 });
  if (l1Text.length > l2Text.length && l2Text.length > 0) {
    l1Text = sliceAtLineBoundary(l2Text, l2Text.length);
  }
  return {
    name: skill.name,
    l0: l0Text,
    l1: l1Text,
    l2: l2Text,
    l1SubsetOfL2Valid: l1Text.length <= l2Text.length || l2Text.length === 0,
  };
}

module.exports = {
  parseMarkdownSections,
  stripBoilerplateLossless,
  extractKeyRulesDomain,
  buildProgressiveSkillLayers,
  isBoilerplateSection,
};
