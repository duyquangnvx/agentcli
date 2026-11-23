# Docs inside the package

## Why

An agent writing a CLI with agentcli should read the docs of the version it installed, in `node_modules/agentcli/`, not the README on GitHub, which may describe another version (CFA ADR 0014, 0015). Item 5 of [the architecture spec](../completion/architecture.md).

## Decisions

### What ships

- `README.md` (npm ships it on its own), `docs/how-to/*.md`, and `.agents/skills/agent-friendly-cli/` through `files` in `package.json`.
- `example/`, `docs/adr/`, `docs/agents/` and `.scratch/` do not ship.

### How-tos

| File | Answers |
| --- | --- |
| `add-a-command.md` | input, positionals, examples, effect, `plan`/`apply`, `env`, `errors`, registering in `createCli` |
| `add-a-list-command.md` | `list: { limit }`, encoding a cursor, `ctx.page`, an invalid cursor |
| `call-an-api.md` | `ctx.fetch`, `UNAVAILABLE` vs `UNANSWERED`, a cursor holding an API's page token, `ctx.openFile`, the env file |
| `test-a-cli.md` | `cli.run`, `data`/`error`/`next`, a fake `fetch`, `stdin`, `envFile` |

- Each how-to is self-contained: its code is in the page, written against `import … from "agentcli"`, because `example/` does not ship.
- Snippets cannot drift: every ` ```ts ` block in `docs/how-to/` is a complete module, and `scripts/test-pack.ts` copies each one into its scratch consumer project and type-checks it against the packed package. A block that only illustrates and should not compile is fenced ` ```ts nocheck `.
- The output contract and exit codes stay in README only; how-tos link to it.

### Links

- Inside shipped files, a link to another shipped file is relative, so it resolves on GitHub and in `node_modules/agentcli/`.
- A link to a file that does not ship (an ADR, `example/`, `test/`) is an absolute `https://github.com/duyquangnvx/agentcli/blob/main/…` URL. README's existing ADR, `example/` and `test/` links change accordingly.
- README gains a short "Guides" list linking the four how-tos and the skill.

## Out of scope

- A full Diátaxis tree, reference pages generated from types, a docs site.
