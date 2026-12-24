'use strict';

const path = require('node:path');

/**
 * `tk mcp` — run the MCP server over stdio.
 * stdout carries JSON-RPC frames only, so nothing here may log to it.
 */
function cmdMcp() {
  // Resolved at runtime so the untyped server stays outside the tsc program.
  const { startServer } = require(path.resolve(__dirname, '../../bin/mcp-server.js'));
  startServer();
}

module.exports = { cmdMcp };
