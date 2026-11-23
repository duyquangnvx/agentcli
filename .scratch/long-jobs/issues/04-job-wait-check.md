# 04: The testkit's `job-wait` check

Status: resolved

Built by [the testkit package spec](../../testkit-package/spec.md), slice 05.

**What to build:** The testkit's `job-wait` check ([testkit](../../testkit/spec.md)): read jobs called with `--wait 0`, write jobs only with `--dry-run`, each ending within `JOB_WAIT_DEADLINE_MS`, and a `next` naming a read job in `--schema`. See `../spec.md`.

**Blocked by:** 03

- [ ] `job-wait` fails a fixture read job that ignores `--wait 0`
- [ ] `job-wait` fails a fixture whose `next` names a command that is not a read job
- [ ] `job-wait` never runs a fixture write job without `--dry-run`
- [ ] An `### Added` line in CHANGELOG
