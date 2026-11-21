---
name: todo
description: "Keep a todo list in a JSON file with the `todo` CLI: add a todo with a priority and tags, list open or tagged todos, mark one done, remove one. Use whenever the user asks to note, track, check off or review tasks or to-dos, or to see what is still open."
---

# todo

`todo` keeps todos in one JSON file, `.todos.json` in the working directory unless `TODO_FILE` names another. When `todo` is not installed, `npx -y todo@latest setup` installs it and this Skill; `todo update` upgrades both.

- Run `todo --help` for the commands and `todo <command> --help` for a command's flags and examples. `todo --schema` prints all of it as JSON Schema. Don't guess a flag; read it there.
- Piped, every command prints JSON on stdout. A failure prints nothing on stdout and ends stderr with a JSON Error Line whose `hint` says what to do next.
- `todo add`, `todo done` and `todo remove` take `--dry-run` to show the change without making it. `todo remove` also needs `--confirm` repeating the id it removes; its dry run hands back that call.
- Before removing a todo, run `todo remove <id> --dry-run`, check that the todo it names is the one meant, then run the `dryRun.command` it hands back.
- `todo list` returns open todos, at most `--limit` of them. When more remain, run the command in its `next.command`.

[docs/store.md](docs/store.md) describes the store file. `todo --help` names the docs folder, for a copy of this Skill installed without a `docs` link.
