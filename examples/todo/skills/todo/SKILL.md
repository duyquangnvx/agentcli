---
name: todo
description: "Keep a todo list in a JSON file with the `todo` CLI: add a todo with a priority and tags, list open or tagged todos, mark one done, remove one. Use whenever the user asks to note, track, check off or review tasks or to-dos, or to see what is still open."
allowed-tools: Bash(todo --version) Read(//**/node_modules/todo/docs/**) Read(//**/node_modules/todo/CHANGELOG.md)
---

# todo

!`todo --version 2>&1 || echo "todo: not installed"`

Before any other `todo` command, read the folder the `docs` field above names, starting with its `README.md`: it holds the steps to follow and what to do on each error. If the line above shows as a command rather than its output, run `todo --version` yourself.

If it shows `upToDate: false`, tell the user that the version in its `latest` field is out and that `todo update` installs it; do not run `todo update` yourself.

If that says todo is not installed, or names no docs folder, run `npx -y todo@latest setup`, which installs the CLI and this Skill; a bare `npx todo` runs whatever npm package holds the name. When a sandbox refuses it, ask the user to type that line with `!`. Under nvm each Node has its own global packages, so when the user says it is installed, ask which Node their terminal runs.

When asked what is new in `todo`, or after `todo update`, read the file the `changelog` field above names.
