---
"@duyquangnvx/agentcli": patch
---

`createCli` reports an input field `outputDir` on a write job whose status command declares `savesFiles`, which the framework's `--output-dir` silently replaced, and reports `outputDir` on a List Command that saves files once instead of twice. A status command's `run` no longer gets `outputDir` when the write job that resumes it was called with `--output-dir`, as when it is called itself. A Resource's input field that collides with another field is reported with the definition's other issues, not only after they are fixed.
