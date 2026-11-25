---
status: accepted
---

# One token store per server, picked by the environment

Amends ADR 0013. A CLI that calls one API still signs in to several of its servers: prod, staging, and a test server on plain http at `127.0.0.1` with a random port. So `oauth()` takes `env`, a Zod object declared and checked like any Resource's (ADR 0003), and `metadata` as a function of its values, called once per call. The CLI decides which variable picks the server and how it maps to endpoints, from a fixed list or a free URL; the kernel knows no environment names. `ctx.auth.env` carries the values that picked the server, so a command calls that server's API too. There is no `--server` flag: the environment already says where a call goes, and a flag would let one call sign in to a server its next call does not use.

Each server keeps its own Token Set in `<configDir>/auth/<folder>/`, the folder named from the token endpoint's origin, such as `https_id.example.com` or `http_127.0.0.1_8080`. The name is derived from the endpoint the call uses, never stored beside it, so a prod token is never sent to staging or to a URL set in the environment. A host's colons (IPv6) become dashes inside its brackets, and any other character outside `a-z0-9.-` is percent-encoded, so no two origins share a folder. `login`, `logout` and `status` act on the server the current environment picks, and `status` names it; a token in `tokenEnv` still wins over that server's store.

Endpoints must be `https://`, except on the loopback hosts `127.0.0.1`, `[::1]` and `localhost`, where `http://` is allowed, as RFC 8252 §8.3 and OAuth 2.1 allow: traffic to them never leaves the machine. The same rule holds for the verification URI the provider sends. Since the endpoints now depend on the environment, they are checked on each call rather than when `oauth()` runs, and one that breaks the rule fails the call as `INTERNAL`; a CLI that takes a free URL from a variable checks it in `env`, so a bad value fails `ENV_INVALID` instead.

The store of one CLI, `<configDir>/auth/tokens.json`, is not migrated: whoever was signed in signs in again.

## Considered Options

- A `--server` flag on every command: rejected, as above.
- Keying the store by an environment name the CLI gives: rejected, the name could drift from the endpoints it stands for and send one server's token to another.
- A `logout --all`: rejected until a CLI needs it; logging out of each server is one call with its environment.
- Discovery through RFC 8414 (`/.well-known/oauth-authorization-server`): deferred until a CLI needs it.
- Migrating the old store into the folder of the server it belonged to: rejected, the old store does not record its server, and signing in again costs one approval.
