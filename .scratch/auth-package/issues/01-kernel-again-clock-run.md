# 01: Kernel: `ctx.again`, `ctx.clock` and `run` on a Resource's `fail`

Status: ready-for-agent

**What to build:**

1. `ctx.again(output)` on the Context of `apply` for a `write` command that is not a Job Command. The data is `output`, checked against `output`, with exit 0 and a Next Line repeating the call from its input. There is no `--dry-run` and no cursor. On a TTY the line reads `waiting: <command>`. Root help's output contract mentions it. `Again` is nominal, like `Resume`.
2. `ctx.clock` on every command's Context and on the ResourceContext, from `cli.run`'s `clock` or the system clock. `clock` joins the reserved `uses` keys. `Clock.now()` becomes epoch milliseconds, so the system clock reads `Date.now()`.
3. The ResourceContext's `fail` takes `run: { command, input }`, rendered into the hint as a command's `ctx.fail` does.
4. Export `DEFAULT_WAIT_S`.
5. The kernel spec's Author API section, the how-tos the change touches (share-a-resource, add-a-long-running-command) and the CHANGELOG.

See `../spec.md` (Kernel change: `ctx.again`, `ctx.clock`, `run` on a Resource's `fail`).

**Blocked by:** none

- [ ] Behaviours: Kernel
- [ ] `pnpm check` passes
- [ ] An `## Unreleased` line in CHANGELOG for each change
