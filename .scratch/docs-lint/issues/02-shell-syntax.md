# 02: Read a doc line as a shell does

Status: wontfix

Dropped with [docs-lint](../spec.md).

**What to build:** Quote-aware word splitting of a command line: join `\` continuations, drop leading `VAR=value` words, stop at the first unquoted `|`, `||`, `&&`, `;`, `>`, `2>&1` or `#`, and treat words holding `$` as placeholders. See `../spec.md` "What is a command line".

**Blocked by:** 01

- [ ] `todo list | jq '.[0].id'` passes and `todo lst | jq .` fails
- [ ] `todo list > out.json`, `todo list 2>&1`, `todo list && echo ok` and `todo list # all` check `todo list` only
- [ ] `TODO_FILE=x todo list` passes
- [ ] `todo done $ID` and `todo add "$(cat title.txt)"` pass
- [ ] A `\`-continued call is checked as one line, and a flag on its second line fails when unknown
- [ ] `todo add 'a | b'` passes: the quoted pipe is a value
