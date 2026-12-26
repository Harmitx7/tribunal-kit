#!/usr/bin/env node
/**
 * integrity_manifest.js — Tribunal Kit Integrity Manifest Compiler
 * =================================================================
 * Crawls the entire .agent/ directory and generates a machine-readable
 * integrity_manifest.json — the single source of truth for every named
 * reference in the system.
 *
 * This manifest is consumed by:
 *   - guardrail_engine.js (deterministic validation)
 *   - verify_all.js (pre-deploy checks)
 *   - context_broker.js (context assembly)
 *
 * Usage:
 *   node .agent/scripts/integrity_manifest.js                → Generate manifest
 *   node .agent/scripts/integrity_manifest.js --output json   → Print to stdout
 *   node .agent/scripts/integrity_manifest.js --validate      → Generate + validate
 *
 * Zero external dependencies. Node.js stdlib only.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { TextDecoder } = require('util');

// ── Constants ─────────────────────────────────────────────────────────────────

const AGENT_DIR_NAME = '.agent';
// Written by init and update: which profile is installed, and what it leaves out.
const PROFILE_FILE = 'runtime/payload.json';
// Exists while init or update is writing files.
const INCOMPLETE_MARKER = '.install-incomplete';
const PROFILES = ['standard', 'minimal'];
// Every profile installs these.
const REQUIRED_RULES = ['rules/GEMINI.md', 'rules/GEMINI_PLANNER.md', 'rules/kernel.md'];

// ── YAML Frontmatter Parser (regex-based, zero deps) ─────────────────────────

function parseFrontmatter(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return {};

  const yaml = {};
  const lines = match[1].split(/\r?\n/);
  for (const line of lines) {
    const kv = line.match(/^(\w[\w-]*):\s*(.+)$/);
    if (kv) {
      yaml[kv[1].trim()] = kv[2].trim();
    }
  }
  return yaml;
}

// ── Directory Helpers ─────────────────────────────────────────────────────────

function safeReaddir(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

function safeReadFile(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

// ── Installation Check ───────────────────────────────────────────────────────

const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');
// Git may change line endings when a project is cloned.
const withLf = text => text.replace(/\r\n/g, '\n');
const headingsOf = text => withLf(text).match(/^#{1,3} .*\S/gm) || [];
const sizeOf = text => withLf(text).replace(/\s+/g, '').length;
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isTextList = value => Array.isArray(value) && value.every(item => typeof item === 'string');

/**
 * Describes an installation for PROFILE_FILE.
 * @param {string} kitAgentDir - the complete .agent/ folder of the package
 * @param {(kind: 'agents'|'skills', name: string) => boolean} isInstalled
 */
function describePayload(kitAgentDir, profile, version, isInstalled) {
  const agents = crawlAgents(kitAgentDir);
  const skills = crawlSkills(kitAgentDir);
  const rules = {};
  const ruleSizes = {};
  for (const rule of REQUIRED_RULES) {
    const text = fs.readFileSync(path.join(kitAgentDir, rule), 'utf8');
    rules[rule] = headingsOf(text);
    ruleSizes[rule] = sizeOf(text);
    if (rules[rule].length === 0) throw new Error(`The package has no valid .agent/${rule}`);
  }
  return {
    profile,
    version,
    rules,
    ruleSizes, // characters, without white space
    // Totals of the complete kit. The installed texts describe the complete kit.
    kit: {
      reviewers: agents.reviewer_count,
      agents: agents.total,
      skills: skills.total,
      workflows: crawlWorkflows(kitAgentDir).total,
      scripts: crawlScripts(kitAgentDir).total,
    },
    omitted: {
      agents: agents.all.filter(name => !isInstalled('agents', name)),
      skills: skills.names.filter(name => !isInstalled('skills', name)),
    },
  };
}

/** @returns {object|null} the recorded profile, or null if there is no usable record */
function readProfile(agentDir) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(agentDir, PROFILE_FILE), 'utf8'));
    const isValid =
      isObject(data) &&
      typeof data.profile === 'string' &&
      typeof data.version === 'string' &&
      isObject(data.rules) &&
      REQUIRED_RULES.every(rule => isTextList(data.rules[rule]) && data.rules[rule].length > 0) &&
      isObject(data.ruleSizes) &&
      REQUIRED_RULES.every(rule => data.ruleSizes[rule] > 0) &&
      isObject(data.kit) &&
      Object.values(data.kit).every(Number.isSafeInteger) &&
      isObject(data.omitted) &&
      isTextList(data.omitted.agents) &&
      isTextList(data.omitted.skills);
    return isValid ? data : null;
  } catch {
    return null;
  }
}

/** The source repository of the kit has no installation records. */
function isKitSource(projectRoot) {
  try {
    const { name } = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
    return name === 'tribunal-kit' && fs.existsSync(path.join(projectRoot, 'src/commands/init.js'));
  } catch {
    return false;
  }
}

/**
 * Checks that the governance files of the installed profile are present and usable.
 * The records are not signed: this finds damage and mistakes, not a deliberate forgery of
 * the files together with their records.
 *
 * @returns {{ profile: string, problems: object[] }} problems use the guardrail's format
 */
function checkInstallation(projectRoot) {
  const agentDir = path.join(projectRoot, AGENT_DIR_NAME);
  const problems = [];
  const report = (rule, location, message, severity = 'critical') =>
    problems.push({
      rule,
      severity,
      location,
      message,
      suggestion: 'Run: npx tribunal-kit update',
      autoFixable: false,
    });
  /** Reads a file that must exist. Returns null after reporting why it cannot be used. */
  const read = (rel, missingRule) => {
    try {
      const bytes = fs.readFileSync(path.join(agentDir, rel));
      return withLf(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch (error) {
      if (error.code === 'ENOENT') report(missingRule, rel, `Required file is missing: ${rel}`);
      else if (error instanceof TypeError) report('rule-malformed', rel, `Not valid text: ${rel}`);
      else report('file-unreadable', rel, `Cannot read ${rel}: ${error.code || error.message}`);
      return null;
    }
  };

  /** A formatter may have changed how the record is laid out, but not what it says. */
  const isRecordedText = (recordText, hash) => {
    if (hash === sha256(recordText)) return true;
    try {
      return hash === sha256(JSON.stringify(JSON.parse(recordText)));
    } catch {
      return false;
    }
  };

  let profile = 'source';
  let record = null;
  if (!isKitSource(projectRoot)) {
    if (fs.existsSync(path.join(agentDir, INCOMPLETE_MARKER))) {
      report(
        'installation-incomplete',
        INCOMPLETE_MARKER,
        'The last installation or update did not finish',
      );
    }
    const recordText = isFromEarlierVersion() ? null : read(PROFILE_FILE, 'manifest-missing');
    record = recordText === null ? null : readProfile(agentDir);
    if (recordText !== null && !record) {
      report('manifest-invalid', PROFILE_FILE, 'The installation profile is damaged');
    }
    profile = record ? record.profile : 'unknown';
    if (record && !PROFILES.includes(profile)) {
      report('profile-unsupported', PROFILE_FILE, `Unsupported installation profile: "${profile}"`);
    }
    checkManifest(recordText);
  }

  /** Installed before profiles were recorded: neither the record nor its manifest entry exist. */
  function isFromEarlierVersion() {
    if (fs.existsSync(path.join(agentDir, PROFILE_FILE))) return false;
    try {
      const manifest = JSON.parse(safeReadFile(path.join(agentDir, '.manifest.json')));
      if (!isObject(manifest) || Object.hasOwn(manifest, PROFILE_FILE)) return false;
    } catch {
      return false;
    }
    report(
      'manifest-missing',
      PROFILE_FILE,
      'This installation is from an earlier version, which did not record what it must contain',
    );
    return true;
  }

  function checkManifest(recordText) {
    const text = read('.manifest.json', 'manifest-missing');
    if (text === null) return;
    let manifest = null;
    try {
      manifest = JSON.parse(text);
    } catch {
      // reported below
    }
    const omitted = record ? record.omitted.agents.map(name => `agents/${name}.md`) : [];
    if (
      !isObject(manifest) ||
      !Object.values(manifest).every(hash => typeof hash === 'string') ||
      !REQUIRED_RULES.every(rule => Object.hasOwn(manifest, rule)) ||
      (recordText !== null && !isRecordedText(recordText, manifest[PROFILE_FILE])) ||
      omitted.some(file => Object.hasOwn(manifest, file)) ||
      (profile === 'standard' && omitted.length > 0)
    ) {
      report('manifest-invalid', '.manifest.json', 'The manifest does not match the installation');
      return;
    }
    /** Also true if only the line endings changed. */
    const isInstalledText = (rel, text) =>
      [text, text.replace(/\n/g, '\r\n'), safeReadFile(path.join(agentDir, rel))].some(
        version => sha256(version) === manifest[rel],
      );
    const missingOthers = [];
    const modified = [];
    for (const rel of Object.keys(manifest)) {
      if (REQUIRED_RULES.includes(rel) || rel === PROFILE_FILE) continue;
      const isEnforced = /^(?:agents|scripts)\//.test(rel);
      const stat = fs.statSync(path.join(agentDir, rel), { throwIfNoEntry: false });
      if (!stat && isEnforced) report('file-missing', rel, `Installed file is missing: ${rel}`);
      else if (!stat) missingOthers.push(rel);
      else if (isEnforced) {
        const text = read(rel, 'file-missing');
        if (text !== null && text.trim() === '') {
          report('file-empty', rel, `Installed file is empty: ${rel}`);
        } else if (text !== null && !isInstalledText(rel, text)) modified.push(rel);
      }
    }
    if (modified.length > 0) {
      report(
        'file-modified',
        '.manifest.json',
        `${modified.length} installed agent or script file(s) differ from the installed version: ${modified.slice(0, 5).join(', ')}`,
        'warning',
      );
    }
    if (missingOthers.length > 0) {
      const names = missingOthers.slice(0, 3).join(', ');
      report(
        'optional-file-missing',
        '.manifest.json',
        `${missingOthers.length} other installed file(s) are missing: ${names}`,
        'warning',
      );
    }
    for (const rule of REQUIRED_RULES) {
      const file = path.join(agentDir, rule);
      const content = fs.statSync(file, { throwIfNoEntry: false })?.isFile() && safeReadFile(file);
      if (content && ![sha256(content), sha256(withLf(content))].includes(manifest[rule])) {
        report('rule-modified', rule, `${rule} differs from the installed version`, 'warning');
      }
    }
  }

  for (const rule of REQUIRED_RULES) {
    const text = read(rule, 'rule-missing');
    if (text === null) continue;
    if (text.trim() === '') {
      report('rule-empty', rule, `Required rule is empty: ${rule}`);
      continue;
    }
    const present = new Set(headingsOf(text));
    const lost = record ? record.rules[rule].filter(heading => !present.has(heading)) : [];
    // Projects may shorten a rule, but not down to its headings.
    const isGutted = record !== null && sizeOf(text) < record.ruleSizes[rule] / 2;
    if (present.size === 0 || text.includes('\0') || lost.length > 0 || isGutted) {
      let detail = isGutted ? ': more than half of its text is missing' : '';
      if (lost.length > 0) detail = `: ${lost.length} section(s) missing, "${lost[0]}"`;
      report('rule-malformed', rule, `Required rule is malformed: ${rule}${detail}`);
    }
  }
  return { profile, problems };
}

// ── Agent Crawler ─────────────────────────────────────────────────────────────

function crawlAgents(agentDir) {
  const agentsDir = path.join(agentDir, 'agents');
  const files = safeReaddir(agentsDir).filter(f => f.endsWith('.md'));

  const reviewers = [];
  const specialists = [];
  const allAgents = [];

  const nonReviewers = new Set(['penetration-tester', 'agent-shield-auditor', 'anti-slop-auditor']);

  for (const file of files) {
    const name = file.replace(/\.md$/, '');
    allAgents.push(name);

    // Classify: reviewer if name is in canonical reviewer set or matches reviewer pattern
    const content = safeReadFile(path.join(agentsDir, file));
    const fm = parseFrontmatter(content);
    const isReviewer =
      !nonReviewers.has(name) &&
      ((fm.role && /reviewer/i.test(fm.role)) ||
        /reviewer/i.test(name) ||
        name === 'security-auditor' ||
        name === 'ui-ux-auditor' ||
        name === 'ui-visual-auditor' ||
        name === 'db-latency-auditor' ||
        name === 'throughput-optimizer' ||
        name === 'architecture-auditor');

    if (isReviewer) {
      reviewers.push(name);
    } else {
      specialists.push(name);
    }
  }

  return {
    total: allAgents.length,
    reviewers: reviewers.sort(),
    specialists: specialists.sort(),
    reviewer_count: reviewers.length,
    all: allAgents.sort(),
  };
}

// ── Skill Crawler ─────────────────────────────────────────────────────────────

function crawlSkills(agentDir) {
  const skillsDir = path.join(agentDir, 'skills');
  const entries = safeReaddir(skillsDir);
  const names = [];

  for (const entry of entries) {
    const skillPath = path.join(skillsDir, entry, 'SKILL.md');
    if (fs.existsSync(skillPath)) {
      const content = safeReadFile(skillPath);
      const fm = parseFrontmatter(content);
      names.push(fm.name || entry);
    }
  }

  return {
    total: names.length,
    names: names.sort(),
  };
}

// ── Script Crawler ────────────────────────────────────────────────────────────

function crawlScripts(agentDir) {
  const scriptsDir = path.join(agentDir, 'scripts');
  const files = safeReaddir(scriptsDir).filter(f => f.endsWith('.js') || f.endsWith('.py'));

  const fileMap = {};
  for (const file of files) {
    const relPath = path.join(AGENT_DIR_NAME, 'scripts', file);
    fileMap[file] = relPath.replace(/\\/g, '/');
  }

  return {
    total: files.length,
    files: fileMap,
  };
}

// ── Workflow Crawler ──────────────────────────────────────────────────────────

function crawlWorkflows(agentDir) {
  const workflowsDir = path.join(agentDir, 'workflows');
  const files = safeReaddir(workflowsDir).filter(f => f.endsWith('.md'));
  const names = files.map(f => f.replace(/\.md$/, ''));

  return {
    total: names.length,
    names: names.sort(),
  };
}

// ── Cross-Reference Extractor ─────────────────────────────────────────────────

/**
 * Scans a file's content for references to other .agent/ assets.
 * Patterns detected:
 *   - agents/X.md, agents/X
 *   - skills/X/SKILL.md, skill name references
 *   - scripts/X.js, scripts/X.py
 *   - workflows/X.md
 *   - node .agent/scripts/X
 */
function extractCrossReferences(filePath, content, agentDir) {
  /** @type {{source: string, ref: string, exists: boolean, type: string, omitted?: boolean}[]} */
  const refs = [];
  const relSource = path.relative(agentDir, filePath).replace(/\\/g, '/');
  const resolvedAgentDir = path.resolve(agentDir);
  const isWithinAgentDir = cand => {
    const rel = path.relative(resolvedAgentDir, path.resolve(cand));
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };

  // Strip fenced and inline code blocks (matching validate-references.js) to avoid illustrative snippets
  const scanContent = content.replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '');

  // Agent references: agents/name.md (word/dash-anchored so parallel-agents/SKILL.md never matches)
  const agentRefRegex = /(?:(?<![\.\w-])agents\/)([\w-]+)(?:\.md)?/g;
  let m;
  while ((m = agentRefRegex.exec(scanContent)) !== null) {
    if (m[1] === 'skills') continue;
    const refFile = `agents/${m[1]}.md`;
    const fullPath = path.join(agentDir, refFile);
    refs.push({
      source: relSource,
      ref: refFile,
      exists: fs.existsSync(fullPath),
      type: 'agent',
    });
  }

  // Script references: scripts/name.js or scripts/name.py
  const scriptRefRegex = /(?:(?<![\.\w/])scripts\/)([\w_-]+)\.(js|py)/g;
  while ((m = scriptRefRegex.exec(scanContent)) !== null) {
    const precedingText = scanContent.substring(Math.max(0, m.index - 150), m.index);
    if (
      precedingText.includes('http://') ||
      precedingText.includes('https://') ||
      precedingText.includes('github.com/') ||
      precedingText.includes('raw.githubusercontent.com/') ||
      precedingText.includes('These will all fail')
    ) {
      continue;
    }
    const scriptFileName = `${m[1]}.${m[2]}`;
    const refFile = `scripts/${scriptFileName}`;
    let exists = fs.existsSync(path.join(agentDir, refFile));
    if (!exists) {
      // Check skill-local scripts directory (confined strictly within .agent/)
      const fileDir = path.dirname(filePath);
      const localPath = path.join(fileDir, 'scripts', scriptFileName);
      const parentLocalPath = path.join(fileDir, '..', 'scripts', scriptFileName);
      const grandParentLocalPath = path.join(fileDir, '..', '..', 'scripts', scriptFileName);
      if (
        (isWithinAgentDir(localPath) && fs.existsSync(localPath)) ||
        (isWithinAgentDir(parentLocalPath) && fs.existsSync(parentLocalPath)) ||
        (isWithinAgentDir(grandParentLocalPath) && fs.existsSync(grandParentLocalPath))
      ) {
        exists = true;
      }
    }
    refs.push({
      source: relSource,
      ref: refFile,
      exists,
      type: 'script',
    });
  }

  // Workflow references: workflows/name.md
  const workflowRefRegex = /(?:workflows\/)([\w-]+)(?:\.md)?/g;
  while ((m = workflowRefRegex.exec(scanContent)) !== null) {
    const precedingText = scanContent.substring(Math.max(0, m.index - 100), m.index);
    if (precedingText.includes('.github/') || precedingText.includes('github.com/')) {
      continue;
    }
    const refFile = `workflows/${m[1]}.md`;
    const fullPath = path.join(agentDir, refFile);
    refs.push({
      source: relSource,
      ref: refFile,
      exists: fs.existsSync(fullPath),
      type: 'workflow',
    });
  }

  // Deduplicate
  const seen = new Set();
  return refs.filter(r => {
    const key = `${r.source}→${r.ref}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ── Numeric Claim Extractor ───────────────────────────────────────────────────

/**
 * Finds numeric claims about asset counts in a file.
 * Patterns: "N reviewers", "N agents", "N skills", "N workflows", "N scripts"
 */
function extractNumericClaims(filePath, content, agentDir, actualCounts) {
  const claims = [];
  const relSource = path.relative(agentDir, filePath).replace(/\\/g, '/');
  // Historical architecture decision records record metrics at ADR publication time
  if (relSource.startsWith('ADRs/') || relSource.includes('/ADRs/')) return claims;
  const lines = content.split(/\r?\n/);

  const claimPatterns = [
    {
      regex:
        /(\d+)\s*(?:-\s*)?(?:(?:parallel|domain(?:-specific)?|tribunal|code)\s+)*reviewers?\b/gi,
      entity: 'reviewers',
    },
    { regex: /(\d+)\s*(?:specialist\s+)?agents?\b/gi, entity: 'agents' },
    { regex: /(\d+)\s*(?:modular\s+)?skills?\b/gi, entity: 'skills' },
    { regex: /(\d+)\s*(?:slash\s+)?workflows?\b/gi, entity: 'workflows' },
    { regex: /(\d+)\s*(?:JS\s+)?scripts?\b/gi, entity: 'scripts' },
  ];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const { regex, entity } of claimPatterns) {
      regex.lastIndex = 0;
      let match;
      while ((match = regex.exec(line)) !== null) {
        const claimed = parseInt(match[1], 10);
        // This manifest describes the full Tribunal payload, so small local
        // counts (for example, "3 skills" in one skill group) are not global
        // asset claims. Skip them along with implausibly large values.
        if (claimed < 5 || claimed > 500) continue;

        const actual = actualCounts[entity];
        if (actual !== undefined) {
          claims.push({
            source: `${relSource}:L${i + 1}`,
            claim: `${claimed} ${entity}`,
            actual,
            valid: claimed === actual,
          });
        }
      }
    }
  }

  return claims;
}

// ── File Walker ───────────────────────────────────────────────────────────────

function walkMdFiles(dir, fileList = []) {
  if (!fs.existsSync(dir)) return fileList;

  const entries = safeReaddir(dir);
  for (const entry of entries) {
    const fullPath = path.join(dir, entry);
    try {
      const stat = fs.statSync(fullPath);
      if (stat.isDirectory()) {
        // Skip node_modules, .git, history, .backups, .shared
        if (['node_modules', '.git', 'history', '.backups', '.shared'].includes(entry)) {
          continue;
        }
        walkMdFiles(fullPath, fileList);
      } else if (entry.endsWith('.md') || entry.endsWith('.json')) {
        if (
          entry === '.manifest.json' ||
          entry === 'integrity_manifest.json' ||
          entry === 'kit-runtime.json' || // generated program code, not documentation
          entry.startsWith('http') ||
          entry.startsWith('#') ||
          entry.startsWith('https://github.com/')
        ) {
          continue;
        }
        fileList.push(fullPath);
      }
    } catch {
      // Skip files we can't stat
    }
  }
  return fileList;
}

// ── Main: Generate Manifest ───────────────────────────────────────────────────

function generateManifest(projectRoot) {
  const agentDir = path.join(projectRoot, AGENT_DIR_NAME);

  if (!fs.existsSync(agentDir)) {
    return {
      error: `No ${AGENT_DIR_NAME}/ directory found at ${projectRoot}`,
    };
  }

  // Phase 1: Crawl all entity types
  const agents = crawlAgents(agentDir);
  const skills = crawlSkills(agentDir);
  const scripts = crawlScripts(agentDir);
  const workflows = crawlWorkflows(agentDir);
  // A minimal installation leaves parts out on purpose. Its texts still describe the whole kit.
  const record = readProfile(agentDir);
  const minimal = record?.profile === 'minimal' ? record : null;
  const omittedAgents = minimal ? minimal.omitted.agents : [];

  // Phase 2: Extract cross-references from all markdown files
  const allFiles = walkMdFiles(agentDir);
  const allRefs = [];
  const allClaims = [];

  const actualCounts = {
    reviewers: agents.reviewer_count,
    agents: agents.total,
    skills: skills.total,
    workflows: workflows.total,
    scripts: scripts.total,
    ...(minimal ? minimal.kit : {}),
  };

  for (const file of allFiles) {
    const content = safeReadFile(file);
    if (!content) continue;

    const refs = extractCrossReferences(file, content, agentDir);
    allRefs.push(...refs);

    const claims = extractNumericClaims(file, content, agentDir, actualCounts);
    allClaims.push(...claims);
  }

  // Phase 3: Deduplicate cross-references
  const seenRefs = new Set();
  const uniqueRefs = allRefs.filter(r => {
    const key = `${r.source}→${r.ref}`;
    if (seenRefs.has(key)) return false;
    seenRefs.add(key);
    return true;
  });
  for (const ref of uniqueRefs) {
    if (!ref.exists && ref.type === 'agent' && omittedAgents.includes(ref.ref.slice(7, -3))) {
      ref.omitted = true;
    }
  }

  // Phase 4: Build manifest
  let version = 'unknown';
  try {
    const pkg = JSON.parse(safeReadFile(path.join(projectRoot, 'package.json')) || '{}');
    version = pkg.version || 'unknown';
  } catch {
    // Ignore
  }

  const manifest = {
    version,
    generated_at: new Date().toISOString(),
    agents,
    skills,
    scripts,
    workflows,
    cross_references: uniqueRefs,
    numeric_claims: allClaims,
    claim_counts: actualCounts,
    omitted: minimal ? minimal.omitted : { agents: [], skills: [] },
    integrity: {
      phantom_references: uniqueRefs.filter(r => !r.exists && !r.omitted).length,
      invalid_claims: allClaims.filter(c => !c.valid).length,
      total_references: uniqueRefs.length,
      total_claims: allClaims.length,
    },
  };

  return manifest;
}

// ── Persist Manifest ──────────────────────────────────────────────────────────

function saveManifest(manifest, projectRoot) {
  const historyDir = path.join(projectRoot, AGENT_DIR_NAME, 'history');
  if (!fs.existsSync(historyDir)) {
    fs.mkdirSync(historyDir, { recursive: true });
  }

  const outputPath = path.join(historyDir, 'integrity_manifest.json');
  fs.writeFileSync(outputPath, JSON.stringify(manifest, null, 2), 'utf8');
  return outputPath;
}

// ── CLI Entry Point ───────────────────────────────────────────────────────────

function main() {
  const args = process.argv.slice(2);
  const projectRoot = process.cwd();
  const outputJson = args.includes('--output') && args.includes('json');
  const validateOnly = args.includes('--validate');

  const manifest = generateManifest(projectRoot);

  if (manifest.error) {
    console.error(`❌ ${manifest.error}`);
    process.exit(1);
  }

  if (outputJson) {
    console.log(JSON.stringify(manifest, null, 2));
    return;
  }

  // Save to disk
  const outputPath = saveManifest(manifest, projectRoot);

  // Print summary
  const { integrity } = manifest;
  console.log(`\n🛡️  Integrity Manifest Generated`);
  console.log(`   Path: ${outputPath}`);
  console.log(`   ─────────────────────────────────`);
  console.log(
    `   Agents:      ${manifest.agents.total} (${manifest.agents.reviewer_count} reviewers)`,
  );
  console.log(`   Skills:      ${manifest.skills.total}`);
  console.log(`   Scripts:     ${manifest.scripts.total}`);
  console.log(`   Workflows:   ${manifest.workflows.total}`);
  console.log(`   References:  ${integrity.total_references}`);
  console.log(`   Claims:      ${integrity.total_claims}`);
  console.log(`   ─────────────────────────────────`);

  if (integrity.phantom_references > 0) {
    console.log(`   ⚠️  Phantom references: ${integrity.phantom_references}`);
    const phantoms = manifest.cross_references.filter(r => !r.exists && !r.omitted);
    for (const p of phantoms) {
      console.log(`      ❌ ${p.source} → ${p.ref}`);
    }
  }

  if (integrity.invalid_claims > 0) {
    console.log(`   ⚠️  Invalid claims: ${integrity.invalid_claims}`);
    const invalid = manifest.numeric_claims.filter(c => !c.valid);
    for (const c of invalid) {
      console.log(`      ❌ ${c.source}: says "${c.claim}" but actual is ${c.actual}`);
    }
  }

  if (integrity.phantom_references === 0 && integrity.invalid_claims === 0) {
    console.log(`   ✅ All references valid. All claims accurate.`);
  }

  console.log();

  if (validateOnly) {
    const exitCode = integrity.phantom_references > 0 || integrity.invalid_claims > 0 ? 1 : 0;
    process.exit(exitCode);
  }
}

// ── Exports ───────────────────────────────────────────────────────────────────

module.exports = {
  PROFILE_FILE,
  INCOMPLETE_MARKER,
  checkInstallation,
  describePayload,
  readProfile,
  generateManifest,
  saveManifest,
  parseFrontmatter,
  crawlAgents,
  crawlSkills,
  crawlScripts,
  crawlWorkflows,
  extractCrossReferences,
  extractNumericClaims,
};

if (require.main === module) {
  main();
}
