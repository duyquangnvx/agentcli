# todo

The example CLI built on agentcli: it keeps todos in a JSON file. It is a private package, so it is never published and runs from this repo with `pnpm example <command>`.

Its `setup` and `update` come from `@duyquangnvx/agentcli/setup`, as [Ship a CLI](../../packages/agentcli/docs/how-to/ship-a-cli.md) describes. Were it published, this line would install it globally with its Skill:

```sh
npx -y todo@latest setup
```
