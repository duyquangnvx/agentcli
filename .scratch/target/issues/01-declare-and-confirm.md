# 01: Declare a Target and confirm with `--confirm`

Status: ready-for-agent

**What to build:** `target` on `defineCommand`, its type and `createCli` rules, and `--confirm <value>` replacing `--yes`, with `CONFIRMATION_REQUIRED` and `CONFIRMATION_MISMATCH`. Help and rendered examples use `--confirm`. The example's `remove` declares `target: "id"`. See `../spec.md`.

**Blocked by:** None

- [ ] `todo remove 3 --confirm 3` deletes; `todo remove 3` fails `CONFIRMATION_REQUIRED`; `todo remove 3 --confirm 4` fails `CONFIRMATION_MISMATCH` naming 3 and 4; all exit 2
- [ ] `todo remove 3 --yes` fails `UNKNOWN_FLAG` with "did you mean --confirm"
- [ ] A `destructive` command without `target`, and `target` on a `read` command, are type errors (`@ts-expect-error`) and `createCli` issues
- [ ] A Target field that is optional, has a default or does not exist is a `createCli` issue
- [ ] `todo remove --help` shows "Destructive: requires --confirm <id>." and the example `todo remove 3 --confirm 3`
- [ ] `--schema` shows `target` on the command
- [ ] A `### Changed` line starting with `**Breaking:**` in CHANGELOG
