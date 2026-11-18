# Ship a CLI

An agent calls a CLI only when it is on `PATH`, and calls it well only with the CLI's Skills loaded. `agentcli/setup` gives a CLI two commands that put both on a machine: `setup` installs the latest version globally and copies its Skills to where agent harnesses read Skills, and `update` later upgrades both together. An Operator gets there with one line, the Setup Line, pasted to an agent or run in a shell. See [ADR 0009](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0009-setup-installs-with-the-npm-beside-node.md) for why it works this way, and [ADR 0014](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0014-a-cli-ships-a-folder-of-skills.md) for how a CLI declares its Skills.

## The package

```json
{
  "name": "@acme/tracker",
  "version": "1.4.0",
  "type": "module",
  "bin": { "tracker": "dist/cli.js" },
  "files": ["dist", "skills", "docs"],
  "publishConfig": { "registry": "https://npm.acme.dev/" },
  "agentcli": { "skills": ["skills/tracker"], "docs": "docs" }
}
```

- **`agentcli.skills`** lists the Skill folders, each holding `SKILL.md`, relative to the package root; a Skill's name is its folder's base name. Ship one Skill per CLI, named after it, and split it only for genuinely separate jobs, such as `skills/tracker-admin`. Keep it at `skills/<name>`, the folder convention of Vercel's `skills` CLI, so a project that depends on the CLI gets its Skills from `npx skills experimental_sync`. A Skill points to `tracker --help` and `tracker --schema` instead of copying their flag lists.
- **`agentcli.docs`** is one folder of reference docs. Both keys are optional.
- **`files` ships every declared folder**: `createCli` fails on a declared path `files` does not cover, and `setup` copies each Skill from the installed package, so a Skill missing there fails as `SKILL_MISSING`.
- **`publishConfig.registry`** is where `setup` and `update` look for the latest version and install it from, when the package lives outside the public registry. They pass it to every npm call, `--@acme:registry=<url>` for a scoped name, `--registry=<url>` otherwise, so the Operator's `.npmrc` needs nothing. Leave it out for the public registry. When the registry a package publishes to is not the one Operators install from, such as a project registry behind a group-wide proxy, pass the install registry as `globalSetup`'s `registry` option; it then replaces `publishConfig.registry` for `setup` and `update`, and pass it to `setupLineOf` too.

## Add `setup` and `update`

```ts
#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { globalSetup } from "@duyquangnvx/agentcli/setup";
import { z } from "zod";

const { setup, update } = globalSetup();

const status = defineCommand({
  description: "Show whether the tracker answers.",
  input: z.object({}),
  examples: [{ input: {} }],
  run: () => ({ ok: true }),
});

const cli = createCli({
  name: "tracker",
  packageDir: fileURLToPath(new URL("..", import.meta.url)),
  commands: { status, setup, update },
});

await cli.main();
```

- **`packageDir`** is the package root, found from the running file: `..` from `dist/cli.js`. `createCli` reads the `version` and the `agentcli` field from its `package.json`, and `setup` and `update` read the `name` and `publishConfig.registry` from it when they run. In a CLI created without `packageDir`, both fail as `INTERNAL`.
- **`setup`** asks the registry for the latest version, installs it globally with the npm beside the running Node, even over the same version so that a broken install is repaired, then syncs the Skills the installed package declares: each is copied to `~/.agents/skills/<name>`, and `~/.claude/skills/<name>` becomes a relative symlink to that copy, or a copy where a symlink cannot be made. It records the installed version, the global install and every copy and link it wrote in `skills.json` in the CLI's config folder, `$XDG_CONFIG_HOME/tracker` or else `~/.config/tracker`; with no Skills the record holds `"skills": {}`. It runs the same from `npx`, a global install or a linked dev build, and `--dry-run` lists the install and the Skills to add, replace and remove, reading the latest version's Skills from the registry when the running version is older.
- **`update`** runs only from an npm global install. It installs the latest version when the running one is older, then runs the same sync against `skills.json`, reading the new version's Skills from the registry for `--dry-run`. It changes nothing when the running version is the latest and the record holds it; after an `npm i -g` outside `update` it syncs the Skills with nothing to install, and until then root `--help` of the global install shows `Skills from v<recorded>; run tracker update`. Without `skills.json` it installs the CLI and leaves Skills alone. Run from `npx` or a linked dev build, it fails as `NOT_GLOBAL_INSTALL` with the Setup Line as its hint.
- **The sync** installs declared Skills the record lacks, replaces recorded ones and removes those no longer declared, deleting exactly the recorded paths: a link only while it still points at its copy, and a copy only while its content is what the sync wrote. A path it leaves is listed in the data as `kept`.
- **`links`** adds another harness's Skill folder to `["~/.claude/skills"]`, the default: `globalSetup({ links: ["~/.claude/skills", "~/.config/other-agent/skills"] })`.
- Both commands declare `NPM_FAILED`, with npm's argv and the end of its stderr in `details`; `PACKAGE_NOT_FOUND`, when the registry has no such package, as before its first publish (a dependency missing during the install stays `NPM_FAILED`), with `package` and `registry` in `details`; `SKILL_MISSING`, when the installed package has no `SKILL.md` in a Skill folder; `SKILL_CONFLICT`, when a copy or link path the call would write exists and `skills.json` does not record it, with that path in `details.path`, before anything is installed; `RECORD_INVALID`, when `skills.json` is not a valid record, with its path in `details.path`; and `WRITE_DENIED`, whose hint names the path the filesystem refused.

## Hand out the Setup Line

The Setup Line installs the CLI and its Skills on a machine with nothing installed:

```
npx -y --@acme:registry=https://npm.acme.dev/ @acme/tracker@latest setup
```

Put it in the README's install section and in the Skill, so an agent that reads either can install or repair the CLI. `setupLineOf(packageDir, { registry? })` builds it from the package, so a test keeps both in step:

```ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setupLineOf } from "@duyquangnvx/agentcli/setup";

const setupLine = setupLineOf(fileURLToPath(new URL("..", import.meta.url)));

test("the README and the Skill hold the Setup Line", () => {
  for (const file of ["README.md", "skills/tracker/SKILL.md"]) {
    assert.ok(readFileSync(new URL(`../${file}`, import.meta.url), "utf8").includes(setupLine));
  }
});
```
