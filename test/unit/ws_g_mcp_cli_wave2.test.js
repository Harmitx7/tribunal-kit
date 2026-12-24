'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

describe('WS-G Wave 2 — MCP Argv Isolation, Versioned Global Store, Minimal Manifest & Honest Cockpit', () => {
  const cleanupDirs = [];

  afterEach(() => {
    jest.restoreAllMocks();
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop();
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  });

  test('DEF-039.1: dispatch_swarm never mutates global process.argv and keeps S21-D4 non-zero failure propagation', async () => {
    const mcpPath = path.resolve(__dirname, '../../bin/mcp-server.js');
    const source = fs.readFileSync(mcpPath, 'utf8');
    expect(source).not.toMatch(/process\.argv\s*=/);

    const { handleRequest } = require('../../bin/mcp-server');
    const origArgvRef = process.argv;
    const origArgvCopy = [...process.argv];

    const res = await handleRequest({
      jsonrpc: '2.0',
      id: 901,
      method: 'tools/call',
      params: {
        name: 'dispatch_swarm',
        arguments: {
          mode: 'dag',
          payload: JSON.stringify({ tasks: [] }),
        },
      },
    });
    expect(process.argv).toBe(origArgvRef);
    expect(process.argv).toEqual(origArgvCopy);
    expect(res).toBeDefined();
  });

  test('DEF-028.2: bin/global-store refreshes cached .agent on package version bump and init --minimal writes minimal manifest', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-0282-'));
    cleanupDirs.push(ws);

    const globalStore = require('../../bin/global-store');
    const srcAgent = path.join(ws, 'src-agent');
    const storeRoot = path.join(ws, 'global-store');
    fs.mkdirSync(path.join(srcAgent, 'skills', 'demo'), { recursive: true });
    fs.writeFileSync(path.join(srcAgent, 'skills', 'demo', 'SKILL.md'), 'v1-content', 'utf8');

    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const init1 = globalStore.initializeGlobalStore({
      storeRoot,
      sourceAgentPath: srcAgent,
      version: '1.0.0',
    });
    expect(init1.refreshed).toBe(true);
    expect(fs.readFileSync(path.join(storeRoot, '.version'), 'utf8').trim()).toBe('1.0.0');
    expect(fs.readFileSync(path.join(storeRoot, '.agent', 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe('v1-content');

    // Same version stays cached without overwriting
    fs.writeFileSync(path.join(srcAgent, 'skills', 'demo', 'SKILL.md'), 'v2-content', 'utf8');
    const initSame = globalStore.initializeGlobalStore({
      storeRoot,
      sourceAgentPath: srcAgent,
      version: '1.0.0',
    });
    expect(initSame.refreshed).toBe(false);

    // Version bump invalidates stale cache automatically
    const init2 = globalStore.initializeGlobalStore({
      storeRoot,
      sourceAgentPath: srcAgent,
      version: '1.0.1',
    });
    logSpy.mockRestore();
    expect(init2.refreshed).toBe(true);
    expect(fs.readFileSync(path.join(storeRoot, '.version'), 'utf8').trim()).toBe('1.0.1');
    expect(fs.readFileSync(path.join(storeRoot, '.agent', 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe('v2-content');

    // init --minimal writes minimal manifest matching minimal installed payload
    const initTarget = path.join(ws, 'min-proj');
    fs.mkdirSync(initTarget, { recursive: true });
    const { cmdInit, CORE_AGENTS, CORE_SKILLS } = require('../../src/commands/init');
    const cSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    await cmdInit({ path: initTarget, minimal: true }, true);
    cSpy.mockRestore();

    const manifest = JSON.parse(fs.readFileSync(path.join(initTarget, '.agent', '.manifest.json'), 'utf8'));
    const manifestAgents = Object.keys(manifest).filter(k => k.startsWith('agents/') && k.endsWith('.md'));
    const manifestSkillDirs = new Set(
      Object.keys(manifest)
        .filter(k => k.startsWith('skills/'))
        .map(k => k.split('/')[1]),
    );
    expect(manifestAgents.length).toBeLessThanOrEqual(CORE_AGENTS.size + 1);
    expect(manifestSkillDirs.size).toBeLessThanOrEqual(CORE_SKILLS.size);
  });

  test('DEF-028.3: cockpit telemetry reports UNAVAILABLE/0 on empty repo and accurate computed values on populated repo', async () => {
    const { cmdCockpit, gatherOperationalTelemetry } = require('../../src/commands/cockpit');
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w2-0283-'));
    cleanupDirs.push(ws);

    // Empty workspace: zero fake 100% / 28/28 metrics
    const emptyTel = gatherOperationalTelemetry(ws);
    expect(emptyTel.hasTelemetry).toBe(false);
    expect(emptyTel.zeroHallucinationIndex).toBe('UNAVAILABLE');
    expect(emptyTel.completedReviewers).toBe(0);

    const logs = [];
    jest.spyOn(console, 'log').mockImplementation((...a) => logs.push(a.join(' ')));
    await cmdCockpit({ json: true, path: ws }, ['node', 'tk', 'cockpit', '--json'], true);
    const emptyJson = JSON.parse(logs.join('\n'));
    expect(emptyJson.reviewers.passed).toBe(0);
    expect(emptyJson.reviewers.status).toBe('UNAVAILABLE');
    expect(emptyJson.telemetry.zeroHallucinationIndex).toBe('UNAVAILABLE');
    expect(emptyJson.telemetry.tokenBudgetUsage).toBe('UNAVAILABLE');
    expect(emptyJson.waves.every(w => w.progress === 0)).toBe(true);

    // Populate real dispatch telemetry: 1 pass + 1 fail across 2 reviewer dispatches
    const telDir = path.join(ws, '.tribunal', 'telemetry');
    fs.mkdirSync(telDir, { recursive: true });
    fs.writeFileSync(
      path.join(telDir, 'dispatch.jsonl'),
      JSON.stringify({ agent_name: 'security-auditor', outcome: 'SUCCESS', token_budget_used: 6400 }) +
        '\n' +
        JSON.stringify({ agent_name: 'logic-reviewer', outcome: 'FAILED', token_budget_used: 6400 }) +
        '\n',
      'utf8',
    );
    logs.length = 0;
    await cmdCockpit({ json: true, path: ws }, ['node', 'tk', 'cockpit', '--json'], true);
    const popJson = JSON.parse(logs.join('\n'));
    expect(popJson.telemetry.hasTelemetry).toBe(true);
    expect(popJson.telemetry.zeroHallucinationIndex).toBe('50%');
    expect(popJson.telemetry.tokenBudgetUsage).toBe('10.0%');
    expect(popJson.reviewers.passed).toBe(1);
    expect(popJson.reviewers.status).toBe('LIVE');
  });
});
