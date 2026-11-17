# 01: Define a resource and use it from a command

Status: ready-for-agent

**What to build:** `defineResource({ env?, errors?, create, dispose? })` and `uses` on `defineCommand`, typed into `ctx`; the resource's `env` and `errors` joined into the command's; reserved `uses` keys rejected; one instance per call, created before `plan`/`run` and disposed after under `DISPOSE_GRACE_MS`; the phase-aware `fetch` in `create`; `RunOptions.resources` with `replace`. No resources using resources yet. See `../spec.md`.

**Blocked by:** ../../calling-conventions/issues/01-ctx-fail.md

- [ ] A command with `uses: { db }` gets a typed `ctx.db`; reading `ctx.db` without `uses` is a type error
- [ ] `uses: { env }` or another Context field name is a type error and a `createCli` issue
- [ ] Without the resource's variable, the command fails `MISSING_ENV` before `create` runs; a command not using it is unaffected
- [ ] `--help` and `--schema` list the resource's variables and Error Codes on each command that uses it
- [ ] A code the resource declares, thrown through `create`'s `fail` or from `run`, keeps its Exit Class instead of `INTERNAL`
- [ ] A resource's client that POSTs during `plan` fails `UNSAFE_METHOD_IN_PLAN`; the same client POSTs in `apply`
- [ ] `dispose` runs after success, after a thrown `CliError`, after any other throw and after a dry run
- [ ] A `dispose` that throws, or hangs past `DISPOSE_GRACE_MS`, leaves exit 0 and the data, and logs to stderr
- [ ] `cli.run(argv, { resources: [replace(db, fake)] })` gives `ctx.db === fake`, never calls `create` or `dispose`, and runs with no `DB_URL` set
- [ ] `replace(db, fake)` with a fake of the wrong type is a type error
- [ ] Reading an undeclared variable on `ctx.env` is a type error on a command without `env`
- [ ] An `### Added` line in CHANGELOG
