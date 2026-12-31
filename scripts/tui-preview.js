#!/usr/bin/env node
/**
 * tui-preview.js — Shows every component of src/tui/components in this terminal.
 *
 * The data is fixed and labelled as an example. Nothing is running, so nothing moves.
 *
 *   node scripts/tui-preview.js
 *   node scripts/tui-preview.js --width 40 --only panels,tables
 *   node scripts/tui-preview.js --ascii --no-color
 */

'use strict';

const { parseArgs } = require('util');

const HELP = `Shows the components of the terminal interface, with example data.

Usage: node scripts/tui-preview.js [options]

  --width <columns>   Draw for this width instead of the terminal's
  --mode <mode>       compact, standard or expanded. By default, by the width
  --ascii             Use ASCII characters only
  --unicode           Use Unicode even if the terminal does not announce it
  --no-color          Draw without colour, like NO_COLOR=1
  --only <parts>      Show only these parts, separated by commas
  --help              Show this text
`;

const OPTIONS = {
  width: { type: 'string' },
  mode: { type: 'string' },
  ascii: { type: 'boolean' },
  unicode: { type: 'boolean' },
  'no-color': { type: 'boolean' },
  only: { type: 'string' },
  help: { type: 'boolean' },
};

const VERSION = require('../package.json').version;
const LONG_PATH = 'packages/web/src/features/checkout/components/PaymentMethodSelector.test.jsx';

const FACTS = [
  ['Duration', '4.2 s'],
  ['Files', '40'],
  ['Output', 'dist/index.js'],
  { label: 'Report', value: 'reports/build.json', isDetail: true },
];

const STEPS = [
  { label: 'Read the sources', status: 'completed', detail: '40 files' },
  { label: 'Compile', status: 'running', detail: LONG_PATH },
  { label: 'Run the tests', status: 'pending', detail: '12 suites' },
];

const INSTALLATION = {
  running: {
    title: 'Installing',
    status: 'running',
    progress: { share: 0.45, percent: 45, caption: '5.2 / 11.6 MB' },
    time: '0.5s',
    steps: [
      { label: 'Check project', status: 'completed' },
      { label: 'Copy runtime', status: 'running' },
      { label: 'Configure IDE bridges', status: 'pending' },
    ],
  },
  completed: {
    title: 'Installation complete',
    status: 'completed',
    progress: { share: 1, percent: 100, caption: '11.6 / 11.6 MB' },
    time: '1.1s',
    steps: [
      { label: 'Check project', status: 'completed' },
      { label: 'Copy runtime', status: 'completed', detail: '40 files' },
      { label: 'Configure IDE bridges', status: 'completed', detail: '8 files' },
    ],
  },
  metrics: [
    { label: 'Specialists', value: 64 },
    { label: 'Skills', value: 403 },
    { label: 'IDE bridges', value: 8 },
  ],
  ready: {
    tone: 'success',
    title: 'Ready to engineer.',
    message: 'The kit is installed.',
    commands: [
      { command: 'tk status', about: 'Inspect workspace' },
      { command: 'tk --help', about: 'Explore commands' },
    ],
  },
  error: {
    tone: 'error',
    title: 'ENOSPC: no space left on device, write',
    message: 'Next: Free some space, then try again',
  },
};

const COLUMNS = [
  { key: 'file', label: 'File' },
  { key: 'result', label: 'Result' },
  { key: 'lines', label: 'Lines', align: 'right' },
  { key: 'note', label: 'Note', shorten: 'wrap' },
  { key: 'owner', label: 'Owner', isDetail: true },
];

const PASSED = { text: 'passed', tone: 'success' };

const ROWS = [
  { file: 'src/index.js', result: PASSED, lines: 120, note: 'No findings', owner: 'core' },
  {
    file: LONG_PATH,
    result: { text: 'failed', tone: 'error' },
    lines: 1840,
    note: 'Two tests need a payment provider, and none is configured on this machine',
    owner: 'web',
  },
  { file: 'docs/日本語/はじめに.md', result: PASSED, lines: 64, owner: 'docs' },
];

const LOGS = [
  { level: 'info', message: 'Read the configuration', time: '10:02:11', source: 'config' },
  { level: 'debug', message: 'Cache is empty', time: '10:02:11', source: 'cache' },
  {
    level: 'success',
    message: 'Compiled',
    time: '10:02:14',
    source: 'build',
    fields: { files: 40, target: 'es2022' },
  },
  { level: 'warning', message: `Unused import in ${LONG_PATH}`, time: '10:02:14', source: 'lint' },
  {
    level: 'error',
    message: 'TypeError: provider is undefined\n    at charge (payment.js:31:9)\n    at main',
    time: '10:02:15',
    source: 'test',
  },
];

const TEXT = `A block keeps its lines and its indentation, and wraps what is too long for the terminal.

    const first = 'indented code stays indented';
  - 日本語 and emoji 🚀 take two columns each`;

/** The parts of the preview: what they are, and how they are drawn. */
function describeParts(ui) {
  const { KERN_STATES } = require('../src/tui/kern');
  const { STATUSES } = require('../src/activity/types');

  /** Puts blocks of one width beside each other, as many as fit. */
  const flow = (blocks, layout, space = []) => {
    const width = Math.max(...blocks.flat().map(ui.textWidth));
    const perRow = Math.max(1, Math.floor((layout.width + 2) / (width + 2)));
    const rows = [];
    for (let start = 0; start < blocks.length; start += perRow) {
      const row = blocks
        .slice(start, start + perRow)
        .map(lines => lines.map(line => line + ' '.repeat(width - ui.textWidth(line))));
      if (rows.length) rows.push(...space);
      rows.push(...row.reduce((left, right) => ui.beside(left, right)));
    }
    return rows.map(line => line.trimEnd());
  };

  const kern = (state, size, layout) => {
    const picture = ui.mascot({ state, size }, layout);
    if (picture.length < 2) return [`${picture[0] || ''} ${state}`.trim()];
    const space = Math.floor((ui.textWidth(picture[0]) - state.length) / 2);
    return [...picture, ' '.repeat(space) + state];
  };

  const result = {
    title: 'Build the project',
    facts: FACTS,
    kern: true,
  };

  const panels = {
    successPanel: { ...result, message: 'All 40 files were compiled.' },
    warningPanel: {
      ...result,
      message: 'The project was built, but two dependencies are out of date.',
      details: ['left-pad  1.1.0', 'request   2.88.2'],
      next: 'Update them before the next release',
    },
    errorPanel: {
      ...result,
      message: `Cannot read ${LONG_PATH}`,
      details: 'Error: EACCES: permission denied\n    at open (node:fs:601:3)',
      next: 'Check who may read the file',
    },
    completionPanel: { ...result, message: 'Every step has ended.' },
    cancellationPanel: {
      ...result,
      message: 'Stopped before the tests. Files that were written are kept.',
      next: 'Run the command again to continue',
    },
  };

  return {
    brand: {
      title: 'Branding',
      render: layout => [
        ui.brandBanner(
          { version: VERSION, tagline: 'Governance for AI agents', facts: FACTS, kern: 'idle' },
          layout,
        ),
        ui.identityHeader({ version: VERSION, context: 'C:/projects/shop' }, layout),
        [ui.wordmark()],
      ],
    },
    kern: {
      title: 'KERN in its seven states',
      render: layout =>
        (layout.isCompact ? ['compact'] : ['full', 'compact']).map(size =>
          flow(
            Object.values(KERN_STATES).map(state => kern(state, size, layout)),
            layout,
            [''],
          ),
        ),
    },
    panels: {
      title: 'Panels',
      render: layout => [
        ui.panel(
          {
            title: 'Project',
            accessory: `v${VERSION}`,
            content: inner => ui.keyValue({ entries: FACTS }, inner),
          },
          layout,
        ),
        ...Object.entries(panels).map(([name, props]) => ui[name](props, layout)),
      ],
    },
    badges: {
      title: 'Badges',
      render: layout => [
        flow(
          ['success', 'warning', 'error', 'info', 'neutral'].map(tone => [
            ui.badge({ tone }, layout),
          ]),
          layout,
        ),
        flow(
          Object.values(STATUSES).map(status => [ui.statusBadge({ status }, layout)]),
          layout,
        ),
      ],
    },
    progress: {
      title: 'Progress with a known total',
      render: layout => [
        [0, 12, 39, 40].flatMap(current =>
          ui.segmentedProgress(
            { label: 'Build', progress: { current, total: 40, unit: 'files' } },
            layout,
          ),
        ),
      ],
    },
    indeterminate: {
      title: 'Progress without a total',
      subtitle: 'the last bar is one frame of the animation',
      render: layout => [
        [
          ...ui.indeterminateProgress(
            { label: 'Index', progress: { current: 7, unit: 'files' } },
            layout,
          ),
          ...ui.indeterminateProgress({ label: 'Fetch' }, layout),
          ...ui.indeterminateProgress({ label: 'Fetch', tick: 3 }, { ...layout, canAnimate: true }),
        ],
      ],
    },
    steps: {
      title: 'Steps and the current operation',
      render: layout => [
        ui.operationHeader(
          { title: 'Build', status: 'running', target: LONG_PATH, meta: [['Attempt', '1 of 3']] },
          layout,
        ),
        ui.stepIndicator({ steps: STEPS }, layout),
        ui.currentOperation(
          {
            title: 'Compile',
            detail: 'src/index.js',
            progress: { current: 12, total: 40, unit: 'files' },
            kern: 'working',
          },
          layout,
        ),
      ],
    },
    tables: {
      title: 'Tables',
      render: layout => [
        ui.table({ columns: COLUMNS, rows: ROWS }, layout),
        ui.table({ columns: COLUMNS.slice(0, 3), empty: 'No files were changed' }, layout),
      ],
    },
    logs: {
      title: 'Logs and text',
      render: layout => [
        ui.logOutput({ entries: LOGS }, layout),
        ui.textBlock({ text: TEXT }, layout),
      ],
    },
    summaries: {
      title: 'Summaries',
      render: layout => [
        ui.completionSummary(
          { title: 'Build the project', status: 'completed', facts: FACTS },
          layout,
        ),
        ui.completionSummary(
          {
            title: 'Build the project',
            status: 'cancelled',
            message: 'Stopped before the tests.',
            next: 'Run the command again to continue',
          },
          layout,
        ),
      ],
    },
    installation: {
      title: 'The screen of an installation',
      subtitle: 'while it runs, and at the end',
      render: layout => [
        ui.installPanel(INSTALLATION.running, layout),
        ui.installPanel(INSTALLATION.completed, layout),
        ui.metricCards({ metrics: INSTALLATION.metrics }, layout),
        ui.notePanel(INSTALLATION.ready, layout),
        ui.notePanel(INSTALLATION.error, layout),
      ],
    },
    layouts: {
      title: 'The same content in the three modes',
      render: layout =>
        ['compact', 'standard', 'expanded'].map(mode => {
          const room = ui.createLayout({
            width: mode === 'compact' ? Math.min(layout.width, 40) : layout.width,
            unicode: layout.unicode,
            mode,
          });
          return ui.panel(
            {
              title: mode,
              accessory: `${room.width} columns`,
              content: inner =>
                ui.stack(
                  [
                    ui.stepIndicator({ steps: STEPS }, inner),
                    ui.table({ columns: COLUMNS, rows: ROWS.slice(0, 1) }, inner),
                  ],
                  inner,
                ),
            },
            room,
          );
        }),
    },
  };
}

function readArguments(argv) {
  const { values } = parseArgs({ args: argv, options: OPTIONS });
  const width = values.width === undefined ? undefined : Number(values.width);
  if (width !== undefined && !(Number.isInteger(width) && width > 0)) {
    throw new Error(`--width needs a number of columns, not ${values.width}`);
  }
  return { ...values, width, only: values.only && values.only.split(',') };
}

function main(argv) {
  const options = readArguments(argv);
  if (options.help) return HELP;

  // Colour is decided when the interface is loaded.
  if (options['no-color']) process.env.NO_COLOR = '1';
  const { visibleWidth } = require('../src/tui/theme');
  const ui = { ...require('../src/tui').components, textWidth: visibleWidth };

  const parts = describeParts(ui);
  const names = options.only || Object.keys(parts);
  const unknown = names.find(name => !Object.keys(parts).includes(name));
  if (unknown !== undefined) {
    throw new Error(`Unknown part: ${unknown}. Parts: ${Object.keys(parts).join(', ')}`);
  }

  const layout = ui.createLayout({
    width: options.width,
    mode: options.mode,
    unicode: options.ascii ? false : options.unicode,
  });
  const about = ui.textBlock(
    {
      text: `Preview with example data. Nothing is running.\n${layout.width} columns, ${layout.mode} mode, ${layout.unicode ? 'Unicode' : 'ASCII'}`,
      isMuted: true,
    },
    layout,
  );
  const blocks = names.map(name => {
    const { title, subtitle, render } = parts[name];
    return [
      ...ui.sectionHeading({ title, subtitle }, layout),
      '',
      ...ui.stack(render(layout), { ...layout, isCompact: false }),
    ];
  });
  return `${[about, ...blocks].map(block => block.join('\n')).join('\n\n')}\n`;
}

try {
  process.stdout.write(main(process.argv.slice(2)));
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
