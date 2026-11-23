# 06: The command's input owns `--confirm`

Status: resolved

**Blocked by:** 01

**What to build:** Move the `--confirm` sequence from `invoke.ts` into `inputOf` and compute the confirmed Target once on `Compiled`, as decided in `../spec.md` under "The command's input owns `--confirm`". Behaviour does not change; `destructive-command.test.ts` is the guard.

- [x] `inputOf` takes the parsed call and raises `CONFIRMATION_REQUIRED` before reading stdin and `CONFIRMATION_MISMATCH` after parsing
- [x] `invoke.ts` has no `requireConfirm`, `checkConfirm` or `without(values, CONFIRM)`
- [x] `Compiled` carries `confirm`; `confirmedField` is gone and help, input and the hand-back module read `command.confirm`
- [x] A test shows `--input -` is not read when `--confirm` is missing
- [x] `pnpm check` passes
