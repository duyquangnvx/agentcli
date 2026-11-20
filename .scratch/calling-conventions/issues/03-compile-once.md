# 03: Compile each command once

Status: resolved

Replaced by [the kernel spec](../../kernel/spec.md)'s slices, which built it.

**What to build:** `src/compile.ts` with `Compiled` and `compile(command, tree)` as in [the architecture](../../completion/architecture.md): the command's effect, its `Shape` (`plain` or `list` for now), its input with the framework's added fields, and its joined `env` and `errors`. `inputOf`, `envFields` and the List Command rules move into it; `command-line.ts`, `invoke.ts`, `help.ts`, `validate.ts` and `errors.ts`' `classify` read `Compiled` and no longer branch on `command.list` or `effectOf`. No behaviour change. See `../spec.md` "Compile once".

**Blocked by:** 01, 02

- [ ] `grep` finds no `command.list` or `effectOf(` outside `compile.ts` and `command.ts`
- [ ] Every existing test passes unchanged, `pnpm check` included
- [ ] A test asserts each field `compile` adds appears in both help and `--schema` for a List Command
