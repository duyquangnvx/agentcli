# 01: Define a resource and use it from a command

Status: ready-for-agent

**What to build:** `defineResource({ env?, create, dispose? })` and `uses` on `defineCommand`, typed into `ctx`; the resource's `env` joined into the command's; one instance per call, created before `plan`/`run` and disposed after, in success and failure; `dispose` errors logged; `RunOptions.resources` to replace one. No resources using resources yet. See `../spec.md`.

**Blocked by:** None

- [ ] A command with `uses: { db }` gets a typed `ctx.db`; reading `ctx.db` without `uses` is a type error
- [ ] Without the resource's variable, the command fails `MISSING_ENV` before `create` runs; a command not using it is unaffected
- [ ] `--help` and `--schema` list the resource's variables on each command that uses it
- [ ] `dispose` runs after success, after a thrown `CliError` and after a dry run
- [ ] A `dispose` that throws leaves exit 0 and the data, and logs to stderr
- [ ] `cli.run(argv, { resources: [[db, fake]] })` gives `ctx.db === fake` and never calls `create` or `dispose`
- [ ] Reading an undeclared variable on `ctx.env` is a type error, for a command with no `env` too
- [ ] An `### Added` line in CHANGELOG
