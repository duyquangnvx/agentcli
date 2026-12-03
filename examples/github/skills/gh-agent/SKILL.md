---
name: gh-agent
description: "Sign in to GitHub, see the signed-in account and call GitHub's REST API with the `gh-agent` CLI: `gh-agent auth login` through GitHub's device flow, `gh-agent whoami`, `gh-agent issue list` to list a repository's issues, `gh-agent auth status`, `gh-agent auth logout`, `gh-agent api get` to read any REST path, and `gh-agent api post|patch|put|delete` to create, change or delete anything at one. Use whenever the user asks to sign gh-agent in to GitHub, check which GitHub account it uses, sign it out, list a repository's issues, or read, create, change or delete something on GitHub through gh-agent."
allowed-tools: Bash(gh-agent --version) Read(//**/node_modules/gh-agent/docs/**)
---

# gh-agent

!`gh-agent --version 2>&1 || echo "gh-agent: not installed"`

Before any other `gh-agent` command, read the folder the `docs` field above names, starting with its `README.md`: it holds the steps to follow and what to do on each error. If the line above shows as a command rather than its output, run `gh-agent --version` yourself.

If it shows `upToDate: false`, tell the user that the version in its `latest` field is out and that `gh-agent update` installs it; do not run `gh-agent update` yourself.

If that says gh-agent is not installed, or names no docs folder, run `npx -y gh-agent@latest setup`, which installs the CLI and this Skill; a bare `npx gh-agent` runs whatever npm package holds the name. When a sandbox refuses it, ask the user to type that line with `!`. Under nvm each Node has its own global packages, so when the user says it is installed, ask which Node their terminal runs.
