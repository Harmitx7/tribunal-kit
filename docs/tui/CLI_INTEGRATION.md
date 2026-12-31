# Commands in the Terminal

How the commands of the kit use [the components](COMPONENTS.md) and [KERN](KERN_ANIMATION.md).

```text
command            src/commands/*, bin/adapter-install.js
   |  says what it does: check, step, progress, warn, complete, fail
   v
CommandOperation   src/utils/operation.js       one operation, a child operation for each step
   v
ActivityTracker    src/activity                 the only source of the state
   v
OperationView      src/tui/operation-view.js    KERN while it runs, a result panel at the end
InstallView        src/tui/install-view.js      the screen of init and update
   v
components, LiveRegion, RenderScheduler
```

- A command never draws. It gets no component, no timer and no cursor code from here.
- The view never runs anything. It only gets events.
- Telling the tracker something never throws. A broken display or a rejected event cannot change
  the result, the error or the exit code of a command.

## Who sees what

| Where the output goes                                         | What appears                                                    |
| :------------------------------------------------------------ | :-------------------------------------------------------------- |
| A terminal                                                    | KERN moves while the command runs, then a panel with the result |
| A terminal with `NO_COLOR`, `FORCE_COLOR=0`, `REDUCED_MOTION` | The steps as lines of text, then the panel. No cursor codes     |
| A pipe or a file, CI, `TERM=dumb`, `--quiet`, `--json`        | The plain text of the command, exactly as before                |

The view needs stdout and stderr to be the same kind of terminal, and draws on stderr. So the
plain text is a contract that this layer does not touch, and stdout never gets anything from it.
`NODE_ENV=test` counts as "no terminal", as it did for the old spinner of System-1.

There are two exceptions to the plain text:

- With `CI` or `TERM=dumb`, but at a terminal, `system1 setup` used to redraw its spinner. It prints
  lines there now, like in a pipe.
- `init` lists the bridge files in a fixed order. Before, they came in the order in which their writes
  ended, which differed from run to run. The lines themselves are the same.

What a command prints while it works is the same everywhere, such as the files that it writes. `init` and
`update` are different: at a terminal their screen shows all of that, and they print no lines. The
panel replaces only the plain text of the result, and only after it was drawn. `complete()` and `fail()`
return whether that happened, and the command prints its plain text otherwise.

## Commands

| Command                             | Operation                              | Notes                                                     |
| :---------------------------------- | :------------------------------------- | :-------------------------------------------------------- |
| `init`                              | Install Tribunal Kit                   | Its own screen. The bar counts the bytes that are copied  |
| `init --force`, `update`            | Update Tribunal Kit                    | Its own screen. Changes, backup, and files that were kept |
| `init --dry-run`                    | Install Tribunal Kit (dry run)         | Says that nothing was written                             |
| `adapt`, `tk-adapt`                 | Configure CLI agents                   | One step for each agent. One that fails stops no other    |
| `sync`                              | Sync IDE bridge files                  | Files that are not changed are warnings                   |
| `system1 setup`, `update`, `repair` | Set up System-1                        | Five steps, and the same messages as before               |
| `system1 status`                    | None, it only reads                    | A panel, nothing moves                                    |
| `autopilot inspect`                 | The operation of the Autopilot service | JSON on stdout as before                                  |
| `uninstall`                         | Remove Tribunal Kit                    |                                                           |

The other commands stay as they are:

| Commands                                                      | Why                                                  |
| :------------------------------------------------------------ | :--------------------------------------------------- |
| `status`                                                      | Reads only, has its own panels, and can run in Rust  |
| `autopilot plan`, `context`, `impact-tier`, `dag-schedule`, … | Their output is read by programs                     |
| `cockpit`                                                     | A full screen of its own, refreshed by its own clock |
| `graph` and the other native commands                         | The Rust program prints, and it does not change here |
| `help`, `case`, `memory`, `learn`, `contract`, `validate`, …  | They end at once, so there is nothing to follow      |

There is no `config` command. `status` and `system1 status` are the commands that show settings.

### The screen of `init` and `update`

```text
 ╭──────────────────────────────────────────────────────────╮
 │ ◆ Installation complete                             100% │
 │                                                          │
 │ ▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌▌ │
 │ 11.6 / 11.6 MB                                      1.2s │
 │ ──────────────────────────────────────────────────────── │
 │ ✓ Check project                                     Done │
 │ ✓ Copy runtime                           871 files  Done │
 ╰──────────────────────────────────────────────────────────╯
```

- What it says is in `src/utils/install_screen.js`, how it looks in `src/tui/install-view.js`, and how it
  moves in [KERN and the Animation Engine](KERN_ANIMATION.md#the-screen-of-an-installation).
- Every number is measured: the bytes and files that were copied, and the bridge files that are there.
  Nothing is downloaded, so the step is called `Copy runtime`.
- The commands at the end start with `npx tribunal-kit` when the kit was started with `npx`, because then
  there is no `tk`.

## Events

A step of a command is a child operation, so its count starts at zero and its failure does not end
the command. The names are those of the activity layer; none was added.

| What happens           | Event                                                             | KERN       | Panel at the end                   |
| :--------------------- | :---------------------------------------------------------------- | :--------- | :--------------------------------- |
| The command starts     | `operation_started`                                               | `working`  | Title                              |
| It checks something    | `evidence_collecting` of a child                                  | `scanning` | A step                             |
| It compares something  | `analysis_in_progress` of a child                                 | `thinking` | A step                             |
| It works               | `operation_started`, `progress_updated` of a child                | `working`  | A step, with its count             |
| A step ends            | `operation_completed` of a child                                  | Unchanged  | The step is `completed`            |
| A step fails           | `validation_failed` of a child                                    | Unchanged  | The step is `failed`               |
| Something needs a look | `warning_detected`                                                | Unchanged  | The warning, and the title says so |
| It retries             | `retry_in_progress`                                               | `working`  | The step is `retrying`             |
| It waits for a person  | `human_approval_required`, `operation_blocked`                    | `warning`  | `WARNING`                          |
| It ends                | `operation_completed`                                             | `success`  | `COMPLETED`                        |
| It fails               | `validation_failed` while the status of the operation is `failed` | `error`    | `ERROR`                            |
| It is cancelled        | `operation_cancelled`                                             | `idle`     | `CANCELLED`                        |

`COMPLETED` says that the work is done. It never says that something was approved.

## Percentages

In `src/tui`, a percentage of counted work is rounded down. `percentOf(current, total)` in
`src/tui/progress-text.js` calculates it.

| Count   | Shown                       |
| :------ | :-------------------------- |
| 0/200   | 0%                          |
| 1/200   | 0%                          |
| 99/200  | 49%                         |
| 199/200 | 99%                         |
| 200/200 | 100%                        |
| 7/?     | No percentage: `7 … so far` |

Sizes follow the same rule: 11.59 of 11.6 MB is shown as `11.5 / 11.6 MB`.

So 100% means that everything is done. `renderProgressBar`, which gets a percentage and no count,
rounds to the nearest number, but shows 100% and a full bar only for 100.

Two places outside of `src/tui` round to the nearest number, so 199/200 is 100 there. Both are
read by programs, and stay as they are:

- `progress.percentage` of an activity event, which the MCP tool `tk_format_activity` returns.
  The views here calculate their own from the count.
- `zeroHallucinationIndex` in `tk cockpit --json`, and the bars of the cockpit that show the same
  number.

## Long paths

A path that does not fit loses folders from its start, never a part of the file name:

```text
C:\Users\someone\projects\shop\src\components\Checkout.test.tsx
...\src\components\Checkout.test.tsx
```

- As many folders as fit stay in front of the name.
- A name that alone is too wide loses its middle. Its start and its extension stay.
- Text around a path is wrapped as before. Links keep their start and are wrapped.

## Limits

- Below 8 columns a line can be too wide. There a path is cut like any other text.
- A call that blocks Node, such as `npm ci` in `system1 setup`, stops every animation. The view
  is paused for it, so the cursor is visible and Ctrl+C reaches the process at once.
- `sync`, `adapt` and `uninstall` work without a break, so KERN never moves there. They show their
  steps in the panel.
- An error that a command does not handle ends the program with the line `Fatal Error`, as before.
  KERN disappears first. `sync` also shows such an error in its panel.
- While KERN moves, Ctrl+C restores the terminal first. On Linux and macOS the signal then ends the
  process, as before. On Windows the exit code is 130, and was 0xC000013A before. See
  [How a command ends](TERMINAL_SUPPORT.md#how-a-command-ends).
- Autopilot never retries, so it never shows a retry.

## Adding a command

```js
const { startOperation } = require('../utils/operation');

const operation = startOperation('Build the index', { isQuiet: quiet });
try {
  operation.step('Reading files');
  await read(count => operation.progress(count, total, 'files')); // null for an unknown total
  const isShown = operation.complete(`${total} files are in the index.`, { Folder: folder });
  if (!isShown) log(`Index: ${total} files`);
} catch (error) {
  if (!operation.fail(error)) err(`Failed: ${error.message}`);
  process.exitCode = 1;
}
```

- End the operation before a question or another operation. Two of them cannot share a terminal.
- With `screen` an operation gets the screen of an installation. `plan()` names the steps to come,
  `present()` gives the numbers and commands for the end, and `await operation.settled()` waits until it is
  drawn. Without `screen` these do nothing.
- Call `completeStep()` when a step is done and what follows can fail for another reason. It can say what
  was done, such as `completeStep('871 files')`.
- Call `pause()` before work that blocks Node or writes to the terminal directly.
- With `printsSteps: false` the command prints its steps itself.
- `test/helpers/cli.js` runs a command in a real process at a fake terminal.
