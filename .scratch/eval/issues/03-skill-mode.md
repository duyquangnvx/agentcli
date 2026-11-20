# 03: The with-Skill mode and the trigger tasks

Status: resolved

Built by [the eval package spec](../../eval-package/spec.md), which records where the build departs from this ticket.

**What to build:** Installing `example/skills/todo/SKILL.md`, which [skills](../../skills/spec.md) ticket 01 writes, into each run folder's `.claude/skills/todo` in the with-Skill mode, and tasks 9 and 10, whose prompts never name the CLI. A ref without the Skill runs only the without-Skill mode. See `../spec.md`.

**Blocked by:** 01, and `../../skills/issues/01-declare-skills-in-package-json.md`

- [x] In the with-Skill mode the stream's init event lists the `todo` Skill under the spec's flags; in the without-Skill mode it lists none
- [x] Tasks 9 and 10 run in both modes and the report shows them per mode
- [x] A ref without `example/skills/todo/SKILL.md` is reported as without-Skill only, not as failed
