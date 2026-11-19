# Setup package

Status: ready-for-agent

This spec ports `setup` and the Skill sync onto the rewritten kernel. They become a sibling package, `@duyquangnvx/agentcli-setup`. The design was grilled on 2026-11-19. Domain terms are defined in [GLOSSARY.md](../../GLOSSARY.md), and design vocabulary comes from the `codebase-design` skill. Two specs are fixed inputs and are not reopened: [setup](../setup/spec.md), for npm, `setup`, `update` and the Error Codes, and [skills](../skills/spec.md), for the sync, the record and docs. This spec records only where the port departs from them, and the slices.

## Problem Statement

The kernel rewrite deleted `agentcli/setup`. A CLI built on the new kernel cannot install itself or its Skills, so an Operator is back to typing several steps by hand:

- a global install from the right registry;
- a copy of each Skill into every harness folder;
- an upgrade of both, later.

Each step fails in known ways. Under nvm, the `npm` on `PATH` installs beside the old version. A forgotten Skill leaves an agent driving a new CLI with an old Skill. The decided design exists in two specs and in v0.1.3 code. That code was a subpath of a single package, so it cannot be reused: it reached the kernel through internals and was held apart only by a lint rule.

## Solution

`@duyquangnvx/agentcli-setup` gives any CLI on the kernel two commands, `setup` and `update`, through `globalSetup()`. Pasting the Setup Line on a machine with nothing installed leaves a globally installed CLI with every declared Skill in `~/.agents/skills` and a link to each in `~/.claude/skills`. `update` upgrades the CLI and syncs its Skills together. The package uses only the kernel's public entry, which is a peer dependency, so every CLI runs on exactly one kernel. It is built in five vertical slices, and nothing is released until the last one.

## User Stories

Operator, Author and Caller are as in the Glossary. Maintainer is whoever builds agentcli.

### Installing

1. As an Operator, I want to paste one Setup Line on a machine with nothing installed, so that the CLI and its Skills end up installed globally.
2. As an Operator, I want `setup` to use the npm beside the running Node, so that under nvm the new version replaces the old one instead of landing beside it.
3. As an Operator, I want `setup` to reinstall a version that is already installed, so that re-running it repairs a broken install.
4. As an Operator, I want `setup --dry-run` to show the package, the version it comes from, the latest version, the prefix and the Skill changes, without changing anything, so that I can see what will happen first.
5. As an Operator, I want the registry flag on every npm call, so that my `.npmrc` does not need the scope configured.
6. As an Operator, I want the global prefix resolved the way npm resolves it, even inside a project with its own `.npmrc` or with workspaces, and even when the path holds a UUID, so that the install lands where a global install belongs.
7. As an Operator, I want `setup` to work from `npx`, from a global install, or from a linked dev build, so that it never matters how I started it.

### Updating

8. As an Operator, I want `update` to install the latest version only when it is newer, so that it never downgrades, including a release that is newer than its own prerelease.
9. As an Operator, I want `update` on the latest version, or a newer one, to change nothing and say so in its data, so that re-running it is safe.
10. As an Operator, I want `update` to refuse anything other than an npm global install that is a real directory, with the Setup Line as its hint, so that a linked dev build or an `npx` cache is never overwritten.
11. As an Operator, I want `update` to sync Skills when the record's version differs from the running version, so that a CLI upgraded with `npm i -g` still gets its new Skills.
12. As an Operator, I want `update` with no record to install the CLI and leave Skills alone, so that it never writes Skills that `setup` did not put there.

### Skills

13. As an Operator, I want every declared Skill copied to `~/.agents/skills/<name>` and linked in `~/.claude/skills/<name>`, so that each harness sees a single copy.
14. As an Operator, I want the link folder to follow `CLAUDE_CONFIG_DIR` when it is set, so that a non-default Claude Code config also gets the Skills.
15. As an Operator, I want a copy wherever a symlink cannot be made, so that Windows without developer mode still works.
16. As an Operator, I want the Skills read from the installed package, never from the running one, so that the Skills always match the CLI that will run, and a copy made under `npx` never points into a cache.
17. As an Operator, I want a sync to add new Skills, replace kept ones and remove dropped ones, so that a renamed Skill never stays behind.
18. As an Operator, I want a removal to delete only recorded paths, and a link only while it still points at its copy, so that `setup` never deletes something I made.
19. As an Operator, I want a dropped Skill whose copy I changed to be kept and listed as `kept`, so that my edits survive.
20. As an Operator, I want `SKILL_CONFLICT` before anything installs when an unrecorded path is in the way, with the hint naming it, so that I decide what happens to it.
21. As an Operator, I want `--dry-run` on either command to list the Skills it would add, replace and remove, with `update` reading that list from the registry, so that I see the next version's Skills before installing it.
22. As an Operator, I want `skills.json` in the CLI's config folder (under `XDG_CONFIG_HOME` when that is set) to record each copy and link, so that the next sync knows what it owns.
23. As a Caller, I want each installed Skill to have a `docs` folder that links to, or copies, the installed package's docs, so that `SKILL.md` can link `docs/<file>.md`.

### Failing

24. As a Caller, I want npm's non-zero exit to fail as `NPM_FAILED`, with its argv and the last lines of its stderr in `details`, so that I see npm's own words without its noise.
25. As a Caller, I want a package the registry lacks to fail as `PACKAGE_NOT_FOUND`, naming the package and the registry, so that I know whether to fix the name, the registry or the publish.
26. As a Caller, I want `EACCES` or `EPERM` from any step to fail as `WRITE_DENIED`, naming the path, so that I know which folder needs permissions.
27. As a Caller, I want an installed package that lacks a Skill's `SKILL.md` to fail as `SKILL_MISSING` and keep the Skill already on the machine, so that a bad publish does not delete a working Skill.
28. As a Caller, I want Ctrl-C or SIGTERM during an npm step to stop npm and end the call within the kernel's grace, with an Error Line saying the install may be partial and to re-run `setup`, so that no orphaned npm keeps installing after I was told the call ended.
29. As a Caller, I want `setup` and `update` to declare every code they can fail with, so that `--schema` lists them.

### Authoring

30. As an Author, I want `const { setup, update } = globalSetup({ registry?, links? })` added to my tree, so that two lines give my CLI both commands.
31. As an Author, I want `setup` and `update` to read everything from `ctx.cli` and `package.json`, so that I declare the name, registry and Skills only once.
32. As an Author, I want `skillIssues(packageDir)` to list what is wrong with my declared Skills (wrong shape, no `SKILL.md`, a duplicate name, a Skill holding its own `docs` folder, a path not in `files`), so that one test catches a bad Skill before I publish.
33. As an Author, I want `setup` to fail as `SKILL_INVALID` with those issues before installing, so that a Skill the test missed never reaches a machine.
34. As an Author, I want `setupLineOf(packageDir, { registry? })`, so that a test can check the README and the Skill hold the right Setup Line.
35. As an Author, I want to replace the exported `npm` Resource and pass `HOME`, `XDG_CONFIG_HOME` and `CLAUDE_CONFIG_DIR` through `cli.run`'s `env`, so that I can test my CLI's setup without touching the real machine.
36. As an Author, I want the ship-a-cli how-to to cover `files`, `publishConfig.registry`, `agentcli.skills`, `globalSetup`, the Setup Line test and the `skillIssues` test, so that shipping a CLI is one guide.

### Building agentcli

37. As a Maintainer, I want setup to be a sibling package with the kernel and zod as peer dependencies, so that `CliError` and `Resume` are always the one kernel's classes.
38. As a Maintainer, I want `test:pack` to install the kernel and setup tarballs side by side and build a CLI with `setup` and `update`, so that the published pair is shown to work together.
39. As a Maintainer, I want the example CLI to have `setup` and `update`, so that `pnpm example setup --dry-run` exercises the package on its source.

## Implementation Decisions

### Inputs

The [setup](../setup/spec.md) and [skills](../skills/spec.md) specs hold, together with ADRs 0009, 0014 and 0015, except where this section changes them. Each change is recorded here with its reason. The kernel parts of the skills spec are already superseded by the [kernel spec](../kernel/spec.md) (Package metadata).

### Package

- `@duyquangnvx/agentcli-setup` lives in its own workspace package beside the kernel.
- `@duyquangnvx/agentcli` and `zod` are peerDependencies, never dependencies. Two copies of the kernel would mean two `CliError` classes, and the framework tells a declared error from an `INTERNAL` one by identity. The kernel peer is pinned to the workspace version and rewritten at pack. The package is released under the shared version (ADR 0015).
- It imports only the kernel's public entry, zod and `node:` builtins. The package boundary enforces that rule, so v0.1.3's boundary test and Biome rule are dropped.

### Public interface

- `globalSetup({ registry?, links? })` returns `{ setup, update }`.
  - The `npm` and `home` options are dropped. The Resource and `env` below replace them as seams.
  - Without `packageDir` in `createCli`, either command fails as `INTERNAL`, naming the missing option.
- `npm` is a Resource from `defineResource`. Its value is `run(args) → Promise<{ code, stdout, stderr }>`. It returns npm's raw outcome and never throws on a non-zero exit, so the meaning of an outcome is decided in setup and is covered by the same tests.
  - The real adapter spawns `process.execPath <npm-cli.js>` beside Node with the registry flag. It wires the Resource's `signal` to the child, as described under Cancellation.
- `skillIssues(packageDir) → string[]` reads `package.json` `agentcli.skills` and reports the issues in user story 32. They are the checks that v0.1.3's `createCli` ran and that the kernel dropped.
- `setupLineOf(packageDir, { registry? }) → string`.
- The types an Author annotates with are exported beside them: `GlobalSetup`, what `globalSetup` returns; `GlobalSetupOptions`, its options; `NpmRun`, the Resource's value and a fake's type; `NpmOutcome`, what it resolves with; and `SetupLineOptions`, `setupLineOf`'s options.
- Nothing else is exported. The Error Codes stay internal to the two commands.

### Kernel change

- The kernel exports `isShipped(path, files)`, its rule for "a `files` entry ships this path": equal, a parent folder, a glob, or no `files` at all. `skillIssues` needs the same rule for Skill paths. One rule keeps the two checks from drifting, which is the reason ADR 0015 gives for exporting `configDir`. It is recorded under Author API in the kernel spec.

### Author API

Changes and clarifications found while building, each with its reason:

- **`globalSetup` grows with its slices** (slice 01): it returns `{ setup }` and takes `{ registry? }` until slice 02 adds `update` and slice 03 adds `links`. A stub `update` or an option nothing reads would be a shape no test pins.
- **`update`'s data is `{ package, from, latest, prefix, registry, upToDate, skills }`** (slice 02), setup's data plus two fields, so it carries the same `registry`. It is one shape for `--dry-run` and the run, where v0.1.3's dry run left out `kept`.
- **`update` checks for a global install before it asks the registry** (slice 02): from a dev build or `npx` it calls only the prefix step, then fails as `NOT_GLOBAL_INSTALL`. A missing global folder, a path through a file or a symlink loop count as no global install; it fails as `WRITE_DENIED` when it may not read `<prefix>/lib/node_modules/<name>`.
- **The global folder and `packageDir` are matched by directory identity, `dev` and `ino`, not by path** (slice 02 review): on a case-insensitive volume npm and `packageDir` may spell one folder differently, and not every platform's `realpath` returns the spelling on disk.
- **SemVer numbers compare as BigInt** (slice 02 review): a prerelease number past 2^53 lost precision as a double, so `update` could downgrade.
- **A running version that is not SemVer fails `update` as `INTERNAL`, before any npm call** (slice 02): `package.json`'s version is the Author's to get right, so it is not a declared code, and a registry error must not hide it. `npm view`'s version is checked as SemVer already.
- **The `npm` Resource's value is the run function itself**, `ctx.npm(args)`, so a fake is a plain `async (args) => ({ code, stdout, stderr })` (slice 01).
- **`code` is `number | null`, null when a signal ended npm** (slice 01), as Node reports it, rather than a made-up exit code.
- **`setup` adds the registry flag to each argv before calling the Resource; the adapter adds nothing** (slice 01). The Resource is one module-level value shared by every CLI, while the registry belongs to each `globalSetup` call, and the fake must see the flag for a test to check it.
- **A step during which the call's signal aborted fails as `NPM_FAILED` with `details.signal`, whatever npm's exit** (slice 01): `setup` reads `ctx.signal` after each npm call, so a fake needs no signal of its own, and the real adapter starts no npm once the signal has aborted.
- **Real-npm tests run against a local registry server** (slice 01), so `npm view` needs no network and the cancellation fixture can block on a registry that never answers.
- **`setup`'s data adds `registry`, the URL it installs from or null for npm's configured one** (slice 01 review): `apply` uses only what `plan` returned, so a `package.json` changed between the two cannot switch the package, and the registry flag has to travel with the plan.
- **The adapter pins the npm config the parser reads, on every call, unless the call sets that config itself** (slice 01 review; the exception slice 03): `--dry-run=false --json=false --parseable=false --color=false --loglevel=notice --update-notifier=false --audit=false --fund=false`. An Operator's `npm_config_dry_run`, `npm_config_json` or `npm_config_loglevel=silent` otherwise made `setup` succeed without installing, read `["1.1.0"]` as the version, or lose the `E404` line. `npm view`'s stdout must be one semver version, or the step fails as `NPM_FAILED` with it in `details.stdout`.
- **After SIGTERM, npm gets `NPM_KILL_GRACE_MS` (1000 ms) to exit before SIGKILL** (slice 01 review): npm ignores SIGTERM while it waits on a tarball, and the kernel's 2000 ms grace would end the call with npm still running.
- **The signals go to npm's whole tree** (slice 01 second review): npm runs in its own process group, which gets SIGTERM, then one SIGKILL after the grace or once npm exits, whichever comes first, so a reused PGID never gets it, so a lifecycle script such as `postinstall` stops with it; Windows uses `taskkill /T /F`.
- **The pins go before the first `--`** (slice 01 second review), so a command `ctx.npm(["exec", "--", …])` runs gets only its own arguments.
- **`npm view` runs in global mode** (slice 01 second review), so the plan reads the registry a global install uses, never a project's `.npmrc`. The install gets no `--prefix` (third review): npm reads `<prefix>/etc/npmrc` as global config, so passing it could switch the registry between `view` and `install`, and npm trims a trailing space from `--prefix`, installing elsewhere while `setup` reports success. The race it guarded, user config changing between `plan` and `apply` of one call, is not worth that.
- **`npm view`'s version must be SemVer 2.0.0 by semver.org's regular expression** (slice 01 second review): npm reads `1.2.3-..` in `<name>@<version>` as a dist-tag. The prefix loses only its last newline, since a path may end in a space.
- **The prefix is printed verbatim** (slice 01 review): `printf '%s\n'` under `/bin/sh`, whose `echo` may read backslashes, and `echo "%…%"` under `cmd.exe` with the quotes stripped, so `&` stays literal.
- **`test:pack` shows one kernel by a declared code** (slice 01): its CLI's `setup --dry-run` on a name npm rejects locally must fail as `NPM_FAILED`, not `INTERNAL`.
- **`globalSetup({ registry?, links? })`** (slice 03): each `links` entry is an absolute folder or one under `~/`, and the list replaces the default `$CLAUDE_CONFIG_DIR/skills`, else `~/.claude/skills`. A relative entry throws in `globalSetup`, so the Author sees it when the CLI loads. A links folder whose real path is the copy root, `~/.agents/skills`, or lies inside it fails the command as `INTERNAL` before anything installs (slice 03 review): its links would replace the copies they point at. So do two links folders with one real path (slice 03 re-review), whose links would each replace the other's. It is `INTERNAL` rather than a declared code because the Author's `links` or an Operator's `CLAUDE_CONFIG_DIR` set it, and either is a configuration to fix, not a state to retry. `CLAUDE_CONFIG_DIR` must be absolute (slice 03 re-review): a relative one fails as the kernel's `ENV_INVALID`, a usage error, since it would resolve against whatever folder the command ran from.
- **`skills.json` is `{ version, skills: { <name>: { copy, hash, links: [{ path, hash }] } } }`** (slice 03 review). Each path the sync wrote carries what proves it is still the sync's: a copy's or link-folder copy's SHA-256 hex `hash` of its contents (each entry's type, path, a file's size and bytes and a symlink's target, so a file and a link of the same text differ), or `hash: null` for a symlink, which must still resolve to `copy`. The skills spec's `{ copy, links }` cannot tell a copy changed since it was written, which `kept` and `SKILL_CONFLICT` need. `version` is null until a sync has completed. On read, each `copy` must be `<~/.agents/skills>/<name>` and each link an absolute path named `<name>` outside that folder, or the record fails as `RECORD_INVALID`. v0.1.3's `packageDir` is gone: only the dropped stale-Skills notice read it.
- **The record claims only what the sync wrote, step by step** (slice 03 review, replacing slice 03's record written up front): after each removal, each copy and each link, the record is rewritten with that path claimed or released, and `version` is set only once the whole sync completed. The first write of every sync sets `version: null` (slice 03 re-review), so a sync that fails after an earlier one completed is not taken as done. Each hash is of the staged entry before it is renamed in, so a change made to the target as it lands is not claimed. The last write drops every claim on a path no declared Skill uses, including a dropped Skill whose copy and links were already gone. A sync that fails midway leaves a record naming exactly what is on disk, so a re-run replaces those paths instead of failing as `SKILL_CONFLICT`, a path it never wrote stays unclaimed, and `update` syncs again since the version is unchanged. Each write goes to a temporary file beside `skills.json` and is renamed over it, which also replaces a `skills.json` symlink rather than writing through it.
- **`RECORD_INVALID` (failure) is declared on both commands** (slice 03): `skills.json` that is not JSON of the record's shape, with `details.path`. The hint says to inspect the file and the paths it names and to move the file aside once none is in use, never to delete those paths, which may hold the Operator's own work. The setup spec's table lacks it; `INTERNAL` would hide a state the Operator can fix.
- **`SKILL_INVALID` is declared on both commands** (slice 03 review, replacing `setup`'s alone): `setup` checks the running package with `skillIssues`, and both check the Skills the registry declares for the version they install before installing, and the installed package's declaration after. One validator serves every declaration: a Skill's name, its folder's base name, is one path segment other than `.` or `..`, with no `/` or `\` on any platform, not `__proto__`, `constructor` or `prototype` (a record keyed by them would not survive a parse; rejected rather than escaped, since no real Skill needs them), and unique ignoring case, as macOS and Windows folders are; its path is relative and stays inside the package, and on disk its folder's real path does too, and the folder is not itself a symlink. A registry field that is JSON but not of the declaration's shape fails as `SKILL_INVALID` too, not `NPM_FAILED`. Without it, `"."` made the copy `~/.agents/skills` itself, and a later sync deleted the sibling Skills there.
- **`SKILL_MISSING` is checked for every Skill before the sync changes anything** (slice 03), not Skill by Skill while copying, so a package lacking one Skill leaves all of them as they were. A file where the Skill's folder belongs counts as missing.
- **Both commands' data hold `skills: { add, replace, remove, kept, overwritten }`** (slice 03; `overwritten` after slice 04): `add` and `replace` list `{ name, from, copy, links }`, `remove` lists `{ name, paths }`, a Skill's links before its copy, in the order they go, and `kept` lists paths. `plan` checks each recorded path no declared Skill uses, so `remove` holds only what will be deleted and a dry run lists `kept` too.
- **The registry's Skill list is `npm view -g <name>@<version> agentcli --json`** (slice 03). The adapter's pins give way to a flag the call sets itself, compared by config name, so this call's `--json` wins over the pinned `--json=false`. npm 12 prints a field of one version as a one-element array and earlier npm the object itself; both are read, and no output means no Skills.
- **`setup`'s plan reads the Skills from the registry, for the version it installs** (slice 03 review, replacing the running-version exception). A dev build at the registry's version may declare other Skills than the published package, so its own list could miss a conflict that the install would then hit. After the install, the installed package's list is synced and checked again.
- **The record's folder is the kernel's `configDir(ctx.cli, ctx.env)`** (slice 03 review), which now reads `HOME` before `os.homedir()`, so a test's `HOME` holds both the Skills and the record with no fallback of setup's own.
- **Every replacement and removal is a staged swap** (slice 03 review). The new copy, link or link-folder copy is built at a hidden sibling, `.<name>-new-<uuid>`; a copy follows symlinks inside the Skill, so it never points back into the package. A sync first deletes `.<name>-new-*` siblings an interrupted run left, and leaves `.<name>-old-*` ones, which may hold the only copy of something, for the Operator. Whatever is at the target is renamed aside to `.<name>-old-<uuid>` and checked against its claim there: a copy by its hash, a link by where it resolves. A placement deletes it once the staged entry is in place and the record claims that, if the record claims the path: a copy whatever its hash (see `overwritten`), a link only while it is the sync's. A removal deletes it only if it matches. Otherwise, or when the check itself fails, it is renamed back, and a placement fails as `SKILL_CONFLICT` while a removal lists it as `kept`. The staged entry is then renamed in, and a failed rename puts the old one back. So a failed swap keeps the earlier copy, and a folder that appears after the plan is never deleted.
- **A recorded copy of a declared Skill that changed since it was written is replaced and listed in `overwritten`** (Operator decision after slice 04, replacing slice 03's `SKILL_CONFLICT`), as the skills spec's "replace recorded ones" says. `setup` exists to stop an agent driving a new CLI with an old Skill, and blocking `update` over a local edit defeats that; `overwritten`, beside `add`, `replace`, `remove` and `kept` and in the dry run too, shows the Operator which edits were lost. The same holds for a recorded link-folder copy. An unrecorded path in the way is still `SKILL_CONFLICT`, a recorded link pointed elsewhere is no longer the sync's link and is too, and a dropped Skill's changed copy stays `kept`.
- **Links are compared and made by real paths** (slice 03 review). A link's real path, every symlink on the way followed, is compared with the copy's real path, so a link whose text only names the copy, through `..` after a symlinked folder, is not the sync's. A new link is the path from the links folder's real path to the copy's, so it resolves when `~/.claude/skills` is itself a symlink. Where that path is absolute, as across Windows drives, or the platform refuses a symlink, the link folder gets a copy.
- **`SKILL_CONFLICT`'s hint names the path and says to move it aside** if it is an older copy of the Skill or holds changes the Operator does not need, then re-run (slice 03 re-review).
- **Each Skill copy's `docs` is staged with it** (slice 04): `docs` is added to the staged `.<name>-new-<uuid>` before its hash is taken, as a symlink by the path from the copy's real location (its folder's real path plus its name) to the docs folder's real path, or a copy of the docs folder, links followed, where that path is absolute or a symlink fails. So the record's hash proves `docs` with the rest of the copy, a changed or repointed `docs` makes the copy changed (replaced and listed in `overwritten` for a declared Skill, `kept` for a dropped one), and each sync rebuilds a docs copy from the version it installs. The docs folder is `agentcli.docs` read from the installed package: a relative path inside it, a folder whose real path stays inside it, else `SKILL_INVALID`, checked with the Skills, before the sync changes anything; with docs declared, an installed Skill holding its own `docs` is `SKILL_INVALID` too, where it would collide with the entry. v0.1.3 left `docs` out of the hash, so a changed docs went unseen.
- **A link-folder copy holds the docs as files** (slice 04): it is a copy of the Skill's copy with links followed, `docs` included, rather than a `docs` symlink of its own. That copy exists because a relative symlink could not be made there, so a `docs` link would fail the same way, and a copy of the docs is valid wherever the folder lies. Its hash covers the docs, and the next sync replaces them with the new version's. v0.1.3 copied the link with the copy's `docs` symlink still relative to the copy's folder, so it dangled, and its hash had to skip `docs` to remove the dropped Skill's copy.
- **A Skill name cannot start with `.`** (slice 04 review): a sync stages and moves aside at hidden `.<name>-new-<uuid>` and `.<name>-old-<uuid>` siblings, so a hidden Skill could collide with another's. The leftover cleanup deletes only entries matching `.<name>-new-` plus a UUID exactly, never one that only starts that way.
- **The record claims a placed copy or link before what it replaced is deleted** (slice 04 review): a delete of the moved-aside `.<name>-old-<uuid>` that fails, say on a read-only folder inside it, is logged on stderr and left for the Operator, and the call succeeds; before, the record kept the old hash and the next `update` failed as `SKILL_CONFLICT`. A removal's failed delete is logged the same way.
- **A recorded link that dangles is still the sync's when its target text is exactly the one the sync writes for its copy** (slice 04 review), the path from the links folder's real path to the copy's, so deleting only `~/.agents/skills/<name>` lets `setup` restore both instead of failing as `SKILL_CONFLICT`.
- **A path through a file or a symlink loop counts as nothing there** in `skillIssues` and the installed-package check (slice 04 review): a Skill under a file is a missing `SKILL.md` (`SKILL_MISSING` once installed), and a docs folder that loops or a docs path holding NUL is `SKILL_INVALID`, not `INTERNAL`.
- **A placement whose record write fails is taken back** (final review): the placed entry is moved to a `.<name>-new-<uuid>` sibling and deleted, and what it replaced is renamed back, before the error goes on. Otherwise a recoverable failure, such as `skills.json` denied for a moment, left the new copy unclaimed, and the re-run failed as `SKILL_CONFLICT` on the sync's own copy.
- **A symlink loop on a path counts as nothing there across the sync** (final review): a Skill under a loop in the installed package is `SKILL_MISSING`, and a recorded link replaced by one that loops is not the sync's (`SKILL_CONFLICT` if still declared, `kept` if dropped), not `INTERNAL`. A declared Skill path holding NUL anywhere is `SKILL_INVALID`.
- **A `SKILL.md` that is a symlink is a `skillIssues` issue** (final review): npm does not pack a symlink, so the Operator would get `SKILL_MISSING`.
- **Known limits** (slice 03 re-review, slice 04 review): Node has no rename that refuses to overwrite, so an entry created at a target between the move-aside and the rename-in is replaced; a crash between a filesystem step and its record write leaves a path the record does not claim, which the re-run fails safe on as `SKILL_CONFLICT`; `update` without a record does not check the release's Skill declarations, since it syncs none; symlinks nested inside a Skill or docs folder may point outside the package and are copied as what they point to, which grants nothing new since the package already runs install scripts; two links folders that do not exist yet and differ only in case on a case-insensitive volume are caught only when the second link is placed, as `SKILL_CONFLICT` after the install; and npm 12 prints `agentcli` and a one-element array of it identically, so a registry declaration wrapped in an array passes the plan and is caught by the check of the installed package.

### Environment

`setup` and `update` declare optional `HOME`, `XDG_CONFIG_HOME` and `CLAUDE_CONFIG_DIR` (ADR 0003).

- `HOME` falls back to `os.homedir()`.
- The record's folder is `configDir(ctx.cli, ctx.env)`.
- Declaring these variables is what lets a test point the whole machine at a scratch folder through `cli.run`'s `env`, which defaults to empty. It also keeps a developer's real home out of every test.

### Commands

Both commands are `effect: "write"` with no Target. The changes they make can be undone by running them again, and `--dry-run` shows the plan (ADR 0001). Their data, plan steps, `update`'s install rule and the Setup Line are as in the setup spec. The changes are:

- **`SKILL_INVALID`** (failure): `plan` runs `skillIssues` on the running package and fails before installing. `details.issues` lists the issues, and the hint addresses the Author.
- **Stale-Skills notice dropped:** root `--help` no longer names a recorded Skills version, and an invalid `skills.json` no longer affects `--help`. That notice was the CLI pointing at its own Skills, which the kernel spec rules out. `update` still syncs when the record's version differs from the running version.
- **Cancellation:** when the call's signal aborts during an npm step, the `npm` Resource sends SIGTERM to npm and waits for it to exit, within the kernel's `ABORT_GRACE_MS`.
  - The step then fails as `NPM_FAILED` with `details.signal`. The hint says the install may be partial and to re-run `<cli> setup`.
  - The call ends inside the grace, with its own Error Line.
  - Without this wiring, `main()`'s `process.exit` would leave npm running as an orphan whenever the signal reached only the CLI's process.
  - No new code is added. The hint tells an agent what to do, and the setup spec's out-of-scope "Ctrl-C during the install" was only about finishing the step on purpose.

### Skills and docs sync

The sync is internal to `setup` and `update`, with no public hook. Only one adapter, the sync, would use a hook, so it would be a hypothetical seam. A hook can be added later without breaking anything. There is no separate skills package. Declaring, the record, sync rules, conflicts, `kept`, links, the copy fallback and the `docs` link are as in the skills spec.

### Slices

Each slice has one ticket under [issues/](issues/), done in this order with no release between them. A Skill is never written before the record that owns it exists, so "no record → leave Skills alone" holds at every step.

| # | Slice |
|---|---|
| 01 | Package skeleton, peer deps, `test:pack` for both packages, the `npm` Resource (npm beside Node, signal-aware), `setup` without Skills, the Setup Line, `setupLineOf`, the npm Error Codes |
| 02 | `update`: detecting a global install, `NOT_GLOBAL_INSTALL`, never downgrading |
| 03 | The Skill sync: `agentcli.skills`, `skillIssues` / `SKILL_INVALID`, copies and links, the `skills.json` record, `SKILL_CONFLICT`, `SKILL_MISSING`, `CLAUDE_CONFIG_DIR`, removals and `kept`, the dry-run listing; the kernel's `isShipped` export |
| 04 | Docs in each Skill: a symlink, or a copy where a link cannot be made; a link-folder copy holds the docs as files |
| 05 | Example CLI with `setup`/`update`, the ship-a-cli how-to, README, ADR 0009's title and ADR 0014 to accepted |

## Testing Decisions

- **What a good test is:** a test checks what an Operator, Caller or Author can observe. That means the exit code, the Error Line, `RunResult.data` and `dryRun`, the npm argv the fake received, and the files and links in the scratch home. It never checks a module's internals, and it never asserts what the fake npm was told to return.
- **Seams:**
  - The main seam is `cli.run` on a CLI built with `globalSetup()`.
    - Most tests run it with `resources: [replace(npm, fake)]` and with `env` pointing `HOME`, `XDG_CONFIG_HOME` and `CLAUDE_CONFIG_DIR` at a scratch folder. The fake answers `view`, `exec` and `install`, writes the "installed" package into a scratch prefix on install, and records each argv.
    - A few tests run it without `replace`, on the real npm beside Node: a prefix holding a UUID, a project `.npmrc` or workspaces, `update` from a dev build, and cancellation. The cancellation test uses a spawned fixture CLI whose npm step blocks: it sends SIGTERM and expects the call to end with the `NPM_FAILED` hint within the grace and no npm child left behind.
  - `skillIssues` and `setupLineOf` are tested directly, as an Author's test would call them.
  - `test:pack` installs both tarballs into one scratch project, type-checks it, and runs a CLI's `setup --help`.
- **Symlink failure:** a test simulates it by stubbing `node:fs` `symlink` to reject with `EPERM`, as v0.1.3 did. No real Windows run is needed.
- **Acceptance:** [behaviours.md](behaviours.md) lists every behaviour v0.1.3's setup and skills tests pinned, with lines changed by this spec rewritten and linked. A slice is done when every line in its groups has a test.
- **Prior art:** `34bc5a1:test/setup.test.ts`, `skills-sync.test.ts` and `setup-machine.ts`, the fake machine. Also the kernel's `examples/todo/test/todo.test.ts` for `cli.run` with `replace`.
- **How slices are built:** test-first (`/tdd`): one behaviour, its test, then the code.

## Out of Scope

- `doctor` (kernel spec, Further Notes).
- Installs by pnpm, yarn or bun. `update` refuses them as `NOT_GLOBAL_INSTALL`.
- Installing a subset of Skills, Skills for a dependency install, and installing through Vercel's `skills` CLI (skills spec).
- A public post-install hook.
- The stale-Skills notice in root `--help`.
- Printing upgrade steps from `CHANGELOG.md`.
- The docs-lint `checkDocs` Skill checks, which come with the docs-lint package.
- Publishing. The release is the user's call.

## Further Notes

- The kernel spec's deferred item "setup-package Skill checks" is `skillIssues` here.
- After slice 05, check `globalSetup`'s options and the `npm` Resource's shape against the example and the how-to. Any narrowing found is recorded here, as the kernel spec did under Author API.
- **Checked after slice 05: no change.** The example and the how-to's CLI call `globalSetup()` with no options, and the how-to's tests type their fake as the exported `NpmRun`, a plain `async (args) => ({ code, stdout, stderr })` that `replace(npm, fake)` accepts with no wrapper. `registry` and `links` stay: the how-to names their uses, a read mirror and another harness's folder, and each is pinned by the package's own tests. A fake tells npm's calls apart by their argv (`exec`, `view … version`, `view … agentcli --json`, `install`), so those argv are part of what an Author's test relies on, and the how-to lists them.
