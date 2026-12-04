---
status: accepted
---

# A CLI may name a Token Variable per Server, declared up front and picked per call

Amends [ADR 0040](0040-a-write-names-its-server.md). `oauth({ tokenEnv })` named one Token Variable for every Server, so a token set for prod went to whatever Server the Server Variables picked. A CLI whose `ACME_SERVER` defaults to `staging` sends the prod token in `ACME_TOKEN` to staging on the first read of a session that forgot to pick prod. `--server` does not stop it, since a read may leave it out. A token sent to the wrong Server leaks a credential for one Server to another, which a Token Set never does ([ADR 0023](0023-one-token-store-per-server.md)).

So `tokenEnv` takes, besides one name, `{ variables, pick }`. `variables` maps each Token Variable to the name of its Server in words a person reads, such as `{ ACME_DEV_TOKEN: "dev", ACME_PROD_TOKEN: "prod" }`. `pick`, given the values of `env` on each call, returns the Token Variable for the Server they pick, or `undefined` for a Server with none, which then uses only its Token Set. Only that variable is read; a token in another is never sent. `pick` gets `env`'s values and not `grantEnv`'s, since a token belongs to a Server and `grantEnv` does not pick one.

Every name is declared up front, so help and `--schema` list each Token Variable as optional, described with its Server's name, without reading the environment, as [ADR 0043](0043-a-resource-field-is-required-by-effect.md) requires, and `createCli` checks each like any declared variable. What runs in a call names the picked one: the hints of `AUTH_REQUIRED` and `ACCOUNT_WITH_TOKEN`, the error for a rejected token, and `status`, which prints it as `variable` beside `source: "env"`. A hint never names another Server's Token Variable, since knowing which Server a name is for would mean running `pick` for Servers not picked. `oauth()` throws when `variables` is empty or names a variable `env` or `grantEnv` declares; a `pick` that returns a name outside `variables` fails the call as `INTERNAL`. [ADR 0031](0031-the-env-file-token-follows-its-server.md)'s rule still holds for the variable picked: a `pick` that gives several Servers one name gets no safer for it, and ignoring a token by mistake costs less than sending it to the wrong Server.

## Considered Options

- `tokenEnv: (env) => string`, a free function: rejected. No name is known before a call, so help and `--schema` cannot list the variables and `createCli` cannot check them.
- A map keyed by `serverName`: rejected. It needs `serverName`, and a key that names no Server goes unnoticed until a call.
- Only a list of names, without the Server's name: rejected. Help would describe every Token Variable alike, so a reader cannot tell which is for prod.
- Replacing the one-name form with the map: rejected. A CLI with one Server would write a `pick` that always returns the same name.
