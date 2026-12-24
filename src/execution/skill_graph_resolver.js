'use strict';

const fs = require('fs');
const path = require('path');
const { resolveEntity, ENTITY_TYPES } = require('./canonical_entity_resolver');
const { countTokens } = require('../context/token_accounting');

const GRAPH_CACHE = new Map();
const SKILL_META_CACHE = new Map();

const EDGE_TYPES = Object.freeze({
  HARD_DEPENDENCY: 'HARD_DEPENDENCY',
  OPTIONAL_DEPENDENCY: 'OPTIONAL_DEPENDENCY',
  CONTEXTUAL_DEPENDENCY: 'CONTEXTUAL_DEPENDENCY',
  SHARED_REFERENCE: 'SHARED_REFERENCE',
  GOVERNANCE_REQUIREMENT: 'GOVERNANCE_REQUIREMENT',
  VERIFICATION_DEPENDENCY: 'VERIFICATION_DEPENDENCY',
  AGENT_HANDOFF: 'AGENT_HANDOFF',
  COMPLEMENTARY_SKILL: 'COMPLEMENTARY_SKILL',
  SUPERSEDES: 'SUPERSEDES',
  CONFLICTS_WITH: 'CONFLICTS_WITH',
  EXAMPLE_REFERENCE: 'EXAMPLE_REFERENCE',
});

const EDGE_TYPE_SET = new Set(Object.values(EDGE_TYPES));

function findSccsTarjan(nodes, adjacency) {
  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const sccs = [];

  function strongConnect(v) {
    indices.set(v, index);
    lowlink.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);

    const neighbors = adjacency.get(v) || [];
    for (const w of neighbors) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        comp.push(w);
      } while (w !== v);
      if (comp.length > 1 || (comp.length === 1 && (adjacency.get(v) || []).includes(v))) {
        sccs.push(comp.sort());
      }
    }
  }

  for (const n of [...nodes].sort()) {
    if (!indices.has(n)) strongConnect(n);
  }
  return sccs;
}

function findSccsKosaraju(nodes, adjacency) {
  const sortedNodes = [...nodes].sort();
  const visited = new Set();
  const order = [];
  const revAdj = new Map();

  for (const u of sortedNodes) revAdj.set(u, []);
  for (const u of sortedNodes) {
    for (const v of adjacency.get(u) || []) {
      if (!revAdj.has(v)) revAdj.set(v, []);
      revAdj.get(v).push(u);
    }
  }

  function dfs1(u) {
    visited.add(u);
    for (const v of adjacency.get(u) || []) {
      if (!visited.has(v)) dfs1(v);
    }
    order.push(u);
  }
  for (const u of sortedNodes) {
    if (!visited.has(u)) dfs1(u);
  }

  visited.clear();
  const sccs = [];
  function dfs2(u, comp) {
    visited.add(u);
    comp.push(u);
    for (const v of revAdj.get(u) || []) {
      if (!visited.has(v)) dfs2(v, comp);
    }
  }

  for (let i = order.length - 1; i >= 0; i--) {
    const u = order[i];
    if (!visited.has(u)) {
      const comp = [];
      dfs2(u, comp);
      if (comp.length > 1 || (comp.length === 1 && (adjacency.get(u) || []).includes(u))) {
        sccs.push(comp.sort());
      }
    }
  }
  return sccs;
}

function loadTypedGraphData(repoRoot = process.cwd(), options = {}) {
  if (options.graphData) return options.graphData;
  const resolvedRoot = path.resolve(repoRoot || process.cwd());
  if (!options.noCache && GRAPH_CACHE.has(resolvedRoot)) {
    return GRAPH_CACHE.get(resolvedRoot);
  }
  const graphPath = path.join(resolvedRoot, '.agent', 'config', 'ui_typed_dependency_graph.json');
  const data = fs.existsSync(graphPath)
    ? JSON.parse(fs.readFileSync(graphPath, 'utf8'))
    : { edges: [], proposed_uninstalled_specialists: [] };
  if (!options.noCache) GRAPH_CACHE.set(resolvedRoot, data);
  return data;
}

function parseFrontmatterYamlList(yamlText, keys) {
  const results = [];
  const lines = yamlText.split(/\r?\n/);
  let capturing = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^[a-z0-9_-]+\s*:/i.test(trimmed)) {
      const colonIdx = trimmed.indexOf(':');
      const k = trimmed.slice(0, colonIdx).trim();
      const rest = trimmed.slice(colonIdx + 1).trim();
      if (keys.includes(k)) {
        if (rest.startsWith('[') && rest.endsWith(']')) {
          const items = rest
            .slice(1, -1)
            .split(',')
            .map(s => s.trim().replace(/^['"]|['"]$/g, ''))
            .filter(Boolean);
          results.push(...items);
          capturing = false;
        } else {
          capturing = !rest;
        }
      } else {
        capturing = false;
      }
    } else if (capturing && trimmed.startsWith('- ')) {
      const val = trimmed
        .slice(2)
        .trim()
        .replace(/^['"]|['"]$/g, '');
      if (val) results.push(val);
    }
  }
  return results;
}

function loadSkillMeta(repoRoot, options = {}) {
  const skillsDir = options.skillsDir || path.join(repoRoot, '.agent', 'skills');
  const cacheKey = path.resolve(skillsDir);
  if (!options.noCache && SKILL_META_CACHE.has(cacheKey)) {
    return SKILL_META_CACHE.get(cacheKey);
  }
  const skills = new Map();
  if (!fs.existsSync(skillsDir)) return skills;

  for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const skillPath = path.join(skillsDir, entry.name, 'SKILL.md');
    if (!fs.existsSync(skillPath)) continue;
    const raw = fs.readFileSync(skillPath, 'utf8');
    const stat = fs.statSync(skillPath);
    const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    const fm = fmMatch ? fmMatch[1] : '';
    const supersedesMatch = fm.match(/^supersedes:\s*([^\r\n]+)/m);
    skills.set(entry.name, {
      name: entry.name,
      bytes: stat.size,
      estimatedTokens: countTokens(raw).tokens,
      frontmatterSkills: parseFrontmatterYamlList(fm, ['skills', 'co-requires', 'co_requires', 'depends-on']),
      complementarySkills: parseFrontmatterYamlList(fm, ['complementary-skills', 'complementary_skills']),
      optionalSkills: parseFrontmatterYamlList(fm, ['optional-skills', 'optional_dependencies']),
      agentHandoffs: parseFrontmatterYamlList(fm, ['agent-handoffs', 'agents']),
      conflictsWith: parseFrontmatterYamlList(fm, ['conflicts-with', 'conflicts_with']),
      supersedes: supersedesMatch ? supersedesMatch[1].trim().replace(/^['"]|['"]$/g, '') : null,
    });
  }
  if (!options.noCache) SKILL_META_CACHE.set(cacheKey, skills);
  return skills;
}

/**
 * Resolves typed skill dependency closure strictly honoring P2.1 graph invariants:
 * - COMPLEMENTARY_SKILL traversal_depth === 0 (never recursively expanded)
 * - AGENT_HANDOFF terminal boundary (never re-enters skill DAG)
 * - Wrong-type / unknown edges diagnosed explicitly
 * - Mandatory HARD_DEPENDENCY nodes are never silently omitted under tight budgets
 */
function resolveTypedSkillGraph(requestedSkills = [], options = {}, repoRoot = process.cwd()) {
  const graphData = loadTypedGraphData(repoRoot, options);
  const skillsMeta = options.skillsMeta || loadSkillMeta(repoRoot, options);
  const skillsSet = new Set(skillsMeta.keys());
  const edges = Array.isArray(options.edges) ? options.edges : graphData.edges || [];

  const edgesByFrom = new Map();
  const hardAdj = new Map();
  const supersedesMap = new Map(); // target -> proSkill
  const wrongTypeEdges = [];
  const missingTargets = [];
  const conflictPairs = [];

  for (const name of skillsSet) {
    hardAdj.set(name, []);
    edgesByFrom.set(name, []);
  }

  for (const e of edges) {
    if (!e || !e.from || !e.to || !EDGE_TYPE_SET.has(e.edge_type)) continue;
    if (!edgesByFrom.has(e.from)) edgesByFrom.set(e.from, []);
    edgesByFrom.get(e.from).push(e);

    if (e.edge_type === EDGE_TYPES.SUPERSEDES) {
      if (skillsSet.has(e.from)) supersedesMap.set(e.to, e.from);
    } else if (e.edge_type === EDGE_TYPES.HARD_DEPENDENCY) {
      if (!skillsSet.has(e.to)) {
        const targetEntity = resolveEntity(e.to, { skillsSet, agentDir: path.join(repoRoot, '.agent') }, repoRoot);
        if (targetEntity.errorCode === 'WRONG_TYPE_REFERENCE') {
          wrongTypeEdges.push({ from: e.from, to: e.to, detectedType: targetEntity.entityType });
        } else {
          missingTargets.push({ from: e.from, to: e.to, reason: targetEntity.errorCode });
        }
        continue;
      }
      if (!hardAdj.has(e.from)) hardAdj.set(e.from, []);
      hardAdj.get(e.from).push(e.to);
    }
  }

  // Also absorb frontmatter supersede / conflicts-with declarations on isolated skill fixtures
  for (const [name, meta] of skillsMeta.entries()) {
    if (!meta || typeof meta !== 'object') continue;
    const conflictsList = Array.isArray(meta.conflictsWith) ? meta.conflictsWith : [];
    const fmSkills = Array.isArray(meta.frontmatterSkills) ? meta.frontmatterSkills : [];
    const compSkills = Array.isArray(meta.complementarySkills) ? meta.complementarySkills : [];
    const optSkills = Array.isArray(meta.optionalSkills) ? meta.optionalSkills : [];
    const handoffList = Array.isArray(meta.agentHandoffs) ? meta.agentHandoffs : [];
    if (meta.supersedes) supersedesMap.set(meta.supersedes, name);
    for (const c of conflictsList) {
      conflictPairs.push([name, c]);
    }
    if ((edgesByFrom.get(name) || []).length === 0 && !options.ignoreFrontmatterFallback) {
      // Fallback for non-UI skills or isolated fixtures without typed graph entries
      for (const dep of fmSkills) {
        const target = resolveEntity(dep, { skillsSet, expectedType: ENTITY_TYPES.SKILL }, repoRoot);
        if (target.errorCode === 'WRONG_TYPE_REFERENCE') {
          wrongTypeEdges.push({ from: name, to: dep, detectedType: target.entityType });
        } else if (!target.valid) {
          missingTargets.push({ from: name, to: dep, reason: target.errorCode });
        } else {
          hardAdj.get(name).push(dep);
          edgesByFrom.get(name).push({ from: name, to: dep, edge_type: EDGE_TYPES.HARD_DEPENDENCY });
        }
      }
      for (const comp of compSkills) {
        edgesByFrom.get(name).push({ from: name, to: comp, edge_type: EDGE_TYPES.COMPLEMENTARY_SKILL });
      }
      for (const opt of optSkills) {
        edgesByFrom.get(name).push({ from: name, to: opt, edge_type: EDGE_TYPES.OPTIONAL_DEPENDENCY });
      }
      for (const ag of handoffList) {
        edgesByFrom.get(name).push({ from: name, to: ag.startsWith('agent/') ? ag : `agent/${ag}`, edge_type: EDGE_TYPES.AGENT_HANDOFF });
      }
    }
  }

  // Dual SCC check on authoritative typed HARD_DEPENDENCY graph + any explicit fixture edges
  const typedHardNodes = new Set(hardAdj.keys());
  const typedHardAdj = new Map();
  for (const k of typedHardNodes) typedHardAdj.set(k, []);
  for (const e of edges) {
    if (e && e.edge_type === EDGE_TYPES.HARD_DEPENDENCY && skillsSet.has(e.to)) {
      if (!typedHardAdj.has(e.from)) typedHardAdj.set(e.from, []);
      typedHardAdj.get(e.from).push(e.to);
    }
  }
  const activeAdj = edges.length > 0 ? typedHardAdj : hardAdj;
  const tarjanSccs = findSccsTarjan(typedHardNodes, activeAdj);
  const kosarajuSccs = findSccsKosaraju(typedHardNodes, activeAdj);

  if (options.failOnHardCycle && tarjanSccs.length > 0) {
    return {
      status: 'FAIL_VERIFIED',
      errorCode: 'HARD_DEPENDENCY_CYCLE_DETECTED',
      hardCycles: tarjanSccs,
      kosarajuMatch: JSON.stringify(tarjanSccs) === JSON.stringify(kosarajuSccs),
      primarySkills: [],
      resolvedSkills: [],
    };
  }

  const maxDepth = typeof options.maxDepth === 'number' ? options.maxDepth : 16;
  const maxNodes = typeof options.maxNodes === 'number' ? options.maxNodes : 64;

  const primarySkills = [];
  const unresolvedSkills = [];
  const supersededApplied = [];

  for (const raw of requestedSkills) {
    const clean = typeof raw === 'string' ? raw.trim() : '';
    if (!clean) continue;
    const resolved = resolveEntity(clean, { skillsSet, expectedType: ENTITY_TYPES.SKILL }, repoRoot);
    if (!resolved.installed || resolved.entityType !== ENTITY_TYPES.SKILL) {
      unresolvedSkills.push({
        requested: clean,
        entityType: resolved.entityType,
        errorCode: resolved.errorCode || 'NOT_INSTALLED',
        suggestedFallback: resolved.fallbackOwner || resolved.suggestedHandoffTarget || null,
      });
      continue;
    }
    let effective = resolved.canonicalName;
    if (!options.disableSupersedes && supersedesMap.has(effective)) {
      const winner = supersedesMap.get(effective);
      supersededApplied.push({ from: effective, to: winner });
      effective = winner;
    }
    if (!primarySkills.includes(effective)) primarySkills.push(effective);
  }

  // Bounded BFS over HARD_DEPENDENCY + admitted conditional/optional/verification edges
  // COMPLEMENTARY_SKILL MUST stay at depth 0 (suggestions only, never pushed to queue!)
  const visited = new Set(primarySkills);
  const autoLoaded = [];
  const complementarySuggestions = new Set();
  const agentHandoffs = new Set();
  const sharedReferences = new Set();
  const verificationValidators = new Set();
  const governanceRequirements = new Set();
  const optionalSkipped = new Set();
  const queue = primarySkills.map(s => ({ name: s, depth: 0 }));

  while (queue.length > 0 && visited.size < maxNodes) {
    const current = queue.shift();
    if (current.depth >= maxDepth) continue;

    const outgoing = [...(edgesByFrom.get(current.name) || [])].sort((a, b) =>
      (a.to || '').localeCompare(b.to || ''),
    );

    for (const edge of outgoing) {
      if (edge.edge_type === EDGE_TYPES.COMPLEMENTARY_SKILL) {
        // Invariant: COMPLEMENTARY_SKILL traversal_depth = 0
        complementarySuggestions.add(edge.to);
        continue;
      }
      if (edge.edge_type === EDGE_TYPES.AGENT_HANDOFF) {
        agentHandoffs.add(edge.to);
        continue;
      }
      if (edge.edge_type === EDGE_TYPES.SHARED_REFERENCE) {
        sharedReferences.add(edge.to);
        continue;
      }
      if (edge.edge_type === EDGE_TYPES.GOVERNANCE_REQUIREMENT) {
        governanceRequirements.add(edge.to);
        continue;
      }
      if (edge.edge_type === EDGE_TYPES.VERIFICATION_DEPENDENCY) {
        verificationValidators.add(edge.to);
        if (!options.includeVerification) continue;
      }
      if (edge.edge_type === EDGE_TYPES.OPTIONAL_DEPENDENCY && !options.includeOptional) {
        optionalSkipped.add(edge.to);
        continue;
      }
      if (edge.edge_type === EDGE_TYPES.CONTEXTUAL_DEPENDENCY) {
        const ctxTags = Array.isArray(options.contextTags) ? options.contextTags : [];
        if (!options.includeContextual && !ctxTags.includes(edge.to)) {
          optionalSkipped.add(edge.to);
          continue;
        }
      }
      if (edge.edge_type === EDGE_TYPES.CONFLICTS_WITH || edge.edge_type === EDGE_TYPES.EXAMPLE_REFERENCE) {
        continue;
      }

      // Admissible skill edge (HARD_DEPENDENCY or explicitly admitted optional/ctx/verif)
      let target = edge.to;
      if (!options.disableSupersedes && supersedesMap.has(target)) {
        const winner = supersedesMap.get(target);
        supersededApplied.push({ from: target, to: winner });
        target = winner;
      }
      if (!skillsSet.has(target)) continue;
      if (!visited.has(target) && visited.size < maxNodes) {
        visited.add(target);
        autoLoaded.push(target);
        queue.push({ name: target, depth: current.depth + 1 });
      }
    }
  }

  // Conflict detection across resolved set
  const resolvedSet = new Set([...primarySkills, ...autoLoaded]);
  const conflictsDetected = [];
  for (const e of edges) {
    if (e.edge_type === EDGE_TYPES.CONFLICTS_WITH && resolvedSet.has(e.from) && resolvedSet.has(e.to)) {
      conflictsDetected.push({ from: e.from, to: e.to, notes: e.notes || 'Declared conflict' });
    }
  }
  for (const [a, b] of conflictPairs) {
    if (resolvedSet.has(a) && resolvedSet.has(b)) {
      conflictsDetected.push({ from: a, to: b, notes: 'Frontmatter conflict' });
    }
  }

  let skillsEstimatedTokens = 0;
  for (const name of resolvedSet) {
    skillsEstimatedTokens += skillsMeta.get(name)?.estimatedTokens || 500;
  }

  let sharedReferencesTokens = 0;
  for (const ref of sharedReferences) {
    if (options.referenceCosts && typeof options.referenceCosts.get === 'function' && options.referenceCosts.has(ref)) {
      sharedReferencesTokens += options.referenceCosts.get(ref);
      continue;
    }
    const normRef = String(ref).replace(/^reference\//, '');
    const withMd = normRef.endsWith('.md') ? normRef : `${normRef}.md`;
    const candidatePaths = [
      path.join(repoRoot, normRef),
      path.join(repoRoot, withMd),
      path.join(repoRoot, '.agent', 'references', normRef),
      path.join(repoRoot, '.agent', 'references', withMd),
      path.join(repoRoot, '.agent', normRef),
      path.join(repoRoot, '.agent', withMd),
    ];
    const foundPath = candidatePaths.find(p => fs.existsSync(p) && fs.statSync(p).isFile());
    if (foundPath) {
      sharedReferencesTokens += countTokens(fs.readFileSync(foundPath, 'utf8')).tokens;
    } else {
      sharedReferencesTokens += 200; // Conservative minimum floor for declared virtual shared reference
    }
  }

  const estimatedTokens = skillsEstimatedTokens + sharedReferencesTokens;

  const budgetTokens = typeof options.budgetTokens === 'number' ? options.budgetTokens : null;
  const budgetExceeded = budgetTokens !== null && estimatedTokens > budgetTokens;

  return {
    status:
      tarjanSccs.length > 0
        ? 'CYCLE_DETECTED'
        : budgetExceeded
          ? 'BUDGET_EXCEEDED_MANDATORY'
          : 'PASS_VERIFIED',
    primarySkills,
    autoLoaded,
    resolvedSkills: [...primarySkills, ...autoLoaded],
    totalResolved: resolvedSet.size,
    unresolvedSkills,
    supersededApplied,
    conflictsDetected,
    wrongTypeEdges,
    missingTargets,
    complementarySuggestions: [...complementarySuggestions].sort(),
    complementaryTraversalDepth: 0,
    agentHandoffs: [...agentHandoffs].sort(),
    sharedReferences: [...sharedReferences].sort(),
    verificationValidators: [...verificationValidators].sort(),
    governanceRequirements: [...governanceRequirements].sort(),
    optionalSkipped: [...optionalSkipped].sort(),
    skillsEstimatedTokens,
    sharedReferencesTokens,
    estimatedTokens,
    budgetTokens,
    budgetExceeded,
    graphInvariants: {
      hardTarjanSccCount: tarjanSccs.length,
      hardKosarajuSccCount: kosarajuSccs.length,
      sccAlgorithmsAgree: JSON.stringify(tarjanSccs) === JSON.stringify(kosarajuSccs),
      hardCycles: tarjanSccs,
      complementaryDepthEnforced: 0,
    },
  };
}

module.exports = {
  EDGE_TYPES,
  findSccsTarjan,
  findSccsKosaraju,
  loadTypedGraphData,
  loadSkillMeta,
  resolveTypedSkillGraph,
};
