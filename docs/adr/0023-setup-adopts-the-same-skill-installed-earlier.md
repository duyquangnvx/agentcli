---
status: accepted
---

# `setup` and `update` adopt the same Skill installed earlier

Amends [ADR 0014](0014-a-cli-ships-a-folder-of-skills.md), which refused every Skill folder or link `skills.json` did not record. Two installs leave a declared Skill in place with no record: an agentcli 0.1.x version of the same CLI, which copied it to `~/.agents/skills/<name>` and linked it from `~/.claude/skills/<name>` but recorded nothing, and another installer following the same copy-plus-links layout. `setup` refused both as `SKILL_CONFLICT`, and `update` without a record left Skills alone, so the new CLI kept the old Skill.

`setup` and `update` now **adopt** such a Skill when its copy at `~/.agents/skills/<name>` is a folder holding only files, folders and links, with a `SKILL.md` whose frontmatter `name` is the declared Skill's name, and each link path is missing, a link that resolves to that copy, or a folder whose `SKILL.md` has the copy's bytes (a copy where a link could not be made). Anything else at those paths still fails as `SKILL_CONFLICT`: a copy with no `SKILL.md`, a different `name` or none, something other than a file, folder or link inside it, a link that points elsewhere, or a link folder holding different bytes. `update` without a record syncs only when a declared Skill is adoptable; with nothing to adopt, as for a CLI run through `npx` or as a dependency that never ran `setup`, it still leaves Skills alone.

Adopting keeps the old copy at `<config folder>/skills-backup/<name>-<hash prefix>`, outside every folder a harness scans, and names that path as `backup` in the result's `skills.adopt`. The backup is staged beside its final path and renamed into place, so a failed copy leaves no partial backup. `skills-backup` must be a real folder, not a link or a file, and nothing already at the backup path is deleted: a backup of the same copy, left by an earlier run, is kept, and anything else there fails as `SKILL_CONFLICT`. These checks run in the plan too, so `--dry-run` refuses what the run would. Then they record the Skill with the links it adopts, and only then replaces the copy, so a run stopped at any later step leaves a record from which a re-run finishes the sync. The copy is replaced only while it is still what was backed up; a Skill swapped in meanwhile fails as `SKILL_CONFLICT`, is left, and is dropped from the record.

The rule rests only on the Agent Skills `SKILL.md` format and the layout ADR 0014 chose. agentcli reads no other installer's files, such as a lock file, and names no hub or installer, so it holds for any installer that follows the layout. The frontmatter is read by a narrow reader that refuses whatever it does not fully understand: `name` must sit on one top-level `name:` line, as a plain or quoted value of lowercase letters, digits and hyphens, the limit the Agent Skills format sets; any other top-level line must be a plain `key:`, and a continuation, block or flow scalar, anchor, alias, tag, duplicate `name`, quoted or complex key, merge key, tab indent or value left open on its line means the Skill is not adoptable. A misread can only refuse, never adopt.

Known limit, accepted: after adoption the other installer still holds its own record of the Skill and may overwrite the copy on its next update. The CLI's next `setup`, or its next `update` that installs a new version, then finds a recorded copy changed since it was written, replaces it and lists it as `overwritten`; an `update` already at the latest version with its record current changes nothing. agentcli does not touch another installer's state. The reverse order, the CLI first and another installer after, is that installer's behaviour.

## Considered Options

- Reading another installer's lock file, such as `~/.agents/.skill-lock.json`, to tell its Skills apart: rejected, it ties agentcli to one installer's private format.
- Adopting by folder name alone: rejected, a user's own folder of the same name would be replaced.
- Requiring a link-folder copy to hash equal to the copy: rejected, Node's `cp` rewrites relative symlinks inside it to absolute ones, so an agentcli 0.1.x fallback copy hashes differently from the copy it came from.
- Moving the old copy into the backup with `rename`: rejected, the config folder may be on another file system than `~/.agents`; it is copied, and the sync's own swap removes the original.
- Adding a YAML parser to read the frontmatter: rejected, a runtime dependency for one constrained field.
- Treating links that resolve to a recorded copy as recorded, instead of recording the adopted links before replacing: rejected, it would widen what every sync accepts as its own, not only adoption.
