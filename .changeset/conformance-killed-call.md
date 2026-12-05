---
"@duyquangnvx/agentcli": patch
---

`checkConformance` reports a killed call the same way whichever check made it. A call that exited while a process it left held its stdout or stderr open past the deadline now fails with `exit code <n>, but its stdout or stderr stayed open until the <ms> ms deadline; killed` instead of `still running; killed`, and fails `deadline` rather than `sigterm-grace` on a `sigterm-grace` rerun that exited before SIGTERM. A binary that is not agentcli-shaped has its killed `--help` reported under `deadline`, not `help`, and lists `deadline` and `output-limit` in `ran`, as an agentcli-shaped one does. See the [testkit reference](https://github.com/duyquangnvx/agentcli/blob/main/packages/agentcli/docs/reference/testkit.md#checks).
