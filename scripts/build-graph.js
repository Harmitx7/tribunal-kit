'use strict';

const { buildSemanticGraph } = require('../src/mcp/semantic_graph');

// Allow running directly from CLI
if (require.main === module) {
  const targetDir = process.argv[2] || process.cwd();
  console.log(`Building Semantic Context Graph for ${targetDir}...`);
  buildSemanticGraph(targetDir)
    .then(result => {
      console.log(`Graph built successfully: ${result.nodes} nodes parsed.`);
      console.log(`Graph saved to: ${result.graph_path}`);
    })
    .catch(err => {
      console.error(`Graph generation failed: ${err.message}`);
      process.exit(1);
    });
}

module.exports = { buildSemanticGraph };
