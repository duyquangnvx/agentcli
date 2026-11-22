# agentcli

A TypeScript framework for CLIs that coding agents write and agents call. The package and its guides are in [`packages/agentcli`](packages/agentcli/README.md); [Ship a CLI](packages/agentcli/docs/how-to/ship-a-cli.md) covers publishing one with its Skills and `setup`.

## Layout

- `packages/agentcli`: the kernel, published as `@duyquangnvx/agentcli`.
- `packages/setup`: [`@duyquangnvx/agentcli-setup`](packages/setup/README.md), a CLI's `setup` and `update` commands, which install it globally with its Skills. Released with the kernel under one version.
- `packages/testkit`: [`@duyquangnvx/agentcli-testkit`](packages/testkit/README.md), `checkConformance`, which spawns a CLI's binary and judges its calls against [the runtime contract](packages/agentcli/docs/contract.md). Released with the kernel under one version.
- `packages/auth`: [`@duyquangnvx/agentcli-auth`](packages/auth/README.md), `oauth()`, which gives a CLI `login`, `logout` and `status` commands and an `auth` Resource: OAuth device flow sign-in with a locked token store. Released with the kernel under one version.
- `examples/todo`: the example CLI, a private package that depends on the kernel and on setup, and checks itself with the testkit.
- `examples/github`: `gh-agent`, an example CLI that signs in to GitHub with auth, a private package checked against a fake GitHub and with the testkit.
- [`.agents/skills/agent-friendly-cli`](.agents/skills/agent-friendly-cli/SKILL.md): the conventions every agentcli feature serves, for designing or reviewing a CLI.

## Develop

```sh
pnpm install
pnpm check          # lint, typecheck, tests, and each packed package in a scratch project
pnpm build          # emits each package's dist/
```

Developing needs Node 22.18+, which runs the TypeScript in `scripts/` directly. Tests and typecheck resolve the kernel from its `source` export condition, so nothing needs a build first.
