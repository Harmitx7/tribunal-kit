'use strict';

/**
 * validate.js — CLI command handler for `tk validate` (JS Engine)
 * Validates JSON payloads or .agent/ structure against strict schemas. No reviewer runs here,
 * so the result never counts as a review.
 * Provides machine-readable JSON envelopes when --json flag is supplied.
 */

Object.defineProperty(exports, '__esModule', { value: true });
exports.cmdValidate = cmdValidate;

const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  assertContainedPath,
  validateLexicalPath,
} = require('../utils/path_containment');
const { crawlAgents } = require('../../.agent/scripts/integrity_manifest');
const { color, bold, RGB, COLORS, GLYPHS, ActionTree } = require('../tui');

function validateProjectRootOption(rawPath) {
  if (!rawPath) return process.cwd();
  if (typeof rawPath !== 'string' || rawPath.includes('\0')) {
    throw new Error('Security Violation: Invalid --path argument.');
  }
  if (!path.isAbsolute(rawPath)) {
    const check = assertContainedPath(rawPath, process.cwd(), {
      operation: 'read',
      allowRoot: true,
      mustExist: false,
      strictChars: false,
    });
    return check.resolvedPath;
  }
  const stripped = rawPath.replace(/^[a-zA-Z]:/, '').replace(/^[/\\]+/, '');
  if (stripped) {
    validateLexicalPath(stripped, { strictChars: false });
  }
  return path.resolve(rawPath);
}

function resolveSafeValidateTarget(rawTarget, projectRoot) {
  if (!rawTarget || typeof rawTarget !== 'string' || rawTarget.includes('\0')) {
    throw new Error('Security Violation: Invalid target path specified.');
  }
  if (!path.isAbsolute(rawTarget)) {
    const check = assertContainedPath(rawTarget, projectRoot, {
      operation: 'read',
      allowRoot: false,
      mustExist: false,
      strictChars: false,
    });
    return {
      fullPath: check.canonicalPath || check.resolvedPath,
      exists: fs.existsSync(check.resolvedPath),
    };
  }

  const allowedRoots = [projectRoot, process.cwd(), os.tmpdir()];
  for (const root of allowedRoots) {
    try {
      const check = assertContainedPath(rawTarget, root, {
        operation: 'read',
        allowRoot: false,
        mustExist: false,
        strictChars: false,
      });
      const resolved = check.canonicalPath || check.resolvedPath;
      return {
        fullPath: resolved,
        exists: fs.existsSync(resolved),
      };
    } catch (err) {
      if (
        err &&
        (err.code === 'ERR_SYMLINK_ESCAPE' ||
          err.code === 'ERR_NULL_BYTE' ||
          err.code === 'ERR_RESERVED_DEVICE')
      ) {
        throw err;
      }
    }
  }
  throw new Error(
    `Security Violation: Validation target "${rawTarget}" escapes authorized workspace roots.`,
  );
}

async function cmdValidate(flags, quiet = false) {
  const isJson = Boolean(flags && flags.json);
  const g = GLYPHS;
  let projectRoot;
  try {
    projectRoot = validateProjectRootOption(flags && flags.path);
  } catch (pathErr) {
    if (isJson) {
      console.log(
        JSON.stringify({
          valid: false,
          target: (flags && flags.path) || '',
          error: pathErr.message,
          timestamp: new Date().toISOString(),
        }),
      );
    } else {
      console.error(
        `  ${color(COLORS.error, g.failure)} ${bold('Validation blocked:')} ${pathErr.message}`,
      );
    }
    process.exit(1);
  }
  const agentDir = path.join(projectRoot, '.agent');
  const tree = new ActionTree();

  const fileToValidate = (flags && (flags.file || flags.target)) || null;

  if (fileToValidate) {
    let fullPath;
    let targetExists = false;
    try {
      const resolvedTarget = resolveSafeValidateTarget(fileToValidate, projectRoot);
      fullPath = resolvedTarget.fullPath;
      targetExists = resolvedTarget.exists;
    } catch (secErr) {
      if (isJson) {
        console.log(
          JSON.stringify({
            valid: false,
            target: fileToValidate,
            error: secErr.message,
            timestamp: new Date().toISOString(),
          }),
        );
      } else {
        console.error(
          `  ${color(COLORS.error, g.failure)} ${bold('Validation blocked:')} ${secErr.message}`,
        );
      }
      process.exit(1);
    }
    if (!targetExists) {
      if (isJson) {
        console.log(
          JSON.stringify({
            valid: false,
            target: fileToValidate,
            error: 'File not found for validation',
            timestamp: new Date().toISOString(),
          }),
        );
      } else {
        console.error(
          `  ${color(COLORS.error, g.failure)} ${bold('File not found for validation:')} ${fileToValidate}`,
        );
      }
      process.exit(1);
    }
    try {
      const content = fs.readFileSync(fullPath, 'utf8');
      if (fullPath.endsWith('.json')) {
        const parsed = JSON.parse(content);
        let schemaName = null;

        // Auto-detect or explicit schema validation
        const requestedSchema = flags && (flags.schema || flags.type);
        if (requestedSchema && !['swarm', 'dag', 'micro-worker', 'microworker'].includes(requestedSchema)) {
          throw new Error('Unsupported payload schema: ' + requestedSchema);
        }
        let schemasModule = null;
        const candidateSchemaPaths = [
          {
            filePath: path.join(projectRoot, '.agent', 'scripts', 'payload_schemas.js'),
            root: projectRoot,
          },
          {
            filePath: path.resolve(__dirname, '../../.agent/scripts/payload_schemas.js'),
            root: path.resolve(__dirname, '../..'),
          },
        ];
        for (const candidate of candidateSchemaPaths) {
          if (fs.existsSync(candidate.filePath)) {
            try {
              assertContainedPath(candidate.filePath, candidate.root, {
                operation: 'read',
                allowRoot: false,
                mustExist: true,
                strictChars: false,
              });
              schemasModule = require(candidate.filePath);
              break;
            } catch (_) {}
          }
        }

        if (requestedSchema && !schemasModule) {
          throw new Error('Requested payload schema could not be loaded');
        }
        if (schemasModule) {
          const { SwarmPayloadSchema, DAGPayloadSchema, validatePayloadOrThrow } = schemasModule;
          if (requestedSchema === 'swarm' || (!requestedSchema && parsed && parsed.workers)) {
            validatePayloadOrThrow(parsed, SwarmPayloadSchema);
            schemaName = 'Swarm';
          } else if (requestedSchema === 'dag' || (!requestedSchema && parsed && parsed.tasks)) {
            validatePayloadOrThrow(parsed, DAGPayloadSchema);
            schemaName = 'DAG';
          } else if (
            requestedSchema === 'micro-worker' ||
            requestedSchema === 'microworker' ||
            (!requestedSchema && parsed && parsed.dispatch_micro_workers)
          ) {
            if (
              !Array.isArray(parsed.dispatch_micro_workers) ||
              parsed.dispatch_micro_workers.length === 0
            ) {
              throw new Error('dispatch_micro_workers must be a non-empty array');
            }
            for (let i = 0; i < parsed.dispatch_micro_workers.length; i++) {
              const w = parsed.dispatch_micro_workers[i];
              if (!w || typeof w !== 'object' || !w.target_agent) {
                throw new Error(`Worker at index ${i} missing required 'target_agent'`);
              }
            }
            schemaName = 'MicroWorker';
          }
        }

        if (isJson) {
          const out = {
            valid: true,
            target: fullPath,
            format: 'json',
            timestamp: new Date().toISOString(),
          };
          if (schemaName) out.schema = schemaName;
          console.log(JSON.stringify(out));
          return;
        }
        if (!quiet) {
          console.log(
            `  ${color(RGB.EMERALD, g.success)} ${bold('Valid JSON payload:')} ${color(RGB.CYAN, fullPath)}${schemaName ? ` (${schemaName})` : ''}`,
          );
        }
      } else {
        if (isJson) {
          console.log(
            JSON.stringify({
              valid: true,
              target: fullPath,
              format: 'file',
              timestamp: new Date().toISOString(),
            }),
          );
          return;
        }
        if (!quiet) {
          console.log(
            `  ${color(RGB.EMERALD, g.success)} ${bold('File validated successfully:')} ${color(RGB.CYAN, fullPath)}`,
          );
        }
      }
      return;
    } catch (err) {
      if (isJson) {
        console.log(
          JSON.stringify({
            valid: false,
            target: fullPath,
            error: err.message,
            timestamp: new Date().toISOString(),
          }),
        );
      } else {
        console.error(
          `  ${color(COLORS.error, g.failure)} ${bold('Validation failed:')} ${err.message}`,
        );
      }
      process.exit(1);
    }
  }

  if (!fs.existsSync(agentDir)) {
    if (isJson) {
      console.log(
        JSON.stringify({
          valid: false,
          target: agentDir,
          error: 'No .agent/ directory found. Run tk init first.',
          timestamp: new Date().toISOString(),
        }),
      );
    } else {
      console.error(
        `  ${color(COLORS.error, g.failure)} ${bold('No .agent/ directory found.')} Run ${color(RGB.CYAN, 'tk init')} first.`,
      );
    }
    process.exit(1);
  }

  try {
    assertContainedPath('.agent', projectRoot, {
      operation: 'read',
      allowRoot: false,
      mustExist: true,
      strictChars: false,
    });
  } catch (secErr) {
    if (isJson) {
      console.log(
        JSON.stringify({
          valid: false,
          target: agentDir,
          error: secErr.message,
          timestamp: new Date().toISOString(),
        }),
      );
    } else {
      console.error(
        `  ${color(COLORS.error, g.failure)} ${bold('Validation blocked:')} ${secErr.message}`,
      );
    }
    process.exit(1);
  }

  // General .agent structural validation
  const requiredSubdirs = ['agents', 'workflows', 'skills', 'scripts', 'rules'];
  const missing = requiredSubdirs.filter(sub => {
    const subPath = path.join(agentDir, sub);
    if (!fs.existsSync(subPath)) return true;
    try {
      assertContainedPath(path.join('.agent', sub), projectRoot, {
        operation: 'read',
        allowRoot: false,
        mustExist: true,
        strictChars: false,
      });
      return false;
    } catch {
      return true;
    }
  });
  if (missing.length > 0) {
    if (isJson) {
      console.log(
        JSON.stringify({
          valid: false,
          target: agentDir,
          missing,
          error: `Missing required .agent/ subdirectories: ${missing.join(', ')}`,
          timestamp: new Date().toISOString(),
        }),
      );
    } else {
      console.error(
        `  ${color(COLORS.error, g.failure)} ${bold('Validation failed:')} Missing required .agent/ subdirectories: ${missing.join(', ')}`,
      );
    }
    process.exit(1);
  }

  const rulesFile = path.join(agentDir, 'rules', 'GEMINI.md');
  let validRulePresent = false;
  for (const relRule of ['.agent/rules/GEMINI.md', '.agent/rules/kernel.md']) {
    const absRule = path.join(projectRoot, relRule);
    if (fs.existsSync(absRule)) {
      try {
        assertContainedPath(relRule, projectRoot, {
          operation: 'read',
          allowRoot: false,
          mustExist: true,
          strictChars: false,
        });
        validRulePresent = true;
      } catch {}
    }
  }
  if (!validRulePresent) {
    if (isJson) {
      console.log(
        JSON.stringify({
          valid: false,
          target: agentDir,
          error: 'No master rules found in .agent/rules/ (GEMINI.md or kernel.md).',
          timestamp: new Date().toISOString(),
        }),
      );
    } else {
      console.error(
        `  ${color(COLORS.error, g.failure)} ${bold('Validation failed:')} No master rules found in .agent/rules/ (GEMINI.md or kernel.md).`,
      );
    }
    process.exit(1);
  }

  const availableReviewers = crawlAgents(agentDir).reviewer_count;

  if (isJson) {
    console.log(
      JSON.stringify({
        valid: true,
        target: agentDir,
        reviewers: availableReviewers,
        reviewersExecuted: 0,
        reviewerVerification: 'NOT_RUN',
        subdirectories: requiredSubdirs,
        rules: fs.existsSync(rulesFile) ? 'GEMINI.md' : 'kernel.md',
        timestamp: new Date().toISOString(),
      }),
    );
    return;
  }

  if (!quiet) {
    tree.complete('Structure check: PASSED (.agent/ folder)');
    console.log(`  Reviewers: ${availableReviewers} available, 0 run (NOT_RUN)`);
  }
}
