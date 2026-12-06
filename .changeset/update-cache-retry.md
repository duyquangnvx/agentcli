---
"@duyquangnvx/agentcli": patch
---

On Windows, the Update Check cache and `/setup`'s `skills.json` no longer fail when another call holds them open: they are replaced as the token store is, retrying a transient `EPERM`, `EACCES` or `EBUSY` for up to 5 s, and a write that fails leaves no temporary file beside them. A write to `skills.json` still denied after 5 s fails `WRITE_DENIED`, as it did at once before. Both files are now written at mode 0600. See [ADR 0021](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0021-the-token-store-retries-transient-windows-errors.md).
