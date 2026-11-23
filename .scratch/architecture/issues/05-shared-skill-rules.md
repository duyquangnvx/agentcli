# 05: Share setup's Skill declaration rules with eval

Status: ready-for-agent

**What to build:** Setup exports `declaredSkillIssues(skills)` and `skillFileProblem(skill, kind)`, and eval's suite and ref checks use them, as decided in `../spec.md` under "One set of Skill declaration rules for setup and eval". Start with the failing test.

- [ ] Red first: a suite declaring `skills/Foo` and `skills/foo` fails `SUITE_INVALID` (`packages/eval/test/plan.test.ts`), and a ref declaring them fails `REF_UNSUPPORTED`
- [ ] `@duyquangnvx/agentcli-setup` exports `declaredSkillIssues` and `skillFileProblem`; `skillIssues` and `installedDeclaration` use them
- [ ] eval depends on setup and no longer defines `sharedName`, its own `skillNameOf`, `SKILL_FILE` or `skillFileProblem`
- [ ] eval does not check `files`, Skill `docs` folders or symlinked Skill folders
- [ ] One `### Added` line under `## Unreleased` in `CHANGELOG.md` for the two setup exports
- [ ] `pnpm check` passes
