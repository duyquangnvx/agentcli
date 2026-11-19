# 04: Docs in each Skill

Status: ready-for-agent

Blocked by: 03

**What to build:** Give each installed Skill a `docs` entry: a relative symlink to the installed package's `agentcli.docs` folder, or a copy where a link cannot be made. A later sync recopies a copy. A copy in a link folder whose `docs` link cannot stay relative is removed as the Skill's own copy. See the skills spec (Docs).

- [ ] Behaviours: Docs in each Skill
- [ ] An `## Unreleased` line in CHANGELOG
