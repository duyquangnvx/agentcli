# `@duyquangnvx/agentcli/setup` installs with the npm beside Node, then copies the skill from the install

`setup` and `update` run npm as `process.execPath <npm-cli.js>`, where `npm-cli.js` is the npm that ships beside the running Node, never the first `npm` on `PATH`. Under nvm, the `npm` on `PATH` can belong to another Node, and the new version then lands beside the old one, which keeps running. They first install `<name>@<latest>` globally, then copy the skill from the **installed** package, so the skill always matches the CLI that will run, and a copy made under `npx` does not point into a cache npm may clear. The skill is copied to `~/.agents/skills/<skill>`, the harness-neutral home, and each other harness's folder, `~/.claude/skills` by default, gets a relative symlink to that copy, or a copy where a symlink cannot be made. One copy means `update` replaces one folder and every harness sees the new skill.

## Considered Options

- The first `npm` on `PATH`: rejected, the nvm case above.
- Copy the skill from the running package: rejected, under `npx` it is a cache, and during `update` it is the old version.
- Have the newly installed CLI copy its own skill: rejected for now, it costs a second process and a contract between versions, and nothing yet installs its skill differently from one version to the next.
- A copy in every harness folder: rejected, `update` would have to find and replace each one, and a missed one drifts.
