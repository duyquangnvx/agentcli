# 01: `agentcli/setup` entry and `update`

Status: ready-for-agent

**What to build:** The `agentcli/setup` subpath with `globalSetup({ packageDir, skill?, npm?, home?, links? })` returning `{ setup, update, setupLine }`, where this ticket makes `update` real (installing the CLI, recopying an existing skill) and `setup` a stub left for 02. The real npm runner, the Biome import boundary, the `exports` entry and `test:pack` importing it. ADR 0009. See `../spec.md`.

**Blocked by:** None

- [ ] `update --dry-run` from a fake global install shows `{ package, from, latest, prefix, skill }`; `update` runs `npm install -g <name>@<latest>` with the registry flag through the fake runner
- [ ] On or ahead of `latest`, `update` changes nothing and says so in `data`
- [ ] Run from a symlinked or non-global `packageDir`, `update` fails as `NOT_GLOBAL_INSTALL` with the Setup Line as hint
- [ ] npm exiting non-zero gives `NPM_FAILED` with argv and stderr tail in `details`; `EACCES` gives `WRITE_DENIED`
- [ ] A skill already at `~/.agents/skills/<skill>` is recopied from the installed package; a missing one stays missing
- [ ] `setupLine` is `npx -y --@scope:registry=<url> @scope/name@latest setup` for a scoped name with `publishConfig.registry`, and has no flag without one
- [ ] Biome fails an import of `./setup/` from the rest of `src/`, and an import from `src/setup/` of anything but `../index.ts` and `node:*`
- [ ] `test:pack` imports `agentcli/setup` and builds a CLI with it
- [ ] `### Added` line in CHANGELOG
