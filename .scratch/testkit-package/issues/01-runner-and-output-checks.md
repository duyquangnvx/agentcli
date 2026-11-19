# 01: Runner, output checks and optional examples

Status: ready-for-agent

**What to build:**

1. Create the `@duyquangnvx/agentcli-testkit` workspace package: kernel and zod as peerDependencies, build config and the `source` export condition like setup's.
2. Extend `test:pack` to install the kernel and testkit tarballs side by side and run `checkConformance` on a small CLI.
3. Build `checkConformance({ command, env?, cwd?, skip? })`:
   - read and validate `--schema`, with the generic-only path for a CLI that is not agentcli-shaped;
   - spawn each call in its own process group, with the minimal env and a temporary `HOME`, `XDG_CONFIG_HOME` and `cwd`;
   - enforce `CALL_DEADLINE_MS` and `KILL_GRACE_MS`;
   - run writes only with `--dry-run`;
   - validate `skip`;
   - reject on a platform other than POSIX.
4. Add the checks `deadline`, `help`, `stdout-json`, `error-line` and `no-ansi`.
5. Kernel: make `examples` optional. Help and `--schema` leave them out when there are none. Record the change in the kernel spec's Author API section, and add the guidance in the add-a-command how-to.
6. Make the testkit's bare call for a command without examples.
7. Add the example CLI's conformance test in `pnpm check`, with `skip: ["setup", "update"]` and a `TODO_FILE` fixture.

See `../spec.md` (Package, Interface, Kernel change, Calls for a command without examples) and the testkit spec (Running, Checks).

- [ ] Behaviours: Running, Output checks, Optional examples
- [ ] `pnpm check` passes, `test:pack` included; `pnpm pack --dry-run` in the new package lists only what it ships
- [ ] An `## Unreleased` line in CHANGELOG
