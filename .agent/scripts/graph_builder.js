#!/usr/bin/env node
/**
 * graph_builder.js — Tribunal Kit Macro Graph Mapper & Canonical AST/Lexer Engine
 * Parses project structure for imports, exports, functions, resolution, and cycles
 * using incremental caching and zero external dependencies.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { RED, GREEN, BOLD, DIM, CYAN, RESET, timer, formatMs } = require('./_colors');

const AGENT_DIR = path.join(process.cwd(), '.agent');
const HISTORY_DIR = path.join(AGENT_DIR, 'history');
const CACHE_FILE = path.join(HISTORY_DIR, 'graph-cache.json');
const GRAPH_FILE = path.join(HISTORY_DIR, 'architecture-graph.yaml');

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_CYCLES = 512;
const MAX_CYCLE_STEPS_PER_START = 10000;

// ── Exclusions & Supported Extensions ─────────────────────────────────────────
const DEFAULT_EXCLUSIONS = new Set([
  'node_modules',
  '.git',
  '.next',
  'dist',
  'build',
  'coverage',
  '.agent',
  '.agents',
  '.tribunal',
  'archify',
  'artifacts',
  'target',
  '__pycache__',
]);

const JS_TS_EXTS = ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts'];
const JS_TS_EXT_SET = new Set(JS_TS_EXTS);
const ALL_GRAPH_EXT_SET = new Set([...JS_TS_EXTS, '.py', '.rs', '.go']);

const WINDOWS_RESERVED_DEVICE_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

function isWindowsReservedName(name) {
  return WINDOWS_RESERVED_DEVICE_RE.test(String(name || ''));
}

function assertSafeLocalWrite(targetPath, rootDir) {
  const realRoot = stripVerbatimPrefix(fs.realpathSync(rootDir));
  const resolved = path.resolve(targetPath);
  let cur = resolved;
  while (true) {
    try {
      const lst = fs.lstatSync(cur);
      if (lst.isSymbolicLink()) {
        throw new Error(`Security Violation: Refusing symlink write path ${cur}`);
      }
      const realCur = stripVerbatimPrefix(fs.realpathSync(cur));
      if (!isCanonicalWithin(realRoot, realCur)) {
        throw new Error(`Security Violation: Write target escapes workspace root ${cur}`);
      }
      break;
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        const parent = path.dirname(cur);
        if (!parent || parent === cur) break;
        cur = parent;
        continue;
      }
      throw err;
    }
  }
}

function writeFileAtomicLocal(targetPath, data, rootDir) {
  assertSafeLocalWrite(targetPath, rootDir);
  const dir = path.dirname(targetPath);
  const tmpPath = path.join(dir, `.tmp_${path.basename(targetPath)}_${process.pid}_${Date.now()}`);
  fs.writeFileSync(tmpPath, data);
  fs.renameSync(tmpPath, targetPath);
}

function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizePosixPath(p) {
  return String(p || '').replace(/\\/g, '/');
}

function posixDirname(relPath) {
  const idx = relPath.lastIndexOf('/');
  return idx > 0 ? relPath.slice(0, idx) : '';
}

function posixJoin(base, rel) {
  const joined = !base || base === '.' ? rel : `${base}/${rel}`;
  return path.posix.normalize(normalizePosixPath(joined));
}

function isRelContained(norm) {
  return Boolean(norm) && norm !== '..' && !norm.startsWith('../') && !norm.startsWith('/');
}

function stripVerbatimPrefix(p) {
  if (typeof p !== 'string') return '';
  if (p.startsWith('\\\\?\\UNC\\') || p.startsWith('\\\\?\\unc\\')) {
    return '\\\\' + p.slice(8);
  }
  if (p.startsWith('//?/UNC/') || p.startsWith('//?/unc/')) {
    return '//' + p.slice(8);
  }
  if (p.startsWith('\\\\?\\') || p.startsWith('//?/')) {
    return p.slice(4);
  }
  return p;
}

function isCanonicalWithin(canonicalRoot, candidate) {
  const normRoot = normalizePosixPath(stripVerbatimPrefix(canonicalRoot)).replace(/\/+$/, '');
  const normCand = normalizePosixPath(stripVerbatimPrefix(candidate)).replace(/\/+$/, '');
  if (process.platform === 'win32') {
    const rLow = normRoot.toLowerCase();
    const cLow = normCand.toLowerCase();
    return cLow === rLow || cLow.startsWith(`${rLow}/`);
  }
  return normCand === normRoot || normCand.startsWith(`${normRoot}/`);
}

function relPosixFromRoot(canonicalRoot, fullPath) {
  const rel = normalizePosixPath(path.relative(canonicalRoot, fullPath));
  if (!isRelContained(rel)) return null;
  return rel;
}

// ── GitIgnore Compiler & Matcher ──────────────────────────────────────────────
function globPatternToRegex(pattern) {
  let regexStr = '';
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          regexStr += '(?:.+/)?';
          i += 3;
          continue;
        }
        regexStr += '.*';
        i += 2;
        continue;
      }
      regexStr += '[^/]*';
      i += 1;
      continue;
    }
    if (ch === '?') {
      regexStr += '[^/]';
      i += 1;
      continue;
    }
    if (ch === '[' && pattern.indexOf(']', i + 1) !== -1) {
      const endBracket = pattern.indexOf(']', i + 1);
      const cls = pattern.slice(i + 1, endBracket).replace(/^!/, '^');
      regexStr += `[${cls}]`;
      i = endBracket + 1;
      continue;
    }
    if (ch === '\\' && i + 1 < pattern.length) {
      regexStr += pattern[i + 1].replace(/[.+^${}()|\\[\]]/g, '\\$&');
      i += 2;
      continue;
    }
    regexStr += ch.replace(/[.+^${}()|\\[\]]/g, '\\$&');
    i += 1;
  }
  return regexStr;
}

function compileGitIgnoreLines(rawContent, baseRelDir = '') {
  if (!rawContent || typeof rawContent !== 'string') return [];
  const rules = [];
  for (const rawLine of rawContent.split(/\r?\n/)) {
    let line = rawLine;
    // Strip trailing unescaped spaces
    line = line.replace(/(?<!\\)\s+$/, '');
    if (!line || line.startsWith('#')) continue;

    let negated = false;
    if (line.startsWith('!')) {
      negated = true;
      line = line.slice(1);
    } else if (line.startsWith('\\#') || line.startsWith('\\!')) {
      line = line.slice(1);
    }
    if (!line) continue;

    const dirOnly = line.endsWith('/');
    if (dirOnly) line = line.slice(0, -1);
    if (!line) continue;

    const anchored = line.startsWith('/');
    if (anchored) line = line.slice(1);
    const hasSlash = anchored || line.includes('/');

    const body = globPatternToRegex(line);
    const regex = hasSlash
      ? new RegExp(`^${body}(?:/.*)?$`)
      : new RegExp(`(?:^|/)${body}(?:/.*)?$`);

    rules.push({ baseRelDir, negated, dirOnly, regex });
  }
  return rules;
}

function isGitIgnored(relPosix, isDir, rules) {
  let ignored = false;
  for (const rule of rules) {
    let subRel = relPosix;
    if (rule.baseRelDir) {
      const prefix = `${rule.baseRelDir}/`;
      if (!relPosix.startsWith(prefix)) continue;
      subRel = relPosix.slice(prefix.length);
    }
    if (!subRel) continue;
    if (rule.dirOnly && !isDir) {
      // Check if rule matches any ancestor directory of this file
      const lastSlash = subRel.lastIndexOf('/');
      const dirPart = lastSlash > 0 ? subRel.slice(0, lastSlash) : '';
      if (!dirPart || !rule.regex.test(dirPart)) continue;
    } else if (!rule.regex.test(subRel)) {
      continue;
    }
    ignored = !rule.negated;
  }
  return ignored;
}

function loadGitIgnore(rootDir = process.cwd()) {
  const gitignorePath = path.join(rootDir, '.gitignore');
  try {
    const lst = fs.lstatSync(gitignorePath);
    if (lst.isSymbolicLink() || !lst.isFile()) return [];
    const canonicalRoot = stripVerbatimPrefix(fs.realpathSync(rootDir));
    const realIgnore = stripVerbatimPrefix(fs.realpathSync(gitignorePath));
    if (!isCanonicalWithin(canonicalRoot, realIgnore)) return [];
    return compileGitIgnoreLines(fs.readFileSync(realIgnore, 'utf8'), '');
  } catch {
    return [];
  }
}

function loadGitIgnoreHierarchy(canonicalRoot, relDirParts) {
  let rules = loadGitIgnore(canonicalRoot);
  let curRel = '';
  for (const seg of relDirParts) {
    curRel = curRel ? `${curRel}/${seg}` : seg;
    const subIgnore = path.join(canonicalRoot, curRel, '.gitignore');
    try {
      const lst = fs.lstatSync(subIgnore);
      if (!lst.isSymbolicLink() && lst.isFile()) {
        const realSub = stripVerbatimPrefix(fs.realpathSync(subIgnore));
        if (isCanonicalWithin(canonicalRoot, realSub)) {
          const extra = compileGitIgnoreLines(fs.readFileSync(realSub, 'utf8'), curRel);
          if (extra.length > 0) rules = [...rules, ...extra];
        }
      }
    } catch {
      // no nested .gitignore
    }
  }
  return rules;
}

function isExcluded(filePath, rootDir = process.cwd()) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, filePath);
  const rel = normalizePosixPath(path.relative(resolvedRoot, resolvedTarget));
  const parts = rel.split('/').filter(Boolean);
  if (parts.some(p => DEFAULT_EXCLUSIONS.has(p) || isWindowsReservedName(p))) return true;
  let isDir = false;
  try {
    isDir = fs.statSync(resolvedTarget).isDirectory();
  } catch {
    isDir = false;
  }
  const dirParts = isDir ? parts : parts.slice(0, -1);
  if (dirParts.some(p => p.startsWith('.') && p !== '.' && p !== '..')) return true;
  let canonicalRoot = resolvedRoot;
  try {
    canonicalRoot = stripVerbatimPrefix(fs.realpathSync(resolvedRoot));
  } catch {
    canonicalRoot = resolvedRoot;
  }
  const rules = isRelContained(rel) ? loadGitIgnoreHierarchy(canonicalRoot, dirParts) : loadGitIgnore(canonicalRoot);
  if (rules.length > 0 && isRelContained(rel)) {
    if (isGitIgnored(rel, isDir, rules)) return true;
  }
  return false;
}

// ── Content Hashing ───────────────────────────────────────────────────────────
function getFileHash(filePath) {
  const content = fs.readFileSync(filePath);
  return crypto.createHash('sha1').update(content).digest('hex');
}

// ── Traversal ─────────────────────────────────────────────────────────────────
function walkGraphFiles(rootDir, options = {}) {
  const resolvedRoot = path.resolve(rootDir);
  if (!fs.existsSync(resolvedRoot)) return [];
  let canonicalRoot;
  try {
    canonicalRoot = stripVerbatimPrefix(fs.realpathSync(resolvedRoot));
  } catch {
    return [];
  }

  const allowedExts = options.extensions || ALL_GRAPH_EXT_SET;
  const results = [];
  const rootRules = loadGitIgnore(canonicalRoot);

  function walk(dir, relDir, activeRules) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => compareAscii(a.name, b.name));

    let localRules = activeRules;
    if (relDir !== '') {
      const subIgnore = path.join(dir, '.gitignore');
      try {
        const lst = fs.lstatSync(subIgnore);
        if (!lst.isSymbolicLink() && lst.isFile()) {
          const extra = compileGitIgnoreLines(fs.readFileSync(subIgnore, 'utf8'), relDir);
          if (extra.length > 0) {
            localRules = [...activeRules, ...extra];
          }
        }
      } catch {
        // no nested .gitignore
      }
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (isWindowsReservedName(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      let lst;
      try {
        lst = fs.lstatSync(fullPath);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink()) continue;

      let realEntry;
      try {
        realEntry = stripVerbatimPrefix(fs.realpathSync(fullPath));
      } catch {
        continue;
      }
      if (!isCanonicalWithin(canonicalRoot, realEntry)) continue;

      const relPath = relPosixFromRoot(canonicalRoot, realEntry);
      if (!relPath) continue;

      if (lst.isDirectory()) {
        if (DEFAULT_EXCLUSIONS.has(entry.name) || entry.name.startsWith('.')) continue;
        if (isGitIgnored(relPath, true, localRules)) continue;
        walk(realEntry, relPath, localRules);
      } else if (lst.isFile()) {
        if (isGitIgnored(relPath, false, localRules)) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (allowedExts.has(ext)) {
          results.push({ fullPath: realEntry, relPath, ext });
        }
      }
    }
  }

  walk(canonicalRoot, '', rootRules);
  results.sort((a, b) => compareAscii(a.relPath, b.relPath));
  return results;
}

function walkDir(dir, fileList = []) {
  const walked = walkGraphFiles(dir, { extensions: JS_TS_EXT_SET });
  for (const item of walked) {
    fileList.push(item.fullPath);
  }
  return fileList;
}

// ── Pure-JS Tokenizer & Structural Parser for JS/TS ───────────────────────────
const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'default',
  'yield',
  'await',
  'typeof',
  'void',
  'delete',
  'in',
  'instanceof',
  'of',
  'else',
  'do',
  'new',
  'export',
]);

const REGEX_PRECEDING_PUNCTS = new Set([
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '?',
  '=',
  '=>',
  '!',
  '~',
  '+',
  '-',
  '*',
  '/',
  '%',
  '<',
  '>',
  '&',
  '|',
  '^',
  '&&',
  '||',
  '??',
  '...',
]);

function canStartRegex(prevToken, prevPrevToken = null) {
  if (!prevToken) return true;
  if (prevToken.type === 'punct') return REGEX_PRECEDING_PUNCTS.has(prevToken.value);
  if (prevToken.type === 'id') {
    if (prevPrevToken && prevPrevToken.type === 'punct' && (prevPrevToken.value === '.' || prevPrevToken.value === '?.')) {
      return false;
    }
    return REGEX_PRECEDING_KEYWORDS.has(prevToken.value);
  }
  return false;
}

function isIdentStartChar(ch) {
  if (!ch) return false;
  const c = ch.charCodeAt(0);
  if (c === 0xfeff) return false;
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    c === 95 ||
    c === 36 ||
    c >= 128
  );
}

function isIdentPartChar(ch) {
  if (!ch) return false;
  const c = ch.charCodeAt(0);
  if (c === 0xfeff) return false;
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    (c >= 48 && c <= 57) ||
    c === 95 ||
    c === 36 ||
    c >= 128
  );
}

function decodeEscapeSequence(source, backslashIdx) {
  const n = source.length;
  const next = source[backslashIdx + 1];
  if (next === '\r') {
    const step = source[backslashIdx + 2] === '\n' ? 3 : 2;
    return { text: '', nextIdx: backslashIdx + step, newline: true };
  }
  if (next === '\n') return { text: '', nextIdx: backslashIdx + 2, newline: true };
  if (next === 'n') return { text: '\n', nextIdx: backslashIdx + 2, newline: false };
  if (next === 'r') return { text: '\r', nextIdx: backslashIdx + 2, newline: false };
  if (next === 't') return { text: '\t', nextIdx: backslashIdx + 2, newline: false };
  if (next === 'b') return { text: '\b', nextIdx: backslashIdx + 2, newline: false };
  if (next === 'f') return { text: '\f', nextIdx: backslashIdx + 2, newline: false };
  if (next === 'v') return { text: '\v', nextIdx: backslashIdx + 2, newline: false };
  if (next === '0' && !(source[backslashIdx + 2] >= '0' && source[backslashIdx + 2] <= '7')) {
    return { text: '\0', nextIdx: backslashIdx + 2, newline: false };
  }
  if (next === 'x' && backslashIdx + 3 < n) {
    const hex = source.slice(backslashIdx + 2, backslashIdx + 4);
    if (/^[0-9a-fA-F]{2}$/.test(hex)) {
      return { text: String.fromCharCode(parseInt(hex, 16)), nextIdx: backslashIdx + 4, newline: false };
    }
  }
  if (next === 'u') {
    if (source[backslashIdx + 2] === '{') {
      const closeIdx = source.indexOf('}', backslashIdx + 3);
      if (closeIdx !== -1 && closeIdx - (backslashIdx + 3) >= 1 && closeIdx - (backslashIdx + 3) <= 8) {
        const hex = source.slice(backslashIdx + 3, closeIdx);
        if (/^[0-9a-fA-F]+$/.test(hex)) {
          const cp = parseInt(hex, 16);
          if (cp <= 0x10ffff) {
            return { text: String.fromCodePoint(cp), nextIdx: closeIdx + 1, newline: false };
          }
        }
      }
    } else if (backslashIdx + 5 < n) {
      const hex = source.slice(backslashIdx + 2, backslashIdx + 6);
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        return { text: String.fromCharCode(parseInt(hex, 16)), nextIdx: backslashIdx + 6, newline: false };
      }
    }
  }
  return { text: next, nextIdx: backslashIdx + 2, newline: false };
}

function tokenizeJsTs(source, allowJsx = false) {
  if (typeof source === 'string' && source.charCodeAt(0) === 0xfeff) {
    source = source.slice(1);
  }
  const n = source.length;
  const tokens = [];
  const lexErrors = [];
  let i = 0;
  let line = 1;
  let prevToken = null;
  let prevPrevToken = null;
  const templateBraceStack = [];
  const jsxStack = [];

  if (source.startsWith('#!')) {
    while (i < n && source[i] !== '\n') i++;
  }

  function pushTok(type, value, startLine) {
    const tok = { type, value, line: startLine };
    tokens.push(tok);
    prevPrevToken = prevToken;
    prevToken = tok;
    return tok;
  }

  function scanTemplateContinuation() {
    let literal = '';
    let hasExpr = false;
    const startLine = line;
    while (i < n) {
      const ch = source[i];
      if (ch === '\\' && i + 1 < n) {
        const esc = decodeEscapeSequence(source, i);
        if (esc.newline) line++;
        literal += esc.text;
        i = esc.nextIdx;
        continue;
      }
      if (ch === '$' && source[i + 1] === '{') {
        hasExpr = true;
        i += 2;
        pushTok('tmpl_part', literal, startLine);
        templateBraceStack.push({ braceDepth: 1 });
        return;
      }
      if (ch === '`') {
        i += 1;
        pushTok(hasExpr ? 'tmpl_tail' : 'str', literal, startLine);
        return;
      }
      if (ch === '\n') line++;
      literal += ch;
      i += 1;
    }
    lexErrors.push('Unterminated template literal');
  }

  function skipWsAndCommentsRaw(pos) {
    let p = pos;
    while (p < n) {
      const c = source[p];
      if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
        p++;
      } else if (c === '/' && source[p + 1] === '/') {
        p += 2;
        while (p < n && source[p] !== '\n') p++;
      } else if (c === '/' && source[p + 1] === '*') {
        p += 2;
        while (p + 1 < n && !(source[p] === '*' && source[p + 1] === '/')) p++;
        p = Math.min(n, p + 2);
      } else {
        break;
      }
    }
    return p;
  }

  function isArrowAfterAngleClose(afterGtPos) {
    let p = skipWsAndCommentsRaw(afterGtPos);
    if (source[p] !== '(') return false;
    let depth = 0;
    while (p < n) {
      const c = source[p];
      if (c === '\'' || c === '"' || c === '`') {
        const q = c;
        p++;
        while (p < n) {
          if (source[p] === '\\' && p + 1 < n) {
            p += 2;
            continue;
          }
          if (source[p] === q) {
            p++;
            break;
          }
          if (q !== '`' && source[p] === '\n') break;
          p++;
        }
        continue;
      }
      if (c === '/' && source[p + 1] === '/') {
        p += 2;
        while (p < n && source[p] !== '\n') p++;
        continue;
      }
      if (c === '/' && source[p + 1] === '*') {
        p += 2;
        while (p + 1 < n && !(source[p] === '*' && source[p + 1] === '/')) p++;
        p = Math.min(n, p + 2);
        continue;
      }
      if (c === '(') depth++;
      else if (c === ')') {
        depth--;
        if (depth === 0) {
          p++;
          break;
        }
      }
      p++;
    }
    if (depth !== 0) return false;
    p = skipWsAndCommentsRaw(p);
    if (source[p] === '=' && source[p + 1] === '>') return true;
    if (source[p] === ':') {
      p++;
      let td = 0;
      while (p < n) {
        const c = source[p];
        if (c === '\'' || c === '"' || c === '`') {
          const q = c;
          p++;
          while (p < n) {
            if (source[p] === '\\' && p + 1 < n) {
              p += 2;
              continue;
            }
            if (source[p] === q) {
              p++;
              break;
            }
            p++;
          }
          continue;
        }
        if (c === '(' || c === '{' || c === '[' || c === '<') td++;
        else if (c === ')' || c === '}' || c === ']' || c === '>') td--;
        else if (td <= 0 && c === '=' && source[p + 1] === '>') return true;
        else if (td <= 0 && (c === ';' || c === ',' || c === '=' || c === '{')) return false;
        p++;
      }
    }
    return false;
  }

  function tryEnterJsx() {
    if (!allowJsx || !canStartRegex(prevToken, prevPrevToken)) return false;
    const next = source[i + 1];
    if (next !== '>' && !isIdentStartChar(next)) return false;
    if (next === '>') {
      if (source.indexOf('</>', i + 2) === -1) return false;
      jsxStack.push({ mode: 'text', tag: '' });
      i += 2;
      pushTok('jsx', '<>', line);
      return true;
    }
    let j = i + 1;
    while (j < n && (isIdentPartChar(source[j]) || source[j] === '.' || source[j] === ':')) j++;
    const afterName = source[j];
    if (
      afterName === '>' ||
      afterName === '/' ||
      afterName === ' ' ||
      afterName === '\t' ||
      afterName === '\r' ||
      afterName === '\n'
    ) {
      const tagName = source.slice(i + 1, j);
      if (afterName === ' ' || afterName === '\t' || afterName === '\r' || afterName === '\n') {
        const rest = source.slice(j).trimStart();
        if (
          (rest.startsWith('extends') && (rest.length === 7 || /[\s<]/.test(rest[7]))) ||
          rest.startsWith(',') ||
          rest.startsWith('=')
        ) {
          return false;
        }
      }
      if (afterName === '>') {
        if (isArrowAfterAngleClose(j + 1)) return false;
        if (source.indexOf(`</${tagName}`, j + 1) === -1) return false;
      }
      jsxStack.push({ mode: 'tag', tag: tagName, braceDepth: 0 });
      i = j;
      pushTok('jsx', `<${tagName}`, line);
      return true;
    }
    return false;
  }

  while (i < n) {
    // Handle JSX child text mode
    const topJsx = jsxStack.length > 0 ? jsxStack[jsxStack.length - 1] : null;
    if (topJsx && topJsx.mode === 'text') {
      const ch = source[i];
      if (ch === '<') {
        if (source[i + 1] === '/') {
          // Closing tag </...>
          i += 2;
          while (i < n && source[i] !== '>') {
            if (source[i] === '\n') line++;
            i++;
          }
          if (i < n) i++;
          jsxStack.pop();
          pushTok('jsx', '</>', line);
          continue;
        }
        if (source[i + 1] === '>' || isIdentStartChar(source[i + 1])) {
          if (source[i + 1] === '>') {
            jsxStack.push({ mode: 'text', tag: '' });
            i += 2;
            pushTok('jsx', '<>', line);
            continue;
          }
          let j = i + 1;
          while (j < n && (isIdentPartChar(source[j]) || source[j] === '.' || source[j] === ':')) {
            j++;
          }
          const tagName = source.slice(i + 1, j);
          jsxStack.push({ mode: 'tag', tag: tagName, braceDepth: 0 });
          i = j;
          pushTok('jsx', `<${tagName}`, line);
          continue;
        }
      }
      if (ch === '{') {
        topJsx.mode = 'expr';
        topJsx.braceDepth = 1;
        i++;
        pushTok('punct', '{', line);
        continue;
      }
      if (ch === '\n') line++;
      i++;
      continue;
    }

    const ch = source[i];
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i++;
      continue;
    }
    if (ch === '\n') {
      line++;
      i++;
      continue;
    }

    // Comments
    if (ch === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      let closed = false;
      while (i < n) {
        if (source[i] === '*' && source[i + 1] === '/') {
          i += 2;
          closed = true;
          break;
        }
        if (source[i] === '\n') line++;
        i++;
      }
      if (!closed) lexErrors.push('Unterminated block comment');
      continue;
    }

    // String literals
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      const startLine = line;
      i++;
      let val = '';
      let closed = false;
      while (i < n) {
        const c = source[i];
        if (c === '\\' && i + 1 < n) {
          const esc = decodeEscapeSequence(source, i);
          if (esc.newline) line++;
          val += esc.text;
          i = esc.nextIdx;
          continue;
        }
        if (c === quote) {
          i++;
          closed = true;
          break;
        }
        if (c === '\n') {
          line++;
          break;
        }
        val += c;
        i++;
      }
      if (!closed) lexErrors.push('Unterminated string literal');
      pushTok('str', val, startLine);
      continue;
    }

    // Template literals
    if (ch === '`') {
      const startLine = line;
      i++;
      let literal = '';
      let hasExpr = false;
      let closed = false;
      while (i < n) {
        const c = source[i];
        if (c === '\\' && i + 1 < n) {
          const esc = decodeEscapeSequence(source, i);
          if (esc.newline) line++;
          literal += esc.text;
          i = esc.nextIdx;
          continue;
        }
        if (c === '$' && source[i + 1] === '{') {
          hasExpr = true;
          i += 2;
          pushTok('tmpl_head', literal, startLine);
          templateBraceStack.push({ braceDepth: 1 });
          closed = true;
          break;
        }
        if (c === '`') {
          i++;
          closed = true;
          pushTok('str', literal, startLine);
          break;
        }
        if (c === '\n') line++;
        literal += c;
        i++;
      }
      if (!closed && !hasExpr) lexErrors.push('Unterminated template literal');
      continue;
    }

    // Regex literal
    if (ch === '/' && canStartRegex(prevToken, prevPrevToken)) {
      const startLine = line;
      i++;
      let inClass = false;
      let closed = false;
      while (i < n) {
        const c = source[i];
        if (c === '\\' && i + 1 < n) {
          i += 2;
          continue;
        }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) {
          i++;
          closed = true;
          break;
        } else if (c === '\n') {
          line++;
          break;
        }
        i++;
      }
      while (i < n && /[a-zA-Z]/.test(source[i])) i++;
      if (!closed) lexErrors.push('Unterminated regular expression literal');
      pushTok('regex', '//', startLine);
      continue;
    }

    // JSX tag entry / exit
    if (topJsx && topJsx.mode === 'tag' && topJsx.braceDepth === 0) {
      if (ch === '/' && source[i + 1] === '>') {
        i += 2;
        jsxStack.pop();
        pushTok('jsx', '/>', line);
        continue;
      }
      if (ch === '>') {
        i++;
        if (topJsx.tag && source.indexOf(`</${topJsx.tag}`, i) === -1) {
          jsxStack.pop();
        } else {
          topJsx.mode = 'text';
        }
        pushTok('jsx', '>', line);
        continue;
      }
    }

    if (ch === '<' && tryEnterJsx()) {
      continue;
    }

    // Numbers
    if ((ch >= '0' && ch <= '9') || (ch === '.' && source[i + 1] >= '0' && source[i + 1] <= '9')) {
      const start = i;
      i++;
      while (i < n && /[0-9a-zA-Z_.]/.test(source[i])) i++;
      pushTok('num', source.slice(start, i), line);
      continue;
    }

    // Identifiers / keywords
    if (isIdentStartChar(ch)) {
      const start = i;
      i++;
      while (i < n && isIdentPartChar(source[i])) i++;
      pushTok('id', source.slice(start, i), line);
      continue;
    }

    // Template interpolation brace tracking
    if (ch === '{') {
      if (templateBraceStack.length > 0) {
        templateBraceStack[templateBraceStack.length - 1].braceDepth++;
      }
      if (topJsx && (topJsx.mode === 'tag' || topJsx.mode === 'expr')) {
        topJsx.braceDepth++;
      }
      i++;
      pushTok('punct', '{', line);
      continue;
    }
    if (ch === '}') {
      if (templateBraceStack.length > 0) {
        const topT = templateBraceStack[templateBraceStack.length - 1];
        topT.braceDepth--;
        if (topT.braceDepth === 0) {
          templateBraceStack.pop();
          i++;
          scanTemplateContinuation();
          continue;
        }
      }
      if (topJsx && (topJsx.mode === 'tag' || topJsx.mode === 'expr')) {
        topJsx.braceDepth--;
        if (topJsx.braceDepth === 0 && topJsx.mode === 'expr') {
          topJsx.mode = 'text';
        }
      }
      i++;
      pushTok('punct', '}', line);
      continue;
    }

    // Multi-char punctuators
    const three = source.slice(i, i + 3);
    if (three === '...' || three === '===' || three === '!==') {
      i += 3;
      pushTok('punct', three, line);
      continue;
    }
    const two = source.slice(i, i + 2);
    if (
      two === '=>' ||
      two === '==' ||
      two === '!=' ||
      two === '<=' ||
      two === '>=' ||
      two === '&&' ||
      two === '||' ||
      two === '??' ||
      two === '++' ||
      two === '--' ||
      two === '+=' ||
      two === '-=' ||
      two === '*=' ||
      two === '/=' ||
      two === '%=' ||
      two === '?.' ||
      two === '::'
    ) {
      i += 2;
      pushTok('punct', two, line);
      continue;
    }

    i++;
    pushTok('punct', ch, line);
  }

  return { tokens, lexErrors };
}

function validateTokenBrackets(tokens, lexErrors) {
  const errors = new Set(lexErrors);
  const stack = [];
  for (const tok of tokens) {
    if (tok.type !== 'punct') continue;
    if (tok.value === '(' || tok.value === '{' || tok.value === '[') {
      stack.push(tok.value);
    } else if (tok.value === ')' || tok.value === '}' || tok.value === ']') {
      const expected = tok.value === ')' ? '(' : tok.value === '}' ? '{' : '[';
      if (stack.length === 0 || stack[stack.length - 1] !== expected) {
        errors.add(`Unexpected token '${tok.value}' at line ${tok.line}`);
      } else {
        stack.pop();
      }
    }
  }
  if (stack.length > 0) {
    errors.add(`Unclosed '${stack[stack.length - 1]}' delimiter`);
  }
  return Array.from(errors);
}

function skipBalanced(tokens, idx, openP, closeP) {
  let depth = 0;
  let i = idx;
  while (i < tokens.length) {
    const t = tokens[i];
    if (t.type === 'punct' && t.value === openP) depth++;
    else if (t.type === 'punct' && t.value === closeP) {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return i;
}

function skipBalancedAngles(tokens, idx) {
  if (idx >= tokens.length || tokens[idx].type !== 'punct' || tokens[idx].value !== '<') return idx;
  let depth = 0;
  let i = idx;
  while (i < tokens.length) {
    const t = tokens[i];
    if (t.type === 'punct' && t.value === '<') depth++;
    else if (t.type === 'punct' && t.value === '>') {
      depth--;
      if (depth === 0) return i + 1;
    } else if (t.type === 'punct' && (t.value === ';' || t.value === '{' || t.value === '}')) {
      return idx;
    }
    i++;
  }
  return idx;
}

function extractBindingNamesFromPattern(tokens, idx, outSet) {
  if (idx >= tokens.length) return idx;
  const tok = tokens[idx];
  if (tok.type === 'id') {
    outSet.add(tok.value);
    return idx + 1;
  }
  if (tok.type === 'punct' && tok.value === '{') {
    let i = idx + 1;
    let depth = 1;
    while (i < tokens.length && depth > 0) {
      const t = tokens[i];
      if (t.type === 'punct' && t.value === '{') {
        depth++;
        i++;
      } else if (t.type === 'punct' && t.value === '}') {
        depth--;
        i++;
      } else if (t.type === 'punct' && t.value === '...') {
        i++;
        i = extractBindingNamesFromPattern(tokens, i, outSet);
      } else if (t.type === 'id' && depth === 1) {
        const next = tokens[i + 1];
        if (next && next.type === 'punct' && next.value === ':') {
          i = extractBindingNamesFromPattern(tokens, i + 2, outSet);
        } else {
          outSet.add(t.value);
          i++;
        }
        // Skip default value `= expr` at depth 1
        if (tokens[i] && tokens[i].type === 'punct' && tokens[i].value === '=') {
          i++;
          while (i < tokens.length) {
            const ct = tokens[i];
            if (ct.type === 'punct' && (ct.value === ',' || ct.value === '}')) break;
            if (ct.type === 'punct' && ct.value === '(') i = skipBalanced(tokens, i, '(', ')');
            else if (ct.type === 'punct' && ct.value === '{') i = skipBalanced(tokens, i, '{', '}');
            else if (ct.type === 'punct' && ct.value === '[') i = skipBalanced(tokens, i, '[', ']');
            else i++;
          }
        }
      } else if (t.type === 'punct' && (t.value === '(' || t.value === '[')) {
        i = skipBalanced(tokens, i, t.value, t.value === '(' ? ')' : ']');
      } else {
        i++;
      }
    }
    return i;
  }
  if (tok.type === 'punct' && tok.value === '[') {
    let i = idx + 1;
    while (i < tokens.length) {
      const t = tokens[i];
      if (t.type === 'punct' && t.value === ']') return i + 1;
      if (t.type === 'punct' && t.value === ',') {
        i++;
        continue;
      }
      if (t.type === 'punct' && t.value === '...') {
        i++;
      }
      i = extractBindingNamesFromPattern(tokens, i, outSet);
      if (tokens[i] && tokens[i].type === 'punct' && tokens[i].value === '=') {
        i++;
        while (i < tokens.length) {
          const ct = tokens[i];
          if (ct.type === 'punct' && (ct.value === ',' || ct.value === ']')) break;
          if (ct.type === 'punct' && ct.value === '(') i = skipBalanced(tokens, i, '(', ')');
          else if (ct.type === 'punct' && ct.value === '{') i = skipBalanced(tokens, i, '{', '}');
          else if (ct.type === 'punct' && ct.value === '[') i = skipBalanced(tokens, i, '[', ']');
          else i++;
        }
      }
    }
    return i;
  }
  return idx + 1;
}

function isFunctionInitializer(tokens, initIdx) {
  let i = initIdx;
  while (i < tokens.length && tokens[i].type === 'punct' && tokens[i].value === '(') {
    // Check if this `(` is actually arrow params `(...) =>` rather than wrapping parens
    const afterParen = skipBalanced(tokens, i, '(', ')');
    let j = afterParen;
    if (j < tokens.length && tokens[j].type === 'punct' && tokens[j].value === ':') {
      // Skip TS return type annotation until `=>` or `,` / `;`
      j++;
      let d = 0;
      while (j < tokens.length) {
        const t = tokens[j];
        if (t.type === 'punct' && (t.value === '(' || t.value === '{' || t.value === '[' || t.value === '<')) d++;
        else if (t.type === 'punct' && (t.value === ')' || t.value === '}' || t.value === ']' || t.value === '>')) d--;
        else if (d <= 0 && t.type === 'punct' && t.value === '=>') return true;
        else if (d <= 0 && t.type === 'punct' && (t.value === ';' || t.value === ',' || t.value === '=')) break;
        j++;
      }
    }
    if (j < tokens.length && tokens[j].type === 'punct' && tokens[j].value === '=>') {
      return true;
    }
    // Otherwise it might be parenthesized `(async () => ...)`
    i++;
  }
  if (i >= tokens.length) return false;
  if (tokens[i].type === 'id' && tokens[i].value === 'async') i++;
  if (i >= tokens.length) return false;
  if (tokens[i].type === 'id' && tokens[i].value === 'function') return true;
  if (tokens[i].type === 'punct' && tokens[i].value === '<') {
    i = skipBalancedAngles(tokens, i);
  }
  if (i < tokens.length && tokens[i].type === 'id') {
    if (tokens[i + 1] && tokens[i + 1].type === 'punct' && tokens[i + 1].value === '=>') {
      return true;
    }
  }
  if (i < tokens.length && tokens[i].type === 'punct' && tokens[i].value === '(') {
    let j = skipBalanced(tokens, i, '(', ')');
    if (j < tokens.length && tokens[j].type === 'punct' && tokens[j].value === ':') {
      j++;
      let d = 0;
      while (j < tokens.length) {
        const t = tokens[j];
        if (t.type === 'punct' && (t.value === '(' || t.value === '{' || t.value === '[' || t.value === '<')) d++;
        else if (t.type === 'punct' && (t.value === ')' || t.value === '}' || t.value === ']' || t.value === '>')) d--;
        else if (d <= 0 && t.type === 'punct' && t.value === '=>') return true;
        else if (d <= 0 && t.type === 'punct' && (t.value === ';' || t.value === ',' || t.value === '=')) break;
        j++;
      }
    }
    if (j < tokens.length && tokens[j].type === 'punct' && tokens[j].value === '=>') {
      return true;
    }
  }
  return false;
}

const NON_ASI_PREV_IDS = new Set([
  'as',
  'satisfies',
  'instanceof',
  'in',
  'of',
  'typeof',
  'void',
  'delete',
  'await',
  'yield',
  'new',
  'return',
  'throw',
  'case',
  'else',
  'do',
  'export',
]);

const CONTINUATION_NEXT_PUNCTS = new Set([
  '.',
  '?.',
  '[',
  '(',
  '+',
  '-',
  '*',
  '/',
  '%',
  '&&',
  '||',
  '??',
  '?',
  ':',
  ',',
  ';',
  '=',
  '==',
  '===',
  '!=',
  '!==',
  '<',
  '>',
  '<=',
  '>=',
  '&',
  '|',
  '^',
  '=>',
]);

function isAsiBoundary(tokens, idx) {
  if (idx <= 0 || idx >= tokens.length) return false;
  const t = tokens[idx];
  const prev = tokens[idx - 1];
  if (!prev || t.line <= prev.line) return false;
  const prevCanEnd =
    (prev.type === 'id' && !NON_ASI_PREV_IDS.has(prev.value)) ||
    prev.type === 'num' ||
    prev.type === 'str' ||
    prev.type === 'regex' ||
    prev.type === 'tmpl_tail' ||
    prev.type === 'jsx' ||
    (prev.type === 'punct' && (prev.value === ')' || prev.value === ']' || prev.value === '}' || prev.value === '++' || prev.value === '--'));
  if (!prevCanEnd) return false;
  if (t.type === 'tmpl_part' || t.type === 'tmpl_tail') return false;
  if (t.type === 'punct' && CONTINUATION_NEXT_PUNCTS.has(t.value)) return false;
  if (t.type === 'id' && (t.value === 'as' || t.value === 'satisfies' || t.value === 'instanceof' || t.value === 'in')) {
    return false;
  }
  return true;
}

function skipDecorators(tokens, idx) {
  let j = idx;
  while (j < tokens.length && tokens[j].type === 'punct' && tokens[j].value === '@') {
    j++;
    if (tokens[j]?.type === 'punct' && tokens[j].value === '(') {
      j = skipBalanced(tokens, j, '(', ')');
      continue;
    }
    if (tokens[j]?.type === 'id') {
      j++;
      while (tokens[j]?.type === 'punct' && tokens[j].value === '.' && tokens[j + 1]?.type === 'id') {
        j += 2;
      }
      if (tokens[j]?.type === 'punct' && tokens[j].value === '<') {
        j = skipBalancedAngles(tokens, j);
      }
      if (tokens[j]?.type === 'punct' && tokens[j].value === '(') {
        j = skipBalanced(tokens, j, '(', ')');
      }
    }
  }
  return j;
}

function hasFunctionBodyAfterParams(tokens, parenStartIdx) {
  let r = skipBalanced(tokens, parenStartIdx, '(', ')');
  const n = tokens.length;
  if (r < n && tokens[r].type === 'punct' && tokens[r].value === ':') {
    const colonIdx = r;
    let prevTok = tokens[r];
    r++;
    while (r < n) {
      const t = tokens[r];
      if (t.type === 'punct' && t.value === ';') return false;
      if (t.type === 'punct' && (t.value === '(' || t.value === '[' || t.value === '<')) {
        const nextR =
          t.value === '<'
            ? skipBalancedAngles(tokens, r)
            : skipBalanced(tokens, r, t.value, t.value === '(' ? ')' : ']');
        if (nextR === r) return false;
        prevTok = tokens[nextR - 1] || prevTok;
        r = nextR;
        continue;
      }
      if (t.type === 'punct' && t.value === '{') {
        const isTypeObjectStart =
          prevTok &&
          ((prevTok.type === 'punct' &&
            (prevTok.value === ':' ||
              prevTok.value === '|' ||
              prevTok.value === '&' ||
              prevTok.value === '=>' ||
              prevTok.value === '?')) ||
            (prevTok.type === 'id' && (prevTok.value === 'extends' || prevTok.value === 'is')));
        if (isTypeObjectStart) {
          const nextR = skipBalanced(tokens, r, '{', '}');
          prevTok = tokens[nextR - 1] || prevTok;
          r = nextR;
          continue;
        }
        return true;
      }
      if (r > colonIdx + 1 && t.line > prevTok.line) {
        // ASI check inside TS return type (if no continuation operator)
        const prevContinues =
          (prevTok.type === 'punct' && [':', '|', '&', '=>', '?', '.', '<', '(', '['].includes(prevTok.value)) ||
          (prevTok.type === 'id' && ['extends', 'is', 'asserts', 'keyof', 'typeof', 'readonly', 'infer'].includes(prevTok.value));
        const nextContinues =
          (t.type === 'punct' && ['|', '&', '?', ':', '[', '<', '.', '=>'].includes(t.value)) ||
          (t.type === 'id' && ['extends', 'is'].includes(t.value));
        if (!prevContinues && !nextContinues) return false;
      }
      prevTok = t;
      r++;
    }
    return false;
  }
  if (r < n && tokens[r].type === 'punct' && tokens[r].value === '{') {
    return true;
  }
  return false;
}

function findBalancedGenericAngleClose(tokens, ltIdx) {
  const prev = ltIdx > 0 ? tokens[ltIdx - 1] : null;
  const precededByExprStart =
    prev &&
    ((prev.type === 'punct' && ['=', '(', ',', ':', '=>'].includes(prev.value)) ||
      (prev.type === 'id' && ['return', 'await', 'async', 'yield', 'throw'].includes(prev.value)));
  let ad = 1;
  let pd = 0;
  let bd = 0;
  let cd = 0;
  const limit = Math.min(tokens.length, ltIdx + 96);
  for (let j = ltIdx + 1; j < limit; j++) {
    const t = tokens[j];
    if (t.type === 'punct') {
      if (t.value === '(') pd++;
      else if (t.value === ')') pd--;
      else if (t.value === '[') bd++;
      else if (t.value === ']') bd--;
      else if (t.value === '{') cd++;
      else if (t.value === '}') cd--;
      else if (t.value === ';' && pd === 0 && bd === 0 && cd === 0) return -1;
      else if (t.value === '<' && pd === 0 && bd === 0 && cd === 0) ad++;
      else if (t.value === '>' && pd === 0 && bd === 0 && cd === 0) {
        ad--;
        if (ad === 0) {
          const next = tokens[j + 1];
          if (precededByExprStart || (next && next.type === 'punct' && next.value === '(')) {
            return j;
          }
          return -1;
        }
      }
      if (pd < 0 || bd < 0 || cd < 0) return -1;
    }
  }
  return -1;
}

function parseVariableDeclarators(tokens, startIdx, isExport, exportsSet, functionsSet, parseErrors = null) {
  let i = startIdx;
  while (i < tokens.length) {
    const startTok = tokens[i];
    if (
      !startTok ||
      (startTok.type !== 'id' &&
        !(startTok.type === 'punct' && (startTok.value === '{' || startTok.value === '[')))
    ) {
      if (parseErrors) {
        const errLine = startTok ? startTok.line : tokens[startIdx - 1]?.line || 1;
        parseErrors.push(`Malformed variable declaration at line ${errLine}`);
      }
      return startIdx;
    }
    const names = new Set();
    const isSimpleId = startTok.type === 'id';
    const simpleName = isSimpleId ? startTok.value : null;
    i = extractBindingNamesFromPattern(tokens, i, names);
    if (isExport) {
      for (const n of names) exportsSet.add(n);
    }

    // Optional TS type annotation `: Type` before `=`
    if (tokens[i] && tokens[i].type === 'punct' && tokens[i].value === ':') {
      i++;
      let d = 0;
      while (i < tokens.length) {
        const t = tokens[i];
        if (t.type === 'punct' && (t.value === '(' || t.value === '{' || t.value === '[' || t.value === '<')) d++;
        else if (t.type === 'punct' && (t.value === ')' || t.value === '}' || t.value === ']' || t.value === '>')) d--;
        else if (d <= 0 && t.type === 'punct' && (t.value === '=' || t.value === ',' || t.value === ';')) break;
        else if (d <= 0 && isAsiBoundary(tokens, i)) return startIdx;
        i++;
      }
    }

    if (tokens[i] && tokens[i].type === 'punct' && tokens[i].value === '=') {
      i++;
      if (isSimpleId && simpleName && isFunctionInitializer(tokens, i)) {
        functionsSet.add(simpleName);
      }
      // Advance to `,` or `;` or next top-level statement boundary (ASI)
      while (i < tokens.length) {
        const t = tokens[i];
        if (t.type === 'punct' && (t.value === ',' || t.value === ';')) break;
        if (isAsiBoundary(tokens, i)) return startIdx;
        if (t.type === 'punct' && t.value === '(') i = skipBalanced(tokens, i, '(', ')');
        else if (t.type === 'punct' && t.value === '{') i = skipBalanced(tokens, i, '{', '}');
        else if (t.type === 'punct' && t.value === '[') i = skipBalanced(tokens, i, '[', ']');
        else if (t.type === 'punct' && t.value === '<') {
          const closeAngle = findBalancedGenericAngleClose(tokens, i);
          if (closeAngle !== -1) {
            i = closeAngle + 1;
          } else {
            i++;
          }
        } else i++;
      }
    }

    if (tokens[i] && tokens[i].type === 'punct' && tokens[i].value === ',') {
      i++;
      continue;
    }
    break;
  }
  return startIdx;
}

function extractJsTs(content, filePath = 'file.ts') {
  if (typeof content === 'string' && content.charCodeAt(0) === 0xfeff) {
    content = content.slice(1);
  }
  const ext = path.extname(filePath).toLowerCase();
  const isTs = ext === '.ts' || ext === '.tsx' || ext === '.mts' || ext === '.cts';
  const allowJsx = ext === '.jsx' || ext === '.tsx' || ext === '.js';
  const language = isTs ? 'typescript' : 'javascript';

  const { tokens, lexErrors } = tokenizeJsTs(content, allowJsx);
  const parseErrors = validateTokenBrackets(tokens, lexErrors);

  const imports = new Set();
  const exports = new Set();
  const functions = new Set();

  let i = 0;
  const n = tokens.length;

  const isStmtBoundary = idx => {
    if (idx === 0) return true;
    const prev = tokens[idx - 1];
    if (prev.type === 'punct' && (prev.value === ';' || prev.value === '{' || prev.value === '}')) {
      return true;
    }
    return prev.line < tokens[idx].line;
  };

  const stmtBoundaryOverrides = new Set();
  for (let idx = 0; idx < n; idx++) {
    if (tokens[idx].type === 'punct' && tokens[idx].value === '@' && isStmtBoundary(idx)) {
      const afterDec = skipDecorators(tokens, idx);
      if (tokens[afterDec]?.type === 'id' && tokens[afterDec].value === 'export') {
        stmtBoundaryOverrides.add(afterDec);
      }
    }
  }
  const isEffectiveStmtBoundary = idx => isStmtBoundary(idx) || stmtBoundaryOverrides.has(idx);

  function checkAndRecordFunction(fnName, fnTokLine, afterNameIdx) {
    let p = afterNameIdx;
    if (tokens[p]?.value === '<') p = skipBalancedAngles(tokens, p);
    if (tokens[p]?.value === '(') {
      const r = skipBalanced(tokens, p, '(', ')');
      let malformed = false;
      for (let q = p + 1; q < r - 1; q++) {
        if (tokens[q].type === 'punct' && tokens[q].value === '{') {
          if (tokens[q + 1]?.value === '{') malformed = true;
        }
      }
      if (malformed) {
        parseErrors.push(`Malformed function parameters for '${fnName}' at line ${fnTokLine}`);
      } else if (hasFunctionBodyAfterParams(tokens, p)) {
        functions.add(fnName);
      }
    } else {
      parseErrors.push(`Malformed function declaration '${fnName}' at line ${fnTokLine}`);
    }
  }

  while (i < n) {
    const tok = tokens[i];
    const prev = i > 0 ? tokens[i - 1] : null;
    const isMemberAccess = prev && prev.type === 'punct' && (prev.value === '.' || prev.value === '?.');

    // 1. Dynamic import('...') anywhere (and TS import('...').Type)
    if (
      tok.type === 'id' &&
      tok.value === 'import' &&
      !isMemberAccess &&
      tokens[i + 1] &&
      tokens[i + 1].type === 'punct' &&
      tokens[i + 1].value === '('
    ) {
      let argIdx = i + 2;
      while (argIdx < n && tokens[argIdx].type === 'punct' && tokens[argIdx].value === '(') {
        argIdx++;
      }
      if (
        tokens[argIdx] &&
        tokens[argIdx].type === 'str' &&
        tokens[argIdx + 1] &&
        tokens[argIdx + 1].type === 'punct' &&
        (tokens[argIdx + 1].value === ')' || tokens[argIdx + 1].value === ',')
      ) {
        imports.add(tokens[argIdx].value);
      }
      i += 2;
      continue;
    }

    // 2. CommonJS require('...') anywhere
    if (
      tok.type === 'id' &&
      tok.value === 'require' &&
      !isMemberAccess &&
      !(prev && prev.type === 'id' && (prev.value === 'function' || prev.value === 'class')) &&
      tokens[i + 1] &&
      tokens[i + 1].type === 'punct' &&
      tokens[i + 1].value === '('
    ) {
      let argIdx = i + 2;
      while (argIdx < n && tokens[argIdx].type === 'punct' && tokens[argIdx].value === '(') {
        argIdx++;
      }
      if (
        tokens[argIdx] &&
        tokens[argIdx].type === 'str' &&
        tokens[argIdx + 1] &&
        tokens[argIdx + 1].type === 'punct' &&
        (tokens[argIdx + 1].value === ')' || tokens[argIdx + 1].value === ',')
      ) {
        imports.add(tokens[argIdx].value);
      }
      i += 2;
      continue;
    }

    // 3. Static ES import / TS `import x = require(...)` at statement start
    if (
      tok.type === 'id' &&
      tok.value === 'import' &&
      !isMemberAccess &&
      isEffectiveStmtBoundary(i) &&
      !(tokens[i + 1] && tokens[i + 1].type === 'punct' && tokens[i + 1].value === '.')
    ) {
      let j = i + 1;
      // Ignore object property keys or class fields named `import` (`{ import: 1 }`, `{ import }`, `class C { import = 1 }`)
      if (
        tokens[j] &&
        tokens[j].type === 'punct' &&
        [':', ',', '}', ')', ']', '='].includes(tokens[j].value)
      ) {
        i++;
        continue;
      }
      // TS `import [type] id = require('...')`
      if (tokens[j] && tokens[j].type === 'id' && tokens[j].value === 'type') {
        if (tokens[j + 1] && tokens[j + 1].type === 'id' && tokens[j + 2]?.value === '=') {
          j++;
        }
      }
      if (
        tokens[j] &&
        tokens[j].type === 'id' &&
        tokens[j + 1] &&
        tokens[j + 1].type === 'punct' &&
        tokens[j + 1].value === '='
      ) {
        if (
          tokens[j + 2] &&
          tokens[j + 2].type === 'id' &&
          tokens[j + 2].value === 'require' &&
          tokens[j + 3]?.value === '(' &&
          tokens[j + 4]?.type === 'str'
        ) {
          imports.add(tokens[j + 4].value);
          i = j + 6;
          continue;
        }
      }
      // Side-effect `import 'spec'`
      if (tokens[j] && tokens[j].type === 'str') {
        imports.add(tokens[j].value);
        i = j + 1;
        continue;
      }
      // Scan until `from 'spec'`
      let foundFrom = false;
      let reportedError = false;
      let innerBrace = 0;
      while (j < n) {
        const t = tokens[j];
        if (t.type === 'punct' && t.value === '{') innerBrace++;
        else if (t.type === 'punct' && t.value === '}') innerBrace = Math.max(0, innerBrace - 1);
        else if (innerBrace === 0 && t.type === 'punct' && t.value === ';') break;
        else if (innerBrace === 0 && t.type === 'id' && t.value === 'from') {
          if (tokens[j + 1] && tokens[j + 1].type === 'str') {
            imports.add(tokens[j + 1].value);
            foundFrom = true;
            j += 2;
            break;
          } else {
            parseErrors.push(`Incomplete import statement at line ${t.line}`);
            reportedError = true;
            break;
          }
        } else if (
          innerBrace === 0 &&
          j > i + 1 &&
          t.type === 'id' &&
          ['const', 'let', 'var', 'function', 'class', 'export', 'import'].includes(t.value) &&
          tokens[j - 1] &&
          tokens[j - 1].line < t.line
        ) {
          break;
        }
        j++;
      }
      if (!foundFrom && !reportedError) {
        parseErrors.push(`Incomplete import statement at line ${tok.line}`);
      }
      i = j;
      continue;
    }

    // 4. ES / TS export statements
    if (tok.type === 'id' && tok.value === 'export' && !isMemberAccess && isEffectiveStmtBoundary(i)) {
      let j = i + 1;
      // Ignore object property keys or methods named `export` (`{ export: 1 }`, `{ export() {} }`)
      if (
        tokens[j] &&
        tokens[j].type === 'punct' &&
        [':', ',', '}', ')', ']', '('].includes(tokens[j].value)
      ) {
        i++;
        continue;
      }

      if (tokens[j] && tokens[j].type === 'id' && tokens[j].value === 'type') {
        if (
          tokens[j + 1] &&
          (tokens[j + 1].value === '{' || tokens[j + 1].value === '*')
        ) {
          j++;
        }
      }

      if (j < n && tokens[j].type === 'punct' && tokens[j].value === '=') {
        // TS `export = Foo` / `export = require('...')`
        j++;
        if (
          tokens[j] &&
          tokens[j].type === 'id' &&
          (!tokens[j + 1] || tokens[j + 1].value === ';' || tokens[j + 1].line > tokens[j].line)
        ) {
          exports.add(tokens[j].value);
        } else {
          exports.add('default');
        }
        i = j;
        continue;
      }

      if (
        j + 2 < n &&
        tokens[j].type === 'id' &&
        tokens[j].value === 'as' &&
        tokens[j + 1].type === 'id' &&
        tokens[j + 1].value === 'namespace' &&
        tokens[j + 2].type === 'id'
      ) {
        exports.add(tokens[j + 2].value);
        i = j + 3;
        continue;
      }

      if (j < n && tokens[j].type === 'punct' && tokens[j].value === '*') {
        // export * [as ns | "str-ns"] from '...'
        j++;
        let exportedName = '*';
        if (
          tokens[j]?.type === 'id' &&
          tokens[j].value === 'as' &&
          (tokens[j + 1]?.type === 'id' || tokens[j + 1]?.type === 'str')
        ) {
          exportedName = tokens[j + 1].value;
          j += 2;
        }
        exports.add(exportedName);
        if (tokens[j]?.type === 'id' && tokens[j].value === 'from' && tokens[j + 1]?.type === 'str') {
          imports.add(tokens[j + 1].value);
          j += 2;
        }
        i = j;
        continue;
      }

      if (j < n && tokens[j].type === 'punct' && tokens[j].value === '{') {
        // export { a, b as c, type as X, type Foo as Bar } [from '...']
        const afterBlock = skipBalanced(tokens, j, '{', '}');
        let k = j + 1;
        while (k < afterBlock - 1) {
          if (
            tokens[k].type === 'id' &&
            tokens[k].value === 'type' &&
            tokens[k + 1] &&
            (tokens[k + 1].type === 'id' || tokens[k + 1].type === 'str') &&
            (tokens[k + 1].type !== 'id' ||
              tokens[k + 1].value !== 'as' ||
              (tokens[k + 2]?.type === 'id' && tokens[k + 2].value === 'as'))
          ) {
            k++;
          }
          if (tokens[k] && (tokens[k].type === 'id' || tokens[k].type === 'str')) {
            let exportedSym = tokens[k].value;
            k++;
            if (tokens[k]?.type === 'id' && tokens[k].value === 'as' && (tokens[k + 1]?.type === 'id' || tokens[k + 1]?.type === 'str')) {
              exportedSym = tokens[k + 1].value;
              k += 2;
            }
            exports.add(exportedSym);
          } else {
            k++;
          }
        }
        j = afterBlock;
        if (tokens[j]?.type === 'id' && tokens[j].value === 'from' && tokens[j + 1]?.type === 'str') {
          imports.add(tokens[j + 1].value);
          j += 2;
        }
        i = j;
        continue;
      }

      if (j < n && tokens[j].type === 'id' && tokens[j].value === 'import') {
        // TS `export import [type] Sub = require('./sub')` or `export import Alias = Ns.Member`
        let k = j + 1;
        if (tokens[k]?.type === 'id' && tokens[k].value === 'type' && tokens[k + 1]?.type === 'id' && tokens[k + 2]?.value === '=') {
          k++;
        }
        if (tokens[k]?.type === 'id' && tokens[k + 1]?.type === 'punct' && tokens[k + 1].value === '=') {
          exports.add(tokens[k].value);
          if (
            tokens[k + 2]?.type === 'id' &&
            tokens[k + 2].value === 'require' &&
            tokens[k + 3]?.type === 'punct' &&
            tokens[k + 3].value === '(' &&
            tokens[k + 4]?.type === 'str'
          ) {
            imports.add(tokens[k + 4].value);
          }
          i = k + 2;
          continue;
        }
        parseErrors.push(`Invalid export import statement at line ${tok.line}`);
        i = j + 1;
        continue;
      }

      j = skipDecorators(tokens, j);

      if (j < n && tokens[j].type === 'id' && tokens[j].value === 'default') {
        j++;
        j = skipDecorators(tokens, j);
        if (tokens[j]?.type === 'id' && tokens[j].value === 'async') j++;
        if (tokens[j]?.type === 'id' && tokens[j].value === 'abstract') j++;
        j = skipDecorators(tokens, j);
        if (tokens[j]?.type === 'id' && tokens[j].value === 'function') {
          j++;
          if (tokens[j]?.type === 'punct' && tokens[j].value === '*') j++;
          if (tokens[j]?.type === 'id') {
            exports.add(tokens[j].value);
            checkAndRecordFunction(tokens[j].value, tok.line, j + 1);
            j++;
          } else {
            exports.add('default');
          }
          i = j;
          continue;
        }
        if (tokens[j]?.type === 'id' && (tokens[j].value === 'class' || tokens[j].value === 'interface' || tokens[j].value === 'enum')) {
          j++;
          if (tokens[j]?.type === 'id') {
            exports.add(tokens[j].value);
            j++;
          } else {
            exports.add('default');
          }
          i = j;
          continue;
        }
        if (
          tokens[j]?.type === 'id' &&
          (!tokens[j + 1] ||
            tokens[j + 1].value === ';' ||
            tokens[j + 1].line > tokens[j].line)
        ) {
          exports.add(tokens[j].value);
          i = j + 1;
          continue;
        }
        exports.add('default');
        i = j;
        continue;
      }

      // Skip modifiers: declare, abstract, async, and decorators `@dec(...)`
      while (j < n) {
        if (tokens[j].type === 'punct' && tokens[j].value === '@') {
          j = skipDecorators(tokens, j);
          continue;
        }
        if (
          tokens[j].type === 'id' &&
          (tokens[j].value === 'declare' || tokens[j].value === 'abstract' || tokens[j].value === 'async')
        ) {
          j++;
          continue;
        }
        break;
      }

      if (j < n && tokens[j].type === 'id') {
        const kw = tokens[j].value;
        if (kw === 'function') {
          j++;
          if (tokens[j]?.type === 'punct' && tokens[j].value === '*') j++;
          if (tokens[j]?.type === 'id') {
            exports.add(tokens[j].value);
            checkAndRecordFunction(tokens[j].value, tok.line, j + 1);
            i = j + 1;
            continue;
          }
        } else if (['class', 'type', 'interface', 'enum', 'namespace', 'module'].includes(kw)) {
          if (tokens[j + 1]?.type === 'id' || (kw === 'module' && tokens[j + 1]?.type === 'str')) {
            exports.add(tokens[j + 1].value);
            i = j + 2;
            continue;
          }
        } else if (kw === 'global' && tokens[j + 1]?.type === 'punct' && tokens[j + 1].value === '{') {
          i = j + 1;
          continue;
        } else if (kw === 'const' && tokens[j + 1]?.type === 'id' && tokens[j + 1].value === 'enum') {
          if (tokens[j + 2]?.type === 'id') {
            exports.add(tokens[j + 2].value);
            i = j + 3;
            continue;
          }
        } else if (kw === 'const' || kw === 'let' || kw === 'var') {
          i = parseVariableDeclarators(tokens, j + 1, true, exports, functions, parseErrors);
          continue;
        }
      }
      parseErrors.push(`Invalid export statement at line ${tok.line}`);
      i = j;
      continue;
    }

    // 5. CommonJS `module.exports` / `exports.*`
    if (tok.type === 'id' && tok.value === 'module' && !isMemberAccess && tokens[i + 1]?.value === '.' && tokens[i + 2]?.value === 'exports') {
      if (tokens[i + 3]?.value === '=') {
        const rhsIdx = i + 4;
        const rhs = tokens[rhsIdx];
        if (rhs && rhs.type === 'punct' && rhs.value === '{') {
          let k = rhsIdx + 1;
          let objDepth = 1;
          let expectKey = true;
          while (k < n && objDepth > 0) {
            const t = tokens[k];
            if (t.type === 'punct' && t.value === '{') {
              objDepth++;
              expectKey = false;
              k++;
            } else if (t.type === 'punct' && t.value === '}') {
              objDepth--;
              k++;
            } else if (objDepth === 1 && t.type === 'punct' && t.value === ',') {
              expectKey = true;
              k++;
            } else if (objDepth === 1 && expectKey) {
              if (t.type === 'punct' && t.value === '...') {
                expectKey = false;
                k++;
              } else {
                // Skip optional property modifiers (`get`, `set`, `async`, `*`) when followed by a key
                let mk = k;
                while (mk < n) {
                  const mt = tokens[mk];
                  const nextMt = tokens[mk + 1];
                  if (
                    mt.type === 'id' &&
                    (mt.value === 'get' || mt.value === 'set' || mt.value === 'async') &&
                    nextMt &&
                    (nextMt.type === 'id' ||
                      nextMt.type === 'str' ||
                      (nextMt.type === 'punct' && (nextMt.value === '[' || nextMt.value === '*')))
                  ) {
                    mk++;
                    continue;
                  }
                  if (mt.type === 'punct' && mt.value === '*') {
                    mk++;
                    continue;
                  }
                  break;
                }
                const kt = tokens[mk];
                if (kt && (kt.type === 'id' || kt.type === 'str')) {
                  exports.add(kt.value);
                  expectKey = false;
                  k = mk + 1;
                } else if (kt && kt.type === 'punct' && kt.value === '[') {
                  if (
                    tokens[mk + 1]?.type === 'str' &&
                    tokens[mk + 2]?.type === 'punct' &&
                    tokens[mk + 2].value === ']'
                  ) {
                    exports.add(tokens[mk + 1].value);
                  }
                  k = skipBalanced(tokens, mk, '[', ']');
                  expectKey = false;
                } else {
                  expectKey = false;
                  k = mk + 1;
                }
              }
            } else if (t.type === 'punct' && (t.value === '(' || t.value === '[')) {
              k = skipBalanced(tokens, k, t.value, t.value === '(' ? ')' : ']');
            } else {
              k++;
            }
          }
          i = rhsIdx + 1;
          continue;
        }
        if (rhs?.type === 'id') {
          let fnIdx = rhsIdx;
          if (rhs.value === 'async' && tokens[fnIdx + 1]?.type === 'id' && tokens[fnIdx + 1].value === 'function') {
            fnIdx++;
          }
          const fnOrCls = tokens[fnIdx];
          if (fnOrCls?.type === 'id' && (fnOrCls.value === 'function' || fnOrCls.value === 'class')) {
            let nameIdx = fnIdx + 1;
            if (fnOrCls.value === 'function' && tokens[nameIdx]?.type === 'punct' && tokens[nameIdx].value === '*') {
              nameIdx++;
            }
            if (tokens[nameIdx]?.type === 'id') exports.add(tokens[nameIdx].value);
            else exports.add('default');
          } else if (!tokens[rhsIdx + 1] || tokens[rhsIdx + 1].value === ';' || tokens[rhsIdx + 1].line > rhs.line) {
            exports.add(rhs.value);
          } else {
            exports.add('default');
          }
        } else {
          exports.add('default');
        }
        i = rhsIdx;
        continue;
      }
      // module.exports.foo = ...
      if (tokens[i + 3]?.value === '.' && tokens[i + 4]?.type === 'id' && tokens[i + 5]?.value === '=') {
        exports.add(tokens[i + 4].value);
        i += 6;
        continue;
      }
      if (tokens[i + 3]?.value === '[' && tokens[i + 4]?.type === 'str' && tokens[i + 5]?.value === ']' && tokens[i + 6]?.value === '=') {
        exports.add(tokens[i + 4].value);
        i += 7;
        continue;
      }
    }

    if (tok.type === 'id' && tok.value === 'exports' && !isMemberAccess) {
      if (tokens[i + 1]?.value === '.' && tokens[i + 2]?.type === 'id' && tokens[i + 3]?.value === '=') {
        exports.add(tokens[i + 2].value);
        i += 4;
        continue;
      }
      if (tokens[i + 1]?.value === '[' && tokens[i + 2]?.type === 'str' && tokens[i + 3]?.value === ']' && tokens[i + 4]?.value === '=') {
        exports.add(tokens[i + 2].value);
        i += 5;
        continue;
      }
    }

    // 6. Named function declarations / expressions: `function foo(...) { ... }`
    if (tok.type === 'id' && tok.value === 'function' && !isMemberAccess) {
      let j = i + 1;
      if (tokens[j]?.type === 'punct' && tokens[j].value === '*') j++;
      if (tokens[j]?.type === 'id') {
        checkAndRecordFunction(tokens[j].value, tok.line, j + 1);
        i = j + 1;
        continue;
      }
    }

    // 7. Variable declarations for arrow functions / function expressions
    if (tok.type === 'id' && (tok.value === 'const' || tok.value === 'let' || tok.value === 'var') && !isMemberAccess) {
      if (prev && prev.type === 'id' && prev.value === 'for') {
        i++;
        continue;
      }
      if (tok.value === 'const' && tokens[i + 1]?.type === 'id' && tokens[i + 1].value === 'enum') {
        i += 2;
        continue;
      }
      i = parseVariableDeclarators(tokens, i + 1, false, exports, functions, parseErrors);
      continue;
    }

    i++;
  }

  return {
    language,
    imports: Array.from(imports).sort(compareAscii),
    exports: Array.from(exports).sort(compareAscii),
    functions: Array.from(functions).sort(compareAscii),
    parseErrors: Array.from(new Set(parseErrors)).sort(compareAscii),
  };
}

// ── Python / Rust / Go Extractors (Parity with Rust graph.rs) ────────────────
function stripPythonCommentsAndStrings(src) {
  let out = '';
  const errors = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (ch === '#') {
      while (i < n && src[i] !== '\n') i++;
      if (i < n) {
        out += '\n';
        i++;
      }
      continue;
    }
    if (ch === '\'' || ch === '"') {
      const q = ch;
      if (src[i + 1] === q && src[i + 2] === q) {
        i += 3;
        out += '""';
        let closed = false;
        while (i < n) {
          if (src[i] === '\\' && i + 1 < n) {
            if (src[i + 1] === '\n') out += '\n';
            i += 2;
            continue;
          }
          if (src[i] === q && src[i + 1] === q && src[i + 2] === q) {
            i += 3;
            closed = true;
            break;
          }
          if (src[i] === '\n') out += '\n';
          i++;
        }
        if (!closed) errors.push('Unterminated triple-quoted string');
      } else {
        i++;
        out += '"';
        let closed = false;
        while (i < n) {
          if (src[i] === '\\' && i + 1 < n) {
            i += 2;
            continue;
          }
          if (src[i] === q) {
            i++;
            closed = true;
            break;
          }
          if (src[i] === '\n') {
            out += '\n';
            break;
          }
          i++;
        }
        out += '"';
        if (!closed) errors.push('Unterminated string literal');
      }
      continue;
    }
    out += ch;
    i++;
  }
  return { cleaned: out, errors };
}

function extractPythonAll(src) {
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (ch === '#') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '\'' || ch === '"') {
      const q = ch;
      if (src[i + 1] === q && src[i + 2] === q) {
        i += 3;
        while (i < n) {
          if (src[i] === '\\' && i + 1 < n) i += 2;
          else if (src[i] === q && src[i + 1] === q && src[i + 2] === q) {
            i += 3;
            break;
          } else i++;
        }
      } else {
        i++;
        while (i < n) {
          if (src[i] === '\\' && i + 1 < n) i += 2;
          else if (src[i] === q || src[i] === '\n') {
            if (src[i] === q) i++;
            break;
          } else i++;
        }
      }
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      i++;
      while (i < n && /[A-Za-z0-9_]/.test(src[i])) i++;
      if (src.slice(start, i) === '__all__') {
        let p = i;
        while (p < n && /\s/.test(src[p])) p++;
        if (src[p] === '=') {
          p++;
          while (p < n && /\s/.test(src[p])) p++;
          if (src[p] === '[' || src[p] === '(') {
            const close = src[p] === '[' ? ']' : ')';
            p++;
            const set = new Set();
            while (p < n && src[p] !== close) {
              if (src[p] === '#') {
                while (p < n && src[p] !== '\n') p++;
                continue;
              }
              if (src[p] === '\'' || src[p] === '"') {
                const q = src[p++];
                let val = '';
                while (p < n && src[p] !== q && src[p] !== '\n') {
                  if (src[p] === '\\' && p + 1 < n) {
                    val += src[p + 1];
                    p += 2;
                  } else {
                    val += src[p++];
                  }
                }
                if (src[p] === q) p++;
                if (val) set.add(val);
                continue;
              }
              p++;
            }
            return set;
          }
        }
      }
      continue;
    }
    i++;
  }
  return null;
}

function recordPythonFromImport(modulePart, importedRest, importsSet) {
  const mod = String(modulePart || '').trim();
  if (!mod) return;
  if (/^\.+$/.test(mod)) {
    const cleanedRest = String(importedRest || '')
      .replace(/[()\\]/g, ' ')
      .trim();
    if (!cleanedRest) {
      importsSet.add(mod);
      return;
    }
    let added = false;
    for (const part of cleanedRest.split(',')) {
      const first = (part.trim().split(/\s+/)[0] || '').trim();
      if (!first) continue;
      if (first === '*') {
        importsSet.add(mod);
        added = true;
      } else if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(first)) {
        importsSet.add(`${mod}${first}`);
        added = true;
      }
    }
    if (!added) importsSet.add(mod);
  } else {
    importsSet.add(mod);
  }
}

function extractPython(sourceText) {
  if (typeof sourceText === 'string' && sourceText.charCodeAt(0) === 0xfeff) {
    sourceText = sourceText.slice(1);
  }
  const { cleaned, errors: lexErrors } = stripPythonCommentsAndStrings(sourceText);
  const imports = new Set();
  const functions = new Set();
  const topLevelPublic = new Set();
  const explicitAll = extractPythonAll(sourceText);

  let parenDepth = 0;
  let pendingFromMod = null;
  let pendingFromItems = '';
  for (const rawLine of cleaned.split(/\r?\n/)) {
    const indent = rawLine.length - rawLine.replace(/^[ \t]+/, '').length;
    const line = rawLine.trim();
    if (!line) continue;

    if (pendingFromMod !== null) {
      pendingFromItems += ` ${line}`;
      for (const ch of line) {
        if (ch === '(' || ch === '[' || ch === '{') parenDepth++;
        else if (ch === ')' || ch === ']' || ch === '}') parenDepth = Math.max(0, parenDepth - 1);
      }
      if (parenDepth === 0) {
        recordPythonFromImport(pendingFromMod, pendingFromItems, imports);
        pendingFromMod = null;
        pendingFromItems = '';
      }
      continue;
    }

    if (parenDepth === 0) {
      if (line.startsWith('from') && (line[4] === ' ' || line[4] === '\t' || line[4] === '.')) {
        const afterFrom = line.slice(4);
        const match = afterFrom.match(/^(.*?)\s+import\b(.*)$/);
        if (match && match[1].trim()) {
          const modPart = match[1].trim();
          const restPart = match[2] || '';
          let nextDepth = parenDepth;
          for (const ch of line) {
            if (ch === '(' || ch === '[' || ch === '{') nextDepth++;
            else if (ch === ')' || ch === ']' || ch === '}') nextDepth = Math.max(0, nextDepth - 1);
          }
          if (/^\.+$/.test(modPart) && nextDepth > 0) {
            pendingFromMod = modPart;
            pendingFromItems = restPart;
            parenDepth = nextDepth;
            continue;
          }
          recordPythonFromImport(modPart, restPart, imports);
        }
      } else if (line.startsWith('import') && (line[6] === ' ' || line[6] === '\t')) {
        const rest = line.slice(6).trim().replace(/\\$/, '');
        for (const item of rest.split(',')) {
          const modName = item.trim().split(/\s+/)[0] || '';
          if (modName && /^[A-Za-z0-9_.]+$/.test(modName)) {
            imports.add(modName);
          }
        }
      }

      const defRest = line.startsWith('async ') ? line.slice(6).trimStart() : line;
      if (defRest.startsWith('def') && /\s/.test(defRest[3] || '')) {
        const m = defRest.slice(3).trimStart().match(/^([A-Za-z_][A-Za-z0-9_]*)/);
        if (m) {
          functions.add(m[1]);
          if (indent === 0 && !m[1].startsWith('_')) topLevelPublic.add(m[1]);
        }
      } else if (line.startsWith('class') && /\s/.test(line[5] || '')) {
        const m = line.slice(5).trimStart().match(/^([A-Za-z_][A-Za-z0-9_]*)/);
        if (m && indent === 0 && !m[1].startsWith('_')) {
          topLevelPublic.add(m[1]);
        }
      }
    }

    for (const ch of line) {
      if (ch === '(' || ch === '[' || ch === '{') parenDepth++;
      else if (ch === ')' || ch === ']' || ch === '}') parenDepth = Math.max(0, parenDepth - 1);
    }
  }
  if (pendingFromMod !== null) {
    recordPythonFromImport(pendingFromMod, pendingFromItems, imports);
  }

  const exports = explicitAll ? Array.from(explicitAll) : Array.from(topLevelPublic);
  return {
    language: 'python',
    imports: Array.from(imports).sort(compareAscii),
    exports: exports.sort(compareAscii),
    functions: Array.from(functions).sort(compareAscii),
    parseErrors: Array.from(new Set(lexErrors)).sort(compareAscii),
  };
}

function stripCStyleCommentsAndStrings(src, isRust) {
  let out = '';
  const errors = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (ch === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i++;
      if (i < n) {
        out += '\n';
        i++;
      }
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      let depth = 1;
      while (i < n && depth > 0) {
        if (isRust && src[i] === '/' && src[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (src[i] === '*' && src[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          if (src[i] === '\n') out += '\n';
          i++;
        }
      }
      if (depth > 0) errors.push('Unterminated block comment');
      else out += ' ';
      continue;
    }
    if (isRust && (ch === 'r' || ch === 'b') && (src[i + 1] === '"' || src[i + 1] === '#')) {
      const startPos = ch === 'b' && src[i + 1] === 'r' ? i + 2 : ch === 'r' ? i + 1 : 0;
      if (startPos > 0 && startPos < n) {
        let hashes = 0;
        let p = startPos;
        while (p < n && src[p] === '#') {
          hashes++;
          p++;
        }
        if (src[p] === '"') {
          i = p + 1;
          out += '""';
          let closed = false;
          while (i < n) {
            if (src[i] === '"' && src.slice(i + 1, i + 1 + hashes) === '#'.repeat(hashes)) {
              i += 1 + hashes;
              closed = true;
              break;
            }
            if (src[i] === '\n') out += '\n';
            i++;
          }
          if (!closed) errors.push('Unterminated raw string literal');
          continue;
        }
      }
    }
    if (ch === '"') {
      i++;
      out += '"';
      let closed = false;
      while (i < n) {
        if (src[i] === '\\' && i + 1 < n) {
          i += 2;
          continue;
        }
        if (src[i] === '"') {
          i++;
          closed = true;
          break;
        }
        if (src[i] === '\n') out += '\n';
        i++;
      }
      out += '"';
      if (!closed) errors.push('Unterminated string literal');
      continue;
    }
    if (!isRust && ch === '`') {
      i++;
      out += '""';
      let closed = false;
      while (i < n) {
        if (src[i] === '`') {
          i++;
          closed = true;
          break;
        }
        if (src[i] === '\n') out += '\n';
        i++;
      }
      if (!closed) errors.push('Unterminated raw string literal');
      continue;
    }
    if (ch === '\'') {
      if (isRust) {
        let look = i + 1;
        if (src[look] === '\\') {
          look += 2;
          while (look < n && look < i + 12 && src[look] !== '\'' && src[look] !== '\n') look++;
          if (src[look] === '\'') {
            i = look + 1;
            out += '\'\'';
            continue;
          }
        } else if (look < n && src[look + 1] === '\'') {
          i = look + 2;
          out += '\'\'';
          continue;
        }
        out += '\'';
        i++;
        continue;
      } else {
        i++;
        out += '\'\'';
        while (i < n) {
          if (src[i] === '\\' && i + 1 < n) i += 2;
          else if (src[i] === '\'' || src[i] === '\n') {
            if (src[i] === '\'') i++;
            break;
          } else i++;
        }
        continue;
      }
    }
    out += ch;
    i++;
  }
  return { cleaned: out, errors };
}

function expandRustUseTree(tokens, startIdx, prefix, outSet) {
  let idx = startIdx;
  let curPrefix = prefix;
  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (tok === ';' || tok === '}' || tok === ',') {
      if (curPrefix && curPrefix !== prefix) outSet.add(curPrefix);
      return idx;
    }
    if (tok === '{') {
      idx++;
      while (idx < tokens.length && tokens[idx] !== '}') {
        idx = expandRustUseTree(tokens, idx, curPrefix, outSet);
        if (tokens[idx] === ',') idx++;
        else break;
      }
      if (tokens[idx] === '}') idx++;
      return idx;
    }
    if (tok === 'as') {
      if (curPrefix) {
        outSet.add(curPrefix);
        curPrefix = '';
      }
      idx += 2;
      while (idx < tokens.length && tokens[idx] !== ';' && tokens[idx] !== ',' && tokens[idx] !== '}') {
        idx++;
      }
      return idx;
    }
    if (tok === '::') {
      idx++;
      continue;
    }
    if (tok === '*') {
      if (curPrefix) {
        outSet.add(curPrefix);
        curPrefix = '';
      }
      idx++;
      continue;
    }
    if (tok === 'self') {
      if (!curPrefix) curPrefix = 'self';
      else {
        outSet.add(curPrefix);
        curPrefix = '';
      }
      idx++;
      continue;
    }
    if (/^[A-Za-z_]/.test(tok)) {
      curPrefix = curPrefix ? `${curPrefix}::${tok}` : tok;
    }
    idx++;
  }
  if (curPrefix && curPrefix !== prefix) outSet.add(curPrefix);
  return idx;
}

function extractRust(sourceText) {
  if (typeof sourceText === 'string' && sourceText.charCodeAt(0) === 0xfeff) {
    sourceText = sourceText.slice(1);
  }
  const { cleaned, errors: lexErrors } = stripCStyleCommentsAndStrings(sourceText, true);
  const tokens = [];
  let i = 0;
  const n = cleaned.length;
  while (i < n) {
    const ch = cleaned[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const s = i++;
      while (i < n && /[A-Za-z0-9_]/.test(cleaned[i])) i++;
      tokens.push(cleaned.slice(s, i));
      continue;
    }
    if (ch === ':' && cleaned[i + 1] === ':') {
      tokens.push('::');
      i += 2;
      continue;
    }
    if (ch === '"') {
      const s = i++;
      while (i < n && cleaned[i] !== '"') i++;
      if (i < n) i++;
      tokens.push(cleaned.slice(s, i));
      continue;
    }
    tokens.push(ch);
    i++;
  }

  const imports = new Set();
  const exports = new Set();
  const functions = new Set();
  let braceDepth = 0;
  let isPub = false;
  let pubDepth = -1;

  for (let ti = 0; ti < tokens.length; ) {
    const tok = tokens[ti];
    if (tok === '{') {
      braceDepth++;
      isPub = false;
      ti++;
      continue;
    }
    if (tok === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      isPub = false;
      ti++;
      continue;
    }
    if (tok === ';') {
      isPub = false;
      ti++;
      continue;
    }
    if (tok === 'pub') {
      isPub = true;
      pubDepth = braceDepth;
      ti++;
      if (tokens[ti] === '(') {
        let pd = 1;
        ti++;
        while (ti < tokens.length && pd > 0) {
          if (tokens[ti] === '(') pd++;
          else if (tokens[ti] === ')') pd--;
          ti++;
        }
      }
      continue;
    }
    if (tok === 'use') {
      const treeOut = new Set();
      const end = expandRustUseTree(tokens, ti + 1, '', treeOut);
      for (const p of treeOut) {
        imports.add(p);
        if (isPub && pubDepth === braceDepth) {
          const last = p.split('::').pop();
          if (last) exports.add(last);
        }
      }
      isPub = false;
      ti = end + 1;
      continue;
    }
    if (tok === 'mod' && ti + 2 < tokens.length && /^[A-Za-z_]/.test(tokens[ti + 1])) {
      const modName = tokens[ti + 1];
      if (tokens[ti + 2] === ';') {
        imports.add(`mod::${modName}`);
        if (isPub && pubDepth === braceDepth) exports.add(modName);
        isPub = false;
        ti += 3;
        continue;
      } else if (tokens[ti + 2] === '{') {
        if (isPub && pubDepth === braceDepth) exports.add(modName);
        isPub = false;
        ti += 2;
        continue;
      }
    }
    if (tok === 'fn' && ti + 1 < tokens.length && /^[A-Za-z_]/.test(tokens[ti + 1])) {
      const fnName = tokens[ti + 1];
      functions.add(fnName);
      if (isPub && pubDepth === braceDepth && braceDepth === 0) exports.add(fnName);
      isPub = false;
      ti += 2;
      continue;
    }
    if (
      tok === 'static' &&
      tokens[ti + 1] === 'mut' &&
      ti + 2 < tokens.length &&
      /^[A-Za-z_]/.test(tokens[ti + 2])
    ) {
      if (isPub && pubDepth === braceDepth && braceDepth === 0) exports.add(tokens[ti + 2]);
      isPub = false;
      ti += 3;
      continue;
    }
    if (
      ['struct', 'enum', 'trait', 'type', 'const', 'static'].includes(tok) &&
      !(tok === 'const' && ['fn', 'unsafe', 'extern', 'async'].includes(tokens[ti + 1])) &&
      ti + 1 < tokens.length &&
      /^[A-Za-z_]/.test(tokens[ti + 1])
    ) {
      if (isPub && pubDepth === braceDepth && braceDepth === 0) exports.add(tokens[ti + 1]);
      isPub = false;
      ti += 2;
      continue;
    }
    if (!['async', 'unsafe', 'const', 'extern'].includes(tok) && !tok.startsWith('"')) {
      isPub = false;
    }
    ti++;
  }

  return {
    language: 'rust',
    imports: Array.from(imports).sort(compareAscii),
    exports: Array.from(exports).sort(compareAscii),
    functions: Array.from(functions).sort(compareAscii),
    parseErrors: Array.from(new Set(lexErrors)).sort(compareAscii),
  };
}

function extractGo(sourceText) {
  if (typeof sourceText === 'string' && sourceText.charCodeAt(0) === 0xfeff) {
    sourceText = sourceText.slice(1);
  }
  const imports = new Set();
  const exports = new Set();
  const functions = new Set();
  const lexErrors = [];

  const goTokens = [];
  let i = 0;
  let line = 1;
  const n = sourceText.length;
  while (i < n) {
    const ch = sourceText[i];
    if (ch === '\n') {
      line++;
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '/' && sourceText[i + 1] === '/') {
      while (i < n && sourceText[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && sourceText[i + 1] === '*') {
      i += 2;
      let closed = false;
      while (i + 1 < n) {
        if (sourceText[i] === '*' && sourceText[i + 1] === '/') {
          i += 2;
          closed = true;
          break;
        }
        if (sourceText[i] === '\n') line++;
        i++;
      }
      if (!closed) {
        i = n;
        lexErrors.push('Unterminated block comment');
      }
      continue;
    }
    if (ch === '"') {
      const startLine = line;
      i++;
      let val = '';
      let closed = false;
      while (i < n && sourceText[i] !== '\n') {
        if (sourceText[i] === '\\' && i + 1 < n) {
          val += sourceText[i + 1];
          i += 2;
        } else if (sourceText[i] === '"') {
          i++;
          closed = true;
          break;
        } else {
          val += sourceText[i++];
        }
      }
      if (!closed) lexErrors.push('Unterminated string literal');
      goTokens.push({ isStr: true, text: val, line: startLine });
      continue;
    }
    if (ch === '`') {
      const startLine = line;
      i++;
      const s = i;
      while (i < n && sourceText[i] !== '`') {
        if (sourceText[i] === '\n') line++;
        i++;
      }
      const val = sourceText.slice(s, i);
      if (i < n) i++;
      else lexErrors.push('Unterminated raw string literal');
      goTokens.push({ isStr: true, text: val, line: startLine });
      continue;
    }
    if (ch === '\'') {
      const startLine = line;
      i++;
      while (i < n && sourceText[i] !== '\'' && sourceText[i] !== '\n') {
        if (sourceText[i] === '\\' && i + 1 < n) i += 2;
        else i++;
      }
      if (sourceText[i] === '\'') i++;
      goTokens.push({ isStr: false, text: "'", line: startLine });
      continue;
    }
    if (/[A-Za-z0-9_]/.test(ch)) {
      const s = i++;
      while (i < n && /[A-Za-z0-9_]/.test(sourceText[i])) i++;
      goTokens.push({ isStr: false, text: sourceText.slice(s, i), line });
      continue;
    }
    goTokens.push({ isStr: false, text: ch, line });
    i++;
  }

  function skipGoBalanced(idx, openCh, closeCh) {
    let pd = 1;
    let p = idx + 1;
    while (p < goTokens.length && pd > 0) {
      if (!goTokens[p].isStr && goTokens[p].text === openCh) pd++;
      else if (!goTokens[p].isStr && goTokens[p].text === closeCh) pd--;
      p++;
    }
    return p;
  }

  function goTokenCanEndSpec(tok) {
    if (!tok) return false;
    if (tok.isStr || tok.text === "'") return true;
    return (
      tok.text === ')' ||
      tok.text === ']' ||
      tok.text === '}' ||
      /^[A-Za-z0-9_]/.test(tok.text)
    );
  }

  let braceDepth = 0;
  for (let ti = 0; ti < goTokens.length; ) {
    const t = goTokens[ti];
    if (!t.isStr && t.text === '{') {
      braceDepth++;
      ti++;
      continue;
    }
    if (!t.isStr && t.text === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      ti++;
      continue;
    }
    if (!t.isStr && t.text === 'import' && braceDepth === 0) {
      const importLine = t.line;
      ti++;
      if (goTokens[ti] && !goTokens[ti].isStr && goTokens[ti].text === '(') {
        ti++;
        while (ti < goTokens.length && !(!goTokens[ti].isStr && goTokens[ti].text === ')')) {
          if (goTokens[ti].isStr && goTokens[ti].text) imports.add(goTokens[ti].text);
          ti++;
        }
      } else {
        while (ti < goTokens.length) {
          if (goTokens[ti].line > importLine) break;
          if (goTokens[ti].isStr) {
            if (goTokens[ti].text) imports.add(goTokens[ti].text);
            break;
          }
          if ([';', 'func', 'package'].includes(goTokens[ti].text)) break;
          ti++;
        }
      }
      ti++;
      continue;
    }
    if (!t.isStr && t.text === 'func' && braceDepth === 0) {
      ti++;
      if (goTokens[ti] && !goTokens[ti].isStr && goTokens[ti].text === '(') {
        ti = skipGoBalanced(ti, '(', ')');
      }
      if (goTokens[ti] && !goTokens[ti].isStr && /^[A-Za-z_]/.test(goTokens[ti].text)) {
        const name = goTokens[ti].text;
        functions.add(name);
        if (/^[A-Z]/.test(name)) exports.add(name);
      }
      ti++;
      continue;
    }
    if (
      !t.isStr &&
      braceDepth === 0 &&
      ['type', 'var', 'const'].includes(t.text) &&
      goTokens[ti + 1]
    ) {
      const kw = t.text;
      if (!goTokens[ti + 1].isStr && goTokens[ti + 1].text === '(') {
        ti += 2;
        let expectIdent = true;
        let afterIdent = false;
        let inLhs = kw !== 'type';
        let prevTok = goTokens[ti - 1];
        while (ti < goTokens.length && !(!goTokens[ti].isStr && goTokens[ti].text === ')')) {
          const cur = goTokens[ti];
          if (cur.line > prevTok.line && goTokenCanEndSpec(prevTok)) {
            expectIdent = true;
            afterIdent = false;
            inLhs = kw !== 'type';
          }
          if (!cur.isStr && (cur.text === '(' || cur.text === '{' || cur.text === '[')) {
            const closeCh = cur.text === '(' ? ')' : cur.text === '{' ? '}' : ']';
            const nextIdx = skipGoBalanced(ti, cur.text, closeCh);
            prevTok = goTokens[nextIdx - 1] || cur;
            expectIdent = false;
            afterIdent = false;
            inLhs = false;
            ti = nextIdx;
            continue;
          }
          if (!cur.isStr && cur.text === ';') {
            expectIdent = true;
            afterIdent = false;
            inLhs = kw !== 'type';
            prevTok = cur;
            ti++;
            continue;
          }
          if (expectIdent && !cur.isStr && /^[A-Za-z_]/.test(cur.text)) {
            if (/^[A-Z]/.test(cur.text)) exports.add(cur.text);
            expectIdent = false;
            afterIdent = true;
          } else if (inLhs && afterIdent && !cur.isStr && cur.text === ',') {
            expectIdent = true;
            afterIdent = false;
          } else {
            afterIdent = false;
            if (cur.isStr || cur.text === '=' || cur.text === ':') inLhs = false;
          }
          prevTok = cur;
          ti++;
        }
      } else if (!goTokens[ti + 1].isStr && /^[A-Z]/.test(goTokens[ti + 1].text)) {
        exports.add(goTokens[ti + 1].text);
      }
    }
    ti++;
  }

  return {
    language: 'go',
    imports: Array.from(imports).sort(compareAscii),
    exports: Array.from(exports).sort(compareAscii),
    functions: Array.from(functions).sort(compareAscii),
    parseErrors: Array.from(new Set(lexErrors)).sort(compareAscii),
  };
}

function parseFile(content, filePath = 'file.ts') {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.py') return extractPython(content);
  if (ext === '.rs') return extractRust(content);
  if (ext === '.go') return extractGo(content);
  return extractJsTs(content, filePath);
}

// ── TSConfig / JSConfig & Canonical Import Resolution ────────────────────────
function stripJsoncCommentsAndTrailingCommas(raw) {
  if (typeof raw === 'string' && raw.charCodeAt(0) === 0xfeff) {
    raw = raw.slice(1);
  }
  let noComments = '';
  let i = 0;
  const n = raw.length;
  while (i < n) {
    const ch = raw[i];
    if (ch === '"') {
      noComments += '"';
      i++;
      while (i < n) {
        if (raw[i] === '\\' && i + 1 < n) {
          noComments += raw[i] + raw[i + 1];
          i += 2;
          continue;
        }
        if (raw[i] === '"') {
          noComments += '"';
          i++;
          break;
        }
        noComments += raw[i++];
      }
      continue;
    }
    if (ch === '/' && raw[i + 1] === '/') {
      while (i < n && raw[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && raw[i + 1] === '*') {
      i += 2;
      while (i + 1 < n && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i = Math.min(n, i + 2);
      continue;
    }
    noComments += raw[i++];
  }

  let out = '';
  let j = 0;
  const m = noComments.length;
  while (j < m) {
    const ch = noComments[j];
    if (ch === '"') {
      out += '"';
      j++;
      while (j < m) {
        if (noComments[j] === '\\' && j + 1 < m) {
          out += noComments[j] + noComments[j + 1];
          j += 2;
          continue;
        }
        if (noComments[j] === '"') {
          out += '"';
          j++;
          break;
        }
        out += noComments[j++];
      }
      continue;
    }
    if (ch === ',') {
      let k = j + 1;
      while (k < m && /\s/.test(noComments[k])) k++;
      if (k < m && (noComments[k] === '}' || noComments[k] === ']')) {
        j++;
        continue;
      }
    }
    out += noComments[j++];
  }
  return out;
}

function isRegularFileSync(p) {
  try {
    const lst = fs.lstatSync(p);
    return !lst.isSymbolicLink() && lst.isFile();
  } catch {
    return false;
  }
}

function loadTsConfigFile(canonicalRoot, cfgPath, depth = 0) {
  if (depth > 5) return null;
  try {
    const lst = fs.lstatSync(cfgPath);
    if (lst.isSymbolicLink() || !lst.isFile()) return null;
    const realCfg = stripVerbatimPrefix(fs.realpathSync(cfgPath));
    if (!isCanonicalWithin(canonicalRoot, realCfg)) return null;
    const raw = fs.readFileSync(realCfg, 'utf8');
    const parsed = JSON.parse(stripJsoncCommentsAndTrailingCommas(raw));
    const cfgDir = path.dirname(realCfg);
    const cfgDirRel = relPosixFromRoot(canonicalRoot, cfgDir) || '';

    let config = { configDirRel: cfgDirRel, baseUrlRel: null, pathsDirRel: cfgDirRel, paths: [] };
    const extendsList =
      typeof parsed.extends === 'string'
        ? [parsed.extends]
        : Array.isArray(parsed.extends)
          ? parsed.extends.filter(e => typeof e === 'string')
          : [];
    for (const extEntry of extendsList) {
      const cand = path.resolve(cfgDir, extEntry);
      const target = isRegularFileSync(cand)
        ? cand
        : isRegularFileSync(`${cand}.json`)
          ? `${cand}.json`
          : null;
      if (target) {
        const baseCfg = loadTsConfigFile(canonicalRoot, target, depth + 1);
        if (baseCfg) {
          config = {
            ...config,
            ...baseCfg,
            configDirRel: cfgDirRel,
          };
        }
      }
    }

    const opts = parsed && parsed.compilerOptions;
    if (opts && typeof opts === 'object') {
      if (typeof opts.baseUrl === 'string') {
        const joined = posixJoin(cfgDirRel, opts.baseUrl);
        if (joined === '.' || isRelContained(joined)) {
          config.baseUrlRel = joined === '.' ? '' : joined;
        }
      }
      if (opts.paths && typeof opts.paths === 'object') {
        const entries = [];
        for (const [pat, targets] of Object.entries(opts.paths)) {
          if (Array.isArray(targets)) {
            const cleanTargets = targets.filter(t => typeof t === 'string');
            if (cleanTargets.length > 0) entries.push([pat, cleanTargets]);
          }
        }
        if (entries.length > 0) {
          config.paths = entries;
          config.pathsDirRel = cfgDirRel;
        }
      }
    }
    return config;
  } catch {
    return null;
  }
}

function loadTsConfigForDir(canonicalRoot, relFile, cache) {
  let dirRel = posixDirname(relFile);
  while (true) {
    if (cache.has(dirRel)) {
      const cached = cache.get(dirRel);
      if (cached) return cached;
    } else {
      const dirAbs = dirRel ? path.join(canonicalRoot, dirRel) : canonicalRoot;
      const tsPath = path.join(dirAbs, 'tsconfig.json');
      const jsPath = path.join(dirAbs, 'jsconfig.json');
      let loaded = null;
      if (fs.existsSync(tsPath)) loaded = loadTsConfigFile(canonicalRoot, tsPath, 0);
      else if (fs.existsSync(jsPath)) loaded = loadTsConfigFile(canonicalRoot, jsPath, 0);
      cache.set(dirRel, loaded);
      if (loaded) return loaded;
    }
    if (!dirRel) break;
    dirRel = posixDirname(dirRel);
  }
  return null;
}

function probeJsTsCandidates(baseRel, knownFiles) {
  let norm = path.posix.normalize(normalizePosixPath(baseRel));
  if (norm === './') norm = '.';
  else if (norm.length > 1 && norm.endsWith('/')) norm = norm.replace(/\/+$/, '');
  if (!isRelContained(norm)) return null;
  if (norm !== '.') {
    if (knownFiles.has(norm)) return norm;
    for (const ext of JS_TS_EXTS) {
      const cand = `${norm}${ext}`;
      if (knownFiles.has(cand)) return cand;
    }
    /** @type {Array<[string, string[]]>} */
    const remaps = [
      ['.js', ['.ts', '.tsx', '.d.ts']],
      ['.jsx', ['.tsx', '.ts']],
      ['.mjs', ['.mts']],
      ['.cjs', ['.cts']],
    ];
    for (const [fromExt, toExts] of remaps) {
      if (norm.endsWith(fromExt)) {
        const stem = norm.slice(0, -fromExt.length);
        for (const toExt of toExts) {
          const cand = `${stem}${toExt}`;
          if (knownFiles.has(cand)) return cand;
        }
      }
    }
  }
  for (const ext of JS_TS_EXTS) {
    const cand = norm === '.' ? `index${ext}` : `${norm}/index${ext}`;
    if (knownFiles.has(cand)) return cand;
  }
  return null;
}

function resolveJsTsImport(importerRel, specifier, knownFiles, tsConfig) {
  if (specifier.startsWith('/')) {
    return { specifier, target: null, status: 'unresolved' };
  }
  if (
    specifier.startsWith('./') ||
    specifier.startsWith('../') ||
    specifier === '.' ||
    specifier === '..'
  ) {
    const joined = posixJoin(posixDirname(importerRel), specifier);
    const hit = probeJsTsCandidates(joined, knownFiles);
    return hit
      ? { specifier, target: hit, status: 'resolved' }
      : { specifier, target: null, status: 'unresolved' };
  }

  if (tsConfig) {
    const basePrefix =
      tsConfig.baseUrlRel !== null
        ? tsConfig.baseUrlRel
        : tsConfig.pathsDirRel !== undefined
          ? tsConfig.pathsDirRel
          : tsConfig.configDirRel;
    let best = null;
    for (const [pattern, targets] of tsConfig.paths || []) {
      const starIdx = pattern.indexOf('*');
      if (starIdx === -1) {
        if (specifier === pattern) {
          best = { exact: true, prefixLen: pattern.length, captured: '', targets };
          break;
        }
      } else {
        const prefix = pattern.slice(0, starIdx);
        const suffix = pattern.slice(starIdx + 1);
        if (
          specifier.startsWith(prefix) &&
          specifier.endsWith(suffix) &&
          specifier.length >= prefix.length + suffix.length
        ) {
          const captured = specifier.slice(prefix.length, specifier.length - suffix.length);
          if (!best || (!best.exact && prefix.length > best.prefixLen)) {
            best = { exact: false, prefixLen: prefix.length, captured, targets };
          }
        }
      }
    }
    if (best) {
      for (const tmpl of best.targets) {
        const sub = tmpl.replace('*', best.captured);
        const joined = posixJoin(basePrefix, sub);
        const hit = probeJsTsCandidates(joined, knownFiles);
        if (hit) return { specifier, target: hit, status: 'resolved' };
      }
      return { specifier, target: null, status: 'unresolved' };
    }
    if (tsConfig.baseUrlRel !== null && !specifier.startsWith('node:')) {
      const joined = posixJoin(tsConfig.baseUrlRel, specifier);
      const hit = probeJsTsCandidates(joined, knownFiles);
      if (hit) return { specifier, target: hit, status: 'resolved' };
    }
  }

  return { specifier, target: null, status: 'external' };
}

function resolvePythonImport(importerRel, specifier, knownFiles) {
  if (specifier.startsWith('.')) {
    let dots = 0;
    while (dots < specifier.length && specifier[dots] === '.') dots++;
    const rest = specifier.slice(dots);
    let dir = posixDirname(importerRel);
    for (let d = 1; d < dots; d++) {
      if (!dir) return { specifier, target: null, status: 'unresolved' };
      dir = posixDirname(dir);
    }
    const modPath = rest.replace(/\./g, '/');
    const base = modPath ? posixJoin(dir, modPath) : dir;
    const pyCand = base ? `${base}.py` : '';
    const initCand = base ? `${base}/__init__.py` : '__init__.py';
    if (pyCand && knownFiles.has(pyCand)) return { specifier, target: pyCand, status: 'resolved' };
    if (knownFiles.has(initCand)) return { specifier, target: initCand, status: 'resolved' };
    return { specifier, target: null, status: 'unresolved' };
  }
  const modPath = specifier.replace(/\./g, '/');
  if (knownFiles.has(`${modPath}.py`)) {
    return { specifier, target: `${modPath}.py`, status: 'resolved' };
  }
  if (knownFiles.has(`${modPath}/__init__.py`)) {
    return { specifier, target: `${modPath}/__init__.py`, status: 'resolved' };
  }
  return { specifier, target: null, status: 'external' };
}

function findRustCrateSrc(importerRel, knownFiles) {
  let dir = posixDirname(importerRel);
  while (true) {
    const libCand = dir ? `${dir}/lib.rs` : 'lib.rs';
    const mainCand = dir ? `${dir}/main.rs` : 'main.rs';
    if (knownFiles.has(libCand) || knownFiles.has(mainCand)) return dir;
    if (!dir) break;
    dir = posixDirname(dir);
  }
  return 'src';
}

function probeRustSegments(baseDir, segments, knownFiles) {
  for (let end = segments.length; end >= 1; end--) {
    const sub = segments.slice(0, end).join('/');
    const joined = posixJoin(baseDir, sub);
    if (!isRelContained(joined)) continue;
    if (knownFiles.has(`${joined}.rs`)) return `${joined}.rs`;
    if (knownFiles.has(`${joined}/mod.rs`)) return `${joined}/mod.rs`;
  }
  return null;
}

function resolveRustImport(importerRel, specifier, knownFiles) {
  if (specifier.startsWith('mod::')) {
    const modName = specifier.slice(5);
    const dir = posixDirname(importerRel);
    const stem = path.posix.basename(importerRel, '.rs');
    const bases = [dir];
    if (stem && stem !== 'mod' && stem !== 'lib' && stem !== 'main') {
      bases.push(posixJoin(dir, stem));
    }
    for (const b of bases) {
      const hit = probeRustSegments(b, [modName], knownFiles);
      if (hit) return { specifier, target: hit, status: 'resolved' };
    }
    return { specifier, target: null, status: 'unresolved' };
  }
  const parts = specifier.split('::');
  if (parts[0] === 'crate') {
    const crateSrc = findRustCrateSrc(importerRel, knownFiles);
    if (parts.length > 1) {
      const hit = probeRustSegments(crateSrc, parts.slice(1), knownFiles);
      if (hit) return { specifier, target: hit, status: 'resolved' };
    }
    return { specifier, target: null, status: 'unresolved' };
  }
  if (parts[0] === 'self') {
    const dir = posixDirname(importerRel);
    if (parts.length > 1) {
      const hit = probeRustSegments(dir, parts.slice(1), knownFiles);
      if (hit) return { specifier, target: hit, status: 'resolved' };
    }
    return { specifier, target: null, status: 'unresolved' };
  }
  if (parts[0] === 'super') {
    const stem = path.posix.basename(importerRel, '.rs');
    const isDirMod = stem === 'mod' || stem === 'lib' || stem === 'main';
    let dir = posixDirname(importerRel);
    let idx = 0;
    while (idx < parts.length && parts[idx] === 'super') {
      if (idx === 0 && !isDirMod) {
        idx++;
        continue;
      }
      if (!dir) return { specifier, target: null, status: 'unresolved' };
      dir = posixDirname(dir);
      idx++;
    }
    if (idx < parts.length) {
      const hit = probeRustSegments(dir, parts.slice(idx), knownFiles);
      if (hit) return { specifier, target: hit, status: 'resolved' };
    }
    return { specifier, target: null, status: 'unresolved' };
  }
  return { specifier, target: null, status: 'external' };
}

function loadGoModModule(canonicalRoot) {
  const goMod = path.join(canonicalRoot, 'go.mod');
  try {
    const lst = fs.lstatSync(goMod);
    if (lst.isSymbolicLink() || !lst.isFile()) return null;
    const realGoMod = stripVerbatimPrefix(fs.realpathSync(goMod));
    if (!isCanonicalWithin(canonicalRoot, realGoMod)) return null;
    let raw = fs.readFileSync(realGoMod, 'utf8');
    if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.startsWith('module ')) {
        const modName = trimmed.slice(7).trim().replace(/^"|"$/g, '');
        if (modName) return modName;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function findGoPkgFile(pkgDirRel, knownFiles) {
  const prefix = !pkgDirRel || pkgDirRel === '.' ? '' : `${pkgDirRel}/`;
  const cands = [];
  for (const f of knownFiles) {
    if (!f.endsWith('.go') || f.endsWith('_test.go')) continue;
    if (!prefix) {
      if (!f.includes('/')) cands.push(f);
    } else if (f.startsWith(prefix) && !f.slice(prefix.length).includes('/')) {
      cands.push(f);
    }
  }
  cands.sort(compareAscii);
  return cands[0] || null;
}

function resolveGoImport(importerRel, specifier, knownFiles, goModule) {
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    const joined = posixJoin(posixDirname(importerRel), specifier);
    if (isRelContained(joined)) {
      const hit = findGoPkgFile(joined, knownFiles);
      if (hit) return { specifier, target: hit, status: 'resolved' };
    }
    return { specifier, target: null, status: 'unresolved' };
  }
  if (goModule && specifier.startsWith(`${goModule}/`)) {
    const norm = path.posix.normalize(specifier.slice(goModule.length + 1));
    if (isRelContained(norm)) {
      const hit = findGoPkgFile(norm, knownFiles);
      if (hit) return { specifier, target: hit, status: 'resolved' };
    }
    return { specifier, target: null, status: 'unresolved' };
  }
  return { specifier, target: null, status: 'external' };
}

function resolveImportSpecifier(importerRel, specifier, knownFiles, options = {}) {
  const ext = path.extname(importerRel).toLowerCase();
  if (JS_TS_EXT_SET.has(ext) || !ext) {
    return resolveJsTsImport(importerRel, specifier, knownFiles, options.tsConfig || null);
  }
  if (ext === '.py') return resolvePythonImport(importerRel, specifier, knownFiles);
  if (ext === '.rs') return resolveRustImport(importerRel, specifier, knownFiles);
  if (ext === '.go') return resolveGoImport(importerRel, specifier, knownFiles, options.goModule || null);
  return { specifier, target: null, status: 'external' };
}

// ── Cycle Detection (Tarjan SCC + Canonical Start-Bounded DFS) ───────────────
function detectCycles(nodes, edges) {
  const adjMap = new Map();
  for (const n of nodes) {
    if (!adjMap.has(n.file_path)) adjMap.set(n.file_path, new Set());
  }
  for (const e of edges) {
    if (e.resolved && e.to) {
      if (!adjMap.has(e.from)) adjMap.set(e.from, new Set());
      adjMap.get(e.from).add(e.to);
    }
  }
  const nodeList = Array.from(adjMap.keys()).sort(compareAscii);
  const idxMap = new Map(nodeList.map((s, i) => [s, i]));
  const adjIdx = nodeList.map(u =>
    Array.from(adjMap.get(u))
      .map(v => idxMap.get(v))
      .filter(v => v !== undefined)
      .sort((a, b) => a - b),
  );

  const n = nodeList.length;
  let index = 0;
  const indices = new Array(n).fill(-1);
  const lowlink = new Array(n).fill(0);
  const onStack = new Array(n).fill(false);
  const stack = [];
  const sccId = new Array(n).fill(0);
  const sccSizes = [];

  function strongconnect(v) {
    indices[v] = index;
    lowlink[v] = index;
    index++;
    stack.push(v);
    onStack[v] = true;

    for (const w of adjIdx[v]) {
      if (indices[w] === -1) {
        strongconnect(w);
        if (lowlink[w] < lowlink[v]) lowlink[v] = lowlink[w];
      } else if (onStack[w]) {
        if (indices[w] < lowlink[v]) lowlink[v] = indices[w];
      }
    }

    if (lowlink[v] === indices[v]) {
      const id = sccSizes.length;
      let sz = 0;
      while (stack.length > 0) {
        const w = stack.pop();
        onStack[w] = false;
        sccId[w] = id;
        sz++;
        if (w === v) break;
      }
      sccSizes.push(sz);
    }
  }

  for (let v = 0; v < n; v++) {
    if (indices[v] === -1) strongconnect(v);
  }

  const cycleMap = new Map();
  for (let start = 0; start < n; start++) {
    if (cycleMap.size >= MAX_CYCLES) break;
    const hasSelfLoop = adjIdx[start].includes(start);
    const inNontrivial = sccSizes[sccId[start]] > 1;
    if (!hasSelfLoop && !inNontrivial) continue;

    if (hasSelfLoop) {
      const cyc = [nodeList[start], nodeList[start]];
      cycleMap.set(cyc.join('\0'), cyc);
    }
    if (!inNontrivial) continue;

    const targetScc = sccId[start];
    const curPath = [start];
    const inPath = new Array(n).fill(false);
    inPath[start] = true;
    let steps = 0;

    const dfs = curr => {
      if (cycleMap.size >= MAX_CYCLES || steps >= MAX_CYCLE_STEPS_PER_START) return;
      steps++;
      for (const next of adjIdx[curr]) {
        if (cycleMap.size >= MAX_CYCLES || steps >= MAX_CYCLE_STEPS_PER_START) return;
        if (next === start) {
          if (curPath.length > 1) {
            const cyc = [...curPath.map(idx => nodeList[idx]), nodeList[start]];
            cycleMap.set(cyc.join('\0'), cyc);
          }
        } else if (next > start && sccId[next] === targetScc && !inPath[next]) {
          inPath[next] = true;
          curPath.push(next);
          dfs(next);
          curPath.pop();
          inPath[next] = false;
        }
      }
    };
    dfs(start);
  }

  const cycles = Array.from(cycleMap.values());
  cycles.sort((a, b) => {
    const len = Math.min(a.length, b.length);
    for (let k = 0; k < len; k++) {
      const cmp = compareAscii(a[k], b[k]);
      if (cmp !== 0) return cmp;
    }
    return a.length - b.length;
  });
  return cycles;
}

// ── Full Canonical Graph Extraction ──────────────────────────────────────────
function extractGraph(targetPath) {
  const rawRoot = stripVerbatimPrefix(path.resolve(targetPath));
  if (!fs.existsSync(rawRoot) || !fs.statSync(rawRoot).isDirectory()) {
    throw new Error(`Target path is not an existing directory: ${targetPath}`);
  }
  const canonicalRoot = stripVerbatimPrefix(fs.realpathSync(rawRoot));
  const walked = walkGraphFiles(canonicalRoot);
  const knownFiles = new Set(walked.map(w => w.relPath));
  const goModule = loadGoModModule(canonicalRoot);
  const tsConfigCache = new Map();

  const nodes = [];
  const edgeMap = new Map();
  const diagMap = new Map();

  for (const item of walked) {
    const stat = fs.lstatSync(item.fullPath);
    let parsed;
    if (stat.size > MAX_FILE_BYTES) {
      const ext = item.ext;
      const lang =
        ext === '.py'
          ? 'python'
          : ext === '.rs'
            ? 'rust'
            : ext === '.go'
              ? 'go'
              : ['.ts', '.tsx', '.mts', '.cts'].includes(ext)
                ? 'typescript'
                : 'javascript';
      parsed = {
        language: lang,
        imports: [],
        exports: [],
        functions: [],
        parseErrors: [
          `Skipped oversized file (${stat.size} bytes exceeds ${MAX_FILE_BYTES} byte limit)`,
        ],
      };
    } else {
      try {
        const content = fs.readFileSync(item.fullPath, 'utf8');
        parsed = parseFile(content, item.fullPath);
      } catch (err) {
        parsed = {
          language: 'unknown',
          imports: [],
          exports: [],
          functions: [],
          parseErrors: [`Failed to read UTF-8 file: ${err.message}`],
        };
      }
    }

    for (const msg of parsed.parseErrors) {
      diagMap.set(`${item.relPath}\0${msg}`, { file_path: item.relPath, message: msg });
    }

    const tsConfig = JS_TS_EXT_SET.has(item.ext)
      ? loadTsConfigForDir(canonicalRoot, item.relPath, tsConfigCache)
      : null;

    const resolvedImports = [];
    for (const spec of parsed.imports) {
      const res = resolveImportSpecifier(item.relPath, spec, knownFiles, {
        tsConfig,
        goModule,
      });
      resolvedImports.push(res);
      const kind =
        res.status === 'resolved'
          ? 'internal'
          : res.status === 'unresolved'
            ? 'unresolved'
            : 'external';
      const edge = {
        from: item.relPath,
        to: res.target,
        specifier: spec,
        kind,
        resolved: res.status === 'resolved',
      };
      const edgeKey = `${edge.from}\0${edge.to || ''}\0${edge.specifier}\0${edge.kind}`;
      edgeMap.set(edgeKey, edge);
    }

    resolvedImports.sort(
      (a, b) =>
        compareAscii(a.specifier, b.specifier) ||
        compareAscii(a.target || '', b.target || '') ||
        compareAscii(a.status, b.status),
    );

    nodes.push({
      file_path: item.relPath,
      language: parsed.language,
      imports: parsed.imports,
      exports: parsed.exports,
      functions: parsed.functions,
      resolved_imports: resolvedImports,
      parse_errors: parsed.parseErrors,
    });
  }

  nodes.sort((a, b) => compareAscii(a.file_path, b.file_path));
  const edges = Array.from(edgeMap.values()).sort(
    (a, b) =>
      compareAscii(a.from, b.from) ||
      compareAscii(a.to || '', b.to || '') ||
      compareAscii(a.specifier, b.specifier) ||
      compareAscii(a.kind, b.kind),
  );
  const cycles = detectCycles(nodes, edges);
  const diagnostics = Array.from(diagMap.values()).sort(
    (a, b) => compareAscii(a.file_path, b.file_path) || compareAscii(a.message, b.message),
  );

  return { canonicalRoot, graph: { nodes, edges, cycles, diagnostics } };
}

// ── YAML Generation ───────────────────────────────────────────────────────────
function generateYAML(data) {
  let yaml = '# Auto-generated Architecture Graph by Tribunal Kit\n';
  yaml += '# DO NOT EDIT MANUALLY - Auto-updates via incremental cache\n\n';

  for (const [file, info] of Object.entries(data)) {
    if (
      info.imports.length === 0 &&
      info.exports.length === 0 &&
      (!info.dependents || info.dependents.length === 0)
    ) {
      continue;
    }

    yaml += `"${file}":\n`;
    yaml += `  riskScore: "${info.riskScore || 'Low'}"\n`;
    yaml += `  blastRadius: ${info.blastRadius || 0}\n`;

    if (info.imports && info.imports.length > 0) {
      yaml += `  imports:\n`;
      info.imports.forEach(i => (yaml += `    - "${i}"\n`));
    }
    if (info.exports && info.exports.length > 0) {
      yaml += `  exports:\n`;
      info.exports.forEach(e => (yaml += `    - "${e}"\n`));
    }
    if (info.dependents && info.dependents.length > 0) {
      yaml += `  dependents:\n`;
      info.dependents.forEach(d => (yaml += `    - "${d}"\n`));
    }
  }
  return yaml;
}

// ── Main Execution ────────────────────────────────────────────────────────────
function main() {
  if (!fs.existsSync(AGENT_DIR)) {
    console.error(`${RED}✖ Error: .agent directory not found.${RESET}`);
    process.exit(1);
  }

  if (!fs.existsSync(HISTORY_DIR)) fs.mkdirSync(HISTORY_DIR, { recursive: true });

  let cache = {};
  if (fs.existsSync(CACHE_FILE)) {
    try {
      cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    } catch {
      /* ignore */
    }
  }

  const totalTimer = timer();
  console.log(`${CYAN}✦ Building Architecture Graph...${RESET}`);
  const rootDir = process.cwd();
  const canonicalRoot = stripVerbatimPrefix(fs.realpathSync(rootDir));
  const files = walkDir(rootDir);
  const graphData = {};

  let parsedCount = 0;
  let cachedCount = 0;
  const changedFiles = new Set();

  for (const file of files) {
    const relativePath = normalizePosixPath(path.relative(canonicalRoot, file));
    let fileHash;
    try {
      fileHash = getFileHash(file);
    } catch {
      continue;
    }

    if (cache[relativePath] && cache[relativePath].hash === fileHash) {
      graphData[relativePath] = {
        imports: cache[relativePath].imports,
        exports: cache[relativePath].exports,
      };
      cachedCount++;
    } else {
      try {
        const content = fs.readFileSync(file, 'utf8');
        const parsed = parseFile(content, file);
        graphData[relativePath] = { imports: parsed.imports, exports: parsed.exports };

        cache[relativePath] = {
          hash: fileHash,
          imports: parsed.imports,
          exports: parsed.exports,
        };
        parsedCount++;
        changedFiles.add(relativePath);
      } catch {
        /* ignore */
      }
    }
  }

  for (const [_file, info] of Object.entries(graphData)) info.dependents = [];

  const fileKeys = Object.keys(graphData);
  const knownFiles = new Set(fileKeys);
  const tsConfigCache = new Map();

  for (const [file, info] of Object.entries(graphData)) {
    const tsConfig = loadTsConfigForDir(canonicalRoot, file, tsConfigCache);
    for (const imp of info.imports) {
      const resolved = resolveImportSpecifier(file, imp, knownFiles, { tsConfig });
      if (resolved.status === 'resolved' && resolved.target && graphData[resolved.target]) {
        if (!graphData[resolved.target].dependents.includes(file)) {
          graphData[resolved.target].dependents.push(file);
        }
      }
    }
  }

  function computeRisk(file) {
    const visited = new Set();
    function visit(node) {
      if (visited.has(node)) return;
      visited.add(node);
      const deps = graphData[node]?.dependents || [];
      deps.forEach(visit);
    }
    visit(file);
    const radius = visited.size - 1;
    let score = 'Low';
    if (radius > 10) score = 'Critical';
    else if (radius >= 5) score = 'High';
    else if (radius >= 2) score = 'Medium';
    return { score, count: Math.max(0, radius) };
  }

  for (const file of fileKeys) {
    const risk = computeRisk(file);
    graphData[file].riskScore = risk.score;
    graphData[file].blastRadius = risk.count;

    if (cache[file]) {
      cache[file].dependents = graphData[file].dependents;
      cache[file].riskScore = risk.score;
      cache[file].blastRadius = risk.count;
    }
  }

  writeFileAtomicLocal(CACHE_FILE, JSON.stringify(cache, null, 2), canonicalRoot);
  writeFileAtomicLocal(GRAPH_FILE, generateYAML(graphData), canonicalRoot);

  const SNAPSHOTS_DIR = path.join(HISTORY_DIR, 'snapshots');
  if (!fs.existsSync(SNAPSHOTS_DIR)) {
    fs.mkdirSync(SNAPSHOTS_DIR, { recursive: true });
  }

  try {
    const existingSnapshots = fs.readdirSync(SNAPSHOTS_DIR);
    const currentFileSet = new Set(fileKeys.map(f => f.replace(/[\\/]/g, '__') + '.json'));
    for (const snap of existingSnapshots) {
      if (!currentFileSet.has(snap)) fs.unlinkSync(path.join(SNAPSHOTS_DIR, snap));
    }
  } catch {
    /* ignore */
  }

  console.log(`${CYAN}✦ Generating Context Snapshots...${RESET}`);
  let snapshotWritten = 0;
  let snapshotSkipped = 0;
  for (const file of fileKeys) {
    const info = graphData[file];
    const snapshotFile = file.replace(/[\\/]/g, '__') + '.json';
    const snapshotPath = path.join(SNAPSHOTS_DIR, snapshotFile);

    if (!changedFiles.has(file) && fs.existsSync(snapshotPath)) {
      snapshotSkipped++;
      continue;
    }

    let content = '';
    try {
      content = fs.readFileSync(path.join(canonicalRoot, file), 'utf8');
    } catch {
      continue;
    }

    const snapshot = {
      file: file,
      riskScore: info.riskScore,
      blastRadius: info.blastRadius,
      imports: {},
      dependents: info.dependents || [],
      content: content,
    };

    const tsConfig = loadTsConfigForDir(canonicalRoot, file, tsConfigCache);
    for (const imp of info.imports) {
      const resolved = resolveImportSpecifier(file, imp, knownFiles, { tsConfig });
      if (resolved.status === 'resolved' && resolved.target && graphData[resolved.target]) {
        snapshot.imports[imp] = graphData[resolved.target].exports;
      } else {
        snapshot.imports[imp] = [];
      }
    }

    writeFileAtomicLocal(snapshotPath, JSON.stringify(snapshot, null, 2), canonicalRoot);
    snapshotWritten++;
  }
  console.log(`  ${DIM}Snapshots: ${snapshotWritten} written | ${snapshotSkipped} cached${RESET}`);

  const totalMs = totalTimer();
  console.log(`\n${GREEN}${BOLD}✔ Graph successfully built.${RESET}`);
  console.log(
    `  ${DIM}Parsed: ${parsedCount} files | Cached: ${cachedCount} files | ${formatMs(totalMs)}${RESET}`,
  );
  console.log(`  ${DIM}Saved to: ${GRAPH_FILE}${RESET}`);
}

// ── Exports (for testing & programmatic use) ─────────────────────────────────
module.exports = {
  JS_TS_EXTS,
  JS_TS_EXT_SET,
  ALL_GRAPH_EXT_SET,
  parseFile,
  generateYAML,
  walkDir,
  walkGraphFiles,
  isExcluded,
  getFileHash,
  extractGraph,
  resolveImportSpecifier,
  resolveJsTsImport,
  loadTsConfigForDir,
  loadGoModModule,
  detectCycles,
  normalizePosixPath,
  compareAscii,
  main,
};

if (require.main === module) {
  main();
}
