#!/usr/bin/env node
/**
 * dependency_analyzer.js — Dependency health checker for the Tribunal Agent Kit.
 *
 * Analyzes project dependencies for:
 *   - Unused packages (in package.json but never imported)
 *   - Phantom imports (imported but not in package.json)
 *   - npm audit / pip-audit results
 *   - Duplicate/overlapping packages
 *
 * Usage:
 *   node .agent/scripts/dependency_analyzer.js .
 *   node .agent/scripts/dependency_analyzer.js . --audit
 *   node .agent/scripts/dependency_analyzer.js . --check-unused
 */

'use strict';

const fs = require('fs');
const path = require('path');

const {
  BOLD,
  DIM,
  CYAN,
  RESET,
  banner,
  sectionHeader,
  timer,
  formatMs,
  ok,
  fail,
  warn,
  skip,
} = require('./_colors');

const { walkDir, loadJson, runCommand, DEFAULT_SKIP_DIRS } = require('./_utils');

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);

const NODE_BUILTINS = new Set([
  'fs',
  'path',
  'os',
  'crypto',
  'http',
  'https',
  'url',
  'util',
  'stream',
  'events',
  'child_process',
  'cluster',
  'net',
  'dns',
  'tls',
  'readline',
  'zlib',
  'buffer',
  'querystring',
  'string_decoder',
  'assert',
  'perf_hooks',
  'worker_threads',
  'timers',
  'v8',
  'module',
  'vm',
  'async_hooks',
  'inspector',
  'diagnostics_channel',
  'test',
  'console',
  'wasi',
  'node:fs',
  'node:path',
  'node:os',
  'node:crypto',
  'node:http',
  'node:https',
  'node:url',
  'node:util',
  'node:stream',
  'node:events',
  'node:child_process',
  'node:net',
  'node:dns',
  'node:tls',
  'node:readline',
  'node:zlib',
  'node:buffer',
  'node:assert',
  'node:perf_hooks',
  'node:worker_threads',
  'node:timers',
  'node:module',
  'node:vm',
  'node:async_hooks',
  'node:inspector',
  'node:diagnostics_channel',
  'node:test',
  'node:console',
  'node:wasi',
]);

const WORDS_BEFORE_REGEX = new Set(
  'return typeof case do else in of instanceof new void delete throw await yield'.split(' '),
);
const WORDS_BEFORE_STRING = new Set([
  ...WORDS_BEFORE_REGEX,
  ...'import export from default as extends module require async get set static keyof override accessor'.split(
    ' ',
  ),
]);
const WORDS_BEFORE_CONDITION = new Set(['if', 'while', 'for', 'with']);
// Broken or JSX-like text is skipped and rescanned a limited number of times to stay fast.
const MAX_RESCANS = 20;

/**
 * Splits JavaScript or TypeScript into words, strings and punctuation, leaving out comments,
 * regular expressions and template text. It is not a parser: JSX text is read as code. So a
 * backtick or a comment opener in JSX text can hide later imports, and import-like JSX text counts.
 * An apostrophe after a word such as "override" or "accessor" in JSX text hides the rest of its line.
 */
function readTokens(source) {
  const tokens = [];
  const brackets = [];
  const templates = [];
  const plainBackticks = new Set();
  let templateRescans = 0;
  let position = 0;
  let inTemplateText = false;
  let newlineBefore = true;
  let blockCommentsEnded = false;
  let failuresOnLine = 0;

  const add = (type, value) => {
    tokens.push({ type, value, newlineBefore });
    newlineBefore = false;
  };
  const failOnLine = character => {
    failuresOnLine += 1;
    add('punctuation', character);
    position += 1;
  };
  /** Index just past the closing delimiter, or -1 when the line ends first. */
  const findEnd = (start, delimiter) => {
    let inClass = false;
    for (let index = start; index < source.length; index += 1) {
      const character = source[index];
      if (character === '\\') {
        if (source[index + 1] === '\r' && source[index + 2] === '\n') index += 1;
        index += 1;
      } else if (character === '\n' || character === '\r') return -1;
      else if (delimiter === '/' && character === '[') inClass = true;
      else if (delimiter === '/' && character === ']') inClass = false;
      else if (character === delimiter && !inClass) return index + 1;
    }
    return -1;
  };
  /** Whether the "!" or "++" at the end of the tokens belongs to the value before it. */
  const endsWithPostfix = () => {
    const last = tokens[tokens.length - 1];
    const operand = tokens[tokens.length - 2];
    if (['+', '-'].includes(last.value) && operand?.value === last.value) return true;
    if (last.value !== '!' || last.newlineBefore || !operand) return false;
    if (operand.type === 'word') {
      return !WORDS_BEFORE_REGEX.has(operand.value) || tokens[tokens.length - 3]?.value === '.';
    }
    return operand.value === ']' || (operand.value === ')' && !operand.closesCondition);
  };
  /** An apostrophe inside a word, as in "don't", which only occurs in JSX text. */
  const isApostrophe = () => {
    const previous = tokens[tokens.length - 1];
    return (
      previous?.type === 'word' &&
      /[\p{ID_Continue}$]/u.test(source[position - 1]) &&
      !WORDS_BEFORE_STRING.has(previous.value)
    );
  };
  const startsRegex = () => {
    const previous = tokens[tokens.length - 1];
    if (!previous) return true;
    if (previous.type === 'punctuation' && endsWithPostfix()) return false;
    if (previous.type === 'word') {
      return WORDS_BEFORE_REGEX.has(previous.value) && tokens[tokens.length - 2]?.value !== '.';
    }
    if (previous.type !== 'punctuation') return false;
    if (previous.value === ')') return previous.closesCondition === true;
    if (previous.value === '}') return newlineBefore && source[position + 1] !== '>';
    return previous.value !== ']' && previous.value !== '<';
  };

  if (source.charCodeAt(0) === 0xfeff) position = 1;
  if (source.startsWith('#!', position)) {
    const end = source.indexOf('\n', position);
    position = end === -1 ? source.length : end;
  }

  for (;;) {
    if (position >= source.length) {
      if (templates.length === 0) return tokens;
      // An unclosed template: treat its first backtick as ordinary text and read on from there.
      const [outermost] = templates;
      templates.length = 0;
      plainBackticks.add(outermost.start);
      templateRescans += 1;
      tokens.length = outermost.tokenCount;
      brackets.length = outermost.bracketCount;
      position = outermost.start + 1;
      inTemplateText = false;
      continue;
    }
    const character = source[position];

    if (inTemplateText) {
      const template = templates[templates.length - 1];
      if (character === '\\') position += 2;
      else if (character === '`') {
        position += 1;
        inTemplateText = false;
        templates.pop();
        newlineBefore = template.newlineBefore;
        if (template.hasExpression) add('template', '');
        else add('string', source.slice(template.start + 1, position - 1));
      } else if (character === '$' && source[position + 1] === '{') {
        position += 2;
        template.hasExpression = true;
        inTemplateText = false;
        brackets.push({ value: '${' });
        add('punctuation', '(');
      } else position += 1;
      continue;
    }

    if (character === '\n' || character === '\r') {
      newlineBefore = true;
      failuresOnLine = 0;
      position += 1;
    } else if (/\s/.test(character)) {
      position += 1;
    } else if (character === '/' && source[position + 1] === '/') {
      while (position < source.length && source[position] !== '\n') position += 1;
    } else if (character === '/' && source[position + 1] === '*' && !blockCommentsEnded) {
      const end = source.indexOf('*/', position + 2);
      if (end === -1) {
        blockCommentsEnded = true;
        continue;
      }
      if (source.slice(position, end).includes('\n')) newlineBefore = true;
      position = end + 2;
    } else if (character === "'" && isApostrophe()) {
      add('punctuation', character);
      position += 1;
    } else if (character === '"' || character === "'") {
      const end = failuresOnLine > MAX_RESCANS ? -1 : findEnd(position + 1, character);
      if (end === -1) failOnLine(character);
      else {
        add('string', source.slice(position + 1, end - 1));
        position = end;
      }
    } else if (
      character === '`' &&
      templateRescans <= MAX_RESCANS &&
      !plainBackticks.has(position)
    ) {
      templates.push({
        start: position,
        tokenCount: tokens.length,
        bracketCount: brackets.length,
        newlineBefore,
        hasExpression: false,
      });
      position += 1;
      inTemplateText = true;
    } else if (character === '/' && startsRegex()) {
      const end = failuresOnLine > MAX_RESCANS ? -1 : findEnd(position + 1, '/');
      if (end === -1) failOnLine(character);
      else {
        position = end;
        while (/[a-z]/i.test(source[position] || '')) position += 1;
        add('regex', '');
      }
    } else if (/[\p{ID_Continue}$]/u.test(character)) {
      const start = position;
      while (position < source.length && /[\p{ID_Continue}$]/u.test(source[position]))
        position += 1;
      add('word', source.slice(start, position));
    } else if (character === '}' && brackets[brackets.length - 1]?.value === '${') {
      brackets.pop();
      position += 1;
      inTemplateText = true;
      // The template can only have been dropped together with its brackets.
      add('punctuation', ')');
    } else {
      let value = character;
      if (source.startsWith('...', position)) value = '...';
      else if (source.startsWith('?.', position)) value = '?.';
      const before = tokens[tokens.length - 1];
      add('punctuation', value);
      position += value.length;
      if (value === '(') {
        brackets.push({
          value,
          isCondition: before?.type === 'word' && WORDS_BEFORE_CONDITION.has(before.value),
        });
      } else if (value === '{') brackets.push({ value });
      else if (value === ')' || value === '}') {
        const opener = value === ')' ? '(' : '{';
        if (value === '}' && brackets[brackets.length - 1]?.value === '(') brackets.pop();
        if (brackets[brackets.length - 1]?.value === opener) {
          tokens[tokens.length - 1].closesCondition = brackets.pop().isCondition;
        }
      }
    }
  }
}

/** The specifier of an "import ... from" or "export ... from" that starts at index, if any. */
function readFromClause(tokens, index) {
  let braces = 0;
  for (let next = index + 1; next < tokens.length; next += 1) {
    const { type, value } = tokens[next];
    const inBraces = braces === 1 && tokens[next - 1].value !== '}';
    if (type === 'word' && value === 'from' && tokens[next + 1]?.type === 'string') {
      return tokens[next + 1].value;
    }
    if (type === 'punctuation' && value === '{') {
      if (++braces > 1) return null;
    } else if (type === 'word') {
      if (tokens[next - 1].value === '}') return null;
      if (!inBraces && (value === 'import' || value === 'export')) return null;
    } else if (type === 'string') {
      if (!inBraces) return null;
    } else if (type !== 'punctuation' || !['}', ',', '*'].includes(value)) return null;
  }
  return null;
}

/** Package that a specifier refers to, or null for paths, aliases and URLs. */
function toPackageName(specifier) {
  if (/^node:\w/.test(specifier)) return specifier.split('/')[0];
  const match = /^(@[\w~-][\w.~-]*\/[\w.~-]+|[a-z0-9-][\w.~-]*)(?:\/|$)/i.exec(specifier);
  return match ? match[1] : null;
}

/** Every package imported, re-exported, required or dynamically imported by the source text. */
function extractPackageNames(source) {
  const tokens = readTokens(source);
  const packages = new Set();
  const addSpecifier = specifier => {
    const name = typeof specifier === 'string' ? toPackageName(specifier) : null;
    if (name) packages.add(name);
  };

  tokens.forEach((token, index) => {
    if (token.type !== 'word' || !['import', 'export', 'require'].includes(token.value)) return;
    const previous = tokens[index - 1];
    if (previous?.value === '.' || previous?.value === '?.') return;
    const optionalCall = token.value === 'require' && tokens[index + 1]?.value === '?.' ? 1 : 0;
    const [next, afterNext, closing] = tokens.slice(
      index + 1 + optionalCall,
      index + 4 + optionalCall,
    );

    if (token.value !== 'export' && next?.value === '(' && next.type === 'punctuation') {
      if (afterNext?.type === 'string' && [')', ','].includes(closing?.value)) {
        addSpecifier(afterNext.value);
      }
      return;
    }
    if (token.value === 'require') return;
    const startsStatement =
      token.newlineBefore || !previous || [';', '{', '}'].includes(previous.value);
    if (!startsStatement) return;
    if (token.value === 'import' && next?.type === 'string') addSpecifier(next.value);
    else addSpecifier(readFromClause(tokens, index));
  });
  return packages;
}

function extractImports(projectRoot) {
  const imports = new Set();

  // Use shared walkDir from _utils.js (excluding test directories)
  const files = walkDir(projectRoot, {
    extensions: SOURCE_EXTENSIONS,
    skipDirs: new Set([
      ...DEFAULT_SKIP_DIRS,
      'test',
      'tests',
      '__tests__',
      'spec',
      'specs',
      'fixtures',
    ]),
  });

  for (const fullPath of files) {
    let content;
    try {
      content = fs.readFileSync(fullPath, 'utf8');
    } catch {
      continue;
    }

    for (const name of extractPackageNames(content)) imports.add(name);
  }

  return imports;
}

function checkUnused(pkg, usedImports) {
  const allDeps = new Set([
    ...Object.keys(pkg.dependencies || {}),
    ...Object.keys(pkg.devDependencies || {}),
  ]);

  const implicitPackages = new Set([
    'typescript',
    'eslint',
    'prettier',
    'vitest',
    'jest',
    'ts-node',
    '@types/node',
    '@types/react',
    'tailwindcss',
    'postcss',
    'autoprefixer',
    'nodemon',
    'tsx',
    'vite',
    'next',
    'webpack',
    'babel',
    '@babel/core',
  ]);

  const unused = [];
  for (const d of allDeps) {
    if (!implicitPackages.has(d) && !d.startsWith('@types/') && !usedImports.has(d)) {
      unused.push(d);
    }
  }
  return unused.sort();
}

function checkPhantom(pkg, usedImports) {
  const allDeps = new Set([
    ...Object.keys(pkg.dependencies || {}),
    ...Object.keys(pkg.devDependencies || {}),
    ...Object.keys(pkg.optionalDependencies || {}),
  ]);

  const phantom = [];
  for (const imp of usedImports) {
    if (!NODE_BUILTINS.has(imp) && !allDeps.has(imp)) {
      phantom.push(imp);
    }
  }
  return phantom.sort();
}

function runNpmAudit(projectRoot) {
  const result = runCommand('npm', ['audit', '--json'], {
    cwd: projectRoot,
    timeout: 60000,
  });

  if (result.status === null && !result.stdout) {
    skip('npm not installed — skipping audit');
    return true;
  }

  try {
    const auditData = JSON.parse(result.stdout);
    const vulns = (auditData.metadata && auditData.metadata.vulnerabilities) || {};
    const critical = vulns.critical || 0;
    const high = vulns.high || 0;
    const moderate = vulns.moderate || 0;
    const low = vulns.low || 0;

    if (critical + high > 0) {
      fail(`npm audit: ${critical} critical, ${high} high, ${moderate} moderate, ${low} low`);
      return false;
    } else if (moderate + low > 0) {
      warn(`npm audit: ${moderate} moderate, ${low} low vulnerabilities`);
      return true;
    } else {
      ok('npm audit — no known vulnerabilities');
      return true;
    }
  } catch {
    if (result.ok) {
      ok('npm audit — clean');
      return true;
    }
    fail('npm audit returned errors');
    return false;
  }
}

function main() {
  const args = process.argv.slice(2);
  let targetPath = null;
  let auditFlag = false;
  let checkUnusedFlag = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--audit') auditFlag = true;
    else if (args[i] === '--check-unused') checkUnusedFlag = true;
    else if (args[i] === '-h' || args[i] === '--help') {
      console.log('Usage: node dependency_analyzer.js <path> [--audit] [--check-unused]');
      process.exit(0);
    } else if (!args[i].startsWith('-') && !targetPath) {
      targetPath = args[i];
    }
  }

  if (!targetPath) {
    console.log('Usage: node dependency_analyzer.js <path> [--audit] [--check-unused]');
    process.exit(1);
  }

  const projectRoot = path.resolve(targetPath);
  if (!fs.existsSync(projectRoot) || !fs.statSync(projectRoot).isDirectory()) {
    fail(`Directory not found: ${projectRoot}`);
    process.exit(1);
  }

  console.log(banner('dependency_analyzer.js', { Project: projectRoot }));

  const pkg = loadJson(path.join(projectRoot, 'package.json'));
  if (!pkg) {
    skip('No package.json found — dependency analysis requires a Node.js project');
    process.exit(0);
  }

  let issues = 0;
  const elapsed = timer();
  const usedImports = extractImports(projectRoot);
  const scanMs = elapsed();

  console.log(
    `\n  ${DIM}Found ${usedImports.size} unique external imports in ${formatMs(scanMs)}${RESET}`,
  );

  console.log(sectionHeader('Phantom Imports (not in package.json)'));
  const phantom = checkPhantom(pkg, usedImports);
  if (phantom.length > 0) {
    for (const p of phantom)
      fail(`'${p}' is imported but not in package.json — possible hallucination`);
    issues += phantom.length;
  } else {
    ok('All imports found in package.json');
  }

  if (checkUnusedFlag) {
    console.log(sectionHeader('Unused Dependencies'));
    const unused = checkUnused(pkg, usedImports);
    if (unused.length > 0) {
      for (const u of unused) warn(`'${u}' is in package.json but never imported — may be unused`);
    } else {
      ok('No obviously unused dependencies found');
    }
  }

  if (auditFlag) {
    console.log(sectionHeader('Vulnerability Audit'));
    if (!runNpmAudit(projectRoot)) issues += 1;
  }

  console.log(`\n${BOLD}${CYAN}━━━ Dependency Analysis Summary ━━━${RESET}`);
  if (issues === 0) {
    ok('All dependency checks passed');
  } else {
    fail(`${issues} issue(s) found — review above`);
  }
  console.log();

  process.exit(issues > 0 ? 1 : 0);
}

if (require.main === module) {
  main();
}

module.exports = { extractPackageNames };
