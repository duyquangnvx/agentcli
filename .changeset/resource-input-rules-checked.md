---
"@duyquangnvx/agentcli": patch
---

A rule across a Resource's input fields, from `.refine()`, `.superRefine()` or `.check()` on its `input` object, runs on every command that uses the Resource, directly or through another Resource: input that breaks it fails `INVALID_INPUT` (exit 2) before `create`, where agentcli dropped the rule without a word. Its message stands on the Error Line as `Invalid input: <message>`, after any broken rule of the command's own. See the [defineResource reference](https://github.com/duyquangnvx/agentcli/blob/main/packages/agentcli/docs/reference/define-resource.md#what-a-resource-declares).
