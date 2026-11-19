# 11: Package metadata

Status: ready-for-agent

Blocked by: 04

**What to build:** `package.ts`: `packageDir`, `version`, `agentcli.docs` and its issues, root help's `Docs:`, `docs` in `--schema`, `ctx.cli` without Skills. ADR 0014 as amended. See `../spec.md` (Package metadata).

- [x] Behaviours: Package metadata; createCli package.json issues (`test/package.test.ts`, `test/docs.test.ts`; the example's `Docs:` and `docs` in `examples/todo/test/todo.test.ts`)
- [x] `agentcli.skills` in `package.json` is ignored, malformed or not
- [x] An `## Unreleased` line in CHANGELOG when a caller or author notices the change
- [x] Deferred from 03: root help's and root `--schema`'s docs

Deferred:

- Setup package: reading and checking `agentcli.skills` (`SKILL.md` present, unique names, shipped in `files`), and a Skill holding its own `docs` folder, as ADR 0014 assigns them.
- Docs-lint port: the snippets in `docs/how-to/ship-a-cli.md` pass `checkDocs`: dropped, since docs-lint is `wontfix` ([testkit-package spec](../../testkit-package/spec.md)). They were type-checked and run by hand.

`examples/todo/package.json` keeps `agentcli.skills` for the setup package; the kernel ignores it. Decisions are recorded under Author API in `../spec.md` (slice 11).
