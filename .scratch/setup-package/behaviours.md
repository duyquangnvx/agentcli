# Setup package behaviours

This is the acceptance list for the [setup package spec](spec.md). It holds every behaviour that v0.1.3's setup and skills tests pinned (`34bc5a1:test/setup.test.ts`, `skills-sync.test.ts`, `cli-package.test.ts`). Lines that this spec changes are rewritten and linked to the spec. A slice is done when each line in its groups has a test.

"Fake npm" means the `npm` Resource replaced in `cli.run`. "Real npm" means the npm beside Node.

## Setup Line (01)

- A scoped name with a registry gets `--@scope:registry=<url>`: `npx -y --@acme:registry=<url> @acme/tool@latest setup` (setup.test.ts)
- An unscoped name with a registry gets `--registry=<url>`, and a package without a registry gets no flag (setup.test.ts)
- A `registry` option on `globalSetup` makes npm install from that registry instead of `publishConfig.registry`, and `setupLineOf(dir, { registry })` carries it (setup.test.ts)
- `setup --help` describes setup without a Setup Line (setup.test.ts)

## setup and npm (01)

- `setup` installs `<name>@<latest>` globally, and every npm call carries the registry flag (setup.test.ts)
- `setup` reinstalls a version that is already installed, to repair it (setup.test.ts)
- `setup --dry-run` returns `{ package, from, latest, prefix }` and makes no install call (setup.test.ts; the Skill lists come in 03)
- Real npm: `setup` and `update` find a global prefix whose path holds a UUID, which npm redacts in its own output (setup.test.ts)
- Real npm: the prefix is found from inside a project whose `.npmrc` sets another prefix, and from inside a project with workspaces (setup.test.ts)
- npm exiting non-zero fails as `NPM_FAILED`, exit 1, with `details.argv` (`["npm", ...]`) and the last lines of stderr, leading noise dropped (setup.test.ts)
- A prefix that is not one absolute path fails as `NPM_FAILED`, with npm's stdout in `details.stdout` (setup spec)
- `npm view` answering E404 fails as `PACKAGE_NOT_FOUND`, naming the package and the registry (setup.test.ts)
- A package missing from npm's own configured registry gives `details.registry: null` (setup.test.ts)
- A dependency the registry lacks (E404 from `install`) fails as `NPM_FAILED` with npm's stderr (setup.test.ts)
- npm denied a write to the prefix fails as `WRITE_DENIED` (exit 5), with the hint naming the path (setup.test.ts)
- Without `packageDir` in `createCli`, `setup` fails as `INTERNAL`, naming the missing option (skills spec)
- SIGTERM during an npm step stops npm and ends the call within the kernel's grace as `NPM_FAILED`, with `details.signal` and a hint to re-run setup, and no npm child stays behind ([spec](spec.md), Cancellation)
- Kernel and setup tarballs install side by side, type-check, and run `setup --help` (spec, Testing)

## update (02)

- `update --dry-run` returns `{ package, from, latest, prefix, upToDate: false, skills }` and makes no install call (setup.test.ts)
- `update` installs the latest version globally from the package's registry (setup.test.ts)
- `update` refuses a package that is not the npm global install, as `NOT_GLOBAL_INSTALL` (exit 2), with the Setup Line as hint (setup.test.ts)
- `update` refuses a global install that is a symlink, as made by `npm link` (setup.test.ts)
- Real npm: `update` from a dev build fails as `NOT_GLOBAL_INSTALL` and changes nothing (setup.test.ts)
- `update` on latest (`1.2.0`/`1.2.0`), ahead of latest (`1.10.0`/`1.9.0`), or on a release ahead of the prerelease (`2.0.0`/`2.0.0-beta.3`) exits 0 with `upToDate: true` and no install (setup.test.ts)
- `update` installs a release over its own prerelease (setup.test.ts)

## Skill checks (03)

- `skillIssues` reports an `agentcli` field of the wrong shape (cli-package.test.ts, moved from `createCli`)
- `skillIssues` reports a declared Skill folder without `SKILL.md`, and one whose `SKILL.md` is a folder (cli-package.test.ts)
- `skillIssues` reports two Skills with one base name (cli-package.test.ts)
- `skillIssues` reports a Skill holding its own `docs` folder (cli-package.test.ts)
- `skillIssues` reports a Skill path not in `files`. A parent folder, the path itself, a glob, or no `files` field all pass (cli-package.test.ts, using the kernel's `isShipped`)
- `skillIssues` of the example CLI is empty (cli-package.test.ts)
- `setup` with Skill issues fails as `SKILL_INVALID`, listing them in `details.issues`, and installs nothing ([spec](spec.md), Commands)

## Skill sync (03)

- `setup` copies every declared Skill to `~/.agents/skills` and links each in `~/.claude/skills` (setup.test.ts)
- `setup` copies the Skill from the installed package, not the running one (setup.test.ts)
- `setup` replaces an earlier copy and an earlier link, linking `.claude` relatively to the copy (setup.test.ts)
- `setup` copies the Skill into a link folder where a symlink cannot be made (setup.test.ts)
- `setup --dry-run` lists the install, the copy and every link, and touches nothing (setup.test.ts)
- `setup --dry-run` from an older version lists the latest's Skills, read from the registry (setup.test.ts)
- `setup` records the installed version and every copy and link it wrote in `skills.json` (setup.test.ts)
- `setup` writes `skills.json` under `XDG_CONFIG_HOME` when it is set (setup.test.ts)
- `setup` links each Skill under `CLAUDE_CONFIG_DIR` when it is set, and records that link (setup.test.ts)
- `setup --help` and `update --help` list `CLAUDE_CONFIG_DIR` (setup.test.ts)
- `setup` of a CLI without Skills installs it and records `skills: {}` (setup.test.ts)
- `setup` from a package that does not ship its Skill keeps the Skill in place and fails as `SKILL_MISSING` (setup.test.ts)
- `setup` over an unrecorded `~/.agents/skills` copy fails as `SKILL_CONFLICT` and installs nothing (setup.test.ts)
- `setup` over an unrecorded `~/.claude/skills` entry, with no copy in the way, fails as `SKILL_CONFLICT` (setup.test.ts)
- `setup` and `update` fail as `SKILL_CONFLICT` when the installed package declares a Skill over an unrecorded folder (setup.test.ts, skills-sync.test.ts)
- `update` recopies a Skill already at its target from the newly installed package (setup.test.ts)
- `update` without `skills.json` installs the CLI and touches no Skill folder (setup.test.ts)
- `update` installs Skills the new version adds, replaces kept ones and removes dropped ones (skills-sync.test.ts)
- Re-running `setup` after a version dropped a Skill removes it (skills-sync.test.ts)
- `update --dry-run` lists the next version's adds, replacements and removals, and changes nothing (skills-sync.test.ts)
- `update` removes a link recorded under a `CLAUDE_CONFIG_DIR` that is no longer set (skills-sync.test.ts)
- `update` leaves a dropped Skill's copy that changed since install, lists it as `kept`, and removes its link (skills-sync.test.ts)
- `update` syncs Skills and rewrites the record when `npm i -g` already installed the latest (skills-sync.test.ts)
- `update` fails as `SKILL_CONFLICT` over a recorded link repointed away from its copy, and leaves it (skills-sync.test.ts)
- `setup` and `update` replace a recorded copy or link-folder copy of a declared Skill changed since it was written, and list it in `overwritten`, the dry run too (skill-sync.test.ts)
- `update` leaves a dropped Skill's link that was repointed away from its copy, and lists it as `kept` (skills-sync.test.ts)
- Dropped: root `--help` naming the recorded Skills' version, and root `--help` with a malformed `skills.json` ([spec](spec.md), Commands)

## Docs in each Skill (04)

- `setup` gives each Skill a `docs` link to the installed package's docs folder (skill-docs.test.ts)
- Where a symlink cannot be made, each Skill's `docs` is a copy, and `update` replaces it with the new version's (skill-docs.test.ts)
- `update` removes a dropped Skill's link-folder copy, whose `docs` link a copy cannot keep relative (skill-docs.test.ts)

## Example and docs (05)

- `pnpm example setup --dry-run` and `update --help` run on the source (spec, Slices)
- The example's README and Skill hold `setupLineOf`'s line, checked by a test (setup spec, Docs)
