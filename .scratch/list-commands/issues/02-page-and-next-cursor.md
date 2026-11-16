# 02: `ctx.page` and a `next` that carries the cursor

Status: ready-for-agent

**What to build:** A List Command returns `ctx.page(items, nextCursor)` when more remain, and the call's `next` becomes `{ cursor, command }`, the same call with `--cursor` set. `ctx.truncated`, `Truncated` and `next.input` go. The example's `todo list` becomes a List Command. See `../spec.md`.

**Blocked by:** 01

- [ ] `ctx.page(items, "c2")` ends stderr with `{"next":{"cursor":"c2","command":"… --cursor c2"}}`; returning a plain array prints no `next`
- [ ] Running `next.command` returns the following page, and the last page has no `next` (`todo list` with 3 todos and `--limit 2`)
- [ ] `next.command` keeps the call's other flags, including an explicit `--limit`
- [ ] TTY prints `more: <command>` on stderr
- [ ] `ctx.page` is a type error outside a List Command (a `@ts-expect-error` test)
- [ ] `--fields id` projects each item of a page
- [ ] `ctx.truncated`, `Truncated` and `next.input` are gone from `src/`, `example/`, `test/`, README and the package's exports
- [ ] `example/commands/list.ts` is a List Command with no `offset` or `total`
- [ ] ADR 0007 is `accepted`
- [ ] A `**Breaking:**` line under `## Unreleased` in CHANGELOG.md says authors return `ctx.page` from a List Command and callers read `next.cursor`
