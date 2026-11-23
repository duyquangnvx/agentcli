# 10: Read an eval run's stream once

Status: resolved

**Blocked by:** 01

**What to build:** One reading of the stream gives `Trace.calls` with each Bash call's full result, and a test checks `calls.ts`'s grammar against the kernel's rendered examples, as decided in `../spec.md` under "Read an eval run's stream once". Lowest priority.

- [x] `bashCallsOf` is gone; `Trace.calls` holds `BashCall`, and the probe reads it
- [x] `ShellCall` and the suite's `observe` are unchanged
- [x] A test reads every `examples/todo` `--schema` example `line` through `todoCalls` and matches the example's input
- [x] `pnpm check` passes
