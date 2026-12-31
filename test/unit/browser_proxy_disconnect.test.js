'use strict';

/**
 * The browser is ended while its requests are still on their way. The proxy runs in a process of
 * its own here, because an error without a handler ends that process.
 */

const path = require('path');
const { spawn } = require('child_process');

const PROXY = path.resolve(__dirname, '../../src/browser/proxy.js').replace(/\\/g, '/');

const SETUP = `
  const http = require('http');
  const net = require('net');
  const { createControlledProxy } = require('${PROXY}');
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  const slowLookup = async () => { await wait(150); return ['127.0.0.1']; };
`;

function run(code) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', `${SETUP}(async () => { ${code} })();`]);
    const output = [];
    child.stdout.on('data', chunk => output.push(chunk));
    child.stderr.on('data', chunk => output.push(chunk));
    child.on('error', reject);
    child.on('close', exitCode => resolve({ exitCode, output: Buffer.concat(output).toString() }));
  });
}

test('a tunnel that breaks during the name lookup ends quietly, and nothing is connected', async () => {
  const { exitCode, output } = await run(`
    let connections = 0;
    const target = net.createServer(socket => { connections++; socket.destroy(); });
    const port = await listen(target);
    const proxy = await createControlledProxy({ allowLoopback: true, dnsLookup: slowLookup });
    const client = net.connect(proxy.port, '127.0.0.1');
    client.on('error', () => {});
    client.write('CONNECT shop.example:' + port + ' HTTP/1.1\\r\\nHost: shop.example\\r\\n\\r\\n');
    await wait(50);
    client.resetAndDestroy();
    await wait(300);
    await proxy.close();
    target.close();
    console.log('connections: ' + connections);
  `);
  expect(output.trim()).toBe('connections: 0');
  expect(exitCode).toBe(0);
});

test('a download that nobody waits for any more is ended at its source', async () => {
  const { exitCode, output } = await run(`
    let endDownload;
    const ended = new Promise(resolve => { endDownload = resolve; });
    const target = http.createServer((request, response) => {
      response.on('close', () => endDownload('ended'));
      response.writeHead(200);
      response.write('the first part');
    });
    const port = await listen(target);
    const proxy = await createControlledProxy({ allowLoopback: true });
    const request = http.get({ host: '127.0.0.1', port: proxy.port, path: 'http://127.0.0.1:' + port + '/' });
    request.on('error', () => {});
    request.on('response', response => {
      response.on('error', () => {});
      response.once('data', () => request.destroy());
    });
    console.log(await Promise.race([ended, wait(2000).then(() => 'still open')]));
    process.exit(0);
  `);
  expect(output.trim()).toBe('ended');
  expect(exitCode).toBe(0);
});
