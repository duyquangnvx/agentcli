---
status: accepted
---

# The Env File's token follows the Env File's server

Amends [ADR 0005](0005-env-file-under-the-environment.md). The Env File merges under the environment one variable at a time, so a shell that overrides only the variable picking the server still hands commands the Env File's token, which the Operator set for another server. `auth status` then reports signed in, and a call sends that token to the wrong server.

So `auth` ignores a `tokenEnv` value set only in the Env File when the environment sets one of `oauth({ env })`'s variables to a value other than the Env File's. It uses the store instead, and every `AUTH_REQUIRED` hint names the ignored token and the variables that caused it. A token set in the environment is always used, whatever picks the server: the agent set it on purpose, and a one-server CLI with a personal access token in the shell is the common case. A server variable set to the Env File's own value changes nothing, since the token was set for that server.

The kernel keeps merging variable by variable and gives a Resource `ctx.envFrom(name)`, which says whether a declared variable comes from the environment or the Env File, and whether the Env File holds the same value; `auth` applies the rule itself. `envFrom` takes any string and throws on a name the Resource does not declare, since a Resource built by a function such as `oauth()` declares variables whose names are known only at run time.

## Considered Options

- `main({ env })`, the CLI passing the environment its commands see: rejected. Every CLI would re-implement the Env File merge, and the mismatch would stay in every CLI that does not.
- The kernel applying the rule from a declaration, such as variables that must come from one source: rejected. The kernel would hold a rule only `auth` needs, and `auth` would need a second channel to learn that a value was dropped before it could write the hint.
- Each variable's value carrying its origin in `ctx.env`: rejected. It changes the type of every value every command and Resource reads.
