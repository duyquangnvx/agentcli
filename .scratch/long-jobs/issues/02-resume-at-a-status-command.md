# 02: A write job resumes at its status command

Status: ready-for-agent

**What to build:** `job: { resume: status }` with `resume` typed as the status command's input; `createCli` checks the status command is a `read` in the tree with the same `output`; `--schema` shows `job`; the testkit's `job-wait`; the how-to "Add a long-running command". ADR 0012 moves to `accepted`. See `../spec.md`.

**Blocked by:** 01

- [ ] `deploy --wait 0` returns the running status and `next` `acme deploy status <id>`; running that returns the final status
- [ ] A `resume` that is a `write` command, or whose `output` differs, is a `createCli` issue
- [ ] A `deploy --dry-run` never calls the status endpoint
- [ ] `job-wait` fails a fixture job that ignores `--wait 0`
- [ ] The how-to's commands pass `checkDocs`
