---
"@duyquangnvx/agentcli": minor
---

**Breaking:** `checkConformance` fails three new checks on a call that succeeds: `stdout-binary` when stdout holds a NUL byte or bytes that are not UTF-8; `content-in-data` when a string in the data is 30,000 characters or longer, or is a base64 `data:` URL at any length, with a message naming `ctx.saveFile`; and `output-file` when an Output File that the command's `output` places in the data names no file, one it cannot read, or one of another size. Each call gets `AGENTCLI_OUTPUT_DIR` set to a folder of the run's own, removed afterwards, so no `.<bin>/output/` lands in the working folder. A CLI that prints such content writes it with `ctx.saveFile` instead. See the [testkit reference](https://github.com/duyquangnvx/agentcli/blob/main/packages/agentcli/docs/reference/testkit.md#checks).
