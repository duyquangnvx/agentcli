# Ship a CLI

A CLI ships as an npm package whose `bin` runs `cli.main()`. `createCli` reads the version and the docs folder from that package's `package.json`, so they are declared once.

## The package

```json
{
  "name": "@acme/tracker",
  "version": "1.4.0",
  "type": "module",
  "bin": { "tracker": "dist/cli.js" },
  "files": ["dist", "docs"],
  "agentcli": { "docs": "docs" }
}
```

- **`agentcli.docs`** is one folder of reference docs, optional. Root `--help` and `--schema` name it and its files, so a caller finds the workflows once it is calling the CLI.
- **`files` ships the docs folder**: `createCli` fails on a docs folder that does not exist or that `files` does not cover, so a published CLI never points to docs it lacks.

## The bin

```ts
#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const status = defineCommand({
  description: "Show whether the tracker answers.",
  input: z.object({}),
  examples: [{ input: {} }],
  run: () => ({ ok: true }),
});

const cli = createCli({
  name: "tracker",
  packageDir: fileURLToPath(new URL("..", import.meta.url)),
  commands: { status },
});

await cli.main();
```

**`packageDir`** is the package root, found from the running file: `..` from `dist/cli.js`. `createCli` reads `version` and `agentcli.docs` from its `package.json`. Pass `version` instead of `packageDir` for a CLI that is not a package, such as one in a test.
