---
"@duyquangnvx/agentcli": patch
---

A relative `XDG_CONFIG_HOME` or `XDG_CACHE_HOME`, such as `conf`, is ignored as the XDG Base Directory Specification requires, so the config folder falls back to `$HOME/.config/<name>` and the Update Check's cache to `$HOME/.cache/<name>/`, as when the variable is unset. Before, the folder depended on the working folder, so the env file, the token store and setup's record moved with `cd`.
