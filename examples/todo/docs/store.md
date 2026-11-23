# The todo store

`todo` reads and writes one JSON file: `TODO_FILE`, or `.todos.json` in the working directory when it is unset. `TODO_FILE` comes from the environment, else from `.env` in `$XDG_CONFIG_HOME/todo/` or `~/.config/todo/`. A missing file is an empty list; `todo add` creates it.

The file holds an array of todos:

```json
[{ "id": 1, "title": "Buy milk", "priority": "medium", "tags": [], "done": false }]
```

- `id` is a positive integer, one more than the highest id in the file when the todo is added.
- `priority` is `low`, `medium` or `high`.
- `done` turns true with `todo done <id>`; `todo list --all` includes done todos.

Every command reads the whole file and `add`, `done` and `remove` write it back whole, so two calls running at once can lose a write.
