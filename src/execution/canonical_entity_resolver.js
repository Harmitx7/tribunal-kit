'use strict';

const fs = require('fs');
const path = require('path');
const { getCanonicalRegistry, resolveAgent, GHOST_AGENT_REPLACEMENTS } = require('./canonical_registry');

const ENTITY_TYPES = Object.freeze({
  SKILL: 'skill',
  AGENT: 'agent',
  REVIEWER: 'reviewer',
  WORKFLOW: 'workflow',
  SHARED_REFERENCE: 'shared_reference',
  GOVERNANCE_CONTRACT: 'governance_contract',
  EXECUTABLE_VALIDATOR: 'executable_validator',
  RUNTIME_COMPONENT: 'runtime_component',
  DEPRECATED_ALIAS: 'deprecated_alias',
  PROPOSED_SPECIALIST: 'proposed_specialist',
  UNKNOWN: 'unknown',
});

const PROPOSED_FUTURE_SPECIALISTS = Object.freeze({
  'ui-technical-illustration-engineer': {
    domain: 'technical-illustration',
    fallbackOwner: 'ui-implementation-engineer',
    status: 'PROPOSED_UNINSTALLED',
  },
  'ui-multilingual-typography': {
    domain: 'multilingual-typography',
    fallbackOwner: 'ui-typography-specialist',
    status: 'PROPOSED_UNINSTALLED',
  },
  'ui-conversion-psychology': {
    domain: 'conversion-ux',
    fallbackOwner: 'pricing-page',
    status: 'PROPOSED_UNINSTALLED',
  },
  'ui-data-visualization-engineer': {
    domain: 'data-visualization',
    fallbackOwner: 'ui-design-director',
    status: 'PROPOSED_UNINSTALLED',
  },
});

const KNOWN_VALIDATORS = Object.freeze(
  new Set([
    'VAL-01',
    'VAL-02',
    'VAL-03',
    'VAL-04',
    'VAL-05',
    'VAL-06',
    'VAL-07',
    'VAL-08',
    'VAL-09',
    'VAL-10',
    'VAL-11',
    'VAL-12',
    'validators/ui-ast-linter',
    'validators/chromium-render-verifier',
    'validators/rtl-geometry-d1-d9',
    'validators/compositor-trace-verifier',
    'validators/diagram-render-verifier',
  ]),
);

const GOVERNANCE_CONTRACTS = Object.freeze(
  new Set(['governance/shared-runtime-contract', 'governance/p0-rules', 'GEMINI.md', 'AGENTS.md']),
);

function getInstalledSet(dirPath, predicate) {
  const names = new Set();
  if (!dirPath || !fs.existsSync(dirPath)) return names;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const out = predicate(entry, dirPath);
    if (out) names.add(out);
  }
  return names;
}

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Resolves any entity identifier against authoritative repository registries.
 */
function resolveEntity(rawId, options = {}, repoRoot = process.cwd()) {
  const id = typeof rawId === 'string' ? rawId.trim() : '';
  if (!id) {
    return { id: '', entityType: ENTITY_TYPES.UNKNOWN, valid: false, errorCode: 'EMPTY_IDENTIFIER' };
  }

  const normalized = id.toLowerCase();
  if (
    FORBIDDEN_PROTO_KEYS.has(normalized) ||
    id.includes('..') ||
    id.includes('\0') ||
    path.isAbsolute(id) ||
    /^[a-zA-Z]:/.test(id)
  ) {
    return {
      id: normalized,
      entityType: ENTITY_TYPES.UNKNOWN,
      valid: false,
      installed: false,
      errorCode: 'FORBIDDEN_IDENTIFIER',
    };
  }
  const agentDir = options.agentDir || path.join(repoRoot, '.agent');

  // Explicit prefixed namespace checks (e.g. agent/vitals-reviewer, references/foo, governance/*)
  if (normalized.startsWith('agent/')) {
    const agentName = normalized.slice(6);
    const agent = resolveAgentSafe(agentName, options, repoRoot);
    if (agent) {
      return {
        id: normalized,
        canonicalName: agent.name,
        entityType: agent.type === 'reviewer' ? ENTITY_TYPES.REVIEWER : ENTITY_TYPES.AGENT,
        valid: true,
        installed: true,
        redirectedFrom: agent.redirectedFrom || agent.aliasedFrom || null,
      };
    }
    return {
      id: normalized,
      entityType: ENTITY_TYPES.UNKNOWN,
      valid: false,
      errorCode: 'UNKNOWN_AGENT_TARGET',
    };
  }

  if (normalized.startsWith('references/') || normalized.startsWith('.agent/references/')) {
    const refBase = path.basename(normalized).replace(/\.md$/, '');
    const refsDir = path.join(agentDir, 'references');
    const exists =
      fs.existsSync(path.join(refsDir, `${refBase}.md`)) || fs.existsSync(path.join(refsDir, refBase));
    return {
      id: normalized,
      canonicalName: normalized,
      entityType: ENTITY_TYPES.SHARED_REFERENCE,
      valid: true,
      installed: exists,
      note: exists ? 'installed-reference' : 'l3-design-reference-slot',
    };
  }

  if (GOVERNANCE_CONTRACTS.has(normalized) || GOVERNANCE_CONTRACTS.has(id)) {
    return {
      id,
      canonicalName: id,
      entityType: ENTITY_TYPES.GOVERNANCE_CONTRACT,
      valid: true,
      installed: true,
    };
  }

  if (KNOWN_VALIDATORS.has(id) || KNOWN_VALIDATORS.has(normalized)) {
    return {
      id,
      canonicalName: id,
      entityType: ENTITY_TYPES.EXECUTABLE_VALIDATOR,
      valid: true,
      installed: true,
    };
  }

  // 1. Check genuinely installed skills FIRST (general rule — verified installation overrides proposed status)
  const skillsRoot = path.resolve(agentDir, 'skills');
  const installedSkills =
    options.skillsSet ||
    getInstalledSet(skillsRoot, (e, d) =>
      e.isDirectory() && fs.existsSync(path.join(d, e.name, 'SKILL.md')) ? e.name.toLowerCase() : null,
    );
  const wasProposedSpecialist = Object.prototype.hasOwnProperty.call(
    PROPOSED_FUTURE_SPECIALISTS,
    normalized,
  );
  if (installedSkills.has(normalized)) {
    // Verify skill metadata when checking from filesystem (unless caller passes a synthetic Set without files)
    const skillMdPath = path.resolve(skillsRoot, normalized, 'SKILL.md');
    let metaValid = true;
    let metaError = null;
    if (fs.existsSync(skillMdPath)) {
      if (!skillMdPath.startsWith(skillsRoot + path.sep)) {
        return {
          id: normalized,
          entityType: ENTITY_TYPES.UNKNOWN,
          valid: false,
          installed: false,
          errorCode: 'PATH_TRAVERSAL_REJECTED',
        };
      }
      if (options.validateMetadata !== false) {
        const raw = fs.readFileSync(skillMdPath, 'utf8');
        const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
        if (!fmMatch) {
          metaValid = false;
          metaError = 'INVALID_SKILL_METADATA_NO_FRONTMATTER';
        } else {
          const fm = fmMatch[1];
          const nm = fm.match(/^name:\s*['"]?([A-Za-z0-9_-]+)['"]?/m);
          const desc = fm.match(/^description:\s*(.+)/m);
          if (!nm || nm[1].toLowerCase() !== normalized) {
            metaValid = false;
            metaError = 'INVALID_SKILL_METADATA_NAME_MISMATCH';
          } else if (!desc || desc[1].trim().replace(/^['"]|['"]$/g, '').length < 8) {
            metaValid = false;
            metaError = 'INVALID_SKILL_METADATA_MISSING_DESCRIPTION';
          }
        }
      }
    }
    if (!metaValid) {
      return {
        id: normalized,
        canonicalName: normalized,
        entityType: ENTITY_TYPES.SKILL,
        valid: false,
        installed: true,
        errorCode: metaError,
        previouslyProposed: wasProposedSpecialist,
      };
    }
    if (!options.expectedType || options.expectedType === ENTITY_TYPES.SKILL) {
      return {
        id: normalized,
        canonicalName: normalized,
        entityType: ENTITY_TYPES.SKILL,
        valid: true,
        installed: true,
        status: 'INSTALLED',
        previouslyProposed: wasProposedSpecialist,
        fallbackOwner: wasProposedSpecialist
          ? PROPOSED_FUTURE_SPECIALISTS[normalized].fallbackOwner
          : null,
      };
    }
    if (options.expectedType !== ENTITY_TYPES.WORKFLOW) {
      return {
        id: normalized,
        canonicalName: normalized,
        entityType: ENTITY_TYPES.SKILL,
        valid: false,
        installed: true,
        errorCode: 'WRONG_TYPE_REFERENCE',
        expectedType: options.expectedType,
      };
    }
  }

  // 2. Fallback to PROPOSED_FUTURE_SPECIALISTS ONLY when not physically installed
  if (wasProposedSpecialist) {
    return {
      id: normalized,
      canonicalName: normalized,
      entityType: ENTITY_TYPES.PROPOSED_SPECIALIST,
      valid: Boolean(options.allowProposed),
      installed: false,
      status: PROPOSED_FUTURE_SPECIALISTS[normalized].status,
      fallbackOwner: PROPOSED_FUTURE_SPECIALISTS[normalized].fallbackOwner,
      errorCode: 'PROPOSED_NOT_INSTALLED',
    };
  }

  // Check canonical agent/reviewer registry & deprecated/ghost redirects
  const agentRec = resolveAgentSafe(normalized, options, repoRoot);
  if (agentRec) {
    const wasDeprecated = Boolean(agentRec.redirectedFrom || agentRec.aliasedFrom);
    const resolvedType =
      agentRec.type === 'reviewer' ? ENTITY_TYPES.REVIEWER : ENTITY_TYPES.AGENT;
    if (options.expectedType === ENTITY_TYPES.SKILL) {
      return {
        id: normalized,
        canonicalName: agentRec.name,
        entityType: wasDeprecated ? ENTITY_TYPES.DEPRECATED_ALIAS : resolvedType,
        valid: false,
        installed: true,
        errorCode: 'WRONG_TYPE_REFERENCE',
        expectedType: ENTITY_TYPES.SKILL,
        suggestedHandoffTarget: `agent/${agentRec.name}`,
        redirectedFrom: agentRec.redirectedFrom || agentRec.aliasedFrom || null,
      };
    }
    return {
      id: normalized,
      canonicalName: agentRec.name,
      entityType: wasDeprecated ? ENTITY_TYPES.DEPRECATED_ALIAS : resolvedType,
      valid: true,
      installed: true,
      redirectedFrom: agentRec.redirectedFrom || agentRec.aliasedFrom || null,
    };
  }

  // Check workflows
  const workflowsSet = getInstalledSet(path.join(agentDir, 'workflows'), e =>
    e.isFile() && e.name.endsWith('.md') ? e.name.replace(/\.md$/, '') : null,
  );
  if (workflowsSet.has(normalized)) {
    return {
      id: normalized,
      canonicalName: normalized,
      entityType: ENTITY_TYPES.WORKFLOW,
      valid: !options.expectedType || options.expectedType === ENTITY_TYPES.WORKFLOW,
      installed: true,
      errorCode:
        options.expectedType && options.expectedType !== ENTITY_TYPES.WORKFLOW
          ? 'WRONG_TYPE_REFERENCE'
          : null,
    };
  }

  // Check runtime scripts/modules
  if (
    normalized.endsWith('.js') ||
    normalized.startsWith('src/') ||
    normalized.startsWith('.agent/scripts/')
  ) {
    const abs = path.resolve(repoRoot, id);
    const exists = fs.existsSync(abs);
    return {
      id,
      canonicalName: id,
      entityType: ENTITY_TYPES.RUNTIME_COMPONENT,
      valid: exists,
      installed: exists,
      errorCode: exists ? null : 'MISSING_RUNTIME_COMPONENT',
    };
  }

  return {
    id: normalized,
    entityType: ENTITY_TYPES.UNKNOWN,
    valid: false,
    installed: false,
    errorCode: 'UNKNOWN_IDENTIFIER',
  };
}

function resolveAgentSafe(name, options, repoRoot) {
  try {
    return resolveAgent(name, options, repoRoot);
  } catch (err) {
    if (err && (err.code === 'EXPERIMENTAL_OPT_IN_REQUIRED' || err.code === 'UNKNOWN_AGENT')) {
      return null;
    }
    throw err;
  }
}

module.exports = {
  ENTITY_TYPES,
  PROPOSED_FUTURE_SPECIALISTS,
  KNOWN_VALIDATORS,
  GOVERNANCE_CONTRACTS,
  resolveEntity,
  getCanonicalRegistry,
  GHOST_AGENT_REPLACEMENTS,
};
