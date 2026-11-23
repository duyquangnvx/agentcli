# 03: A write job resumes at its status command

Status: resolved

Replaced by [the kernel spec](../../kernel/spec.md)'s slices, which built it.

**What to build:** `job: { resume: statusCommand }` on a `write` or `destructive` command, `ctx.resume(statusInput)` returned from `apply`, and the framework continuing with the status command's checks under the remaining wait. `createCli` checks the status command is a read job in the tree. A failed check after `apply` names the status command in its hint. See `../spec.md`.

**Blocked by:** 02

- [ ] `deploy --wait 0` returns the running status and `next` `acme deploy status <id>`; that command, still running, returns `next` to itself; once finished, the final status with no `next`
- [ ] `deploy` with the default wait returns the final status as `deploy status` would
- [ ] `apply` returning anything but `ctx.resume(…)`, or a `statusInput` of the wrong shape, is a type error (`@ts-expect-error`)
- [ ] A `resume` that is a `write` command or a read command without `job`, and `job: { resume }` on a `read` command, are `createCli` issues
- [ ] A 503 on the third check prints an Error Line whose hint names `acme deploy status <id>`
- [ ] SIGTERM after `apply` returned prints the latest status and `next` `acme deploy status <id>`, exit 0
- [ ] `deploy --dry-run` never calls the deploy or status endpoints
- [ ] With a variable only `deploy status` declares unset, `deploy` fails `MISSING_ENV` before the deploy endpoint is called; a Resource both use is created once; `deploy --help` and `--schema` list `deploy status`'s Error Codes
- [ ] `--schema` shows `job: { resume: "deploy status" }` on `deploy`
