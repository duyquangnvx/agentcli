---
"@duyquangnvx/agentcli": patch
---

`setup` and `update` finish a Skill Sync that stopped part-way. A link a stopped run placed but did not record, a link to the recorded copy or a copy of it where no link can be made, is taken as the CLI's own, replaced or, once its Skill is dropped, removed, instead of failing `SKILL_CONFLICT` on every later run until it is deleted by hand, and a `.<name>-old-<uuid>` folder beside such a link path is put back or deleted. A dropped Skill whose changed copy is kept stays recorded until its links are removed, so a run stopped in between no longer leaves its links behind. See the [setup reference](https://github.com/duyquangnvx/agentcli/blob/main/packages/agentcli/docs/reference/setup.md#setup).
