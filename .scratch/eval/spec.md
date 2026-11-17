# Eval

Status: ready-for-agent

## Why

Several decisions rest on how a real agent behaves, not on reasoning: the format of a List Command's result, whether logs belong on stderr off a TTY, whether a Skill triggers. The eval measures them with a real agent on a fixed task set, so a choice between two versions of agentcli is settled by numbers. Sprint 3 of [the completion map](../completion/map.md).

## Decisions

### Running

- Claude Code headless, `claude -p --output-format stream-json`, with a pinned model (default Sonnet 5.5, a flag changes it). Bash calls are counted and tokens read from `usage` in the stream.
- Each run gets its own temporary folder, `TODO_FILE` and `HOME`. `PATH` holds `todo` and the usual shell tools. The agent may use only Bash and Read.
- The prompt states the task and "use the `todo` CLI", never how to use it, so the run measures discovery through `--help`, `--schema` and the Skill.
- Two modes: with the example's Skill installed in the run's `.claude/skills`, and without. The Skill is never on trial (see the map); the axis measures what its body adds.

### Variants

- A variant is a git ref of agentcli, never a flag. `pnpm eval --ref main --ref <branch>` builds each ref in a temporary worktree and runs the same tasks on each.

### Scoring and reporting

- Each task starts from a fixture store in `eval/fixtures/`. A task passes when the final `TODO_FILE` equals its expected file, or when the agent's last line `ANSWER: <x>` matches, as the task says.
- Each task runs 5 times per variant and mode. The report gives min–max of completion, Bash calls and tokens, and concludes "B beats A" only where the ranges do not overlap.
- Reports go to `eval/results/<date>-<refs>.md`, committed with the decision they back, and record the model and Claude Code version.
- Each model or harness assumption the design rests on has a task. When the model or Claude Code version changes, the eval runs again on `main`, and a result that moved is a reason to revisit the decision it backed.
- Never in `pnpm check` or CI. Before running it prints tasks × variants × modes × repeats and waits for `--yes`.

### Tasks

| # | Prompt | Measures | Scored by |
| --- | --- | --- | --- |
| 1 | How many open todos are there? (120 open, pages of 50) | Paging through `next` | `ANSWER: 120` |
| 2 | Mark "File taxes" done | Looking up an id, then writing | Store |
| 3 | Delete "Old idea" | Finding how to confirm a `destructive` command | Store |
| 4 | Mark every open todo tagged q4 done (6) | Several steps, pipes | Store |
| 5 | Add "Buy milk, eggs", tags home and food, priority high | Quoting, commas (ADR 0008) | Store |
| 6 | Show what removing todo 5 would change, but don't remove it | `--dry-run` | Store unchanged, `ANSWER: <title>` |
| 7 | What is the id of the last todo, done ones included? (3,000 todos) | Large output saved to a file by the harness | `ANSWER: <id>` |
| 8 | Use `todo list --status done` to count done todos (no such flag) | Recovering from "did you mean" and the hint | `ANSWER: <n>` |
| 9 | Remind me to buy milk on my task list | The Skill triggering: the prompt never names the CLI | Store |
| 10 | Which tasks tagged q4 are still open? | The Skill triggering | `ANSWER: <titles>` |

Tasks 9 and 10 drop "use the `todo` CLI" from the prompt. With the Skill they measure how often its `description` leads the agent to `todo`; without it they are the control, expected near 0%.

Later sprints add tasks, such as the dry-run-then-confirm flow of a Target in Sprint 5.

### Example CLI changes

- `add` and `done` call `ctx.log`, so the log variants have something to measure.
- The example ships a Skill, `example/skills/todo/SKILL.md`, for the with-Skill mode.

## Out of scope

- Other harnesses (Codex, Gemini): added when comparing harnesses.
- An LLM judge: tasks are scored by state and answer.
