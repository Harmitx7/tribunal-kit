'use strict';
const path = require('path');
const globalStore = require('../../bin/global-store');
const { injectRulesIntoAnthropicPayload } = require('../../bin/proxy-server');
afterEach(() => jest.restoreAllMocks());
it('rejects malformed and unsupported payloads rather than forwarding them', () => {
  jest
    .spyOn(globalStore, 'getGlobalAgentPath')
    .mockReturnValue(path.resolve(__dirname, '../../.agent'));
  expect(() => injectRulesIntoAnthropicPayload('not json')).toThrow();
  expect(() =>
    injectRulesIntoAnthropicPayload(JSON.stringify({ system: { bad: true } })),
  ).toThrow();
  const result = JSON.parse(injectRulesIntoAnthropicPayload(JSON.stringify({ messages: [] })));
  expect(result.system).toContain('<tribunal_rules>');
});
it('fails when governance rules are missing', () => {
  jest
    .spyOn(globalStore, 'getGlobalAgentPath')
    .mockReturnValue(path.join(__dirname, 'missing-rules'));
  expect(() => injectRulesIntoAnthropicPayload('{}')).toThrow();
});
