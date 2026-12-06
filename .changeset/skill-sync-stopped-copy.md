---
"@duyquangnvx/agentcli": patch
---

`setup` and `update` take a Skill's copy that a stopped run placed but did not record as the CLI's own when it holds exactly the files that run placed. Such a copy is replaced without being listed under `overwritten`, and removed once its Skill is dropped, instead of being left behind, kept, or adopted with a backup. A copy changed by hand since the stop is still listed under `overwritten` or `kept`, as before. See the [setup reference](https://github.com/duyquangnvx/agentcli/blob/main/packages/agentcli/docs/reference/setup.md#setup).
