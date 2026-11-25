---
status: accepted
---

# `setup` and `update` adopt the same Skill installed earlier

Amends [ADR 0014](0014-a-cli-ships-a-folder-of-skills.md), which refused every Skill folder or link `skills.json` did not record. Two installs leave a declared Skill in place with no record: an agentcli 0.1.x version of the same CLI, which copied it to `~/.agents/skills/<name>` and linked it from `~/.claude/skills/<name>` but recorded nothing, and another installer following the same copy-plus-links layout. `setup` refused both as `SKILL_CONFLICT`, and `update` without a record left Skills alone, so the new CLI kept the old Skill.

`setup` and `update` now **adopt** such a Skill when its copy at `~/.agents/skills/<name>` is a folder holding a `SKILL.md` whose frontmatter parses as YAML to a mapping whose `name` is a string equal to the declared Skill's name, and each link path is missing, a link that resolves to that copy, or a folder whose `SKILL.md` has the copy's bytes (a copy where a link could not be made). Anything else at those paths still fails as `SKILL_CONFLICT`: a copy with no `SKILL.md`, frontmatter that does not parse or whose `name` is missing, not a string or different, a link that points elsewhere, or a link folder holding different bytes. `update` without a record syncs only when a declared Skill is adoptable; with nothing to adopt, as for a CLI run through `npx` or as a dependency that never ran `setup`, it still leaves Skills alone.

Adopting first records the Skill in `skills.json` with the old copy's hash, the links it adopts and its `backup` path, `<config folder>/skills-backup/<name>-<hash prefix>`, outside every folder a harness scans. It then moves the old copy there with `rename`, which keeps its contents and modes, and places and links the new copy as a sync of a recorded Skill would, which drops `backup` from the record. The result names the path as `backup` in `skills.adopt`. `skills-backup` must be a real folder, not a link or a file, and nothing already at the backup path is replaced; either fails as `SKILL_CONFLICT`, in `--dry-run` too.

What is defended: what is on disk when a run starts and is not adoptable is never overwritten, and a run stopped at any step is finished by the next run or refused without overwriting anything. A record still holding `backup` tells the next run that an adoption is under way: it moves the copy aside if it is still the recorded one, refuses as `SKILL_CONFLICT` if another Skill now stands there, and places the new copy if the move already happened. A recorded link path is the CLI's own while it links to the recorded copy, even where the record still says a folder was there, or the link is absolute and the copy is gone. Not defended: another process changing these folders while `setup` or `update` runs.

The rule rests only on the Agent Skills `SKILL.md` format and the layout ADR 0014 chose. agentcli reads no other installer's files, such as a lock file, and names no hub or installer, so it holds for any installer that follows the layout. The frontmatter is read with the `yaml` package, a parser with no dependencies of its own; a document with errors or warnings is not adoptable.

Known limit, accepted: after adoption the other installer still holds its own record of the Skill and may overwrite the copy on its next update. The CLI's next `setup`, or its next `update` that installs a new version, then finds a recorded copy changed since it was written, replaces it and lists it as `overwritten`; an `update` already at the latest version with its record current changes nothing. agentcli does not touch another installer's state. The reverse order, the CLI first and another installer after, is that installer's behaviour.

## Considered Options

- Reading another installer's lock file, such as `~/.agents/.skill-lock.json`, to tell its Skills apart: rejected, it ties agentcli to one installer's private format.
- Adopting by folder name alone: rejected, a user's own folder of the same name would be replaced.
- Requiring a link-folder copy to hash equal to the copy: rejected, Node's `cp` rewrites relative symlinks inside it to absolute ones, so an agentcli 0.1.x fallback copy hashes differently from the copy it came from.
- A small reader for the `name` line instead of a YAML parser: rejected after review, it misread multi-line values and non-string names, and refused valid YAML.
- Copying the old copy into the backup, hashing it and re-checking before the swap: rejected after review, it defended only against other processes changing the folders mid-run, at the cost of much more code; a move keeps contents and modes, and the record makes every stop point resumable.
