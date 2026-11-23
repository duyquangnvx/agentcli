# 04: A sigterm-grace test fails on a clean dev under load

Status: needs-triage

On 2026-11-23, `pnpm exec vitest run packages/testkit/test` on a clean `dev` (2e8ab80), with the repo on an external drive, failed 4 tests in the first run and 1 in the second (232 s each):

```
× a CLI on the kernel, ready before SIGTERM and ignoring it past the grace, its Resource taking 1300 ms to dispose, exits 143 and passes sigterm-grace 33475ms
AssertionError: expected [ { check: 'deadline', …(3) }, …(1) ] to deeply equal []
+     "expected": "exits within 10000 ms",
+     "expected": "an exit of its own after SIGTERM, not death by the signal",
```

The first run's other failures were not captured. Ticket 02 cuts the number of processes the suite spawns, which may lower the load, but does not change this test's windows.
