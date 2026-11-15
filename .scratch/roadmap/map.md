# Roadmap: what agentcli should have next

Candidates drawn from comparing agentcli with [cli-for-agent](https://github.com/duyquangnvx/cli-for-agent) (CFA below), which has since adopted agentcli's `agent-friendly-cli` skill as its yardstick (CFA ADR 0033). The yardstick here is the same: a feature earns a place only if it serves a rule of that skill, or a measured harness fact. Each item becomes a `.scratch/<feature>/spec.md` with tickets when picked up.

## Notes

- CFA ADR 0029 measured Claude Code, Codex CLI and Gemini CLI on 2026-11-15: harnesses background long runs instead of killing them, save long output to a file themselves, and kill a stopped run without running its signal handlers. Workarounds for harness limits (spilling output, run deadlines, Ctrl-C grace) are not needed.
- A feature justified by a harness limit cites a dated source and lives in one constant or one module, so it can be deleted.

## Decisions so far

None yet; each item below is open.

## Fog

### 1. Errors on stderr, stdout only data (decide first)

Today both success and error go to stdout in the `{"ok":…}` Envelope. CFA ADR 0029 measured that an error on stdout fails silently when composed: `cli | jq -r .url` prints `null` with exit 0, `ID=$(cli …)` passes the error text on as the id, `cli > out.json` hides the error in the file. The Envelope also forces `.data.` into every `jq` path.

- Recommendation: stdout holds only the data; an error is one JSON line on stderr; the exit code carries the class.
- Touches README, `src/output.ts`, most tests, and needs an ADR. Items 2 and 3 depend on the output shape, so settle this first.

### 2. List commands bounded by default, with `--limit`

The skill's checklist: "list commands are bounded by default and support --limit". agentcli has `ctx.truncated`, but the bound is left to each author.

- Recommendation: one standard flag and a framework-applied default, wired to the existing `next`. See CFA `packages/agent-cli/docs/how-to/add-a-list-command.md` (`--limit`/`--cursor`, next cursor as data).

### 3. Commands declare their error codes

CFA's `--help --json` lists each command's error codes, so an agent knows how a command fails before its first call. agentcli's `--schema` does not.

- Recommendation: `errors` on `defineCommand`, published in `--schema`, checked by `createCli`. A runtime check that thrown codes were declared can wait.

### 4. Ship a CLI and its skill (`agentcli/setup`)

CFA ADR 0016: in a trial, every stage (install skill, install CLI, sign in, use) needed a person's prompt and agents went in circles. One `setup` line fixed it. CFA moved this out of its core into `@duyquangnvx/agent-cli-setup` (~1,600 lines, public API only).

Behaviour to keep:

| Install | Command | Does |
| --- | --- | --- |
| Global | `setup`, run as `npx -y <pkg>@latest setup` | `npm install -g`, copy the skill from the package to `~/.claude/skills` and `~/.agents/skills`, print where the docs are so the agent carries on with its task |
| Dependency | `skill install` | copy the skill into the project; the CLI runs as `npx -q --no-install <pkg>` |

- No `upgrade`: re-running the `setup` line moves to the latest release and brings the skill along (CFA ADR 0016, 0033).
- A Dependency install never upgrades itself; that is the package manager's and the team's call (CFA ADR 0010).
- The skill ships inside the package, not from a Skill Hub, so it matches the installed version (CFA ADR 0014, 0016).
- `setup` does not sign in; the first command that needs a sign-in asks, the same path an expired token takes.
- People hand their agent one sentence: the `setup` line plus their task.

Leave out: doctor rows, the install registry, release notices, Skill Hub, side task.

Recommended shape:

- A subpath export `agentcli/setup` in the same package, not a second package with lockstep releases.
- No core changes: the command tree is a plain object, so a CLI adds `setup: globalSetup({ manifest, skillDir })`. `setup` is a `write` command, so `--dry-run` shows what it would install and copy.
- npm and file writes happen inside the command; the factory takes an npm runner and a home folder that tests replace. No `ctx.spawn`/`ctx.files` added to core for one feature.
- Global install first, test-first. Dependency install when a real CLI needs it.

Open questions: which CLI ships first, and as a Global or Dependency install? Subpath or separate package?

### 5. Docs for the authoring agent inside the package

CFA ADR 0014/0015: an authoring agent should read the docs of the version it installed, not the README on GitHub.

- Recommendation: before the first release, ship the README plus a few how-tos in the package. No full Diátaxis tree.

### 6. Only when a real CLI needs it

Each is sound but speculative today:

- `ctx.deadline(ms)` for non-HTTP work that can hang.
- Spawning a child process with tree-kill.
- `-` reading one field from stdin.
- Writing output files with an overwrite guard (`--force`).
- TOON as the default human output on a TTY (CFA ADR 0012).

### Not bringing over

- Login, setup/upgrade inside core, release check, doctor, side task, Scaffolder: CFA moved them out of its core because they serve no rule (ADR 0033). Item 4 covers what is worth having.
- Spilling output to a file, a command's run deadline, the Ctrl-C grace, `runToEnd`: measured as unneeded (CFA ADR 0029).
- Next steps: removed in CFA ADR 0033. agentcli's `next` is a cursor plus the rerun line, which stays.
- Sysexits-style exit codes (64…): CFA keeps them only for its existing callers; agentcli's 1–5 match the skill.
- Refusing invented input at the boundary (path traversal, control characters): CFA has not built it either; design it fresh if needed.

### Housekeeping

Issues 01–05 in `.scratch/deepen-command-line-and-output/`, `.scratch/design-review/` and `env-schema/01` still say `ready-for-agent`, and `deepen-command-line-and-output/06` says `needs-triage`, though git log shows them all done. Set them to `resolved`.
