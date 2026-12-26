'use strict';

/** TK-007: memory belongs to the project it was stored in, not to the installed package. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '../..');
const SERVER = path.join(REPO, 'bin/mcp-server.js');
const CLI = path.join(REPO, 'bin/wrapper.js');
const PACKAGE_INDEX = path.join(REPO, '.agent/history/memory/.memory.idx');

const readIfPresent = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

/** Starts a real server process in `cwd`, sends the calls, and returns their texts in order. */
function mcp(cwd, calls) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    const answers = new Map();
    let buffer = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`no answer; got ${answers.size} of ${calls.length}`));
    }, 45000);
    child.stdout.on('data', chunk => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.id >= 100) answers.set(message.id, message);
        if (answers.size === calls.length) {
          clearTimeout(timer);
          child.once('close', () =>
            resolve(
              calls.map((_c, i) => answers.get(100 + i).result ?? answers.get(100 + i).error),
            ),
          );
          child.kill();
        }
      }
    });
    child.on('error', reject);
    const send = message =>
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    send({
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 't', version: '1' },
      },
    });
    send({ method: 'notifications/initialized' });
    calls.forEach(([name, args], i) =>
      send({ id: 100 + i, method: 'tools/call', params: { name, arguments: args } }),
    );
  });
}
const text = answer => answer.content[0].text;
const store = content => ['store_memory', { type: 'semantic', content }];
const recall = (query, extra) => ['recall_memory', { query, ...extra }];
const cli = (cwd, ...args) =>
  spawnSync(process.execPath, [CLI, 'memory', ...args], { cwd, encoding: 'utf8' });

describe('MCP memory is owned by the workspace (TK-007)', () => {
  let base;
  let packageBefore;
  const project = name => {
    const dir = path.join(base, name);
    fs.mkdirSync(path.join(dir, '.agent'), { recursive: true });
    return dir;
  };
  const index = dir => path.join(dir, '.agent/history/memory/.memory.idx');

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'tk007-'));
    packageBefore = readIfPresent(PACKAGE_INDEX);
  });
  afterEach(() => {
    const after = readIfPresent(PACKAGE_INDEX);
    if (after !== packageBefore) {
      if (packageBefore === null) fs.rmSync(PACKAGE_INDEX, { force: true });
      else fs.writeFileSync(PACKAGE_INDEX, packageBefore);
    }
    fs.rmSync(base, { recursive: true, force: true });
    expect(after).toBe(packageBefore);
  });

  test('one project cannot see what another stored, even at the same time', async () => {
    const a = project('a');
    const b = project('b');
    const [inA, inB] = await Promise.all([
      mcp(a, [store('zebra codename alpha'), recall('zebra')]),
      mcp(b, [store('walrus codename beta'), recall('walrus')]),
    ]);
    expect(text(inA[1])).toContain('zebra codename alpha');
    expect(text(inB[1])).toContain('walrus codename beta');
    // New processes: isolation and persistence both have to survive a restart.
    const [againA, againB] = await Promise.all([
      mcp(a, [recall('zebra'), recall('walrus')]),
      mcp(b, [recall('walrus'), recall('zebra')]),
    ]);
    expect(text(againA[0])).toContain('zebra codename alpha');
    expect(text(againB[0])).toContain('walrus codename beta');
    expect(text(againA[1])).toMatch(/No memories match/);
    expect(text(againB[1])).toMatch(/No memories match/);
  }, 120000);

  test('MCP and the command line share one store in both directions', async () => {
    const a = project('a');
    const existing = cli(
      a,
      'store',
      '--type',
      'semantic',
      '--content',
      'heron stored by the command line',
    );
    expect(existing.status).toBe(0);
    const [found] = await mcp(a, [recall('heron'), store('otter stored by the server')]);
    expect(text(found)).toContain('heron stored by the command line');
    const listed = cli(a, 'recall', 'otter');
    expect(listed.status).toBe(0);
    expect(listed.stdout).toContain('otter stored by the server');
  }, 120000);

  test('several servers in one project lose nothing', async () => {
    const a = project('a');
    const names = ['ant', 'bee', 'cat', 'dog'];
    const results = await Promise.all(
      names.map(n => mcp(a, [store(`${n} first note`), store(`${n} second note`)])),
    );
    for (const result of results)
      for (const answer of result) expect(text(answer)).toMatch(/Memory stored/);
    const { entries } = JSON.parse(fs.readFileSync(index(a), 'utf8'));
    expect(entries.map(e => e.content).sort()).toEqual(
      names.flatMap(n => [`${n} first note`, `${n} second note`]).sort(),
    );
    expect(new Set(entries.map(e => e.id)).size).toBe(entries.length);
  }, 120000);

  test('read-only recall leaves the project untouched', async () => {
    const a = project('a');
    await mcp(a, [store('lynx note')]);
    const before = fs.readFileSync(index(a));
    const [found] = await mcp(a, [recall('lynx', { read_only: true })]);
    expect(text(found)).toContain('lynx note');
    expect(fs.readFileSync(index(a)).equals(before)).toBe(true);
  }, 120000);

  test('without a project .agent folder nothing is stored or created', async () => {
    const bare = path.join(base, 'bare');
    fs.mkdirSync(bare);
    const [stored, recalled] = await mcp(bare, [store('ghost note'), recall('ghost')]);
    for (const answer of [stored, recalled]) {
      expect(answer.isError).toBe(true);
      expect(text(answer)).toMatch(/tk init/);
    }
    expect(fs.readdirSync(bare)).toEqual([]);
  }, 60000);
});
