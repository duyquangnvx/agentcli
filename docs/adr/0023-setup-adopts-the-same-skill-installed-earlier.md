---
status: accepted
---

# `setup` and `update` adopt the same Skill installed earlier

Amends [ADR 0014](0014-a-cli-ships-a-folder-of-skills.md), which refused every Skill folder or link `skills.json` did not record. Two installs leave a declared Skill in place with no record: an agentcli 0.1.x version of the same CLI, which copied it to `~/.agents/skills/<name>` and linked it from `~/.claude/skills/<name>` but recorded nothing, and another installer following the same copy-plus-links layout. `setup` refused both as `SKILL_CONFLICT`, and `update` without a record left Skills alone, so the new CLI kept the old Skill.

`setup` and `update` now **adopt** such a Skill when its copy at `~/.agents/skills/<name>` is a folder holding a `SKILL.md` whose frontmatter `name` is the declared Skill's name, and each link path is missing, a link that resolves to that copy, or a folder whose `SKILL.md` is the copy's byte for byte (a copy where a link could not be made). Before replacing it, they copy the old copy to `<config folder>/skills-backup/<name>-<hash prefix>`, outside every folder a harness scans, and name that path as `backup` in the result's `skills.adopt`. Then they record the Skill and replace it as a sync of a recorded Skill would. Anything else at those paths still fails as `SKILL_CONFLICT`: a copy with no `SKILL.md`, a different `name` or none, a link that points elsewhere, or a link folder holding different text. `update` without a record syncs only when a declared Skill is adoptable; with nothing to adopt, as for a CLI run through `npx` or as a dependency that never ran `setup`, it still leaves Skills alone.

The rule rests only on the Agent Skills `SKILL.md` format and the layout ADR 0014 chose. agentcli reads no other installer's files, such as a lock file, and names no hub or installer, so it holds for any installer that follows the layout. The frontmatter is read by a narrow reader: a top-level `name:` line with a plain or quoted value, between `---` fences. agentcli has no YAML dependency, and the Agent Skills format limits `name` to lowercase letters, digits and hyphens, so a value the reader cannot read is not a valid name; a misread can only refuse, never adopt.

Known limit, accepted: after adoption the other installer still holds its own record of the Skill and may overwrite the copy on its next update. The CLI's next `update` then finds a recorded copy changed since it was written, replaces it and lists it as `overwritten`. agentcli does not touch another installer's state. The reverse order, the CLI first and another installer after, is that installer's behaviour.

## Considered Options

- Reading another installer's lock file, such as `~/.agents/.skill-lock.json`, to tell its Skills apart: rejected, it ties agentcli to one installer's private format.
- Adopting by folder name alone: rejected, a user's own folder of the same name would be replaced.
- Requiring a link-folder copy to hash equal to the copy: rejected, Node's `cp` rewrites relative symlinks inside it to absolute ones, so an agentcli 0.1.x fallback copy hashes differently from the copy it came from.
- Moving the old copy into the backup with `rename`: rejected, the config folder may be on another file system than `~/.agents`; it is copied, and the sync's own swap removes the original.
- Adding a YAML parser to read the frontmatter: rejected, a runtime dependency for one constrained field.
