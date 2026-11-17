# 02: Inline code spans, `npx` calls, and agentcli's own docs

Status: ready-for-agent

**What to build:** `checkDocs` also reads inline code spans starting with the CLI's name and calls through `npx … <name>`. `pnpm check` runs it with the example CLI over `README.md` and `docs/how-to/*.md`, fixing whatever it finds. See `../spec.md`.

**Blocked by:** 01

- [ ] "Run `todo list --al` first" fails
- [ ] `npx -y @scope/todo@latest list --all` is parsed as `todo list --all`
- [ ] `pnpm check` fails when a how-to names a flag the example CLI lacks
