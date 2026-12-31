'use strict';

const { hasViewer } = require('../utils/operation');

async function cmdAutopilot(argv = process.argv) {
  const { createAutopilotService } = require('../autopilot/service');
  const [action, task, ...targets] = argv.slice(3);
  if (!['plan', 'inspect'].includes(action) || !task) {
    throw new Error('Usage: tk autopilot plan|inspect "outcome" [repository-relative targets]');
  }
  // On stderr, because stdout is JSON that programs read.
  const view = action === 'inspect' && hasViewer() ? createView() : null;
  const service = createAutopilotService({
    root: process.cwd(),
    onEvent: view && ((event, status) => view.handleEvent(event, status)),
  });
  const plan = service.plan({ task, targets });
  let result = null;
  try {
    if (action === 'inspect' && plan.planId) {
      result = await service.execute({ planId: plan.planId });
    }
  } finally {
    if (view) view.dispose();
  }
  console.log(JSON.stringify({ plan, ...(result && { result }) }));
  return { plan, ...(result && { result }) };
}

/** Shows the run from the events of the service, which has an operation of its own. */
function createView() {
  const { OperationView } = require('../tui/operation-view');
  return new OperationView();
}

module.exports = { cmdAutopilot };
