# KERN and the Animation Engine

KERN shows what an operation is really doing. It follows the events of the existing activity
layer (`src/activity`), never invents work or progress, and adds no delays.

| File                      | Responsibility                                                        |
| :------------------------ | :-------------------------------------------------------------------- |
| `src/tui/kern.js`         | The drawing, its frames, and the state machine. No timers, no output. |
| `src/tui/scheduler.js`    | The only animation timer in the process.                              |
| `src/tui/live-region.js`  | Redrawing in place, the cursor, and restoring the terminal.           |
| `src/tui/kern-view.js`    | Connects the three to the events of an `ActivityTracker`.             |
| `src/tui/capabilities.js` | Decides whether this terminal can animate (`canAnimate`).             |
| `src/tui/motion.js`       | Easing curves, springs and keyframes, as functions of time.           |
| `src/tui/pixels.js`       | Turns rows of pixels into half blocks, two pixels in each character.  |
| `src/tui/install-view.js` | The screen of `init` and `update`, see below.                         |

## States

| State      | Meaning                                           | Moves |
| :--------- | :------------------------------------------------ | :---- |
| `idle`     | No active operation                               | No    |
| `scanning` | Checking prerequisites or reading the environment | Yes   |
| `thinking` | Processing without measurable progress            | Yes   |
| `working`  | Executing                                         | Yes   |
| `success`  | Completed                                         | No    |
| `warning`  | Completed with a warning, or needs attention      | No    |
| `error`    | Failed                                            | No    |

## Events

| Existing event                                                                         | KERN state                                                      |
| :------------------------------------------------------------------------------------- | :-------------------------------------------------------------- |
| `operation_started`                                                                    | `working`                                                       |
| `evidence_collecting`                                                                  | `scanning`                                                      |
| `analysis_started`, `analysis_in_progress`                                             | `thinking`                                                      |
| `tool_execution_started`, `tool_executing`, `tests_running`                            | `working`                                                       |
| `progress_updated`, `progress_batch`, `retry_started`, `retry_in_progress`             | `working`                                                       |
| `approval_required`, `human_approval_required`, `operation_blocked`, `stall_suspected` | `warning`                                                       |
| `warning_detected`                                                                     | Unchanged while work runs, and remembered for the end           |
| `validation_failed`                                                                    | `error`, and final only when the operation's status is `failed` |
| `operation_completed`                                                                  | `success`, or `warning` when a warning was seen                 |
| `operation_cancelled`                                                                  | `idle`                                                          |
| `agent_activated`, `skill_activated`, `evidence_collected`, `validation_passed`        | Unchanged                                                       |

- An operation goes only through the states that its events name.
- A finished operation stays finished. Late events are ignored; only a retry of a failed
  operation, or the start of another operation, begins again.
- A child operation can change what KERN is doing, but cannot complete, fail or cancel the
  operation that KERN follows.
- `validation_failed` does not say whether the operation goes on. The tracker's status does.
- There is no event for a prerequisite check. `collectingEvidence()` is the one to use for it.
- Nothing emits a `waiting` event, so there is no state for it.

## Using it

```js
const { followOperation } = require('./src/tui');

const view = followOperation(tracker); // before tracker.start()
try {
  // The work reports to the tracker, and knows nothing about KERN.
} finally {
  view.dispose();
}
```

- `followOperation` keeps the `onEvent` listener that the tracker has, and gives it back.
- `view.pause()` gives the terminal away, for a program that writes to it directly. Node does not
  see the output of a child process with `stdio: 'inherit'`. `view.resume()` takes it back.
- Commands do not call this themselves. They use `startOperation`, which also shows the result in
  a panel, see [Commands in the Terminal](CLI_INTEGRATION.md).
- A consumer without a tracker can pass events to `new KernView().handleEvent(event, status)`.
  Without the status, a failure is shown as a failed check.
- `renderKern({ state })` returns a still picture, in any terminal.

## Drawing

- KERN is a robot of 13 by 13 pixels in the accent colour. Its face is a hole with two eyes, so it needs
  no background and looks the same without colour. It takes steps only while it works, and its eyes
  tell the state.
- One timer for everything. KERN alone needs 10 frames a second. The screen of an installation uses 30
  while something glides, and 12 while it does not. Requests in between become one drawing.
- The timer exists only while something moves, and does not keep the process alive.
- Drawing takes at most a fifth of the time. On a slow terminal there are fewer frames, at least two a
  second, and the work goes on. One drawing that took long does not hold up the next ones.
- What a frame shows depends on the events and on the time, never on the number of frames. The same
  events at the same times give the same bytes.
- Only lines that changed are written. A picture that stands still costs nothing.
- The end of an operation is written at once, because the process may be over by the next frame. The
  screen of an installation is the only exception.
- The picture goes to stderr. Below 40 columns or 10 rows KERN is one line.
- A command that blocks the event loop, such as `execFileSync`, also stops the animation.

There is no animation in a pipe, in CI, in a dumb terminal, or with `NO_COLOR`, `FORCE_COLOR=0`
or `REDUCED_MOTION=1`. Then each step is one line of text, without cursor codes.
[Terminal Support](TERMINAL_SUPPORT.md) has the exact rules.

The picture is drawn with line wrapping off, so a line that a terminal shows wider than expected is
cut and does not take a second row. Everything that stays on the screen is written with wrapping on.

## The screen of an installation

`init` and `update` have a screen of their own: KERN with the name of the kit, a panel with the bar and
the steps, and at the end the numbers and the next commands. `InstallView` draws it from the same events.

| What moves          | How                                                                                              |
| :------------------ | :----------------------------------------------------------------------------------------------- |
| The bar             | A spring without overshoot follows the count, because the bar must not show more than was done   |
| A step that is done | Its symbol is bright at first, for 240 ms                                                        |
| The name            | A light goes over it every 3.2 s. Only with truecolor, as fewer colours would show steps         |
| The end             | The cards appear after each other and count up, then the last panel and its commands, one by one |
| An error            | The frames are bright twice within 420 ms                                                        |

- The work never waits for a picture. Only the end takes time: 900 ms, or 420 ms after a failure or a
  cancellation. `view.settled` is a promise for a command that writes to the terminal afterwards.
- A program that ends before that leaves the finished screen, also after Ctrl+C.
- No key skips the end. The view does not read the keyboard, so what is typed ahead reaches the question
  that follows, and cannot answer it by accident.
- In a window that is too low, the upper part is written for good and the rest is drawn below it. When
  even that has no room, the end appears at once.
- The percentage is that of the first step with a known total, and stays below 100 until everything is
  done. When a later step fails there is no percentage.
- Without animation there is the name, one line for each step, and then the panels.

Durations, curves and springs are in `MOTION` in `src/tui/tokens.js`.

## Restoring the terminal

While a picture is there, the live region watches `write` of stdout and stderr, so that log lines
stay above it, and listens for `exit`, `SIGINT`, `SIGTERM` and, outside of Windows, `SIGTSTP`
(Ctrl+Z). All of that is removed when it closes. There is one open region at most; a second one draws
nothing until the first is closed.

An error while drawing or erasing closes the region, and nothing else: what others write arrives, and
the command goes on.

| Ending                              | What happens                                                                                      |
| :---------------------------------- | :------------------------------------------------------------------------------------------------ |
| Success, failure, cancellation      | The last picture stays, and the cursor is visible                                                 |
| Any of these while an end is drawn  | The finished end stays, once and complete                                                         |
| `process.exit`, normal end          | `exit` restores the terminal                                                                      |
| Uncaught error, unhandled rejection | The same. Node or the program reports the error as before                                         |
| `SIGINT`, `SIGTERM`                 | Restored first. Then the handlers of the program decide; without any, the signal ends the process |
| `SIGTSTP`                           | Restored before the process stops, and drawn again when it goes on                                |

On Windows a process cannot end by a signal, so the exit code is 130 or 143 there.
[Terminal Support](TERMINAL_SUPPORT.md#how-a-command-ends) lists every ending and its exit code.

Limits:

- Nothing runs after `kill -9`, `taskkill /F`, or a crash of Node itself. The cursor can stay
  hidden then.
- On Windows a program cannot send `SIGTERM` to another one: `process.kill()` ends it at once,
  without cleanup. Ctrl+C is delivered as `SIGINT`.
- A signal waits while the event loop is blocked.
- The region cannot see half a line that was printed before it opened. End the line first.
- When a window gets narrower, some terminals wrap the old picture before Node hears about it. A
  part of it can then stay on the screen. The region does not erase more lines than it drew,
  because the others are not its own.
