# 04: Release 1.0

Status: ready-for-human

**What to build:** The two gate CLIs pass the testkit and the eval; ADRs 0010–0014 are accepted or superseded; AGENTS.md's "Project status" stops welcoming breaking changes; release 1.0. See `../spec.md` "Gate". The OAuth gate CLI is `gh-agent` (`examples/github`).

**Blocked by:** 01, 02, 03, and the ztask-cli branch on agentcli

- [ ] ztask-cli on agentcli passes `checkConformance` with no failures, and each of its eval tasks completes in at least 4 of 5 with-Skill runs
- [ ] `gh-agent` (`examples/github`) does the same
- [ ] A `## 1.0.0` CHANGELOG section stating what semver covers
- [ ] Before the release, `docs/contract.md`'s GitHub links point at the release tag, not `main`: `origin/main` does not hold ADRs 0010–0014 yet
