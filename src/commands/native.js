'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  assertContainedPath,
  validateLexicalPath,
  PathSecurityError,
} = require('../utils/path_containment');
const { validateDag } = require('../execution/dag_validation');
const { HIGH_RISK_PATTERNS, HIGH_RISK_EXTENSIONS } = require('../system1/constants');
const { resolveMonotonicImpactTier } = require('../system1/decision_engine');
const { c } = require('../utils/logger');

function resolveSafeReadFile(rawFile, explicitRoot = null) {
  if (!rawFile || typeof rawFile !== 'string') {
    throw new Error('Security Violation: Invalid file path specified.');
  }
  if (rawFile.includes('\0')) {
    throw new Error('Security Violation: Null byte detected in path.');
  }

  if (explicitRoot !== null && explicitRoot !== undefined) {
    if (typeof explicitRoot !== 'string' || explicitRoot.includes('\0') || !explicitRoot.trim()) {
      throw new Error('Security Violation: Invalid root directory specified.');
    }
    if (!path.isAbsolute(explicitRoot)) {
      assertContainedPath(explicitRoot, process.cwd(), {
        operation: 'read',
        allowRoot: true,
        mustExist: true,
        strictChars: false,
      });
    } else {
      validateLexicalPath(explicitRoot.replace(/^[a-zA-Z]:/, '').replace(/^[/\\]+/, ''), {
        strictChars: false,
      });
    }
    const resolvedRoot = path.resolve(explicitRoot);
    const check = assertContainedPath(rawFile, resolvedRoot, {
      operation: 'read',
      allowRoot: false,
      mustExist: true,
      strictChars: false,
    });
    return check.canonicalPath || check.resolvedPath;
  }

  if (!path.isAbsolute(rawFile)) {
    const check = assertContainedPath(rawFile, process.cwd(), {
      operation: 'read',
      allowRoot: false,
      mustExist: true,
      strictChars: false,
    });
    return check.canonicalPath || check.resolvedPath;
  }

  const allowedRoots = [process.cwd(), os.tmpdir()];
  let lastSecurityErr = null;
  for (const root of allowedRoots) {
    try {
      const check = assertContainedPath(rawFile, root, {
        operation: 'read',
        allowRoot: false,
        mustExist: true,
        strictChars: false,
      });
      return check.canonicalPath || check.resolvedPath;
    } catch (err) {
      if (err && err.code === 'ERR_SYMLINK_ESCAPE') {
        throw err;
      }
      if (err && (err.code === 'ERR_NULL_BYTE' || err.code === 'ERR_RESERVED_DEVICE')) {
        throw err;
      }
      lastSecurityErr = err;
    }
  }

  throw (
    lastSecurityErr ||
    new Error(
      `Security Violation: Path traversal detected. Target "${rawFile}" escapes authorized roots.`,
    )
  );
}

function validateSkillTarget(skillPath, cwd = process.cwd()) {
  if (!skillPath || typeof skillPath !== 'string') {
    throw new Error('Security Violation: Invalid skill path specified.');
  }
  if (skillPath.includes('\0')) {
    throw new Error('Security Violation: Null byte detected in path.');
  }

  const skillsRoot = path.resolve(cwd, '.agent', 'skills');

  let candidateTarget;
  if (path.isAbsolute(skillPath)) {
    candidateTarget = path.resolve(skillPath);
  } else if (/^(?:\.[\\/])?\.agent(?:[\\/]|$)/i.test(skillPath)) {
    candidateTarget = path.resolve(cwd, skillPath.replace(/\\/g, '/'));
  } else {
    candidateTarget = path.resolve(skillsRoot, skillPath);
  }

  try {
    const check = assertContainedPath(candidateTarget, skillsRoot, { operation: 'write' });
    return check.relativePath ? path.resolve(skillsRoot, check.relativePath) : skillsRoot;
  } catch (err) {
    if (err instanceof PathSecurityError) {
      if (err.code === 'ERR_NULL_BYTE') {
        throw new Error('Security Violation: Null byte detected in path.');
      }
      throw new Error(
        `Security Violation: Path traversal detected. Target "${skillPath}" escapes allowed skills root "${skillsRoot}". (${err.message})`,
      );
    }
    throw new Error(
      `Security Violation: Skill path validation failed for "${skillPath}": ${err ? err.message : err}`,
    );
  }
}

function getOption(args, names) {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    for (const name of names) {
      if (arg === name) return args[index + 1] || null;
      if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
    }
  }
  return null;
}

function extractCommandArgs(processArgs, commandName) {
  if (!Array.isArray(processArgs)) return [];
  if (commandName) {
    const cmdIndex = processArgs.indexOf(commandName);
    if (cmdIndex !== -1) {
      return processArgs.slice(cmdIndex + 1);
    }
  }
  if (
    processArgs.length >= 3 &&
    (processArgs[0].endsWith('node') ||
      processArgs[0].endsWith('node.exe') ||
      processArgs[0] === 'node') &&
    (processArgs[1].includes('cli.js') ||
      processArgs[1].includes('tk') ||
      processArgs[1].includes('tribunal-kit'))
  ) {
    return processArgs.slice(3);
  }
  return processArgs;
}

function fail(message) {
  console.error(message);
  process.exitCode = 1;
  return false;
}

function parseMaxLines(value) {
  if (value === null) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function cmdMinContext(processArgs, quiet = false) {
  const args = extractCommandArgs(processArgs, 'min-context');
  const file = getOption(args, ['--file', '-f']);
  const explicitRoot = getOption(args, ['--cwd', '--path']);
  const maxLines = parseMaxLines(getOption(args, ['--max-lines']));
  if (!file) return fail('Usage: tk min-context --file <path> [--max-lines <count>]');
  if (maxLines === undefined) return fail('--max-lines must be a non-negative integer.');

  let safePath;
  try {
    safePath = resolveSafeReadFile(file, explicitRoot);
  } catch (error) {
    return fail(error.message || 'Security Violation: Invalid file path.');
  }

  let content;
  try {
    content = fs.readFileSync(safePath, 'utf8');
  } catch (error) {
    return fail(`Failed to read file: ${error.message}`);
  }

  const originalLines = content.split(/\r?\n/).length;
  let lines = content
    .split(/\r?\n/)
    .map(line => line.trimEnd())
    .filter(line => line.trim());
  if (maxLines !== null) lines = lines.slice(0, maxLines);
  const result = {
    file,
    original_lines: originalLines,
    minified_lines: lines.length,
    lines_reduced: Math.max(0, originalLines - lines.length),
    minified: lines.join('\n'),
  };
  if (!quiet) console.error(`✓ Minified ${file}`);
  console.log(JSON.stringify(result));
  return true;
}

function cmdDagSchedule(processArgs, quiet = false) {
  const args = extractCommandArgs(processArgs, 'dag-schedule');
  const rawTasks = getOption(args, ['--tasks', '-t']);
  if (!rawTasks) return fail("Usage: tk dag-schedule --tasks '<json-array>'");

  let tasks;
  try {
    tasks = JSON.parse(rawTasks);
  } catch (error) {
    return fail(`Failed to parse task JSON: ${error.message}`);
  }
  if (
    !Array.isArray(tasks) ||
    tasks.some(task => !task || typeof task.id !== 'string' || !task.id)
  ) {
    return fail('Each task must be an object with a non-empty id.');
  }

  const normalizedTasks = tasks.map(task => ({
    taskId: task.id,
    dependencies: Array.isArray(task.dependencies) ? task.dependencies : [],
  }));
  const validation = validateDag(normalizedTasks);

  if (!validation.valid) {
    if (validation.error && validation.error.startsWith('CYCLE_DETECTED')) {
      const cyclicResult = {
        success: false,
        total_tasks: tasks.length,
        total_waves: 0,
        waves: [],
        is_cyclic: true,
      };
      if (!quiet) console.error('⚠ Dependency cycle detected.');
      console.log(JSON.stringify(cyclicResult));
      return false;
    }
    return fail(validation.error || 'DAG validation failed.');
  }

  const waves = validation.executionOrder.map(waveIds => [...new Set(waveIds)].sort());
  const result = {
    success: true,
    total_tasks: tasks.length,
    total_waves: waves.length,
    waves,
    is_cyclic: false,
  };
  console.log(JSON.stringify(result));
  return true;
}

function cmdContextCompress(processArgs, quiet = false) {
  const args = extractCommandArgs(processArgs, 'context-compress');
  const file = getOption(args, ['--file', '-f']);
  const explicitRoot = getOption(args, ['--cwd', '--path']);
  const maxLines = parseMaxLines(getOption(args, ['--max-lines']));
  if (!file) return fail('Usage: tk context-compress --file <path> [--max-lines <count>]');
  if (maxLines === undefined) return fail('--max-lines must be a non-negative integer.');

  let safePath;
  try {
    safePath = resolveSafeReadFile(file, explicitRoot);
  } catch (error) {
    return fail(error.message || 'Security Violation: Invalid file path.');
  }

  let content;
  try {
    content = fs.readFileSync(safePath, 'utf8');
  } catch (error) {
    return fail(`Failed to read file: ${error.message}`);
  }

  const codeFile = /\.(?:js|jsx|ts|tsx|mjs|cjs|rs|json|go|java|cs|c|cpp|h)$/i.test(safePath);
  let lines = content.split(/\r?\n/).filter(line => {
    const trimmed = line.trim();
    return trimmed && (!codeFile || !trimmed.startsWith('//') || trimmed.includes('// VERIFY'));
  });
  if (maxLines !== null && lines.length > maxLines) {
    const omitted = lines.length - maxLines;
    lines = lines.slice(0, maxLines);
    lines.push(`// ... [Truncated ${omitted} lines for agent context optimization]`);
  }
  const compressedContent = lines.join('\n');
  const originalBytes = Buffer.byteLength(content);
  const compressedBytes = Buffer.byteLength(compressedContent);
  const result = {
    success: true,
    original_bytes: originalBytes,
    compressed_bytes: compressedBytes,
    compression_ratio: originalBytes === 0 ? 1 : 1 - compressedBytes / originalBytes,
    compressed_content: compressedContent,
  };
  if (!quiet) console.error(`✓ Compressed ${file}`);
  console.log(JSON.stringify(result));
  return true;
}

function applyBoundedSkillEdits(rawSkillPath, edits, budget = 4, cwd = process.cwd()) {
  if (!Array.isArray(edits)) {
    throw new Error('--edits-json must be a JSON array.');
  }
  const validatedSkillPath = validateSkillTarget(rawSkillPath, cwd);
  const safeBudget = Number.isInteger(budget) && budget >= 0 ? budget : 4;

  let text = fs.existsSync(validatedSkillPath) ? fs.readFileSync(validatedSkillPath, 'utf8') : '';
  const protectedStart = text.indexOf('<!-- SLOW_UPDATE_START -->');
  const protectedEnd = text.indexOf('<!-- SLOW_UPDATE_END -->');
  const isProtected = position =>
    protectedStart !== -1 &&
    protectedEnd !== -1 &&
    position >= protectedStart &&
    position < protectedEnd;
  const reports = [];
  let appliedCount = 0;
  const ranked = [...edits]
    .sort((left, right) => {
      const leftFailure = left && left.source_type === 'failure' ? 1 : 0;
      const rightFailure = right && right.source_type === 'failure' ? 1 : 0;
      return (
        rightFailure - leftFailure || ((right && right.support_count) || 1) - ((left && left.support_count) || 1)
      );
    })
    .slice(0, safeBudget);

  const beforeLines = text ? text.split(/\r?\n/).length : 0;
  for (const edit of ranked) {
    const operation = edit && edit.op;
    const target = edit && edit.target;
    const replacement = edit && edit.content;
    if (operation === 'append' && typeof replacement === 'string') {
      if (text.includes(replacement.trim())) reports.push('skip: append duplicate content');
      else {
        text = `${text}${text && !text.endsWith('\n') ? '\n' : ''}${replacement}\n`;
        appliedCount += 1;
        reports.push('applied: append content');
      }
    } else if (
      ['delete', 'replace', 'insert_after'].includes(operation) &&
      typeof target === 'string'
    ) {
      const position = text.indexOf(target);
      if (position === -1) reports.push(`skip: ${operation} target not found`);
      else if (isProtected(position))
        reports.push(`skip: ${operation} target is inside protected region`);
      else if (operation === 'delete') {
        text = text.replace(target, '');
        appliedCount += 1;
        reports.push('applied: deleted target');
      } else if (typeof replacement !== 'string')
        reports.push(`skip: ${operation} content missing`);
      else if (operation === 'replace') {
        text = text.replace(target, replacement);
        appliedCount += 1;
        reports.push('applied: replaced target');
      } else {
        const before = text.slice(0, position + target.length);
        const after = text.slice(position + target.length);
        text = `${before}${replacement.startsWith('\n') ? '' : '\n'}${replacement}${replacement.endsWith('\n') ? '' : '\n'}${after}`;
        appliedCount += 1;
        reports.push('applied: inserted content after target');
      }
    } else reports.push(`skip: unknown or invalid operation ${String(operation)}`);
  }

  if (appliedCount > 0) fs.writeFileSync(validatedSkillPath, text, 'utf8');
  const afterLines = text ? text.split(/\r?\n/).length : 0;
  const applyRatio = ranked.length > 0 ? appliedCount / ranked.length : 0;
  const lineGrowth = beforeLines > 0 ? Math.max(0, afterLines - beforeLines) / beforeLines : 0;
  const lengthPenalty = Math.min(0.25, lineGrowth * 0.25);
  const measuredFitness =
    appliedCount === 0 ? 0.0 : Number(Math.max(0.05, Math.min(1.0, applyRatio - lengthPenalty)).toFixed(4));
  return {
    success: true,
    applied_count: appliedCount,
    reports,
    final_fitness: measuredFitness,
    validated_path: validatedSkillPath,
  };
}

function cmdOptimizeStep(processArgs, quiet = false) {
  const args = extractCommandArgs(processArgs, 'optimize-step');
  const rawSkillPath = getOption(args, ['--skill-path']);
  const rawEdits = getOption(args, ['--edits-json']);
  const parsedBudget = parseMaxLines(getOption(args, ['--budget']));
  const budget = parsedBudget ?? 4;
  const cwdOpt = getOption(args, ['--cwd']) || process.cwd();
  if (!rawSkillPath || !rawEdits)
    return fail(
      "Usage: tk optimize-step --skill-path <path> --edits-json '<json-array>' [--budget <count>]",
    );
  if (parsedBudget === undefined) return fail('--budget must be a non-negative integer.');

  let edits;
  try {
    edits = JSON.parse(rawEdits);
  } catch (error) {
    return fail(`Failed to parse edits JSON: ${error.message}`);
  }
  if (!Array.isArray(edits)) return fail('--edits-json must be a JSON array.');

  let report;
  try {
    report = applyBoundedSkillEdits(rawSkillPath, edits, budget, cwdOpt);
  } catch (err) {
    return fail(err.message);
  }

  const result = {
    success: report.success,
    applied_count: report.applied_count,
    reports: report.reports,
  };
  if (!quiet) console.error(`✓ Applied ${result.applied_count} bounded SkillOpt edit(s)`);
  console.log(JSON.stringify(result));
  return true;
}

async function cmdImpactTier(processArgs, quiet = false) {
  const args = extractCommandArgs(processArgs, 'impact-tier');
  const rawFilesOpt = getOption(args, ['--files']);
  const rawLinesOpt = getOption(args, ['--lines']);
  const rawTaskOpt = getOption(args, ['--task']);
  const rawDiffOpt = getOption(args, ['--diff']);

  if (
    rawFilesOpt === null &&
    rawLinesOpt === null &&
    rawTaskOpt === null &&
    rawDiffOpt === null
  ) {
    const failClosedResult = {
      tier: 3,
      tier_name: 'Full Gauntlet',
      file_count: 0,
      line_count: 0,
      socratic_gate: 'required',
      fail_closed: true,
      reasoning: ['Fail-closed: No governance context (--files, --lines, --task, or --diff) supplied'],
    };
    if (!quiet) console.error('⚠ Impact Tier: 3 (Full Gauntlet) [fail-closed: empty input]');
    console.log(JSON.stringify(failClosedResult));
    return true;
  }

  let lines = 0;
  if (rawLinesOpt !== null) {
    const trimmedLines = rawLinesOpt.trim();
    if (!/^\d+$/.test(trimmedLines)) {
      return fail('--lines must be a non-negative integer.');
    }
    lines = Number.parseInt(trimmedLines, 10);
  }

  const files = rawFilesOpt || '';
  const task = rawTaskOpt || '';
  const diff = rawDiffOpt || '';

  const fileList = files
    ? files
        .split(',')
        .map(f => f.trim())
        .filter(Boolean)
    : [];

  let layaTier = null;
  let providerUsed = null;

  // -- LAYA SYSTEM-1 INTERCEPTION --
  try {
    const { System1Provider } = require('../system1/provider');
    const provider = new System1Provider();
    if (provider.isAvailable()) {
      if (process.env.TK_VERBOSE || process.env.VERBOSE) {
        console.error(
          c(
            'gray',
            '⚡ System-1 Laya active. Routing impact classification to local ONNX model...',
          ),
        );
      }
      layaTier = await provider.classifyImpact(fileList, task);
      providerUsed = 'laya';
    }
  } catch (err) {
    if (process.env.TK_VERBOSE || process.env.VERBOSE) {
      console.error(
        c(
          'yellow',
          `⚠ Laya System-1 failure: ${err.message}. Falling back to deterministic heuristic.`,
        ),
      );
    }
  }
  // -- END LAYA INTERCEPTION --

  const finalTier = resolveMonotonicImpactTier({
    files: fileList,
    lines,
    task,
    diff,
    layaTier,
  });

  const tierNames = ['Fast-Pass', 'Express Pass', 'Targeted Audit', 'Full Gauntlet'];
  const result = {
    tier: finalTier,
    tier_name: tierNames[finalTier],
    file_count: fileList.length,
    line_count: lines,
    socratic_gate: finalTier >= 3 ? 'required' : finalTier >= 2 ? 'conditional' : 'bypass',
  };

  if (providerUsed === 'laya') {
    result._provider = 'laya';
  }

  if (!quiet) {
    const providerTag = providerUsed ? ` [${providerUsed}]` : '';
    console.error(`✓ Impact Tier: ${finalTier} (${tierNames[finalTier]})${providerTag}`);
  }
  console.log(JSON.stringify(result));
  return true;
}

module.exports = {
  cmdMinContext,
  cmdDagSchedule,
  cmdContextCompress,
  cmdOptimizeStep,
  applyBoundedSkillEdits,
  validateSkillTarget,
  cmdImpactTier,
  resolveMonotonicImpactTier,
  extractCommandArgs,
  HIGH_RISK_PATTERNS,
  HIGH_RISK_EXTENSIONS,
};
