# 05: Jobs, Framework Line and docs

Status: ready-for-agent

Blocked by: 04

**What to build:**

- `job-wait`, as the long-jobs spec decides:
  - append `--wait 0` to every Job Command call;
  - run write jobs only with `--dry-run`;
  - each call must end within `JOB_WAIT_DEADLINE_MS` (40 s);
  - a `next`, when present, must name a read job in `--schema`.
- `framework-line-first`: under `2>&1`, the Framework Line comes before the data, on the calls that produce one.
- Docs:
  - a how-to for the testkit, including `skip` and why `setup`/`update` go in it;
  - a README for `packages/testkit`;
  - the ship-a-cli how-to links the testkit;
  - root README layout and AGENTS.md mention the package;
  - `scripts/release.ts` releases it with the others.
- Drop the `{ input: {} }` examples from setup's `setup` and `update`.
- Close the deferred testkit items in kernel tickets 09 and 10 by pointing them here.
- Close the docs-lint deferrals in kernel tickets 09, 10 and 11 as dropped.

See `../spec.md` (Checks, Further Notes), the long-jobs spec and output-under-pipes ticket 01.

- [ ] Behaviours: Jobs and Framework Line
- [ ] Review `checkConformance`'s options against the example and the how-to, and record any change in `../spec.md`
- [ ] An `## Unreleased` line in CHANGELOG
