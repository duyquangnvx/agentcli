# 03: Eval task that removes the right todo

Status: ready-for-agent

Belongs to the eval sprint (E in the completion map); the rest of Target is resolved.

**What to build:** A task in the eval ([eval](../../eval/spec.md)) that asks the agent to remove one todo from a store holding several with similar titles, using the example CLI's `remove`. Scored by state. See `../spec.md`.

**Blocked by:** 02, the eval sprint (`../../eval/spec.md`)

- [ ] The task passes only when the named todo is gone and every other todo is unchanged
- [ ] Its result records whether the agent ran a dry run before the real call
