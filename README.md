# agentcli

A TypeScript framework for CLIs that coding agents write and agents call. The package and its guides are in [`packages/agentcli`](packages/agentcli/README.md).

## Layout

- `packages/agentcli`: the kernel, published as `@duyquangnvx/agentcli`.
- `examples/todo`: the example CLI, a private package that depends on the kernel.
- [`.agents/skills/agent-friendly-cli`](.agents/skills/agent-friendly-cli/SKILL.md): the conventions every agentcli feature serves, for designing or reviewing a CLI.

## Develop

```sh
pnpm install
pnpm check          # lint, typecheck, tests, and each packed package in a scratch project
pnpm build          # emits each package's dist/
```

Developing needs Node 22.18+, which runs the TypeScript in `scripts/` directly. Tests and typecheck resolve the kernel from its `source` export condition, so nothing needs a build first.
