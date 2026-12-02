# todo

The example CLI built on agentcli: it keeps todos in a JSON file. It is a private package, so it is never published and runs from this repo with `pnpm example <command>`.

It is laid out and bundled as Ship a CLI describes: `pnpm build` writes `dist/todo.mjs`. Its `bin` stays `./src/todo.ts`, run on the workspace's source, because the eval runs the bin of each commit it compares on source and the package is never published.

Its `setup` and `update` come from `@duyquangnvx/agentcli/setup`, as [Ship a CLI](../../packages/agentcli/docs/guides/ship-a-cli.md) describes. Were it published, this line would install it globally with its Skill:

```sh
npx -y todo@latest setup
```
