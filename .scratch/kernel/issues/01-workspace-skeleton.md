# 01: Workspace skeleton

Status: ready-for-agent

**What to build:** Cut the pnpm workspace: `packages/agentcli` (the kernel, empty public entry), `examples/todo` (a private package on `workspace:*`, ported command by command in later slices), root Biome/lefthook/vitest, per-package `tsconfig.build.json` and `test:pack`, the `source` export condition. Delete `src/`, `test/`, `example/` (its commands, docs and package.json move to `examples/todo`; its Skill folder stays as data for the setup package), `scripts/test-pack.ts` reworked per package, and the how-tos that describe deleted parts. See `../spec.md` (Layout, Branch and release).

- [x] `pnpm check` passes on the empty kernel, `test:pack` included
- [x] A test in `examples/todo` imports the kernel's public entry by package name and passes with no build, resolving it through the `source` condition. (It replaces "`pnpm example --help` resolves the kernel": the example's commands use the old API and are deleted until the slices that port them, and an empty kernel cannot answer `--help`.)
- [x] `pnpm pack --dry-run` in `packages/agentcli` lists only `dist`, `CHANGELOG.md` and what the package ships (the release copies the root `CHANGELOG.md` into the tarball, so a local pack lists the rest)
- [x] README and AGENTS.md commands match the new layout
- [x] An `## Unreleased` line in CHANGELOG when a caller or author notices the change
