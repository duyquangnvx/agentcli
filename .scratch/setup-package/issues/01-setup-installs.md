# 01: Package skeleton and `setup` without Skills

Status: ready-for-agent

**What to build:** Create the `@duyquangnvx/agentcli-setup` workspace package, with the kernel and zod as peerDependencies, `tsconfig.build.json`, and the `source` export condition. Extend `test:pack` so the kernel and setup tarballs are installed side by side. Build the exported `npm` Resource: it runs the npm beside Node with the registry flag, `run(args) → { code, stdout, stderr }`, and sends SIGTERM to npm when the signal aborts. Build `globalSetup({ registry?, links? })` with `setup` running end to end, without Skills: `npm view`, the prefix through `npm exec -g` in a pinned shell, and the install. Add `setupLineOf` and the Error Codes `NPM_FAILED`, `PACKAGE_NOT_FOUND` and `WRITE_DENIED`. Declare the optional `HOME`, `XDG_CONFIG_HOME` and `CLAUDE_CONFIG_DIR` env. See `../spec.md` (Package, Public interface, Environment, Commands › Cancellation).

- [ ] Behaviours: Setup Line, setup and npm
- [ ] `pnpm check` passes, `test:pack` included; `pnpm pack --dry-run` in the new package lists only `dist` and what it ships
- [ ] A CLI with `setup` resolves one kernel: a `CliError` thrown in setup keeps its declared code, not `INTERNAL`
- [ ] An `## Unreleased` line in CHANGELOG
