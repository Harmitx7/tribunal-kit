'use strict';

/**
 * Every component with content that is hard to lay out. `load` returns the components, because
 * colour is read when they are loaded.
 */

const LONG_PATH =
  'C:\\Users\\someone\\projects\\a very long folder name\\src\\components\\LoginForm.jsx';
const HOSTILE = 'Two words\tand a tab, \x1b[2J日本語, 🚀 and 👨‍👩‍👧\r\nSecond line: ' + 'x'.repeat(150);
const PROGRESS = { current: 12, total: 40, unit: 'files' };
const STEPS = [
  { label: 'Read the sources', status: 'completed', detail: '120 files' },
  { label: `Compile ${LONG_PATH}`, status: 'running', detail: HOSTILE },
  { label: '日本語のテスト', status: 'pending' },
  { label: 'Publish', status: 'cancelled' },
];
const FACTS = [
  ['Duration', '4.2 s'],
  ['Output', LONG_PATH],
  ['A label that is much longer than labels should ever be', 'value'],
  ['Notes', HOSTILE],
  ['Missing', null],
];
const COLUMNS = [
  { key: 'file', label: 'File', shorten: 'start' },
  { key: 'state', label: 'State' },
  { key: 'size', label: 'Size', align: 'right' },
  { key: 'notes', label: 'Notes', shorten: 'wrap' },
  { key: 'owner', label: 'Owner', isDetail: true },
];
const ROWS = [
  {
    file: LONG_PATH,
    state: { text: 'passed', tone: 'success' },
    size: 1200,
    notes: 'short',
    owner: 'core',
  },
  { file: '日本語/テスト.js', state: 'failed', size: 7, notes: HOSTILE, owner: 'docs' },
  { file: '🚀.js', state: '', size: 0, notes: null, owner: undefined },
];
const LOGS = [
  { level: 'info', message: 'Started', time: '10:02:11', source: 'build' },
  { level: 'success', message: LONG_PATH, fields: { count: 3, path: LONG_PATH } },
  { level: 'warning', message: HOSTILE, source: 'a source with a long name' },
  { level: 'error', message: 'Error: it broke\n    at build (build.js:3:14)\n    at main' },
  { level: 'debug', message: '' },
];
const INSTALLATION = {
  title: `Installing ${HOSTILE}`,
  status: 'warning',
  progress: { share: 0.42, percent: 42, caption: '4.8 / 11.6 MB' },
  time: '0.4s',
  steps: [
    { label: 'Check project', status: 'completed', detail: LONG_PATH },
    { label: HOSTILE, status: 'running', detail: '12 of 40 files (30%)' },
    { label: '日本語のテスト', status: 'retrying' },
    { label: `Copy ${LONG_PATH}`, status: 'failed', detail: HOSTILE },
    { label: 'Publish', status: 'cancelled' },
    { label: 'Configure IDE bridges', status: 'pending' },
  ],
  notices: [
    { level: 'warning', message: HOSTILE },
    { level: 'error', message: LONG_PATH },
  ],
};
const RESULT = {
  title: 'Build the project in this folder',
  message: HOSTILE,
  details: ['a line', LONG_PATH],
  facts: FACTS,
  next: `Open ${LONG_PATH}`,
};

/** Frozen props show at once when a component changes what it was given. */
function deepFreeze(value) {
  if (value && typeof value === 'object') Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
}

/** @param {() => any} load */
function componentSamples(load) {
  const all = {
    mascot: { state: 'working' },
    identityHeader: { version: '9.5.1', context: LONG_PATH, kern: 'idle' },
    brandBanner: {
      version: '9.5.1',
      tagline: 'Autonomous Anti-Hallucination Governance Layer',
      facts: FACTS,
      kern: 'idle',
    },
    panel: { title: HOSTILE, accessory: 'v9.5.1', content: HOSTILE, kern: 'thinking' },
    sectionHeading: { title: 'Core lifecycle', subtitle: HOSTILE },
    operationHeader: {
      title: `Build ${LONG_PATH}`,
      status: 'running',
      target: LONG_PATH,
      meta: FACTS,
    },
    segmentedProgress: { label: LONG_PATH, progress: PROGRESS },
    indeterminateProgress: { label: 'Indexing', progress: { current: 7, unit: 'files' } },
    stepIndicator: { steps: STEPS },
    currentOperation: {
      title: 'Compile',
      status: 'running',
      detail: HOSTILE,
      progress: PROGRESS,
      kern: 'working',
    },
    completionSummary: { status: 'completed', ...RESULT },
    installPanel: INSTALLATION,
    metricCards: {
      metrics: [
        { label: 'Specialists', value: 64 },
        { label: HOSTILE, value: 123456789 },
        { label: '日本語のテスト', value: 0 },
      ],
    },
    notePanel: {
      tone: 'success',
      title: HOSTILE,
      message: `Installed in ${LONG_PATH}`,
      facts: FACTS,
      commands: [
        { command: 'npx tribunal-kit status', about: 'Inspect workspace' },
        { command: HOSTILE, about: HOSTILE },
      ],
    },
    textBlock: { text: HOSTILE, isMuted: true },
    keyValue: { entries: FACTS },
    table: { columns: COLUMNS, rows: ROWS },
    logOutput: { entries: LOGS },
    successPanel: RESULT,
    warningPanel: RESULT,
    errorPanel: RESULT,
    completionPanel: { ...RESULT, kern: true },
    cancellationPanel: { ...RESULT, kern: true },
  };
  return Object.entries(all).map(([name, props]) => ({
    name,
    render: layoutOptions => {
      const components = load();
      return components[name](deepFreeze(props), components.createLayout(layoutOptions));
    },
  }));
}

module.exports = { componentSamples, LONG_PATH, HOSTILE };
