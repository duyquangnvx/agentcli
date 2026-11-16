# 04: How-to: test a CLI

Status: resolved

**What to build:** `docs/how-to/test-a-cli.md`. See `../spec.md`.

**Blocked by:** 01

- [x] Covers `cli.run` and its `data`, `error`, `next`, `dryRun` and `exitCode`, a fake `fetch` answering as a server, `stdin` for `--input -`, `env` and `envFile`, and that `createCli` throwing on an invalid definition is itself a test
- [x] Its ` ```ts ` blocks pass `test:pack`; a block that needs a test runner is fenced ` ```ts nocheck ` or written to type-check without one
- [x] README's "Guides" list links it
