# Ship a CLI

An agent calls a CLI only when it is on `PATH`, and calls it well only with the CLI's skill loaded. `agentcli/setup` gives a CLI two commands that put both on a machine: `setup` installs the latest version globally and copies its skill to where agent harnesses read skills, and `update` later upgrades both together. An Operator gets there with one line, the Setup Line, pasted to an agent or run in a shell. See [ADR 0009](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0009-setup-installs-with-the-npm-beside-node.md) for why it works this way.

## The package

```json
{
  "name": "@acme/tracker",
  "version": "1.4.0",
  "type": "module",
  "bin": { "tracker": "dist/cli.js" },
  "files": ["dist", "skills/tracker"],
  "publishConfig": { "registry": "https://npm.acme.dev/" }
}
```

- **`files` lists the skill folder**, the one holding `SKILL.md`, so the published package carries it. `setup` copies the skill from the installed package, so a skill left out of `files` fails as `SKILL_MISSING` and leaves the skill already on the machine in place.
- **`publishConfig.registry`** is where `setup` and `update` look for the latest version and install it from, when the package lives outside the public registry. They pass it to every npm call, `--@acme:registry=<url>` for a scoped name, `--registry=<url>` otherwise, so the Operator's `.npmrc` needs nothing. Leave it out for the public registry. When the registry a package publishes to is not the one Operators install from, such as a project registry behind a group-wide proxy, pass the install registry as `globalSetup`'s `registry` option; it then replaces `publishConfig.registry` for `setup`, `update` and the Setup Line.

## Add `setup` and `update`

```ts
#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { globalSetup } from "@duyquangnvx/agentcli/setup";
import { z } from "zod";

const { setup, update } = globalSetup({
  packageDir: fileURLToPath(new URL("..", import.meta.url)),
  skill: "skills/tracker",
});

const status = defineCommand({
  description: "Show whether the tracker answers.",
  input: z.object({}),
  examples: [{ input: {} }],
  run: () => ({ ok: true }),
});

const cli = createCli({
  name: "tracker",
  version: "1.4.0",
  commands: { status, setup, update },
});

await cli.main();
```

- **`packageDir`** is the package root, found from the running file: `..` from `dist/cli.js`. `globalSetup` reads its `package.json` once, at startup, for the `name`, `version` and `publishConfig.registry`, and throws when `name` or `version` is missing.
- **`skill`** is the skill folder relative to `packageDir`; its base name, `tracker`, is the skill's name. Leave it out for a CLI with no skill, and `setup` only installs.
- **`setup`** asks the registry for the latest version, installs it globally with the npm beside the running Node, even over the same version so that a broken install is repaired, then copies the skill from the installed package to `~/.agents/skills/tracker`. `~/.claude/skills/tracker` becomes a relative symlink to that copy, or a copy where a symlink cannot be made. It runs the same from `npx`, a global install or a linked dev build, and `--dry-run` shows the plan.
- **`update`** runs only from an npm global install. It changes nothing when the running version is the latest or newer; otherwise it installs the latest and recopies the skill, if it was already there. Run from `npx` or a linked dev build, it fails as `NOT_GLOBAL_INSTALL` with the Setup Line as its hint.
- **`links`** adds another harness's skill folder to `["~/.claude/skills"]`, the default: `links: ["~/.claude/skills", "~/.config/other-agent/skills"]`.
- Both commands declare `NPM_FAILED`, with npm's argv and the end of its stderr in `details`; `PACKAGE_NOT_FOUND`, when the registry has no such package, as before its first publish (a dependency missing during the install stays `NPM_FAILED`), with `package` and `registry` in `details`; `SKILL_MISSING`, when the installed package has no `SKILL.md` in its skill folder; and `WRITE_DENIED`, whose hint names the path the filesystem refused.

## Hand out the Setup Line

The Setup Line installs the CLI and its skill on a machine with nothing installed:

```
npx -y --@acme:registry=https://npm.acme.dev/ @acme/tracker@latest setup
```

`setup --help` shows it as the first example, and `--schema` in the description of `setup`. Put it in the README's install section and in the skill, so an agent that reads either can install or repair the CLI. `globalSetup` returns it as `setupLine`, so a test keeps both in step:

```ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { globalSetup } from "@duyquangnvx/agentcli/setup";

const packageDir = fileURLToPath(new URL("..", import.meta.url));
const { setupLine } = globalSetup({ packageDir, skill: "skills/tracker" });

test("the README and the skill hold the Setup Line", () => {
  for (const file of ["README.md", "skills/tracker/SKILL.md"]) {
    assert.ok(readFileSync(new URL(`../${file}`, import.meta.url), "utf8").includes(setupLine));
  }
});
```
