# 03: Find the global prefix without npm's redacted output, and name a package the registry lacks

Status: ready-for-agent

**What to build:** Two fixes found running the real Setup Line of `@zp/ztask`. See `../spec.md`.

1. npm 12 redacts UUID-like strings in what it prints, so `npm prefix -g` under a prefix whose path holds a UUID returns `***` in its place. `setup` then fails as `SKILL_MISSING` and `update` as `NOT_GLOBAL_INSTALL`, both wrongly. Find the prefix in a way npm's redaction cannot touch: measure first what does (a flag or env that turns redaction off, npm's JSON output, a file npm writes, or resolving the prefix the way npm does: `npm_config_prefix`, `prefix` in the npmrc files, then the default beside the running Node), and pick the simplest that is correct.
2. `npm view` answering E404 is today a generic `NPM_FAILED`. Make it `PACKAGE_NOT_FOUND` (failure) naming the package and the registry, with a hint to check the name and registry or publish the package first.

**Blocked by:** None

- [ ] A test with a global prefix path holding a UUID: `setup` places the skill and `update` accepts the install (with the real npm where the redaction happens, as the existing real-npm test does)
- [ ] `npm view` E404 gives `PACKAGE_NOT_FOUND` with package and registry in `details`; other npm failures stay `NPM_FAILED`
- [ ] Spec's Error Codes table, `ship-a-cli.md` and CHANGELOG `### Fixed` / `### Added` lines updated
