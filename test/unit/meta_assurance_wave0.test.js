'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { MetaAssuranceEngine, CIRCUIT_STATES } = require('../../src/evolution/meta_assurance');

describe('Wave 0 WS-C: MetaAssurance Fail-Closed Corrupt Breaker State (DEF-009.1)', () => {
  let tmpDir;
  let stateFilePath;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-w0-meta-'));
    stateFilePath = path.join(tmpDir, 'data', 'rsi_circuit_breaker.json');
    fs.mkdirSync(path.dirname(stateFilePath), { recursive: true });
  });

  afterEach(() => {
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test.each([
    ['truncated JSON', '{ "circuitState": "CLOSED", broken'],
    ['empty file', ''],
    ['JSON primitive', '"CLOSED"'],
    ['JSON array', '[]'],
    ['JSON null', 'null'],
    ['missing circuitState field', '{}'],
    ['invalid enum value', JSON.stringify({ circuitState: 'UNKNOWN_BYPASS' })],
  ])('DEF-009.1: %s fails closed as TRIPPED and blocks mutations', (_label, payload) => {
    fs.writeFileSync(stateFilePath, payload, 'utf8');
    const engine = new MetaAssuranceEngine({ agentDir: tmpDir });
    const state = engine.getCircuitState();

    expect(state.circuitState).toBe(CIRCUIT_STATES.TRIPPED);
    expect(state.corrupt).toBe(true);
    expect(state.quarantineReason).toBeTruthy();

    const health = engine.evaluateHealth();
    expect(health.healthy).toBe(false);
    expect(health.circuitState).toBe(CIRCUIT_STATES.TRIPPED);

    expect(() => engine.assertMutationPermitted()).toThrow(/RSIE Self-Quarantine Active/);
  });

  test('DEF-009.1 recovery: resetCircuitBreaker cleanly restores CLOSED state after operator unfreeze', () => {
    fs.writeFileSync(stateFilePath, '{bad json', 'utf8');
    const engine = new MetaAssuranceEngine({ agentDir: tmpDir });
    expect(engine.getCircuitState().circuitState).toBe(CIRCUIT_STATES.TRIPPED);

    const reset = engine.resetCircuitBreaker('Verified state file corruption root cause');
    expect(reset.circuitState).toBe(CIRCUIT_STATES.CLOSED);
    expect(reset.corrupt).toBeUndefined();
    expect(engine.getCircuitState().circuitState).toBe(CIRCUIT_STATES.CLOSED);
    expect(() => engine.assertMutationPermitted()).not.toThrow();
  });
});
