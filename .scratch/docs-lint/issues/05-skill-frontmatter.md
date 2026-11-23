# 05: `SKILL.md` frontmatter matches its folder and the Agent Skills limits

Status: wontfix

Dropped with [docs-lint](../spec.md).

**What to build:** `checkDocs` fails a declared Skill whose `SKILL.md` frontmatter `name` differs from its folder's name, or breaks the Agent Skills limits on `name` and `description`, as `doc-skill`. See `../spec.md` "What fails".

**Blocked by:** 01

- [ ] `name: todo-old` in `skills/todo/SKILL.md` fails, naming the file
- [ ] A `SKILL.md` with no `description` fails
- [ ] A `description` of 1,025 characters fails; one of 1,024 passes
- [ ] A folder and `name` of `Todo_CLI` fails
