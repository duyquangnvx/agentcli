---
"@duyquangnvx/agentcli": patch
---

A relative `HOME`, such as `op`, counts from the call's working folder everywhere: `configDir`, the env file, the auth token store, `setup`'s copies, links and record, and the Update Check's cache all start from the same home folder, `cli.run`'s `cwd` included. Before, `setup` resolved it against the process's working folder while the others used it as it was. See the [createCli reference](https://github.com/duyquangnvx/agentcli/blob/main/packages/agentcli/docs/reference/create-cli.md#the-config-folder).
