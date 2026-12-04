# todo

`todo` keeps todos in one JSON file, `.todos.json` in the working directory unless `TODO_FILE` names another. `todo update` upgrades the CLI and its Skill.

- Run `todo --help` for the commands and `todo <command> --help` for a command's flags and examples. `todo --schema` prints all of it as JSON Schema. Don't guess a flag; read it there.
- Piped, every command prints JSON on stdout. A failure prints nothing on stdout and ends stderr with a JSON Error Line whose `hint` says what to do next.
- `todo add`, `todo done` and `todo remove` take `--dry-run` to show the change without making it. `todo remove` also needs `--confirm` repeating the id it removes; its dry run hands back that call.
- Before removing a todo, run `todo remove <id> --dry-run`, check that the todo it names is the one meant, then run the `dryRun.command` it hands back.
- `todo list` returns open todos, at most `--limit` of them. When more remain, run the command in its `next.command`. `todo list --export` writes every todo it lists, up to `--limit` (10000 by default), as one JSON line each into a new `.jsonl` file in the same folder `todo report` writes to, and prints `count` and `file.path`; read the file there.
- `todo report` writes every todo as a Markdown checklist into a new file in `.todo/output/` in the working directory, or the folder `--output-dir` or `AGENTCLI_OUTPUT_DIR` names, and prints `report.path`; read the file there. It never removes an old report.

[store.md](store.md) describes the store file.
