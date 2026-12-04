# agentcli

A TypeScript framework for CLIs that coding agents write and agents call. The package and its guides are in [`packages/agentcli`](packages/agentcli/README.md); [Ship a CLI](packages/agentcli/docs/guides/ship-a-cli.md) covers publishing one with its Skills and `setup`.

## Layout

- `packages/agentcli`: the one published package, `@duyquangnvx/agentcli`. The kernel is its main entry; its [subpaths](packages/agentcli/README.md) are `/setup` in `src/setup/`, a CLI's `setup` and `update` commands, `/auth` in `src/auth/`, OAuth device flow sign-in, and `/testkit` in `src/testkit/`, `checkConformance` and `checkInstall`. tsdown builds them ([ADR 0016](docs/adr/0016-one-package-with-subpaths.md)).
- `examples/todo`: the example CLI, a private package that uses the kernel and setup, and checks itself with the testkit.
- `examples/github`: `gh-agent`, an example CLI that signs in to GitHub with auth, a private package checked against a fake GitHub and with the testkit.
- [`.agents/skills/agent-friendly-cli`](.agents/skills/agent-friendly-cli/SKILL.md): the conventions every agentcli feature serves, for designing or reviewing a CLI.

## Develop

```sh
pnpm install
pnpm check          # lint, typecheck, Knip, tests, and each packed package in a scratch project
pnpm build          # tsdown emits packages/agentcli/dist/
```

Developing needs the Node version `devEngines` in `package.json` names, which runs the TypeScript in `scripts/` directly. Tests and typecheck resolve the kernel from its `source` export condition, so nothing needs a build first.
