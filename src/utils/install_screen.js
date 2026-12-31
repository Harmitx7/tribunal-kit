'use strict';

/** What the screen of `init` and `update` says. How it looks is up to src/tui/install-view.js. */

const TAGLINE = 'Engineering governance runtime';

/** The steps in their order. The commands use these names too, so that both are the same. */
const STEPS = Object.freeze({
  check: 'Check project',
  read: 'Read this version',
  compare: 'Compare installed files',
  backUp: 'Back up changed files',
  copyChanged: 'Copy changed files',
  copy: 'Copy runtime',
  count: 'Count files',
  manifest: 'Write integrity manifest',
  bridges: 'Configure IDE bridges',
  design: 'Add design templates',
});

const ENDING = [STEPS.manifest, STEPS.bridges, STEPS.design];
const PLANS = Object.freeze({
  install: [STEPS.check, STEPS.copy, ...ENDING],
  update: [STEPS.check, STEPS.read, STEPS.compare, STEPS.backUp, STEPS.copyChanged, ...ENDING],
  dryRun: [STEPS.check, STEPS.count],
});

const titlesOf = (running, name) => ({
  running,
  completed: `${name} complete`,
  warning: `${name} complete, with warnings`,
  failed: `${name} failed`,
  cancelled: `${name} cancelled`,
});

const TITLES = Object.freeze({
  install: titlesOf('Installing', 'Installation'),
  update: titlesOf('Updating', 'Update'),
  dryRun: titlesOf('Dry run', 'Dry run'),
});

/**
 * @param {'install' | 'update' | 'dryRun'} kind
 * @param {string} version
 * @returns {import('../tui/install-view').Screen}
 */
function describeScreen(kind, version) {
  return {
    version,
    context: 'Local workspace',
    tagline: TAGLINE,
    titles: TITLES[kind],
    steps: PLANS[kind],
    ready: kind === 'dryRun' ? 'Nothing was written.' : 'Ready to engineer.',
  };
}

/** npx leaves no `tk` behind, so what it tells people to type has to start with npx as well. */
function commandName(env = process.env) {
  return env.npm_command === 'exec' ? 'npx tribunal-kit' : 'tk';
}

/** @returns {{ command: string, about: string }[]} */
function nextCommands(env) {
  const name = commandName(env);
  return [
    { command: `${name} status`, about: 'Inspect workspace' },
    { command: `${name} sync`, about: 'Refresh IDE bridges' },
    { command: `${name} --help`, about: 'Explore commands' },
  ];
}

/** For a project that has the kit already. */
function existingCommands(env) {
  const name = commandName(env);
  return [
    { command: `${name} init --force`, about: 'Refresh or update it' },
    { command: `${name} status`, about: 'Inspect workspace' },
  ];
}

const count = (number, one, many = `${one}s`) => `${number} ${number === 1 ? one : many}`;

/** Files of the user are never replaced, so an update keeps most of them. */
function describeFiles(created, kept) {
  if (kept <= 0) return count(created, 'file');
  return created > 0 ? `${created} new, ${kept} kept` : `${kept} kept`;
}

/** @param {{ added: string[], changed: string[], removed: string[] }} diff */
function describeChanges({ added, changed, removed }) {
  if (added.length + changed.length + removed.length === 0) return 'None, it was up to date';
  return `${added.length} added, ${changed.length} changed, ${removed.length} removed`;
}

module.exports = {
  PLANS,
  STEPS,
  commandName,
  count,
  describeChanges,
  describeFiles,
  describeScreen,
  existingCommands,
  nextCommands,
};
