# Terminal Components

`src/tui/components` holds the building blocks of the terminal interface. A component is a pure
function: it gets content and a layout, and returns text. It prints nothing, keeps no time and
does not touch the cursor, so the caller decides where the lines go.

[Commands in the Terminal](CLI_INTEGRATION.md) describes which commands use them, and how.
`renderPanel`, `renderProgressBar` and `renderBanner` in `src/tui` print directly and stay as they
are for the commands that call them.

```js
const { components } = require('./src/tui');
const { createLayout, completionPanel } = components;

const lines = completionPanel(
  { title: 'Build', message: 'All files were compiled.', facts: [['Duration', '4.2 s']] },
  createLayout(),
);
console.log(lines.join('\n'));
```

To see all of them, run `node scripts/tui-preview.js`. See [Preview](#preview).

## Conventions

- Every component has the form `component(props, layout)`. Without a layout it uses
  `createLayout()`, which describes the current terminal.
- Blocks return `string[]`, one entry for each line, without line breaks. `wordmark`, `badge` and
  `statusBadge` return one string.
- No line is wider than `layout.width`, from 8 columns up. Lines have no outer indent.
- The same input gives the same lines. Props are not changed.
- A name that does not exist (mode, tone, status, KERN state) throws a `TypeError`, and a width
  that is not a positive integer throws a `RangeError`. Text never throws, whatever it
  contains. An `Error` is shown as its name and message. Any other object is shown as JSON, so
  it must be possible to write it as JSON.
- Escape sequences and control characters are removed from all content, and known kinds of
  secrets are redacted. There is no limit for the length of a text.
- Colour is decided when the modules are loaded, by `NO_COLOR`, `FORCE_COLOR` and the terminal.
  Without colour the text is the same. Every status has a symbol and a word.

### Content

`panel` and the `details` of a result take content in three forms:

| Form                   | What happens                                                              |
| :--------------------- | :------------------------------------------------------------------------ |
| `string`               | Plain text. It is wrapped, keeps its indentation, and loses its colours.  |
| `string[]`             | Finished lines. They keep their colours, and are shortened when too long. |
| `(layout) => string[]` | Another component. It gets the layout of the room that is left inside.    |

Text that must fit on one line is shortened with `...`. It keeps its start.

A path keeps the name of its file, and loses folders from its start: `...\components\Login.jsx`.
In a panel and in facts that also happens where text would be wrapped. `textBlock`, `table`,
`logOutput`, and `keyValue` with `isLossless`, wrap a long path after a folder and lose nothing.
[Long paths](CLI_INTEGRATION.md#long-paths) has the details.

## Layout

`createLayout({ width, mode, unicode, canAnimate })` returns a frozen description of the room.
All options are optional:

| Property     | Default                                                                      |
| :----------- | :--------------------------------------------------------------------------- |
| `width`      | The terminal without its last column, where some terminals wrap              |
| `mode`       | By the width of the terminal, see below                                      |
| `unicode`    | What the terminal announces                                                  |
| `canAnimate` | `false` with `REDUCED_MOTION`, without colour, without a terminal, and in CI |

| Mode       | Columns   | Behaviour                                                                     |
| :--------- | :-------- | :---------------------------------------------------------------------------- |
| `compact`  | below 60  | No frames and no blank lines. The essential information, wrapped.             |
| `standard` | 60 to 109 | Frames, blank lines between blocks, at most 100 columns.                      |
| `expanded` | from 110  | The full width, two columns of facts, and everything that is marked as detail |

What the modes change:

| Component                     | Compact                         | Standard                     | Expanded                |
| :---------------------------- | :------------------------------ | :--------------------------- | :---------------------- |
| `brandBanner`                 | The identity header             | Large name, version          | Also the facts          |
| `identityHeader`              | Name and version                | Also the context             | Also the context        |
| `mascot`                      | One line                        | Seven lines                  | Seven lines             |
| `panel` and the result panels | Title with the content below    | Frame                        | Frame                   |
| `sectionHeading`              | Subtitle below                  | Line up to the subtitle      | As standard             |
| `operationHeader`             | Title, status, target           | Title, status, target        | Also `meta`             |
| `stepIndicator`               | One line for the current step   | All steps, details if active | All details             |
| `currentOperation`            | Detail on one line              | Detail wrapped               | Detail wrapped          |
| `table`                       | Records when columns do not fit | Columns are made narrower    | Also `isDetail` columns |
| `keyValue`                    | One column                      | One column                   | Two columns, `isDetail` |
| `logOutput`                   | Level and message               | Also time and fields         | Also the source         |

Helpers for putting blocks together:

| Function                       | Result                                                                   |
| :----------------------------- | :----------------------------------------------------------------------- |
| `inset(layout, columns)`       | A layout that is narrower by some columns, in the same mode              |
| `stack(blocks, layout)`        | Blocks under each other, with a blank line between them (not in compact) |
| `beside(left, right, gutter?)` | Two blocks next to each other                                            |
| `indent(lines, columns?)`      | Lines moved to the right                                                 |

## Components

`?` marks what can be left out.

### Brand

| Component        | Props                                                 |
| :--------------- | :---------------------------------------------------- |
| `wordmark`       | None. The name on one line                            |
| `identityHeader` | `version?, context?, kern?`                           |
| `brandBanner`    | `version?, context?, tagline?, facts?, kern?, light?` |
| `mascot`         | `state, tick?, size?` (`full`, `compact`)             |

The components know only the name of the kit. Version, tagline and facts come from the caller.

### Structure

| Component         | Props                                                     |
| :---------------- | :-------------------------------------------------------- |
| `panel`           | `title?, accessory?, tone?, content?, kern?`              |
| `sectionHeading`  | `title, subtitle?`                                        |
| `operationHeader` | `title, status?, target?, meta?` (`[label, value]` pairs) |

### Status

| Component     | Props            | Values                                              |
| :------------ | :--------------- | :-------------------------------------------------- |
| `badge`       | `tone, label?`   | `success`, `warning`, `error`, `info`, `neutral`    |
| `statusBadge` | `status, label?` | The ten statuses of the activity layer (`STATUSES`) |

### Progress

| Component               | Props                                                                 |
| :---------------------- | :-------------------------------------------------------------------- |
| `segmentedProgress`     | `label?, progress?, labelWidth?, tick?`                               |
| `indeterminateProgress` | `label?, progress?, labelWidth?, tick?`                               |
| `stepIndicator`         | `steps`: `{ label, status, detail? }[]`                               |
| `currentOperation`      | `title, status?, detail?, progress?, tick?, kern?`                    |
| `describeProgress`      | The progress itself. Returns the text, such as `12 of 40 files (30%)` |

`progress` has the form that the activity layer uses: `{ current, total, unit, isAuthoritative }`.

- A bar is filled only when the total is known. A total that is missing, zero, smaller than the
  count, or marked with `isAuthoritative: false` is unknown. Then there is a count and no
  percentage: `7 files so far`. With `{ isOver: true }` `describeProgress` leaves out "so far".
- The percentage and the bar are rounded down, so 100% means that everything is done.
- `indeterminateProgress` shows only the count, even if there is a total.
- A `percentage` that is passed in is ignored. It is calculated from the count and the total.

### Information

| Component   | Props                                                                              |
| :---------- | :--------------------------------------------------------------------------------- |
| `textBlock` | `text, isMuted?`                                                                   |
| `keyValue`  | `entries`: `[label, value]` or `{ label, value, tone?, isDetail? }`, `isLossless?` |
| `table`     | `columns, rows?, empty?`                                                           |
| `logOutput` | `entries`: `{ level, message, time?, source?, fields? }[]`                         |

A column is `{ key, label?, align?, shorten?, isDetail? }`. `align` is `left` or `right`. With
`shorten: 'wrap'` a long cell continues on the next line, and with `shorten: 'start'` it always
loses its start. Rows are objects, or arrays in the order of the columns. A cell can be
`{ text, tone }` to have a colour. A missing value is shown as `-`.

Log levels are `debug`, `info`, `success`, `warning` and `error`. Any other word is shown as it
is. An entry without a time has none: nothing is added.

### Installation

| Component      | Props                                                                         |
| :------------- | :---------------------------------------------------------------------------- |
| `installPanel` | `title, status, progress?, time?, steps?, notices?, spinner?, shown?, pulse?` |
| `metricCards`  | `metrics`: `{ label, value }[]`, `motion?`                                    |
| `notePanel`    | `tone, title, message?, facts?, commands?, shown?, pulse?, rows?`             |

- `status` is `running`, `completed`, `warning`, `failed` or `cancelled`, and `tone` is `success`, `error` or
  `neutral`. A step is `{ label, status, detail? }`, a command `{ command, about }`.
- `progress` is `{ share, percent, caption, runner? }`. `share` is what the bar shows, `percent` what was
  really done. They differ while the bar glides.
- `shown`, `pulse`, `motion` and `rows` are numbers between 0 and 1 for one moment of a movement. Without them a
  component looks as it does at the end. They change colours, never the place of anything.
- These have a frame from 44 columns, in every mode. Below that they have none, and the cards are lines.

### Results

| Component           | Says                                  | KERN                   |
| :------------------ | :------------------------------------ | :--------------------- |
| `successPanel`      | SUCCESS                               | `success`              |
| `warningPanel`      | WARNING                               | `warning`              |
| `errorPanel`        | ERROR                                 | `error`                |
| `completionPanel`   | COMPLETED, or COMPLETED WITH WARNINGS | `success` or `warning` |
| `cancellationPanel` | CANCELLED                             | `idle`                 |
| `completionSummary` | The same without a frame, by `status` | None                   |

All of them take `title, message?, details?, facts?, next?`. The panels also take `kern?`, where
`true` picks the state in the table. `completionPanel` takes `hasWarnings?`. `completionSummary`
needs a `status`: `completed`, `warning`, `failed` or `cancelled`.

## KERN and animation

`mascot` returns the lines of `renderKern` unchanged, so [the engine](KERN_ANIMATION.md) decides
what KERN looks like. In other components `kern` is a state, or `{ state, tick }`. KERN is left
out when fewer than 16 columns would remain for the text. In the compact mode it stands before the
title, so a panel without a title has no KERN there.

A component never moves by itself. To animate, a client of the shared scheduler passes the `tick`
that it gets, and gives the lines to a `LiveRegion`:

```js
const { getScheduler, LiveRegion, components } = require('./src/tui');

const region = new LiveRegion({ stream: process.stderr });
const client = {
  isAnimated: () => !region.isDisposed,
  render: tick =>
    region.render(
      components.currentOperation({
        title: 'Index',
        progress,
        tick,
        kern: { state: 'working', tick },
      }),
      { isMoving: true },
    ),
};
getScheduler().add(client);
```

`tick` has no effect when `layout.canAnimate` is false. For an operation that reports to an
`ActivityTracker`, `followOperation` does all of this already.

## Preview

```sh
node scripts/tui-preview.js                             # this terminal
node scripts/tui-preview.js --width 40                  # another width: 40, 59, 80, 130 …
node scripts/tui-preview.js --mode expanded             # another mode
node scripts/tui-preview.js --ascii --no-color          # the plainest terminal
node scripts/tui-preview.js --only panels,tables        # some parts
```

The data is fixed and labelled as an example. Nothing is running, so nothing moves. The parts are
`brand`, `kern`, `panels`, `badges`, `progress`, `indeterminate`, `steps`, `tables`, `logs`,
`summaries`, `installation` and `layouts`.

`panel` and the result panels have their title inside the frame, with a line below it. The frame of a success
has the accent colour, and other results have the colour of their status.

## Limits

- Widths follow the rules of `src/tui/text.js`. A terminal that draws a joined emoji such as a
  family as several emoji shows that line wider than it was measured.
- Below 8 columns a line can be too wide.
- A coloured line that has a line break inside loses its colour after the break.
