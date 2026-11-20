# 01: One task, one ref, one mode, end to end

Status: resolved

Built by [the eval package spec](../../eval-package/spec.md), which records where the build departs from this ticket.

**What to build:** `pnpm eval` running task 2 on the checkout without the Skill: the cost gate, a temporary folder and `HOME` per run, the isolated `claude -p` call on `CLAUDE_CODE_OAUTH_TOKEN`, the store predicate, calls and tokens read from the stream, and a report in `eval/results/`. See `../spec.md`.

**Blocked by:** None

- [x] `pnpm eval` without `--runs` prints the run count and an estimated cost and exits 2; `--runs` with another number exits 2 too
- [x] `pnpm eval --runs 5` runs task 2 five times and writes a report with k/5 passed, min–max of Bash and Read calls and of tokens, the model id and the Claude Code version
- [x] A run sees no operator MCP server, setting or skill: its stream's init event lists only Bash and Read and no skills
- [x] A run whose final store fails the predicate counts as failed
- [x] `pnpm check` does not run the eval
