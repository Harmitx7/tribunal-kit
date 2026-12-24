'use strict';

const fs = require('fs');
const path = require('path');
const { extractGraph, parseFile, normalizePosixPath } = require('../../.agent/scripts/graph_builder');
const { writeFileAtomic, assertNoSymlinkPath } = require('../utils/ownership_lock');

/**
 * Extract function identifiers from JS/TS source for semantic graph parity.
 * @param {string} content
 * @param {string} [filePath]
 * @returns {string[]}
 */
function extractFunctionNames(content, filePath = 'file.ts') {
  return parseFile(content, filePath).functions;
}

function assertValidTargetPath(targetPath) {
  if (typeof targetPath !== 'string' || targetPath.length === 0 || targetPath.includes('\0')) {
    throw new Error('Security Violation: Invalid graph target path.');
  }
}

/**
 * Build the semantic graph via canonical pure-JS AST/lexer analysis.
 * @param {string} targetPath
 * @returns {{ success: boolean, nodes: number, edges: number, cycles: number, parse_errors: number, partial: boolean, graph_path: string, engine: string }}
 */
function buildSemanticGraphJs(targetPath) {
  assertValidTargetPath(targetPath);
  const resolvedRoot = path.resolve(targetPath);
  const { canonicalRoot, graph } = extractGraph(resolvedRoot);

  const tribunalDir = path.join(canonicalRoot, '.tribunal');
  const graphPath = path.join(tribunalDir, 'graph.json');
  assertNoSymlinkPath(graphPath, canonicalRoot);
  fs.mkdirSync(tribunalDir, { recursive: true });
  assertNoSymlinkPath(graphPath, canonicalRoot);
  writeFileAtomic(graphPath, JSON.stringify(graph), { containmentRoot: canonicalRoot });

  return {
    success: true,
    nodes: graph.nodes.length,
    edges: graph.edges.length,
    cycles: graph.cycles.length,
    parse_errors: graph.diagnostics.length,
    partial: graph.diagnostics.length > 0,
    graph_path: normalizePosixPath(graphPath),
    engine: 'js-fallback',
  };
}

/**
 * Build or update the AOT semantic context graph via canonical pure-JS AST/lexer analysis.
 * @param {string} [targetPath]
 * @returns {Promise<{ success: boolean, nodes: number, edges: number, cycles: number, parse_errors: number, partial: boolean, graph_path: string, engine: string }>}
 */
async function buildSemanticGraph(targetPath = process.cwd()) {
  const resolvedRoot = path.resolve(targetPath);
  return buildSemanticGraphJs(resolvedRoot);
}

module.exports = {
  buildSemanticGraph,
  buildSemanticGraphJs,
  extractFunctionNames,
};
