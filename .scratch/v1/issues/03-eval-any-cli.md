# 03: The eval runs another CLI's own tasks

Status: resolved

Built by cd84996. Review fixes in 257ac00.

**What to build:** `pnpm eval` takes a CLI's task file and scorer instead of the example's, so a gate CLI brings its own tasks. A task passes the gate when it completes in at least 4 of 5 runs. See `../spec.md` "Gate" and [eval](../../eval/spec.md).

**Blocked by:** eval's last ticket

- [x] A second fixture CLI with two tasks runs through the eval and the report gives its completion per task
- [x] The prompt names that CLI, not `todo`

## Answer

- **One mechanism.** `pnpm eval run --suite <module>` imports a module whose default export is a `Suite`, `{ packageDir, tasks }` (`packages/eval/src/suite.ts`). The example's tasks are the default suite, `src/todo-suite.ts` (was `src/tasks.ts`), loaded the same way. `--task` defaults to every task of the suite.
- **The CLI on PATH** comes from `packageDir`'s `package.json`: its one `bin` entry names the shim and the file it runs with `--conditions=source`; its `agentcli.skills` are what the with-skill mode installs and the init event must list. A CLI declaring no Skill runs without-skill only, as a ref without the example's Skill did.
- **A task** is `{ id, prompt, setup({ dir }), score({ dir, answer }), observation? }`: `setup` prepares a state folder outside the working directory and returns the run's extra variables (never `PATH`, `HOME` or the token); `score` judges from that folder and the last `ANSWER:` line; an observation reads the run's Bash commands. The todo suite wraps its fixtures, `TODO_FILE` and `todo` call parsing in that shape.
- **Refs** stay for a suite whose CLI is in this repo: each ref's own `package.json` names the entry and Skills its worktree runs, while the tasks come from the checkout's suite. A suite outside the repo with `--ref` fails `REF_UNSUPPORTED`. An invalid module or `package.json`, a bin command that is no plain name, an entry that is not a regular file inside the package, or a declared Skill with a shared folder name or no `SKILL.md` fails `SUITE_INVALID` (usage) before any plan; `--mode with-skill` with no ref holding a Skill fails `NO_SKILL`.
- **The gate.** The report's `## Gate` table gives, per task, ref and mode, `pass` when at least 4 of 5 scored runs passed (80% of at least 5), `fail`, or `too few scored runs`.
- **The proof.** `test/fixtures/notes/` is a second CLI, `notes`, with two tasks in `eval.ts`; `test/suite.test.ts` runs them with the fake `claude` and checks the prompts name `notes` and the report's completion per task.
