# 01: Ship the docs and the skill, and type-check how-to snippets

Status: ready-for-agent

**What to build:** The package ships `docs/how-to/` and the `agent-friendly-cli` skill. `scripts/test-pack.ts` asserts both are in the installed package and type-checks every ` ```ts ` block in `docs/how-to/` against it. The first how-to, `add-a-command.md`, lands with it. README gets a "Guides" list and absolute GitHub URLs for links to files that do not ship. See `../spec.md`.

**Blocked by:** None

- [ ] `pnpm pack --dry-run` lists `docs/how-to/add-a-command.md` and `.agents/skills/agent-friendly-cli/SKILL.md`, and no `example/`, `docs/adr/` or `.scratch/` file
- [ ] `test:pack` fails when a ` ```ts ` block in `docs/how-to/` does not type-check against the packed package (break one deliberately to see it), skips ` ```ts nocheck ` blocks, and fails when the skill or a how-to is missing from the installed package
- [ ] `add-a-command.md` covers input, positionals, examples, effect with `plan`/`apply`, `env`, `errors` and `createCli`, with code in the page
- [ ] README links to `docs/how-to/…` and the skill relatively, and to ADRs, `example/` and `test/` by absolute GitHub URL
- [ ] An `### Added` line under `## Unreleased` in CHANGELOG.md
