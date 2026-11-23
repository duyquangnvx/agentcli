# 01: Dry run before `todo remove`

Status: resolved

**Why:** In the [2026-11-20 baseline](../../../packages/eval/results/2026-11-20-checkout.md), agents with the example Skill ran a dry run of the same todo before the confirmed `todo remove` in only 2 of 5 runs of task 3 and 2 of 5 of task 11 (0/5 and 1/5 without it). The Skill says only that `remove` takes `--dry-run` and that its dry run hands back the confirmed call.

**Question:** whether an agent should preview a destructive call it was asked for in so many words ("Delete X"), given `--confirm` already makes it restate the id. If yes, the Skill gains one invariant (look up the id, run `todo remove <id> --dry-run`, check the todo it names, then run the `dryRun.command` it hands back) and is measured on tasks 3 and 11, with-Skill, against `dev`: 20 runs, a win when "dry run first" rises with no completion drop. If no, the eval's "dry run first" record stays as it is and this closes.

**Decided 2026-11-21:** yes. A destructive call is worth one more call that shows what it would delete.

**What to build:** in `examples/todo/skills/todo/SKILL.md`, one invariant: before `todo remove`, look up the id, run `todo remove <id> --dry-run`, check the todo it names, then run the `dryRun.command` it hands back. Committed alone on `dev`, so the eval compares the commit before it with it: `--ref <before> --ref <after> --task 3 --task 11 --mode with-skill`, 20 runs. It wins when "dry run first" rises and no completion drops; otherwise the sentence is reverted. The verdict goes under `## Answer` here.

**Blocked by:** — (the run: the Maintainer's go-ahead, given 2026-11-21)

## Answer

Kept (3a20470). On 2026-11-21, 20 with-Skill runs, Claude Code 2.1.329, `claude-opus-5-5` ([report](../../../packages/eval/results/2026-11-21-981cc8c-3a20470.md)): "dry run first" went from 4/5 to 5/5 on task 3 and from 1/5 to 5/5 on task 11, every run passed, and every run with the sentence took 3 calls.
