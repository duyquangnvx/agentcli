# 04: Release 1.0

Status: needs-info

**What to build:** The two gate CLIs pass the testkit and the eval; ADRs 0010–0014 are accepted or superseded; AGENTS.md's "Project status" stops welcoming breaking changes; release 1.0. See `../spec.md` "Gate". Needs-info until a CLI that signs in with a real OAuth provider exists.

**Blocked by:** 01, 02, 03

- [ ] ztask-cli on agentcli passes `checkConformance` and `checkDocs` with no failures, and each of its eval tasks completes in at least 4 of 5 runs
- [ ] The OAuth CLI does the same
- [ ] A `## 1.0.0` CHANGELOG section stating what semver covers
