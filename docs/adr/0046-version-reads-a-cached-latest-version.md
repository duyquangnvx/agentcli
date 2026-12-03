---
status: accepted
---

# --version reads a cached latest version

An agent learns that a newer version of a CLI is out only when a server refuses the running one (`CLI_TOO_OLD`). The notices `gh`, `npm` and `pnpm` print on stderr are off when stdout is not a terminal, which an agent's never is. So `--version`, which the Skill Header runs each time a Skill loads, gives `latest` and `upToDate`, with the meaning `update --dry-run` gives them. To stay offline and fast it reads them from a cache under `$XDG_CACHE_HOME/<name>/`, and when that cache is missing or more than a day old it relaunches the CLI detached to run an Update Check and answers at once; the next Skill load sees the result.

The Update Check is on by default wherever `update` can act on it: the CLI mounts the `update` command `globalSetup` makes, which carries the check behind an internal symbol so a CLI without `/setup` bundles none of it. `CI` and `NO_UPDATE_NOTIFIER` turn it off, as for npm's notifier. It asks npm through the calls `update` makes, so registries and `.npmrc` apply alike, and `update` writes what it finds to the same cache.

## Considered Options

- Asking the registry inside `--version`: rejected. A Skill load would wait on the network, and hang offline.
- A notice on stderr after other commands: rejected. Agents run with stdout piped, and a notice mixed into a command's stderr is easy to miss and to misread.
- A `doctor` command: rejected. No agent runs one unprompted.
- A `createCli` option to turn the check on: rejected. An author could mount `update` and forget it.
- Agents running `update` themselves: rejected. It changes a global install, and the docs just read, in the middle of the user's task.
