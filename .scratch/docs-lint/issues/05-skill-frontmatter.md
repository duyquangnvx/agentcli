# 05: `SKILL.md` frontmatter matches its folder

Status: ready-for-agent

**What to build:** `checkDocs` fails a declared Skill whose `SKILL.md` frontmatter `name` differs from its folder's name, or which has no `description`, as `doc-skill`. See `../spec.md` "What fails".

**Blocked by:** 01

- [ ] `name: todo-old` in `skills/todo/SKILL.md` fails, naming the file
- [ ] A `SKILL.md` with no `description` fails
