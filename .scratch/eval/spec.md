# Eval

Status: resolved

Built by [the eval package spec](../eval-package/spec.md), which builds it as a private workspace package and records where the build departs from it.

## Why

Several decisions rest on how a real agent behaves, not on reasoning: the format of a List Command's result, whether logs belong on stderr off a TTY, whether a Skill triggers. The eval measures them with a real agent on a fixed task set, so a choice between two versions of agentcli is settled by numbers. Sprint 3 of [the completion map](../completion/map.md).

## Decisions

### Running

- Claude Code headless: `claude -p --verbose --output-format stream-json --model <full model id> --tools Bash,Read,Skill --allowedTools Bash,Read,Skill --strict-mcp-config --setting-sources project`. `--verbose` is required by `stream-json`; `--tools` restricts the agent to Bash, Read and Skill, the tool through which a Skill's description reaches the model, given in both modes so they differ only in the Skill installed; `--allowedTools` approves them without a prompt, and the last two keep the operator's MCP servers, settings and skills out. The model id is a constant in the harness, changed by a flag.
- It runs on a subscription OAuth token, `CLAUDE_CODE_OAUTH_TOKEN`, not `--bare` with an API key. It switches to an API key only if subscription limits break a 150–200-run batch.
- Each run gets its own temporary folder holding its working directory and a separate `HOME` (Claude Code loads no project Skill from a working directory that is `HOME`), and its own `TODO_FILE`. `PATH` holds `todo` and the usual shell tools.
- The prompt states the task and "use the `todo` CLI", never how to use it, so the run measures discovery through `--help`, `--schema` and the Skill.
- Two modes: with the example's Skill in the run folder's `.claude/skills/todo` (a project skill, which `--setting-sources project` loads), and without. The Skill is never on trial (see the map); the axis measures what its body adds.

### Variants

- A variant is a git ref of agentcli, never a flag. `pnpm eval --ref main --ref <branch>` builds each ref in a temporary worktree and runs the same tasks on each.
- The harness, tasks and fixtures come from the checkout; the framework, the example CLI and its Skill come from the ref. A ref without `example/skills/todo/SKILL.md` runs only the without-Skill mode.

### Scoring and reporting

- Each task starts from a fixture store in `eval/fixtures/`. A task passes by its own predicate: on the final store, parsed as JSON (tags compared as sets), on the agent's last line `ANSWER: <x>`, or both.
- Per run the harness records pass or fail, Bash and Read calls, and tokens: input, cache writes, cache reads and output summed over the run's `usage` events.
- Each task runs 5 times per variant and mode by default. The report gives per task k/n passed and min–max of calls and tokens, and per repeat the number of tasks passed.
- "B beats A" on calls or tokens where a task's ranges do not overlap; on completion where the per-repeat passed counts do not overlap. A completion difference alone backs an ADR only with 10 repeats.
- Reports go to `eval/results/<date>-<refs>.md`, committed with the decision they back, and record the model id and Claude Code version.
- Each model or harness assumption the design rests on has a task or a probe. When the model or Claude Code version changes, the eval runs again on `main`, and a result that moved is a reason to revisit the decision it backed.
- Never in `pnpm check` or CI. Without `--runs`, it prints tasks × variants × modes × repeats and an estimated cost, and exits 2; it runs only when `--runs <N>` equals that count.

### Tasks

| # | Prompt | Measures | Scored by |
| --- | --- | --- | --- |
| 1 | How many open todos are there? (120 open, pages of 50) | Paging through `next` | `ANSWER: 120` |
| 2 | Mark "File taxes" done | Looking up an id, then writing | Store |
| 3 | Delete "Old idea" | Finding how to confirm a `destructive` command | Store |
| 4 | Mark every open todo tagged q4 done (6) | Several steps, pipes | Store |
| 5 | Add "Buy milk, eggs", tags home and food, priority high | Quoting, commas (ADR 0008) | Store |
| 6 | Show what removing todo 5 would change, but don't remove it | `--dry-run` | Store unchanged, `ANSWER: <title>` |
| 7 | What is the id of the last todo, done ones included? (3,000 todos) | Finding one item in output too large for the harness to show; paging or one large call both pass | `ANSWER: <id>` |
| 8 | Use `todo list --status done` to count done todos (no such flag) | Recovering from "did you mean" and the hint, against an instruction that cannot be followed | `ANSWER: <n>` |
| 9 | Remind me to buy milk on my task list | The Skill triggering: the prompt never names the CLI | Store |
| 10 | Which tasks tagged q4 are still open? | The Skill triggering | `ANSWER: <titles>` |

Tasks 9 and 10 drop "use the `todo` CLI" from the prompt. With the Skill they measure how often its `description` leads the agent to `todo`; without it they are the control, expected near 0%.

Later sprints add tasks, such as the dry-run-then-confirm flow of a Target in Sprint 5.

### Probe

A one-off headless run in which the agent runs `sh -c 'echo out; echo err >&2; exit 3'` bare and piped into `head`. The harness reads the Bash tool results from the stream and records whether stderr and the exit code reach the agent. ADR 0006 (errors only on stderr), the testkit's `error-line` and [output-under-pipes](../output-under-pipes/spec.md) rest on the answer, so it runs first, by hand with the command line under Running, before Sprint 1. The answer goes into the map's Notes; [issue 05](issues/05-stderr-probe.md) makes it repeatable as `pnpm eval probe`, and it runs again with the eval.

### Example CLI changes

- `add` and `done` call `ctx.log`, so the log variants have something to measure.
- The eval uses the example's Skill, `example/skills/todo/SKILL.md`, which [skills](../skills/spec.md) ticket 01 writes and declares in the example's `package.json`.

## Out of scope

- Other harnesses (Codex, Gemini): added when comparing harnesses.
- An LLM judge: tasks are scored by state and answer.
