# Instruction evaluation

Shows whether a change to a rule file, an agent or a workflow changes what an agent does.
It runs the same task with different instruction files and checks the result: the files on disk, the commands, the final message.

The suite is not part of the npm package.

## Before you start

- Claude Code must be installed and signed in (`claude --version`).
- **Each run costs money.** With `claude-haiku-5-5` it was about $0.001 to $0.005 per run in December 2026.
- The agent works in a new temporary Git repository. It may run the tests there and a few read-only commands.

## Compare two versions

Save the old file first, for example `git show HEAD:.agent/rules/kernel.md > old-kernel.md`. Then:

```bash
cd benchmarks/instruction-eval
node run.js --arm none --arm before=old-kernel.md --arm after=../../.agent/rules/kernel.md --reps 5 --out kernel.jsonl
node summary.js kernel.jsonl
```

`none` is the control without any instructions. If the control passes, the rule is not needed for that task.

| Option            | Meaning                                                                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--arm name=file` | An instruction file to test. Repeat it for each version                                                                                                      |
| `--suite name`    | The tasks for one agent or workflow: `orchestrator`, `supervisor`, `logic-reviewer`, `ai-code-reviewer`, `fix`, `plan`. Without it, the 17 general tasks run |
| `--only id,id`    | Only these tasks                                                                                                                                             |
| `--reps n`        | Runs per task and arm. Use at least 5, because single runs vary                                                                                              |
| `--jobs n`        | Runs at the same time                                                                                                                                        |
| `--model name`    | The model to test                                                                                                                                            |

`EVAL_AGENT_DIR` is the `.agent` folder that `--suite plan` takes the plan contract from. Set it to the old folder when you test the old version.

`node tokens.js file` counts the tokens of a file with the tokenizer of the model.

## Read the results

1. Read every failed run in the `.jsonl` file. Three times, the task or its check was wrong and not the agent.
2. A difference of one or two runs in five is chance.
3. The files are added to the system prompt, as `tk-proxy` does it. Claude Code gives a `CLAUDE.md` to the model as a user message, so the effect can differ there.
4. A result holds for the tested model only.
