---
status: accepted
---

# `oauth`'s `env` holds only the Server Variables; `grantEnv` holds the rest

Amends [ADR 0040](0040-a-write-names-its-server.md). `oauth({ env })` was the one place a CLI could declare the variables its sign-in reads, so a CLI put there both the variables that pick the Server and those that only shape signing in, such as a hostname sent to the provider. ADR 0040 reads every variable of `env` as one that picks the Server: `SERVER_REQUIRED` and `SERVER_MISMATCH` named variables that cannot change the Server in their hint, and a CLI with one Server and only such variables would be made to name `--server`.

So `env` holds only the Server Variables, and `oauth` takes `grantEnv` for the variables signing in reads that do not pick the Server. Both are declared and checked as any command's `env`, Env File and defaults included, and a variable in both fails `oauth`. `grant` and `identify`, which call the provider, get the values of both; `serverName` gets only `env`'s, so a Server's name depends only on what picks it. `--server` is declared when `env` declares a variable, and the hint names only `env`'s.

## Considered Options

- `picks`, a list of the keys of `env` that pick the Server, defaulting to all of them: rejected. The default is the mistake this ADR fixes, and every CLI with a grant variable must remember to set it.
- Inferring the Server Variables from the ones `serverName` reads: rejected. Hidden, and a CLI without `serverName` has nothing to infer from.
