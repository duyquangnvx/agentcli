---
status: accepted
---

# createCli finds its package from the calling module

Amends [ADR 0014](0014-a-cli-ships-a-folder-of-skills.md), where `createCli` read `package.json` from a `packageDir` its author computed as `new URL("..", import.meta.url)`. The right number of `..` depends on where the file sits, and a bundled bin inlines `src/cli.ts` into `dist/<name>.mjs`: a layout whose source and bundle sit at different depths has no value that works for both, and the CLI fails at startup on a `package.json` it cannot read.

So `createCli` takes `packageFrom: import.meta.url` in place of `packageDir`, and walks up from it to the nearest `package.json`, as Node finds a module's package scope. It takes a `file:` URL or an absolute path, to a file or a folder, so a test can still pass a scratch package folder. A relative path, a URL of another scheme, or no `package.json` up to the filesystem root is a `createCli` issue ([ADR 0002](0002-validate-commands-in-createcli.md)). `ctx.cli.packageDir` is the folder found. `skillIssues` takes the `Cli`, as `setupLineOf` and `skillHeaderOf` do, so `createCli` is the one place that finds the package.

## Considered Options

- Keeping `packageDir` and walking up from it: rejected. The name would promise the package root while taking any folder below it.
- No option, guessing from `process.argv[1]`: rejected. `cli.run` in a test runs under the test runner's argv, and the package would not be greppable from the code.
- Skipping a `package.json` without `name`, so a build's `dist/package.json` holding only `"type"` is passed over: rejected. It departs from Node and npm, and the issue `createCli` reports names the file it found.
- Relative paths, resolved against the working directory: dropped. They make the result depend on where the CLI is run from, the fault this ADR removes. So is a Windows path without a drive, such as `\acme\cli.ts`, which `isAbsolute` accepts but which resolves against the working directory's drive.
