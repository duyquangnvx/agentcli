---
"@duyquangnvx/agentcli": patch
---

`createCli`'s error lists the other issues of a command that fails to compile, such as a missing description, an input field or env variable without `.describe()`, an Error Code not in UPPER_SNAKE_CASE or a positional that is no input field, so its author fixes the definition in one round. Its examples are checked once it compiles, since they are checked against the input it is called with.
