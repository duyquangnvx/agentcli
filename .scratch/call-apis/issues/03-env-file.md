# 03: The env file

Status: resolved

**What to build:** `main()` reads declared variables from `$XDG_CONFIG_HOME/<cli>/.env`, else `~/.config/<cli>/.env`, under the process environment, which wins. `run()` reads no file. See "The env file" in `../spec.md`.

**Blocked by:** None

- [x] A variable only in the file reaches `ctx.env`; one in both comes from the process environment; an empty process value falls through to the file, and an empty file value counts as unset
- [x] A missing file changes nothing; an unreadable one fails as `ENV_FILE_UNREADABLE`, exit 5, naming the path
- [x] `XDG_CONFIG_HOME` is respected, and an empty one counts as unset
- [x] The `MISSING_ENV` hint, command help and root help name the file's path
- [x] No value from the file appears in any output, including on `ENV_INVALID`
- [x] Tests drive the file reading through a function that takes the path and an `EnvSource`, not the real home directory
- [x] ADR 0005 records the file and its precedence; README's "Not included" no longer implies env has no file fallback
