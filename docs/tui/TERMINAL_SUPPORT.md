# Terminal Support

What decides how the kit writes to a terminal, how it leaves the terminal behind, and where that was
tested. [KERN and the Animation Engine](KERN_ANIMATION.md) describes the parts.

## Settings

`src/tui/capabilities.js` is the only place that decides. Components ask it, and never read these
variables themselves. There is no command line option and no file for it.

| Question  | Rules, the first one that applies wins                                                                                                                |
| :-------- | :---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Colour    | 1. `NO_COLOR` with any value: none. 2. `FORCE_COLOR` with `0` or `false`: none, with any other value: yes. 3. Only at a terminal, not in CI or `dumb` |
| Animation | Needs all of these: stdout and stderr are a terminal, no CI, not `TERM=dumb`, colour, no `REDUCED_MOTION`                                             |
| Unicode   | 1. None in CI, with `TERM=dumb` or `TERM=linux`. 2. Yes outside of Windows. 3. On Windows with `WT_SESSION`, `TERM_PROGRAM` or a UTF-8 `LANG`         |

- An empty variable counts as not set. `CI` and `REDUCED_MOTION` also count as not set with `0` or `false`.
- `FORCE_COLOR` brings colour to a pipe, to CI and to `TERM=dumb`, but never an animation. Some messages
  have no colour in a pipe, whatever is set.
- `FORCE_COLOR=2` and `3` ask for at least 256 colours and truecolor. A terminal that has more gets more.
- The number of colours comes from `COLORTERM`, then from the terminal: Windows and `WT_SESSION` have
  truecolor, as have some names in `TERM` and `TERM_PROGRAM`. `256color` in `TERM` means 256, and
  everything else 16.
- No colour setting changes the text, the symbols or the borders. `REDUCED_MOTION` changes only the
  animation.
- The screen of `init` and `update` has a near-black background, up to the edge of the window. It needs 256
  colours. With 16 there is no near-black, and GNU screen erases with the colour of the terminal, so both
  keep their own background. Nothing else in the terminal is coloured.
- In a pipe the plain text of a command can contain Unicode, as it always did.

`test/unit/tui_capabilities.test.js` checks these rules for all combinations.

## How a command ends

| Ending                                | Terminal                             | Result                                                      |
| :------------------------------------ | :----------------------------------- | :---------------------------------------------------------- |
| Normal, error, `process.exit`         | Restored                             | The exit code of the command                                |
| Ctrl+C or `SIGTERM` on Linux, macOS   | Restored                             | Ended by the signal. A shell shows 130 or 143               |
| Ctrl+C on Windows while KERN is shown | Restored                             | 130. **It was 0xC000013A before KERN**                      |
| Ctrl+C on Windows without KERN        | Nothing to restore                   | 0xC000013A, as before                                       |
| Ctrl+Z on Linux and macOS             | Restored, and drawn again after `fg` | Goes on after `fg`                                          |
| Ctrl+Break on Windows                 | The cursor stays hidden              | 0xC000013A, as before                                       |
| `SIGHUP`, `SIGQUIT` (Ctrl+\\)         | The cursor stays hidden              | Ended by the signal                                         |
| `kill -9`, `taskkill /F`              | The cursor stays hidden              | Nothing can run after these, so nothing can clean up either |

- While the end of `init` or `update` is drawn, Ctrl+C leaves the finished screen instead of removing it. The
  installation is complete then, and the question about System-1 does not come.
- "Restored" means: the picture is gone, the cursor is visible, lines wrap, and the `write` methods and
  signal handlers are the ones from before.
- A hidden cursor comes back with `printf '\033[?25h'`, or in PowerShell with
  `[Console]::CursorVisible = $true`. No other setting of the terminal can be left behind.
- With a handler of its own for a signal, a program decides about its end itself.
- On Linux and macOS it matters that the signal itself ends the process. After an exit code of 130, bash
  takes the signal as handled, and goes on with the next command of a script.
- On Windows a program cannot end by Ctrl+C after it has handled it, so the exit code is all there is.
  PowerShell scripts stop, and batch files ask whether to stop, in the same way as before. A program that
  compares the exit code with 0xC000013A has to accept 130 too.

## Width

Characters are measured like in xterm.js and Windows Terminal: a joined emoji such as 👨‍👩‍👧‍👦 takes two
columns. That is not true everywhere, and no program can find out without asking the terminal.

- The moving picture does not depend on it. It is drawn with line wrapping off, so a line that turns out
  wider is cut at the edge, and every line stays one row.
- A panel with such characters can have a crooked right border. Its text is complete.
- The classic Windows console draws the parts of joined emoji, flags, skin tones and keycaps side by side.
  It also gives combining marks a column of their own.
- Terminals do not agree about Hindi and other scripts with joined letters either.
- GNU screen wraps characters of two columns even with wrapping off. A picture with more of them than fit
  leaves lines behind there.

## When the window changes

- Xterm, tmux and the classic console tell Node about it. The next picture has the new width.
- Under Windows Terminal Node keeps the width from the start of the process (seen with Node 22.23 and
  Windows Terminal 1.25). A picture that is too wide is cut at the edge, and a result panel wraps.
- Many terminals wrap old lines when the window gets narrower. One old picture can then stay behind for
  each change. The kit does not erase more lines than it drew, because they could be output of the command.

## What gets into the output

Text that the kit did not write itself loses escape sequences and control characters before it is drawn:
names, paths, arguments, messages and progress units. Every other character stays, also those that change
the direction of writing (U+202E and others). `tk graph` still prints the path of the project as it is.

## Limits of the interception

- Only `process.stdout.write` and `process.stderr.write` are watched. A child process with
  `stdio: 'inherit'`, or `fs.writeSync(2, …)`, writes into the picture. Call `pause()` before.
- A terminal that disappears while a command writes to it ends the command, as before KERN.

## Where it was tested

On 2026-12-31, with version 9.5.1. `UNTESTED` means that nobody ran it there. It does not mean that it fails,
and a result from one system says nothing about another.

| System                                   | Node 18.20.8 | Node 20.20.2 | Node 22                            |
| :--------------------------------------- | :----------- | :----------- | :--------------------------------- |
| Windows 11, build 26200                  | Tested       | Tested       | 22.23.2, with the whole test suite |
| Linux in WSL2, Ubuntu 24.04, kernel 6.18 | Tested       | Tested       | 22.24.0                            |
| Linux on its own kernel                  | UNTESTED     | UNTESTED     | UNTESTED                           |
| macOS                                    | UNTESTED     | UNTESTED     | UNTESTED                           |

"Tested" stands for the 1,487 tests of the terminal, the commands and the activity layer. They use a pipe that
calls itself a terminal. What follows ran in real ones, and the screen was read back:

| Terminal                                         | Node       | What ran                                                             |
| :----------------------------------------------- | :--------- | :------------------------------------------------------------------- |
| Classic console with Windows PowerShell 5.1      | 22         | 9 commands at 80 and at 40 columns, with Ctrl+C                      |
| Classic console with CMD                         | 22         | 9 commands at 110 columns, with Ctrl+C                               |
| Windows Terminal 1.25                            | 22         | 9 commands at 100 columns, with Ctrl+C, and a window made narrower   |
| tmux 3.4, GNU screen 4.09, xterm 390             | 22         | `system1 setup` at 100 and 40 columns, a window made narrower, emoji |
| Pseudo terminal on Linux with bash, dash and zsh | 18, 20, 22 | Ctrl+C in a script and in a loop, Ctrl+Z and `fg` in bash            |
| Pipe, file and CI                                | 22         | 57 commands, compared with the version before the new commands       |

The screen of `init` and `update` came after that, and changed how KERN and the panels look. With it these ran,
also on 2026-12-31 and with Node 22.23.2:

| Terminal                                    | What ran                                                                                                                                                                             |
| :------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Classic console with Windows PowerShell 5.1 | `init --minimal` in windows of 100 by 35, 40 by 25 and 100 by 14, without Ctrl+C                                                                                                     |
| Pseudo terminal on Linux in WSL2            | `init --minimal` at 100, 60 and 40 columns and in 12 rows, a window that changes, Ctrl+C while files are copied and while the end is drawn, `NO_COLOR`, `REDUCED_MOTION`, 16 colours |

Windows Terminal, tmux, GNU screen, xterm, Node 18 and Node 20 are UNTESTED with the new screen.

Not tried at all: PowerShell 7, Git Bash with mintty, the terminals of editors, SSH, Terminal.app and iTerm2.
