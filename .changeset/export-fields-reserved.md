---
"@duyquangnvx/agentcli": minor
---

**Breaking:** a List Command may not declare an input field `export` or `outputDir`, which the framework now adds; `createCli` rejects it. Rename the field.
