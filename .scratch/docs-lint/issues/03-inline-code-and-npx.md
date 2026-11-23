# 03: Inline code spans, `npx` calls, and agentcli's own docs

Status: wontfix

Dropped with [docs-lint](../spec.md).

**What to build:** `checkDocs` also reads inline code spans starting with the CLI's name and calls through `npx … <package>`, matched by the package name from `packageDir`. A vitest test runs it with the example CLI over its Skill and docs, `README.md`, `docs/how-to/*.md` and a fixture doc, fixing whatever it finds. See `../spec.md`.

**Blocked by:** 02

- [ ] "Run `todo list --al` first" fails
- [ ] `npx -y @scope/todo@latest list --all` and `npx --registry=<url> -y todo list` are parsed as `todo list --all` and `todo list`
- [ ] The test fails on the fixture's bad lines and passes over agentcli's real docs
