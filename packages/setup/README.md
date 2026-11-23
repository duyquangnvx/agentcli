# @duyquangnvx/agentcli-setup

`setup` and `update` commands for a CLI built on [`@duyquangnvx/agentcli`](https://github.com/duyquangnvx/agentcli/blob/main/packages/agentcli/README.md). An Operator pastes one line, the Setup Line, and gets the CLI installed globally with the npm beside the running Node and each Skill the CLI declares in `~/.agents/skills`, linked from `~/.claude/skills`. `update` upgrades both together.

```sh
npm install @duyquangnvx/agentcli @duyquangnvx/agentcli-setup zod
```

The kernel and `zod` are peer dependencies, so the CLI runs on one kernel; install the same version of both packages, which are released together.

```ts
import { fileURLToPath } from "node:url";
import { createCli } from "@duyquangnvx/agentcli";
import { globalSetup } from "@duyquangnvx/agentcli-setup";

const { setup, update } = globalSetup();

export const cli = createCli({
  name: "tracker",
  packageDir: fileURLToPath(new URL("..", import.meta.url)),
  commands: { setup, update },
});
```

It also exports `setupLineOf(packageDir)` and `skillIssues(packageDir)` for an Author's tests, and the `npm` Resource to replace in them.

[Ship a CLI](https://github.com/duyquangnvx/agentcli/blob/main/packages/agentcli/docs/how-to/ship-a-cli.md) covers the `package.json` fields, the options, writing the Skill and testing it all; the installed kernel holds the guide for its version at `node_modules/@duyquangnvx/agentcli/docs/how-to/ship-a-cli.md`.

The package requires Node 22+ and Zod 4.
