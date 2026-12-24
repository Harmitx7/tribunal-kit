'use strict';

/**
 * Real loopback HTTP OpenAI-compatible review server for tests requiring
 * genuine HTTP transport and cryptographic provenance without cloud API keys.
 */

const http = require('http');
const { ProviderAdapter } = require('../../src/execution/provider_adapter');

async function startLocalReviewServer(handler) {
  const fn =
    typeof handler === 'function'
      ? handler
      : async body => ({
          verdict: 'APPROVED',
          confidence: 0.95,
          findings: [],
          recommendations: ['Proceed cleanly.'],
          echoLength: JSON.stringify(body || {}).length,
        });

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
    });
    req.on('end', async () => {
      try {
        const parsedBody = raw ? JSON.parse(raw) : {};
        const payload = await fn(parsedBody, req);
        const content =
          typeof payload === 'string' ? payload : JSON.stringify(payload);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'local-review-test',
            object: 'chat.completion',
            choices: [{ index: 0, message: { role: 'assistant', content } }],
            usage: { prompt_tokens: 15, completion_tokens: 20, total_tokens: 35 },
          }),
        );
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: err.message } }));
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    server,
    createProvider(options = {}) {
      return new ProviderAdapter({
        provider: 'local',
        baseUrl,
        model: options.model || 'local-test-model',
        ...options,
      });
    },
    async close() {
      await new Promise(resolve => {
        server.close(() => resolve());
      });
    },
  };
}

module.exports = { startLocalReviewServer };
