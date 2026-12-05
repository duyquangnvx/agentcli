---
"@duyquangnvx/agentcli": minor
---

`/testkit` exports `checkInstall(installed)`, which checks a CLI installed from its tarball, as a release's smoke test: it runs the bin named after the package without its scope, else the only bin, as `node <bin file> --version` with the Update Check silenced, and throws an `Error` naming what is wrong unless the version it reports equals the installed `package.json`'s. It is synchronous and runs on Windows. See the [testkit reference](https://github.com/duyquangnvx/agentcli/blob/main/packages/agentcli/docs/reference/testkit.md#checkinstall).
