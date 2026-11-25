---
status: accepted
---

# `onRunEnd` observes every run, before its output, and cannot change it

A CLI that wants to learn where agents trip records each run and sends the records to its server, including the runs that fail before a request is ever made. `createCli({ onRunEnd })` is the one hook for that. It is called once per run, for a parse failure, `--help`, `--schema`, `--version`, a run cancelled by SIGINT or SIGTERM, and an in-process `cli.run`, so tests see it. Storing runs and sending them in batches is the CLI's job, not the kernel's.

It runs after the outcome is settled and the Resources are disposed, and before the output is printed. Its `log` lines and its failure go to stderr as a `dispose` failure does, before the Framework Line, so the Framework Line stays last ([ADR 0006](0006-stdout-only-data.md)). The run waits for it at most 2000 ms, like `dispose`'s grace. Its `signal` aborts when that wait runs out or when the hook settles, whichever comes first, and its `ctx.fetch` stops with it, so nothing the hook started outlives it. Not awaiting it would cut off the request that sends the records when the process exits, and an unbounded wait would let a server that never answers hold every call. A caller waits for the process to exit either way; only a person at a terminal sees the output up to 2 s later. The deadline bounds waiting, not work: an in-process timer cannot interrupt synchronous code, so a hook that blocks delays the output for as long as it blocks, and is logged as overrunning once it returns.

A cancelled run keeps the shutdown grace the kernel and `/testkit`'s sigterm-grace check promise, the cancel grace then one `dispose`'s grace (4 s after the signal), rather than adding the hook's 2 s to it. The hook starts once every Resource is disposed, a `create` that finished past the grace included, or once that grace runs out, and it gets what is left of the grace, at most 2 s. When nothing is left it is not called, and a line says so.

It receives the command's path or `null`, the outcome (`ok`, or the error's code, exit code and message), the version, the start time, the duration and whether `--dry-run` was parsed: never the args, input, stdout or data, which can carry secrets and personal data the CLI never meant to send. An error's `message` can still quote part of the input, such as an unknown flag's name, so the docs leave it to the CLI to decide whether to send it. It gets `fetch`, `clock`, `configDir`, `signal` and `log`, and no `env` or Resources: anything else comes from the CLI's own closure. The run it gets is a frozen copy, so changing it cannot reach the kernel's own state. A hook that throws, an abort listener of its own that throws, or a hook that overruns is logged and never changes the exit code, the data, `next`, `dryRun` or the Error Line, which agents act on (ADR 0004, 0006).

## Considered Options

- Middleware around each run: rejected, it could change the exit code, stdout or the Error Line that agents rely on, and the one need is observing.
- General lifecycle callbacks, a before-hook among them: rejected, there is one real need, and what a before-hook would do already has a place: sign-in and a minimum-version check in a Resource (ADR 0011, 0013), settings in declared `env` (ADR 0003).
- Running the hook after the output and writing its log and failure to stderr there: rejected, a line after the Framework Line breaks ADR 0006.
- Running it after the output and dropping its log and failure in JSON mode, writing them only on a terminal: rejected, a failing hook would go unseen exactly where agents run.
- Running it after the output and returning its log in `cli.run`'s result only: rejected, nothing shows under `main`, and it adds surface to `RunResult`.
