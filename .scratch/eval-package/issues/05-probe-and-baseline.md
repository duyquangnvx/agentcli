# 05: The probe and the baseline

Status: ready-for-agent

**What to build:**

1. `probe`, and its four facts in a report.
2. The baseline batch on `main`: 11 tasks, both modes, 5 repeats, 110 runs. It needs the Maintainer's token. Ask for it through a secret prompt delivered as a file, never print it, or let the Maintainer run the command.
3. Commit the baseline report, and add the probe's facts to the completion map's Notes.
4. Close the eval spec's tickets and target ticket 03, each pointing here. The completion map's row E points at this spec.

See `../spec.md` (Probe, Baseline).

**Blocked by:** 02, 03, 04

- [ ] Behaviours: Probe and baseline
- [ ] `pnpm check` passes
