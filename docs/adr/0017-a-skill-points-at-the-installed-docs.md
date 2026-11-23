---
status: accepted
---

# A Skill points at the installed docs through `--version`

Amends [ADR 0014](0014-a-cli-ships-a-folder-of-skills.md), which linked the docs folder into each installed Skill as `docs/` and kept a CLI's workflows in its Skill. A Skill now holds its description and a Skill Header; the workflows and what to do on each error live in the docs folder, starting at `README.md` or the file the Skill names. The Skill Header runs `` !`<bin> --version 2>&1 || echo "<bin>: not installed"` ``, which Claude Code replaces with its output when the Skill loads, and piped `--version` prints `{ version, docs, changelog }` with the docs folder's and the declared changelog's absolute paths. The agent then reads the docs of the version that runs, so a Skill installed by an older `setup`, copied by hand or synced by another tool never teaches stale workflows, and the docs no longer need a link: `setup` stops linking them, and a Skill holding a `docs` folder is no longer an issue.

`skillHeaderOf(packageDir, { start? })` returns the header, with `allowed-tools` for that `--version` call and for reading the docs under any `node_modules/<package>/`, the Setup Line with its registry flag, and the steps for a sandbox that refuses it and for nvm. Authors paste it and assert it in a test; `setup` does not check it, since a header that changes in a later agentcli would otherwise fail every older CLI's install. The header tells an agent whose harness shows the `!` line unrun to run `<bin> --version` itself, so a harness without that syntax does not reinstall a CLI already there.

## Considered Options

- Keeping the workflows in the Skill with a linked `docs/`: rejected, the Skill drifts from the installed version whenever it is installed outside `update`.
- `setup` inserting the header when it installs: rejected, the Skill in the repo and the one installed would differ, and a Skill synced straight from the package would lack it.
- Generating the whole `SKILL.md` from `package.json`: rejected, the description is the one part an author must write.
- `--version` printing text lines (`docs <path>`): rejected, piped stdout is JSON ([ADR 0006](0006-stdout-only-data.md)).
