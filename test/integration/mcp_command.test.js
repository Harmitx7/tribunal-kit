'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const wrapper = path.resolve(__dirname, '../../bin/wrapper.js');

function request(id, method, params = {}) {
  return JSON.stringify({ jsonrpc: '2.0', id, method, params });
}

test('`tk mcp` serves MCP over stdio with nothing but JSON-RPC on stdout', () => {
  const input = [
    request(1, 'initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test', version: '1.0.0' },
    }),
    request(2, 'tools/list'),
    '',
  ].join('\n');

  const result = spawnSync(process.execPath, [wrapper, 'mcp'], {
    input,
    encoding: 'utf8',
    timeout: 20000,
  });

  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  const responses = result.stdout
    .trim()
    .split(/\r?\n/)
    .map(line => JSON.parse(line));
  const byId = new Map(responses.map(response => [response.id, response]));
  expect(responses).toHaveLength(2);
  expect(byId.get(1).result.serverInfo.name).toBe('tribunal-kit-mcp');
  expect(byId.get(2).result.tools.length).toBeGreaterThan(0);
}, 30000);
