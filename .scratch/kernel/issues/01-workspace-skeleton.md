# 01: Workspace skeleton

Status: ready-for-agent

**What to build:** Cut the pnpm workspace: `packages/agentcli` (the kernel, empty public entry), `examples/todo` (a private package on `workspace:*`, ported command by command in later slices), root Biome/lefthook/vitest, per-package `tsconfig.build.json` and `test:pack`, the `source` export condition. Delete `src/`, `test/`, `example/` (its commands, docs and package.json move to `examples/todo`; its Skill folder stays as data for the setup package), `scripts/test-pack.ts` reworked per package, and the how-tos that describe deleted parts. See `../spec.md` (Layout, Branch and release).

- [ ] `pnpm check` passes on the empty kernel, `test:pack` included
- [ ] `pnpm example --help` resolves the kernel through the `source` condition with no build
- [ ] `pnpm pack --dry-run` in `packages/agentcli` lists only `dist`, `CHANGELOG.md` and what the package ships
- [ ] README and AGENTS.md commands match the new layout
- [ ] An `## Unreleased` line in CHANGELOG when a caller or author notices the change
