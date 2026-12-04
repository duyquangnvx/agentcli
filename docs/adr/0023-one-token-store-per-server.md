---
status: accepted, amended by ADR 0026, ADR 0027, ADR 0040 and ADR 0052
---

Amended by [ADR 0026](0026-the-device-sign-in-is-a-device-grant.md): the store folder is named from the Device Grant's server, which each file records.

Amended by [ADR 0027](0027-one-token-set-per-account.md): a CLI that gives `identify` keeps one Token Set per Account in the server's folder, named with `--account`.

Amended by [ADR 0052](0052-an-issuer-grant-discovers-its-endpoints-and-is-its-own-server.md): a Grant may discover its endpoints from an issuer, which is then its Server, path included; its refresh and revocation discover again and check the recorded endpoints instead of the origin rule.

Amended by [ADR 0040](0040-a-write-names-its-server.md): when `env` declares a variable, a call takes `--server`, required on a write, which restates the Server the environment picks and never picks one.

# One token store per server, picked by the environment

Amends [ADR 0013](0013-sign-in-tokens-behind-a-resource.md). A CLI that calls one API still signs in to several of its servers: prod, staging, and a test server on plain http at `127.0.0.1` with a random port. So `oauth()` takes `env`, a Zod object declared and checked like any Resource's (ADR 0003), and `metadata` as a function of its values, called once per call. The CLI decides which variable picks the server and how it maps to endpoints, from a fixed list or a free URL; the kernel knows no environment names. `ctx.auth.env` carries the values that picked the server, so a command calls that server's API too. There is no `--server` flag: the environment already says where a call goes, and a flag would let one call sign in to a server its next call does not use. A pending `login`'s `next` does not carry the environment either (ADR 0012: the environment belongs to the caller, and repeating it could print secrets); its data names the server by origin, and a `hint` says to run `next` in the same environment, naming the variables of `env`. The docs advise setting them for the whole session rather than per command.

Each server keeps its own Token Set in `<configDir>/auth/<folder>/`, the folder named from the token endpoint's origin, such as `https_id.example.com` or `http_127.0.0.1_8080`. The name is derived from the endpoint the call uses, never stored beside it, so a prod token is never sent to staging or to a URL set in the environment. A host's colons (IPv6) become dashes inside its brackets, and any other character outside `a-z0-9.-` is percent-encoded, so no two origins share a folder. A name over 100 characters, as a long DNS name gives, keeps its readable start and ends in `~` and 32 hex characters of the origin's SHA-256: a name built the first way never holds `~`, so the two kinds cannot collide, and every name stays within the 255 bytes file systems allow per name. The store's folder is found in one place, from `HOME` and `XDG_CONFIG_HOME` as agentcli's own schema parses them, so `login`, `logout`, `status` and the `auth` Resource open the same store. `oauth()` throws when its `env` declares `HOME`, `XDG_CONFIG_HOME` or the `tokenEnv` variable: auth reads those itself, and a second schema that transformed one would let the commands and the store, or `status` and `auth`, read different values. The checks against a link or file standing in for the store folder cover `auth/` as well as the server's folder in it, so neither can lead reads, writes or a revocation elsewhere.

A device flow records the token and revocation endpoints it started with in `device.json`, polls with them, and the Token Set it yields records them; every refresh and revocation of its tokens goes to those, whatever `metadata` gives for the current call. A token only ever goes back to the server that issued it, even when a variable now names another revocation endpoint or token path. A set or flow whose recorded token endpoint is not on the origin its folder is keyed by is read as damaged, so a file copied or edited into another server's folder is never used there. The revocation endpoint may be on another origin, so it is only recorded, never checked against the folder. `login`, `logout` and `status` act on the server the current environment picks, and `status` names it; a token in `tokenEnv` still wins over that server's store.

Endpoints must be `https://`, except on the loopback hosts `127.0.0.1`, `[::1]` and `localhost`, where `http://` is allowed, as RFC 8252 §8.3 and OAuth 2.1 allow: traffic to them never leaves the machine. The host is judged as the URL parser normalizes it, so `http://127.1` counts as `127.0.0.1`. An endpoint with a user name or password is refused, and the error names only the field and the origin, since the rest of a URL set in the environment may be secret. The same rule holds for the verification URI the provider sends. Since the endpoints now depend on the environment, they are checked on each call rather than when `oauth()` runs, and one that breaks the rule fails the call as `INTERNAL`; a CLI that takes a free URL from a variable checks it in `env`, so a bad value fails `ENV_INVALID` instead.

The store of one CLI, `<configDir>/auth/tokens.json`, is not migrated: whoever was signed in signs in again.

## Considered Options

- A `--server` flag on every command: rejected, as above.
- Keying the store by an environment name the CLI gives: rejected, the name could drift from the endpoints it stands for and send one server's token to another.
- A `logout --all`: rejected until a CLI needs it; logging out of each server is one call with its environment.
- Discovery through RFC 8414 (`/.well-known/oauth-authorization-server`): deferred until a CLI needs it.
- Migrating the old store into the folder of the server it belonged to: rejected, the old store does not record its server, and signing in again costs one approval.
