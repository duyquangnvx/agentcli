# 03: The with-Skill mode and the trigger tasks

Status: ready-for-agent

**What to build:**

- The with-Skill and without-Skill modes. In the with-Skill mode, the ref's example Skill is installed in each run folder's `.claude/skills/todo`.
- The init-event check of Skills.
- Tasks 9 and 10, whose prompts never name the CLI.
- A ref without the Skill runs the without-Skill mode only.
- The report shows each task per mode.

See `../spec.md` (Tasks, Scoring) and the eval spec (Running, Tasks).

**Blocked by:** 01, 02

- [ ] Behaviours: Skill mode
- [ ] `pnpm check` passes
