# agentcli

A TypeScript framework for command-line tools that AI agents call. You define commands with zod schemas. Every CLI you build then gets the same behaviour, the [Contract](docs/reference/contract.md):

- piped output is JSON on stdout;
- each failure ends stderr with one JSON Error Line and an exit code that says whether a re-run can help;
- `--help` and `--schema` describe every command;
- writes support `--dry-run`, and destructive commands require `--confirm`;
- lists come back in pages, and long jobs hand back the call that continues them.

```sh
npm install @duyquangnvx/agentcli zod@^4
```

Start at [docs/index.md](docs/index.md). It covers setup, a first working CLI, and one page per task. The docs ship in the package, so `node_modules/@duyquangnvx/agentcli/docs/` always matches the installed version.

| Import | Gives you |
|---|---|
| `@duyquangnvx/agentcli` | `createCli`, `defineCommand`, `defineResource`, `replace`, `configDir` |
| `@duyquangnvx/agentcli/auth` | `oauth()`: device-flow sign-in and the token Resource ([docs](docs/reference/auth.md)) |
| `@duyquangnvx/agentcli/http` | `httpApi()`: an API Client for a JSON HTTP API, with `bearer()` for `/auth` ([docs](docs/reference/http.md)) |
| `@duyquangnvx/agentcli/setup` | `globalSetup()`: `setup` and `update` commands that install the CLI and its Skills ([docs](docs/reference/setup.md)) |
| `@duyquangnvx/agentcli/testkit` | `checkConformance()`: checks a built CLI against the Contract, `checkInstall()`: checks a CLI installed from its tarball ([docs](docs/reference/testkit.md)) |

## For your coding agent

Paste this into the `AGENTS.md` (or `CLAUDE.md`) of a project that uses agentcli:

```md
<!-- BEGIN:agentcli-agent-rules -->
# agentcli

This project builds CLIs with `@duyquangnvx/agentcli`, which may differ from what you remember. Before writing code that uses it, read `node_modules/@duyquangnvx/agentcli/docs/index.md` and the page it lists for the task. Trust those pages over memory.
<!-- END:agentcli-agent-rules -->
```

## License

MIT
