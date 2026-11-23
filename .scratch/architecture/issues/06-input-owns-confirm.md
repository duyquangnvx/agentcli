# 06: The command's input owns `--confirm`

Status: ready-for-agent

**Blocked by:** 01

**What to build:** Move the `--confirm` sequence from `invoke.ts` into `inputOf` and compute the confirmed Target once on `Compiled`, as decided in `../spec.md` under "The command's input owns `--confirm`". Behaviour does not change; `destructive-command.test.ts` is the guard.

- [ ] `inputOf` takes the parsed call and raises `CONFIRMATION_REQUIRED` before reading stdin and `CONFIRMATION_MISMATCH` after parsing
- [ ] `invoke.ts` has no `requireConfirm`, `checkConfirm` or `without(values, CONFIRM)`
- [ ] `Compiled` carries `confirm`; `confirmedField` is gone and help, input and the hand-back module read `command.confirm`
- [ ] A test shows `--input -` is not read when `--confirm` is missing
- [ ] `pnpm check` passes
