# Ship a CLI

A CLI ships as an npm package whose `bin` runs `cli.main()`, with its Skills and docs in the package. `createCli` and `@duyquangnvx/agentcli-setup` read the version, the registry, the Skills and the docs folder from that package's `package.json`, so each is declared once. An Operator installs the CLI and its Skills by pasting one line, the Setup Line, and upgrades both with `<cli> update`.

## The package

```json
{
  "name": "@acme/tracker",
  "version": "1.4.0",
  "type": "module",
  "bin": { "tracker": "dist/bin.js" },
  "files": ["dist", "skills", "docs"],
  "agentcli": { "skills": ["skills/tracker"], "docs": "docs" },
  "publishConfig": { "registry": "https://npm.acme.dev/" },
  "dependencies": {
    "@duyquangnvx/agentcli": "^0.1.3",
    "@duyquangnvx/agentcli-setup": "^0.1.3",
    "zod": "^4.0.0"
  }
}
```

- **`agentcli.skills`** lists the Skill folders, each holding a `SKILL.md`. `setup` and `update` install them; `createCli` ignores the field.
- **`agentcli.docs`** is one folder of reference docs, optional. Root `--help` and `--schema` name it and its files, and each installed Skill gets a `docs` link to it.
- **`files`** ships the Skill folders and the docs folder. `createCli` fails on a docs folder that does not exist or that `files` does not cover, so a published CLI never points to docs it lacks. It fails too on a `package.json` without a `version` or with an `agentcli.docs` that is not a path, listing these with its other issues.
- **`publishConfig.registry`** is where the package publishes, and where `setup` and `update` install it from. Without it they use npm's configured registry.
- **One version for all.** The kernel, `@duyquangnvx/agentcli-setup` and `@duyquangnvx/agentcli-testkit` are released together under one version; setup and the testkit take the kernel and `zod` as peer dependencies, so the CLI runs on exactly one kernel.

## The CLI and the bin

`src/cli.ts` creates the CLI with `setup` and `update` beside its own commands:

```ts
import { fileURLToPath } from "node:url";
import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { globalSetup } from "@duyquangnvx/agentcli-setup";
import { z } from "zod";

const status = defineCommand({
  description: "Show whether the tracker answers.",
  input: z.object({}),
  run: () => ({ ok: true }),
});

const { setup, update } = globalSetup();

export const cli = createCli({
  name: "tracker",
  packageDir: fileURLToPath(new URL("..", import.meta.url)),
  commands: { status, setup, update },
});
```

`src/bin.ts`, the `bin`, runs it:

```ts
#!/usr/bin/env node
import { cli } from "./cli.ts";

await cli.main();
```

**`packageDir`** is the package root, found from the running file: `..` from `dist/cli.js`. `createCli` reads `version` and `agentcli.docs` from its `package.json`, and `setup` and `update` read the name, the registry and the Skills. Pass `version` instead of `packageDir` for a CLI that is not a package, such as one in a test; `setup` and `update` then fail as `INTERNAL`. The bin is its own file so a test can import `cli` without running `main()`.

Root `--help` ends with the docs folder and each Markdown file directly in it, with its first heading:

```
Docs: /usr/local/lib/node_modules/@acme/tracker/docs
  deploy.md  Deploying a tracker
```

Root `--schema` has the same as `docs: { path, files: [{ path, title }] }`. A command reads what the CLI knows about itself from `ctx.cli`: `{ name, version, packageDir, docs }`, with `packageDir` and `docs` absolute, or `null` for a CLI given a `version` or declaring no docs.

## setup and update

`globalSetup({ registry?, links? })` returns the two commands:

- **`setup`** installs the registry's latest version globally with the npm beside the running Node, not the first `npm` on `PATH` ([ADR 0009](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0009-setup-installs-with-the-npm-beside-node.md)). It then copies each declared Skill from the installed package to `~/.agents/skills/<name>` and links it from `~/.claude/skills/<name>`.
- **`update`** upgrades a global install when the registry has a newer version, never downgrading, and syncs the Skills with it: new ones are added, changed ones replaced and dropped ones removed. Run elsewhere, as under `npx`, it fails as `NOT_GLOBAL_INSTALL` with the Setup Line as its hint.

`setup --help` and `update --help` list their Error Codes, and `--dry-run` shows the plan, the Skills to add, replace and remove included. The options:

- **`registry`** installs from another registry than `publishConfig.registry`, such as a read mirror.
- **`links`** replaces the folders that link each Skill, by default `$CLAUDE_CONFIG_DIR/skills`, else `~/.claude/skills`. Each is absolute or starts with `~/`.

Both record in `skills.json`, in the CLI's config folder, every Skill path they wrote, and replace or remove only those ([ADR 0014](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0014-a-cli-ships-a-folder-of-skills.md)). A folder another tool or the Operator made at a path the record does not hold fails the call as `SKILL_CONFLICT` and is left. A recorded copy of a declared Skill is replaced even if edited, or deleted and made again, and listed in `skills.overwritten`, so edits to an installed Skill are lost on the next sync; a dropped Skill's edited copy is left and listed in `skills.kept`.

## Write the Skill

- **One Skill per CLI, named after it**, at `skills/<name>`: `skills/tracker`. Split it only for genuinely separate jobs. `skills/<name>` is the folder convention of Vercel's `skills` CLI, so a project that depends on the CLI gets its Skills from `npx skills experimental_sync`; `createCli` does not require it.
- **Point to `--help` and `--schema`** instead of copying flag lists, so the Skill never drifts from the commands.
- **Link the docs as `docs/<file>.md`.** `setup` gives each installed Skill a `docs` link to the package's docs folder, so the Skill holds no `docs` folder of its own. A `SKILL.md` that links `docs/` also says `<cli> --help` names the docs folder, since a Skill installed by another tool has no `docs` link.
- **Hold the Setup Line**, so an agent with the Skill but not the CLI can install it.

```md
---
name: tracker
description: "Track issues with the `tracker` CLI. Use whenever …"
---

# tracker

When `tracker` is not installed, `npx -y --@acme:registry=https://npm.acme.dev/ @acme/tracker@latest setup` installs it and this Skill; `tracker update` upgrades both.

Run `tracker --help` for the commands and `tracker <command> --help` for a command's flags and examples. `tracker --schema` prints all of it as JSON Schema.

[docs/deploy.md](docs/deploy.md) covers deploying. `tracker --help` names the docs folder, for a copy of this Skill installed without a `docs` link.
```

## Test what ships

The README and the Skill each hold the Setup Line, `npx -y <registry flag> <name>@latest setup`. `setupLineOf(packageDir)` builds it from `package.json`, so a test catches a line left behind by a renamed package or a moved registry. `skillIssues(packageDir)` lists what would make `setup` fail as `SKILL_INVALID`: a Skill without `SKILL.md`, a duplicate name, a Skill holding its own `docs`, a path `files` does not ship, and the rest.

`test/ship.test.ts`:

```ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setupLineOf, skillIssues } from "@duyquangnvx/agentcli-setup";

const packageDir = fileURLToPath(new URL("..", import.meta.url));

test("the declared Skills have no issues", () => {
  assert.deepEqual(skillIssues(packageDir), []);
});

test("the README and the Skill hold the Setup Line", async () => {
  const line = setupLineOf(packageDir);
  for (const file of ["README.md", "skills/tracker/SKILL.md"]) {
    assert.ok((await readFile(join(packageDir, file), "utf8")).includes(line), file);
  }
});
```

## Check the binary

`checkConformance` from `@duyquangnvx/agentcli-testkit`, a devDependency, runs the built `bin` as a real process and judges every example's calls against the contract. Put `setup` and `update` in its `skip`, since even their dry run asks the registry. [Check a CLI from outside](check-conformance.md) covers it.

## Test setup and update

`setup` and `update` reach npm only through the exported `npm` Resource, a function from npm's arguments to `{ code, stdout, stderr }`. Replace it with a fake, and point `HOME`, `XDG_CONFIG_HOME` and `CLAUDE_CONFIG_DIR` at a scratch folder through `cli.run`'s `env`, so the test touches neither npm nor the real home.

`test/setup.test.ts`:

```ts
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { replace } from "@duyquangnvx/agentcli";
import { type NpmRun, npm } from "@duyquangnvx/agentcli-setup";
import { cli } from "../src/cli.ts";

const fakeNpm =
  (prefix: string): NpmRun =>
  async (args) => {
    if (args[0] === "exec") return { code: 0, stdout: `${prefix}\n`, stderr: "" };
    if (args.includes("agentcli")) {
      return { code: 0, stdout: JSON.stringify({ skills: ["skills/tracker"] }), stderr: "" };
    }
    if (args[0] === "view") return { code: 0, stdout: "1.5.0\n", stderr: "" };
    return { code: 1, stdout: "", stderr: `unexpected npm ${args.join(" ")}` };
  };

const globalModules = process.platform === "win32" ? ["node_modules"] : ["lib", "node_modules"];

test("setup --dry-run plans the install and the Skill without changing anything", async () => {
  const home = await mkdtemp(join(tmpdir(), "tracker-"));
  const r = await cli.run(["setup", "--dry-run"], {
    env: { HOME: home },
    resources: [replace(npm, fakeNpm(join(home, "prefix")))],
  });
  assert.equal(r.exitCode, 0);
  assert.deepEqual(r.data, {
    package: "@acme/tracker",
    from: "1.4.0",
    latest: "1.5.0",
    prefix: join(home, "prefix"),
    registry: "https://npm.acme.dev/",
    skills: {
      add: [
        {
          name: "tracker",
          from: join(home, "prefix", ...globalModules, "@acme", "tracker", "skills", "tracker"),
          copy: join(home, ".agents", "skills", "tracker"),
          links: [join(home, ".claude", "skills", "tracker")],
        },
      ],
      replace: [],
      remove: [],
      kept: [],
      overwritten: [],
    },
  });
});
```

The fake answers the three calls a plan makes: `exec` prints the global prefix, `view … version` the latest version, and `view … agentcli --json` the Skills that version declares. Each argv carries the registry flag, so a test can check it. For a run without `--dry-run`, the fake's `install` must also write the installed package, its `package.json` and Skills, to `<prefix>/lib/node_modules/<name>` (`<prefix>/node_modules/<name>` on Windows), since the Skills are copied from there.
