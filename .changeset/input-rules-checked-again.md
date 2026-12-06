---
"@duyquangnvx/agentcli": patch
---

A rule across a command's input fields, from `.refine()`, `.superRefine()` or `.check()` on its `input` object, runs again on a plain, job and List Command alike: input that breaks it fails `INVALID_INPUT` (exit 2) before `run` or `plan`, where 0.19.0 dropped the rule without a word. Its message stands on the Error Line as `Invalid input: <message>`, with no empty flag in front. See the [defineCommand reference](https://github.com/duyquangnvx/agentcli/blob/main/packages/agentcli/docs/reference/define-command.md#fields-every-command-has).
