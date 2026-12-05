---
"@duyquangnvx/agentcli": minor
---

**Breaking:** a `File` from `ctx.openFile(path)` prints as `{"path","size","type"}` instead of `{"name","size","type"}`, at any depth in the data, a Dry Run's changes, a `FormData`'s parts and error details, so the next command can take the file. `path` is the absolute, native path the given one resolves to in the working folder. A caller that read `name` from such a file takes the basename of `path`. Any other `File`, one rewrapped with `new File([file], file.name, { type })` included, still prints `{"name","size","type"}`, and `cli.run(...)` still returns the `File` itself in `data`.
