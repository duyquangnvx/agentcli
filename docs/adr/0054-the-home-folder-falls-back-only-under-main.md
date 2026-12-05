---
status: accepted
---

# The home folder falls back only under main

`cli.run` promises that a call sees only the `env` it is given, yet `configDir` and setup fell back to `os.homedir()`, which reads `process.env.HOME` on POSIX and `USERPROFILE` on Windows. So a test that passed no `HOME` put its token store, its setup record and its Skills in the real user's home, while the Update Check, which already had no fallback under `run`, found no cache ([duyquangnvx/issues#531](https://github.com/duyquangnvx/issues/issues/531)). The fallback now happens once, at `cli.main`'s edge: `main` gives the call a `HOME`, the process's or else the user's home folder. `configDir` throws when `env` has neither a `HOME` nor an absolute `XDG_CONFIG_HOME`, and setup throws without a `HOME`; under `main` neither can happen, so under `run` the thrown `Error` is a test's mistake, reported as `INTERNAL` with a message saying to pass `HOME`. What finds the folder only when it is used, auth's token store and `onRunEnd`'s `ctx.configDir`, stays lazy, so a call that never opens the store, or a hook that never reads the folder, runs without a `HOME`. `--version` under `run` with no `HOME` still gives `latest` and `upToDate` as `null`. The Env File never sets `HOME` or `XDG_CONFIG_HOME`, since it is found through them. A direct `configDir(cli, env)` call whose `env` lacks both now throws, so this changes a public contract.

## Considered Options

- Falling back to `os.homedir()` under `run` too, and saying in the docs that the home leaks in: rejected. A test that forgets `HOME` writes Skills, tokens and records into the developer's own home.
- Giving each CLI under `run` a temporary home of its own: rejected. What one `run` writes and the next reads would depend on a folder no caller chose, and no other tool does it.
- A framework error code for a missing home: rejected. Under `main` it cannot happen, so no agent ever meets it; it is a mistake in a test, which `INTERNAL` reports.
