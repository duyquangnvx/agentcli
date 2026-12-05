---
title: auth
description: Sign a CLI in to an OAuth API with the device flow or a browser redirect, and send the stored token from commands.
type: reference
version: 0.3.x
prerequisites: [index]
related: [define-command, define-resource, contract]
---

# auth

`oauth(options)` from `@duyquangnvx/agentcli/auth` returns three commands, `login`, `logout` and `status`, plus a Resource, `auth`, for an API that signs in with OAuth. How `login` signs in is the Grant's: `deviceGrant(...)` is the Device Grant for the OAuth 2.0 device flow (RFC 8628), and [`loopbackGrant(...)`](#loopbackgrantoptions) the Loopback Grant for a browser redirect to `127.0.0.1` (RFC 8252), for a provider that grants the scopes a CLI needs only that way, as Google does for most of YouTube, Gmail and Drive. A provider whose device flow speaks another wire format gets a [Device Grant of its own](#writing-a-device-grant). An agent runs `login` and shows the Operator a code. The Operator approves it in a browser. After that, every command that uses `auth` sends a token that is kept fresh automatically. No client secret is involved. This page assumes the [setup](../index.md#install).

```ts
// github.ts
import { oauth, deviceGrant } from "@duyquangnvx/agentcli/auth";
import { z } from "zod";

export const { login, logout, status, auth } = oauth({
  env: z.object({}),
  grant: () =>
    deviceGrant({
      clientId: "<YOUR_OAUTH_CLIENT_ID>",
      metadata: {
        deviceAuthorizationEndpoint: "https://github.com/login/device/code",
        tokenEndpoint: "https://github.com/login/oauth/access_token",
      },
    }),
  tokenEnv: "GITHUB_TOKEN",
});
```

```ts
// whoami.ts
import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";
import { auth } from "./github.ts";

const User = z.object({ login: z.string().describe("The username") });

export const whoami = defineCommand({
  description: "Show the account this CLI is signed in as.",
  input: z.object({}),
  output: User,
  uses: { auth },
  errors: { API_INVALID: { exit: "failure", description: "The API answered with something unusable." } },
  run: async (_input, ctx) => {
    const token = await ctx.auth.token();
    const response = await ctx.fetch("https://api.github.com/user", {
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
    });
    if (response.status === 401) throw await ctx.auth.rejected(token);
    const user = User.safeParse(await response.json().catch(() => null));
    if (!response.ok || !user.success) {
      throw ctx.fail("API_INVALID", `GET /user answered ${response.status}.`);
    }
    return user.data;
  },
});
```

```ts
// cli.ts
import { createCli } from "@duyquangnvx/agentcli";
import { login, logout, status } from "./github.ts";
import { whoami } from "./whoami.ts";

export const cli = createCli({ name: "gh-agent", version: "0.1.0", commands: { auth: { login, logout, status }, whoami } });
```

Before signing in, `gh-agent whoami` fails as `AUTH_REQUIRED` (exit 5), and its hint is `Run: gh-agent auth login, or set GITHUB_TOKEN.` With `GITHUB_TOKEN` set, it sends that token and does not touch the store.

## Options

- **`env`**: the Server Variables, those that pick the server to sign in to, a Zod object declared like a command's `env`. `z.object({})` for a CLI with one server. They join the `env` of `login`, `logout`, `status` and every command that uses `auth`, so a missing or malformed one fails `MISSING_ENV` or `ENV_INVALID`. It may not declare `HOME`, `XDG_CONFIG_HOME`, `AGENTCLI_TOKEN_STORE` or a Token Variable of `tokenEnv`, which auth reads itself; `oauth()` throws naming the variable. A CLI whose `env` declares a variable gets [`--server`](#several-servers), and its errors name `env`'s variables as the ones that pick the server, so a variable that only shapes signing in goes in `grantEnv`.
- **`grantEnv`**: optional, the variables signing in reads that do not pick the server, such as a hostname sent to the provider, declared and checked as `env` is, under the same rules. A variable in both `env` and `grantEnv` makes `oauth()` throw.
- **`grant`**: a function from the parsed values of `env` and `grantEnv` to the Grant that signs in to that server, a Device Grant (`kind: "device"`) or a Loopback Grant (`kind: "loopback"`), called once per call. A Grant whose `server` or `issuer` is not an `https://` URL, or `http://` on a loopback host, or whose `issuer` has a query or fragment, fails the call as `INTERNAL`. The store, its lock, refresh, a rejected token, `logout` and `status` are the same for both; only how `login` shows the sign-in and waits for it differs.
- **`serverName`**: optional, `(env) => string`, given only `env`'s values, the name `--server` matches beside the server's URL, such as `prod`, for a CLI that picks among [several servers](#several-servers).
- **`tokenEnv`**: the Token Variable, which holds a token to use instead of the stored one, such as a personal access token in CI: one name for every server, or [one per server](#a-token-variable-per-server). It is declared on `auth` and `status`, so help lists it, and the hint of `AUTH_REQUIRED` names it beside `login`, unless the call names `--account`, which a Token Variable refuses. A token set only in the env file belongs to the server the env file picks: when the environment sets one of `env`'s variables to a value other than the env file's, auth ignores that token, uses the store, and adds to the hint of every `AUTH_REQUIRED`, and of `ACCOUNT_NOT_FOUND` with [`identify`](#several-accounts), that the token was ignored and why. A token set in the environment is always used.
- **`identify`**: optional, given the values of `env` and `grantEnv` in `ctx.env`, for a CLI that signs in as [several Accounts](#several-accounts) of one server. Without it, a server keeps one sign-in.
- **`tokenStore`**: optional, [where refresh tokens are kept](#where-refresh-tokens-are-kept): `"credential-store"`, the OS credential store, by default, or `"file"`, the config folder.
- **`scopeHint`**: optional, `(missing: string[]) => string`, the hint of [`SCOPE_NOT_GRANTED`](#the-scope-a-command-needs) from the scope-tokens the sign-in lacks, for a CLI whose `login` asks for a scope something else picks, such as a variable.

## `deviceGrant(options)`

The Device Grant for the OAuth 2.0 device flow (RFC 8628), with refresh (RFC 6749), Bearer tokens (RFC 6750), revocation (RFC 7009) when there is a `revocationEndpoint`, and GitHub's departures from them. With endpoints written in `metadata`, its server is the token endpoint's origin; with `{ issuer }`, it is [the issuer](#an-issuer).

- **`clientId`**: the OAuth client ID of your app at the provider. It is public by design in the device flow. The app must have the device flow enabled.
- **`metadata`**: `{ issuer }`, for a provider that publishes its endpoints ([An issuer](#an-issuer)), or the server's endpoints, named as in RFC 8414, for one that publishes none, such as GitHub. `deviceAuthorizationEndpoint` and `tokenEndpoint` are required. `revocationEndpoint` is optional, and a sign-in made without one is only cleared by `logout`. Each endpoint must be an `https://` URL, or `http://` on `127.0.0.1`, `[::1]` or `localhost` as the URL parser normalizes the host (so `127.1` counts), with no user name or password; otherwise `deviceGrant()` throws, and the call fails as `INTERNAL`, naming the field and the origin. A sign-in records the token and revocation endpoints its device flow started with, and its tokens are refreshed and revoked only there, whatever `metadata` gives later: removing `revocationEndpoint` does not stop `logout` from revoking a sign-in that recorded one, and adding one does not make `logout` revoke a sign-in that recorded none. A stored sign-in or pending flow whose token endpoint is not on the server's origin is a damaged store (`TOKEN_STORE_UNREADABLE`), which `logout` clears without revoking. When a variable holds a free URL, check it in `env` so a bad value fails `ENV_INVALID` instead.
- **`scope`**: optional, sent as is.
- **`deviceAuthorizationParameters`**: optional, added to the body of the device authorization request only, not to the token, refresh or revocation requests, such as a device name a provider shows on the sign-in. Naming one the grant sends itself (`client_id`, `scope`) throws, even when `scope` is unset.

## `loopbackGrant(options)`

The Loopback Grant for an installed app's Authorization Code grant (RFC 6749) with PKCE `S256` (RFC 7636) on a redirect to `http://127.0.0.1:<port>` (RFC 8252 §7.3), with refresh, Bearer tokens and revocation when there is a `revocationEndpoint`. With endpoints written in `metadata`, its server is the token endpoint's origin; with `{ issuer }`, it is [the issuer](#an-issuer).

```ts
export const { login, logout, status, auth } = oauth({
  env: z.object({}),
  grant: () =>
    loopbackGrant({
      clientId: "<YOUR_DESKTOP_CLIENT_ID>",
      clientSecret: "<ITS_CLIENT_SECRET>",
      scope: "https://www.googleapis.com/auth/youtube.force-ssl",
      metadata: {
        authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
        tokenEndpoint: "https://oauth2.googleapis.com/token",
        revocationEndpoint: "https://oauth2.googleapis.com/revoke",
      },
      authorizationParameters: { access_type: "offline", prompt: "consent" },
    }),
  tokenEnv: "YT_TOKEN",
});
```

- **`clientId`**: the OAuth client ID of your app, registered as an installed or desktop app.
- **`clientSecret`**: optional, the secret such a client is issued. Shipped inside the CLI, it is not confidential (RFC 8252 §8.5), and it goes in the body of each token request as `client_secret_post`.
- **`metadata`**: `{ issuer }` ([An issuer](#an-issuer)), or the endpoints: `authorizationEndpoint` and `tokenEndpoint` are required, `revocationEndpoint` optional, each checked as for `deviceGrant`. A sign-in records the token and revocation endpoints, as with `deviceGrant`. Written endpoints may add `issuer`, checked as an issuer is, and `authorizationResponseIssParameterSupported`, for the [`iss` check](#an-issuer); the server stays the token endpoint's origin.
- **`scope`**: optional, sent as is.
- **`authorizationParameters`**: optional, added to the authorization URL, such as Google's `access_type` and `prompt`. Naming one the grant sends itself (`response_type`, `client_id`, `redirect_uri`, `scope`, `state`, `code_challenge`, `code_challenge_method`) throws.

The redirect URI is `http://127.0.0.1:<port>`, with no path, on a port the listener picks for each sign-in, as RFC 8252 lets an installed app's client use any port.

## An issuer

A provider that publishes its endpoints is named by its issuer, `metadata: { issuer: "https://kc.example/realms/acme" }`, an `https://` URL, or `http://` on a loopback host, with no user name, password, query or fragment; otherwise the grant throws.

- **Discovery**: `login` reads the issuer's metadata when it starts a flow: `/.well-known/oauth-authorization-server` inserted before the issuer's path (RFC 8414), and, when that answers 404, `/.well-known/openid-configuration` appended to it (OpenID Connect Discovery), a terminating `/` of the path dropped either way. The `issuer` the metadata names must equal the one given, character for character, and each endpoint must be a URL `metadata` would take; otherwise, or when the metadata lacks `device_authorization_endpoint` for `deviceGrant` or `authorization_endpoint` for `loopbackGrant`, `login` fails `AUTH_PROVIDER_INVALID`, its hint naming the issuer. A provider that turns the request away fails it `UNAVAILABLE`.
- **Refresh, revocation and a resumed flow**: a refresh, a revocation by `logout`, and a `login` that polls a pending flow an earlier call started read the metadata again first, one request more each, and go on only when its token and revocation endpoints equal those the sign-in or flow recorded. A discovery that fails there is `UNAVAILABLE` (retryable), and recorded endpoints that differ are a damaged store, `TOKEN_STORE_UNREADABLE`, which `logout` clears; the token or device code is never sent. `logout` logs either and still signs out, without revoking. `status`, and a call whose token needs no refresh, read no metadata.
- **The server is the issuer, path included**, not its origin, since the token endpoint may sit on another origin, as Google's does. Two issuers on one origin, such as `https://kc.example/realms/a` and `/realms/b`, are two servers, each with its own sign-ins and store folder, such as `https_kc.example_%2Frealms%2Fa`. `login` and `status` print the issuer as `server`, errors name it, and `--server` restates it with the issuer, or with `serverName`; the origin alone names another server. A Server Variable that picks among issuers takes the whole issuer URL.
- **The redirect's `iss`** (RFC 9207): a Loopback Grant that knows its issuer, discovered or written in `metadata`, has its listener check the redirect's `iss`. One naming another issuer is refused as a wrong `state` is, and the sign-in keeps waiting. One without `iss` is refused when the metadata sets `authorization_response_iss_parameter_supported: true` (`authorizationResponseIssParameterSupported` when written), and taken otherwise.

[ADR 0052](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0052-an-issuer-grant-discovers-its-endpoints-and-is-its-own-server.md) holds the reasoning, and why agentcli speaks OAuth itself rather than through `oauth4webapi`.

## Several servers

A CLI that signs in to prod, staging and a local test server picks one with a variable of its own:

```ts
const SERVERS = { prod: "https://id.example.com", staging: "https://id.staging.example.com" };

export const { login, logout, status, auth } = oauth({
  env: z.object({
    ACME_SERVER: z.enum(["prod", "staging"]).default("prod").describe("The server to call"),
  }),
  grant: ({ ACME_SERVER }) =>
    deviceGrant({
      clientId: "<YOUR_OAUTH_CLIENT_ID>",
      metadata: {
        deviceAuthorizationEndpoint: `${SERVERS[ACME_SERVER]}/device`,
        tokenEndpoint: `${SERVERS[ACME_SERVER]}/token`,
      },
    }),
  serverName: ({ ACME_SERVER }) => ACME_SERVER,
  tokenEnv: "ACME_TOKEN",
});
```

Each server keeps its own sign-in, so `ACME_SERVER=staging acme auth login` leaves prod as it was. Set the variable for the whole session (`export ACME_SERVER=staging`) rather than per command: `login`'s `next` repeats the command line only, and run without the variable it acts on the default server instead, starting a new flow there when that server has none. `login`, `logout` and `status` act on the server the environment picks. In a command, `ctx.auth.env` holds the same values, so the command calls that server's API.

A write names its Server, since a variable exported early in a session, the env file or a default can pick another than the one meant. When `env` declares a variable, every command that uses `auth`, and `status`, takes `--server`, which names the server the environment picks by the URL `status` prints as `server`, its origin or [its issuer](#an-issuer), such as `--server https://id.staging.example.com`, or by the name `serverName` gives it, such as `acme change --server prod`. It only restates that server and never picks one: the variables still do. URLs compare as the URL parser normalizes them, so `https://ID.example.com/` restates `https://id.example.com`, as any URL on that origin does, while an issuer is restated only by its own path, and names compare in any case with nothing trimmed, as an Account's label does, so `PROD` restates `prod`. Each check runs before `plan`, so a dry run fails the same way, and before the token is read.

- A `write` or `destructive` command without `--server` fails `SERVER_REQUIRED` (exit 2). The message names the server the environment picks by its name and URL, such as `staging (https://id.staging.example.com)`, or by its URL without `serverName`, and the hint names the variables that pick it; neither gives a command to re-run, so the caller checks the server is the one meant before naming it.
- A `--server` that names another server fails `SERVER_MISMATCH` (exit 2), with the same hint. To act on another server, set the variables to pick it, then name it.
- A read and `status` may leave `--server` out, and check it when given. `login` and `logout` take none, as they change only the sign-in stored on the machine.
- `--server` stays required with `tokenEnv` set: a token does not decide the server. With one Token Variable for every server, a prod token can be sent to staging; name [one per server](#a-token-variable-per-server) to keep it from going there.
- Help prints `--server` as required on a `write` or `destructive` command, and `--schema` lists it under the input's `required` there.

`serverName` is called with `env`'s values on each call, and the name never keys the store, so renaming a server keeps its sign-in. A CLI without it matches by URL only, and one whose `serverName` returns an empty string fails the call as `INTERNAL`. `login` and `status` print the name as `serverName`, beside `server`.

### A Token Variable per server

A CLI whose servers each take their own token names a Token Variable per server, so a prod token is never sent to staging:

```ts
tokenEnv: {
  variables: { ACME_PROD_TOKEN: "prod", ACME_STAGING_TOKEN: "staging" },
  pick: ({ ACME_SERVER }) => (ACME_SERVER === "prod" ? "ACME_PROD_TOKEN" : "ACME_STAGING_TOKEN"),
},
```

- `variables` maps each Token Variable to its server's name in words a person reads. Help and `--schema` list every one as optional, described as `A token to send to <name> instead of signing in`, without reading the environment.
- `pick`, given only `env`'s values on each call, returns the Token Variable for the server they pick, typed as a key of `variables`, or `undefined` for a server with none, such as a local one, which then uses only its sign-in. Only the variable it returns is read: a token in another is never sent, and no hint names another.
- The hint of `AUTH_REQUIRED`, `ACCOUNT_WITH_TOKEN`, the error for a rejected token and `status`'s `variable` name the one picked. The env file rule of [`tokenEnv`](#options) holds for it.
- `oauth()` throws when `variables` is empty or `env` or `grantEnv` declares one of its names. A `pick` that returns a name outside `variables` fails the call as `INTERNAL`. `createCli` checks each name as it checks any declared variable.

[ADR 0048](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0048-a-token-variable-per-server.md) holds the reasoning.

A CLI whose `env` declares no variable has one server and no `--server`. [ADR 0040](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0040-a-write-names-its-server.md) holds the reasoning.

## Several Accounts

A CLI that acts as several Accounts of one server, such as one YouTube Channel each, gives `identify`. It says which Account an access token signs in as, with a `key` that names it and a `label` a person reads:

```ts
const Channels = z.object({ items: z.array(z.object({ id: z.string(), snippet: z.object({ title: z.string() }) })) });

export const { login, logout, status, auth } = oauth({
  env: z.object({}),
  grant: () =>
    deviceGrant({
      clientId: "<YOUR_OAUTH_CLIENT_ID>",
      metadata: {
        deviceAuthorizationEndpoint: "https://oauth2.googleapis.com/device/code",
        tokenEndpoint: "https://oauth2.googleapis.com/token",
      },
    }),
  tokenEnv: "YT_TOKEN",
  identify: async (token, ctx) => {
    const response = await ctx.fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", {
      headers: { authorization: `Bearer ${token}` },
    });
    const channel = Channels.safeParse(await response.json().catch(() => null)).data?.items[0];
    if (!response.ok || channel === undefined) throw ctx.invalid();
    return { key: channel.id, label: channel.snippet.title };
  },
});
```

`login` runs `identify` right after the provider issues the token. `ctx` holds `fetch`, the `invalid()` and `unavailable()` errors a [Device Grant](#writing-a-device-grant) throws, and `env`'s values. If `identify` fails, `login` fails with its error, stores nothing, and the next `login` starts a new flow. Otherwise `login` prints `{"state":"signed-in","server":"<server>","account":{"key":"...","label":"..."}}`. `login` takes no `--account`, since the provider says who signed in. It always starts a new flow, even when Accounts are signed in, and logging in again as a known Account replaces its sign-in and label.

Every command that uses `auth` takes `--account`, naming an Account by its key or its label, and `ctx.auth.account` holds the key and label of the Account it acts as. A key matches exactly. A label matches in any case and either Unicode normalization form, as `@NgonTinh` names the Account labelled `@ngontinh`, with no `@` added or dropped or trimming, and an empty label never matches; whether labels are unique is the CLI's concern. The errors below that list Accounts also put them in `details.accounts` as `[{ "key", "label" }]`.

- A `write` or `destructive` command must name its Account, even when only one is signed in, since the Account is its Target. Without `--account` it fails `ACCOUNT_REQUIRED` (exit 2), and the message lists the Accounts signed in.
- A read may leave it out when exactly one Account is signed in. With several signed in, it fails `ACCOUNT_REQUIRED` the same way.
- A `--account` that names several Accounts signed in, by their labels, by labels that differ only in case, or as one's key and another's label, fails `ACCOUNT_AMBIGUOUS` (exit 2), listing them as `key (label)`, with the hint to name the Account by its key. agentcli never picks one, and an exact match counts no more than one in another case.
- A `--account` that names no Account signed in fails `ACCOUNT_NOT_FOUND` (exit 2), listing those that are, with the hint to name one of them or to run `login` to sign in another.
- Any call when no Account is signed in fails `AUTH_REQUIRED`, with `--account` or without, with the hint to run `login`.
- With `tokenEnv` set, the token decides the Account, so `--account` fails `ACCOUNT_WITH_TOKEN` (exit 2), and `ctx.auth.account` is unset.
- Help prints `--account` as required on a `write` or `destructive` command, and `--schema` lists it under the input's `required` there, with `tokenEnv` set too, since the schema does not depend on the environment.

Each Account refreshes, locks and handles a rejected token on its own. `status` and `logout` change as described [below](#status-and-logout).

## Signing in: `login`

`login` is a `write` command with no input. An agent signs in like this:

1. The agent runs `gh-agent auth login`. It prints `{"state":"pending","userCode":"WDJB-MJHT","verificationUri":"https://github.com/login/device","expiresAt":"...","server":"https://github.com","hint":"..."}`, sometimes with `verificationUriComplete`, and writes `{"next":{"command":"gh-agent auth login"}}`. `server` is the server the flow is with, its origin or [issuer](#an-issuer), and `hint` says to run `next` in the same environment, naming the variables of `env`: `next` never carries the environment, which belongs to the caller and may hold secrets.
2. The agent shows the Operator the code and the URL.
3. The agent runs the `next` call. It waits up to 600 s for the approval, polling at the interval the provider asks for, and then prints `{"state":"signed-in","server":"<server>"}`, with `serverName` beside `server` when the CLI gives one, as `pending` has. If the wait ends first, it prints `pending` again with the same `next`.

A `login` while already signed in, the stored access token unexpired or a refresh token stored with it, prints `{"state":"signed-in","server":"<server>"}` and changes nothing. A stored sign-in whose access token expired with no refresh token is signed out: `login` starts a new flow, leaves the old sign-in stored until the Operator approves, and then replaces it. If the Operator denies the request, the call fails as `LOGIN_DENIED`, and the agent should not retry unless asked. Concurrent calls share one pending flow under a lock. A `logout` cancels a pending flow: a `login` still polling it, in this process or another, changes the store only while it still holds that flow, so it stores nothing, even if the Operator approves, and starts no new flow. At its next answer it fails as `LOGIN_CANCELLED`, except that `access_denied` still fails as `LOGIN_DENIED`. Once its flow has expired, a `login` that finds another login's unexpired flow in the store returns `pending` for that flow without writing.

### With a Loopback Grant

`login` takes two calls here too:

1. The agent runs `yt auth login`. It starts a listener on `127.0.0.1` and prints `{"state":"pending","authorizationUrl":"https://accounts.google.com/...","expiresAt":"...","server":"https://oauth2.googleapis.com","hint":"..."}` with the same `next`. When a person reads the call's output, stdout being a terminal or `cli.run`'s `isTTY` set, it also opens `authorizationUrl` in the browser; a failure to open is logged, since the URL is in the data.
2. The Operator opens `authorizationUrl` in a browser on the machine running the CLI and signs in. The provider redirects to the listener, which checks `state`, exchanges the code with its PKCE verifier, runs `identify` when there is one, stores the sign-in, and answers the browser with a page saying so.
3. The agent runs the `next` call. It waits up to 600 s for what the listener recorded and prints `{"state":"signed-in","server":"<server>"}`, or fails with the listener's error: `LOGIN_DENIED` when the Operator declined, `AUTH_PROVIDER_INVALID` for any other error the provider redirected with, or an exchange or `identify` that failed.

The listener is the CLI's entry run again with the call's own words and environment, detached from the call: it outlives the first call and exits on the first redirect with the right `state`, at the flow's `expiresAt`, 10 minutes after it started, or as soon as the store no longer holds its flow, as after a `logout` or a newer `login`. While it waits, it writes a heartbeat into the pending flow every 5 s, and a `login` that finds the heartbeat over 15 s old fails `LOGIN_LISTENER_FAILED` at once and clears the flow. Only a CLI run through `main()` has an entry to run again: under `cli.run`, as in a host program or a test, a `login` with a Loopback Grant fails `LOGIN_LISTENER_FAILED` at once and stores nothing. A test signs in through it with the testkit's [`signIn`](testkit.md#signin), which runs the listener in-process. A redirect with another `state` gets a 400 page, and the listener goes on waiting. The PKCE verifier stays in the listener's memory and never touches disk.

There is no check that a browser can reach the listener. When the flow expires while `next` waits, the call fails `AUTH_TIMEOUT` (exit 1), whose hint says the redirect must reach the machine running the CLI: a browser on another machine cannot open `127.0.0.1` there. A `login` that finds the stored flow expired reports what its listener recorded, once, or else fails `AUTH_TIMEOUT` once; either way it clears the flow, and the next `login` starts a new one. A listener that cannot start fails `LOGIN_LISTENER_FAILED` (exit 1). A `login` while the flow is open returns the same `authorizationUrl`; one that finds the listener finished reports what it recorded, so with `identify`, a `login` right after a sign-in that no call reported prints that sign-in, and the next one starts a new flow.

## Sending the token: the `auth` Resource

Put `uses: { auth }` on each command that calls the API. Then `ctx.auth.env` holds the parsed values of `oauth()`'s `env`, and `ctx.auth` has two methods:

- **`token()`** returns an access token to send. A stored token is refreshed with its refresh token, under the store's lock, when it is within 60 s of expiry. A token that lives for less than 2 minutes is refreshed halfway through its life instead. During `plan`, which may only read, `token()` returns the stored token as it is.
- **`rejected(token)`** returns the error to throw when the API answered 401 to that token. If a refresh then stores a fresh token, the error is `TOKEN_REJECTED` (exit 4, retryable), and re-running the same call works. Otherwise it is `AUTH_REQUIRED` (exit 5), with the hint to run `login`. A token from `tokenEnv` always gives `AUTH_REQUIRED`, with a hint to fix the variable.

To call a JSON API with the token, pass `bearer(ctx.auth)` as the credentials of an [API Client](http.md#credentials), which maps 403 and the other statuses to Error Codes; otherwise handle them yourself with your own. `auth` adds `AUTH_REQUIRED`, `SCOPE_NOT_GRANTED`, `TOKEN_REJECTED`, `TOKEN_STORE_UNREADABLE`, `TOKEN_STORE_BUSY`, `TOKEN_STORE_UNAVAILABLE` and `AUTH_PROVIDER_INVALID` to every command that uses it, `ACCOUNT_REQUIRED`, `ACCOUNT_AMBIGUOUS`, `ACCOUNT_NOT_FOUND` and `ACCOUNT_WITH_TOKEN` with [`identify`](#several-accounts), and `SERVER_REQUIRED` and `SERVER_MISMATCH`, which `status` adds too, when `env` declares a variable ([Several servers](#several-servers)). They are described in the [Contract](contract.md#error-codes).

## The scope a command needs

A command states the scope-tokens its call needs with `auth.requiring`, whether it uses `auth` directly or through another Resource, such as an API client:

```ts
export const upload = defineCommand({
  description: "Upload a video.",
  input: z.object({}),
  uses: { youtube },
  requires: [signIn.auth.requiring({ scope: ["https://www.googleapis.com/auth/youtube.upload"] })],
  run: async (_input, ctx) => ctx.youtube.upload(),
});
```

Help shows `Needs scope: <tokens>` under the description, and `--schema` publishes `"requires":{"scope":[...]}`, so an agent reads what the command needs before it calls. An empty list, a token named twice, or one outside RFC 6749 §3.3's grammar is a `createCli` issue.

`auth` checks it as it is made, before `run` or `plan`, so a `--dry-run` reports it too: after picking the token, failing `AUTH_REQUIRED` and the `ACCOUNT_*` codes as above, and refreshing when due, since a refresh may narrow the scope. Every required token must be among the granted scope's space-separated tokens, compared exactly: no token implies another, and nothing is split on commas. A missing one fails `SCOPE_NOT_GRANTED` (exit 5) with `details.needed`, every token the command requires, `details.missing`, `details.granted`, the granted scope's tokens, and, with [`identify`](#several-accounts), `details.account`. Its hint is `Run: <cli> auth login, and approve the scope <missing tokens>.`, or what `scopeHint` returns.

A token from `tokenEnv`, and a sign-in whose provider sent no scope, which RFC 6749 §5.1 allows when it granted what was asked, run unchecked: the API still refuses a call the token cannot make. A refresh inside `token()` later in the call is not checked again; the next call fails in `create`.

## `status` and `logout`

- **`status`** reads the store without calling the provider. It prints `{"signedIn":false,"server":"<server>","expiredAt"?:"..."}`, `{"signedIn":true,"server":"<server>","source":"store","expiresAt"?:"...","scope"?:"..."}`, or `{"signedIn":true,"server":"<server>","source":"env","variable":"<Token Variable>"}`, where `server` is the server of the Grant the environment picks, its origin or [issuer](#an-issuer), and `serverName`, beside it, its [name](#several-servers) when the CLI gives one. `scope` is what the provider said it granted the stored sign-in (RFC 6749 §3.3), as it sent it: space-delimited per the RFC, though a provider such as GitHub joins scopes with commas. It is absent when the provider sent none or an empty one, and with `source: "env"`, whose token the CLI knows nothing about. A stored sign-in counts as signed in while its access token has not expired or it holds a refresh token. One whose access token expired with no refresh token prints `signedIn: false` with `expiredAt`, when it expired, so an agent tells a sign-in that expired from none; `status` leaves it stored for the next `login` to replace.
- **`logout`** is a `write` command. When the Device Grant can revoke the stored sign-in (with `deviceGrant`, when it recorded a `revocationEndpoint`), it asks the provider to revoke it: `deviceGrant` revokes the refresh token, or else the access token. Then it clears the stored sign-in and any pending flow. It prints `{"revoked":boolean,"cleared":boolean}`. A failed revocation is logged, and the call still signs out. `logout --dry-run` prints `{"revoke":boolean,"clear":boolean}`. It is also the fix that the hint of `TOKEN_STORE_UNREADABLE` names.

With [`identify`](#several-accounts), `status` prints `{"signedIn":boolean,"server":"<server>","source":"store","accounts":[{"key":"...","label":"...","expiresAt"?:"...","scope"?:"...","expired"?:true}]}`, every Account with a stored sign-in, sorted by key, each with the `scope` it was granted, `expired: true` on one whose access token expired with no refresh token, and `signedIn` true while any Account is signed in, or `{"signedIn":true,"server":"<server>","source":"env","variable":"<Token Variable>"}` with a Token Variable set. `logout` must name the Account it signs out with `--account`, by its key or its label, and fails `ACCOUNT_REQUIRED` without it, listing the Accounts signed in; its help prints `--account` as required, and its `--schema` lists it under the input's `required`. A value that names several Accounts fails `ACCOUNT_AMBIGUOUS`. A value that names none is taken as a key, as is any value when a damaged sign-in keeps the Accounts from being read, so `logout --account <key>` clears a damaged Account, and signing out an Account already gone prints `cleared: false`. It revokes and clears only that Account's sign-in, leaving the others and any pending flow; its dry run adds `account` to what it prints. A new `login` replaces a pending flow.

## The token store

The tokens live in `<config folder>/auth/<server>/`, where the config folder is `$XDG_CONFIG_HOME/<name>` or `~/.config/<name>` (see [`configDir`](create-cli.md#the-config-folder)) and `<server>` is named from the Grant's server, its origin and an issuer's path, such as `https_id.example.com`, `http_127.0.0.1_8080` or `https_kc.example_%2Frealms%2Fa`; a name over 100 characters is shortened and ends in `~` and a hash of the server. Each file records that server, and a file recorded for another server, or written before agentcli recorded it, is a damaged store: `logout`, then sign in again. A link or file in place of `auth/` or of the server's folder makes the store unreadable, and `logout` removes it. The folder and files are created readable only by the user, and every change happens under a lock file. Point `XDG_CONFIG_HOME` at the absolute path of a scratch folder to keep tests and trial runs away from the real store: a relative value is ignored, and the real store is used.

With [`identify`](#several-accounts), each Account's sign-in and lock live in `<config folder>/auth/<server>/<account>/`, while a pending flow stays in `<server>/`. The account folder is named from the key: each UTF-8 byte of a character outside `a-z0-9-` is percent-encoded, `.` included, so `UCalice` becomes `%55%43alice` and no key can name `.`, `..` or a file of the server's folder. A name over 100 characters is shortened as a server's is. Each sign-in records its Account, and one recorded for a key whose folder is another is a damaged store. A link or file in place of `auth/`, the server's folder or the Account's makes that Account's store unreadable. A sign-in stored at `<server>/tokens.json` before the CLI gave `identify` is not read: sign in again.

On Windows, the folder's `0700` and the files' `0600` modes have no effect. The store relies on the ACL of the user profile it sits in, which by default lets the user, SYSTEM and Administrators read it. An `XDG_CONFIG_HOME` outside the profile takes that folder's ACL instead.

## Where refresh tokens are kept

By default, each sign-in's refresh token lives in the OS credential store, and the rest of it, the access token and its expiry included, in `tokens.json` in the folder above. The kernel reaches the credential store through the tools the OS ships, with no native addon, and always passes the secret on the tool's stdin:

| OS | Credential store | Tool |
|---|---|---|
| macOS | the login Keychain | `/usr/bin/security`; an item it creates is read back without an access dialog |
| Linux | the Secret Service (GNOME Keyring, KWallet, KeePassXC) | `secret-tool`, from `libsecret-tools` on Debian and Ubuntu or `libsecret` on Fedora and Arch |
| Windows | Credential Manager | Windows PowerShell 5.1, which ships with Windows |

Each sign-in is one item, with service `agentcli:<name>` and account `<server>`, or `<server>/<key>` with [`identify`](#several-accounts), where `<server>` is the server's folder name, such as `agentcli:gh-agent` and `https_github.com`. A call reaches the credential store only when it refreshes the token, and `login` and `logout` do too, so most calls never do; on Windows each reach starts PowerShell, about 0.3 s.

- **`AGENTCLI_TOKEN_STORE`**: `file` keeps new refresh tokens in `tokens.json` instead, as on a server with no Secret Service; `credential-store` overrides a CLI whose `tokenStore` is `"file"`. Any other value fails `ENV_INVALID`. A sign-in is always read from where it recorded its refresh token, so switching keeps existing sign-ins, and the next refresh or `login` writes to the place the variable picks.
- **`TOKEN_STORE_UNAVAILABLE`** (exit 1): the credential store could not be reached, as with a locked keychain, no `secret-tool`, no session bus or a tool that did not answer within 10 s, or it refused a refresh token over its limit (2560 bytes on Windows). The message names the store and the reason, and the hint is to set `AGENTCLI_TOKEN_STORE=file` and run `login` again. Nothing falls back to a file on its own. `login` also fails with it when it cannot create the store folder, as when `XDG_CONFIG_HOME` is a regular file or a folder this user cannot write to: the message names the folder and the error code, such as `ENOTDIR`, and the hint names the folder and `XDG_CONFIG_HOME`. `login` fails with it before storing anything, and the next `login` starts a new flow.
- A sign-in whose item was removed from the credential store by hand fails `AUTH_REQUIRED` at its next refresh, as a refresh token the provider refused does, and is cleared.
- `logout` reads the refresh token to revoke it, removes `tokens.json`, then the item. When the credential store cannot be reached, it logs so, revokes the access token instead, and still signs out; the item left behind is replaced by the next `login`.

## Writing a Device Grant

A provider whose device flow is not RFC 8628 on the wire, such as Facebook Login for Devices, gets a Device Grant written in the CLI that needs it. [`facebook-grant.test.ts`](https://github.com/duyquangnvx/agentcli/blob/main/packages/agentcli/test/auth/facebook-grant.test.ts) runs this one against a fake Graph API.

```ts
import type { DeviceGrant, ProviderCall } from "@duyquangnvx/agentcli/auth";
import { z } from "zod";

const GRAPH = "https://graph.facebook.com";

interface GraphError {
  readonly code: number;
  readonly subcode: number;
}
const PENDING: GraphError = { code: 31, subcode: 1_349_174 };
const SLOW_DOWN: GraphError = { code: 17, subcode: 1_349_172 };
const EXPIRED: GraphError = { code: 463, subcode: 1_349_152 };
const RATE_LIMITED = new Set([4, 17, 32, 613]);

const FlowData = z.object({ code: z.string().min(1) });
const TokenData = z.object({});
const Started = z.object({
  code: z.string(),
  user_code: z.string(),
  verification_uri: z.string(),
  expires_in: z.number(),
  interval: z.number(),
});
const Approved = z.object({ access_token: z.string(), expires_in: z.number() });
const Failed = z.object({
  error: z.object({
    code: z.number(),
    error_subcode: z.number().optional(),
    fbtrace_id: z.string().optional(),
  }),
});

export const facebook = (
  appId: string,
  clientToken: string,
): DeviceGrant<z.infer<typeof FlowData>, z.infer<typeof TokenData>> => {
  const send = async (
    call: ProviderCall,
    path: string,
    fields: Record<string, string>,
    timeoutMs?: number,
  ): Promise<unknown> => {
    const response = await call.fetch(`${GRAPH}/v2.6/device/${path}`, {
      method: "POST",
      body: new URLSearchParams({ access_token: `${appId}|${clientToken}`, ...fields }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
    return response.json().catch(() => undefined);
  };
  return {
    kind: "device",
    server: GRAPH,
    flowData: FlowData,
    tokenData: TokenData,
    start: async (call) => {
      const started = Started.safeParse(await send(call, "login", { scope: "public_profile" }));
      if (!started.success) throw call.invalid();
      return {
        userCode: started.data.user_code,
        verificationUri: started.data.verification_uri,
        expiresIn: started.data.expires_in,
        interval: started.data.interval,
        data: { code: started.data.code },
      };
    },
    poll: async (call, flow, timeoutMs) => {
      const body = await send(call, "login_status", { code: flow.data.code }, timeoutMs);
      const approved = Approved.safeParse(body);
      if (approved.success) {
        const { access_token, expires_in } = approved.data;
        return { kind: "approved", tokens: { accessToken: access_token, expiresIn: expires_in, data: {} } };
      }
      const failed = Failed.safeParse(body);
      if (!failed.success) throw call.invalid();
      const { code, error_subcode, fbtrace_id } = failed.data.error;
      const is = (known: GraphError): boolean =>
        code === known.code && error_subcode === known.subcode;
      if (is(PENDING)) return { kind: "pending" };
      if (is(SLOW_DOWN)) return { kind: "slow-down" };
      if (is(EXPIRED)) return { kind: "expired" };
      const details = {
        code,
        ...(error_subcode === undefined ? {} : { error_subcode }),
        ...(fbtrace_id === undefined ? {} : { fbtrace_id }),
      };
      if (RATE_LIMITED.has(code)) throw call.unavailable({ details });
      throw call.invalid({ details });
    },
  };
};
```

`oauth({ env: z.object({}), grant: () => facebook(APP_ID, CLIENT_TOKEN), tokenEnv: "FB_TOKEN" })` then signs in with it.

- **`kind`**: `"device"`.
- **`server`**: an `https://` URL, or `http://` on a loopback host. Without `issuer`, its origin is the Server: it names the store folder, is recorded in each store file, and is what `status` and a pending `login` print.
- **`issuer`**: optional, for a Grant that discovers its endpoints from an [issuer](#an-issuer): that issuer, an `https://` URL, or `http://` on a loopback host, with no query or fragment. When set, it is the Server in place of `server`'s origin, path included, so two issuers on one origin are two Servers. agentcli trusts it as given: the Grant itself sends tokens only where that issuer's metadata points, and checks recorded endpoints against it before a refresh, a revocation, or polling a pending flow it resumes, in `resume`.
- **`flowData`** and **`tokenData`**: Zod schemas for the Device Grant's own data in a pending flow and in a sign-in, such as a device code or the endpoints it started with. The store keeps that data as it is and reads it back through them, so a file they refuse is a damaged store.
- **`start(call)`** starts a flow and answers its `userCode`, `verificationUri`, optional `verificationUriComplete`, `expiresIn` and `interval` in seconds, and `data`. Set `interval` to the provider's default when it sends none.
- **`resume(call, flow)`**, optional, runs once before a `login` polls a pending flow an earlier call started, and throws, such as `call.unreadable()`, to fail the call before the flow's device code is sent. A Grant with `issuer` needs it to keep `issuer`'s promise: it checks there that the flow's recorded endpoints are still the issuer's, and throws `call.unavailable()` when it cannot read the metadata. Without `resume`, the flow is polled at the endpoints it recorded, as stored. A cancel while it runs leaves the flow pending.
- **`poll(call, flow, timeoutMs)`** polls once, within `timeoutMs`, and answers `pending`, `slow-down`, `denied`, `expired`, or `approved` with `tokens`: `accessToken`, optional `expiresIn` in seconds, `refreshToken` and `scope`, and `data`. `scope` is the scope the provider granted, as it sent it; an empty one counts as none, and one that breaks RFC 6749 §3.3's grammar fails `AUTH_PROVIDER_INVALID`.
- **`refresh(call, set)`**, optional, sends `set.refreshToken` and answers `refreshed` with new `tokens`, whose `scope`, when given, replaces the stored one, or `invalid-grant` for a refresh token the provider no longer takes. Without it, a sign-in is used until it expires, and then fails `AUTH_REQUIRED`.
- **`revocation(set)`**, optional, answers a function that revokes `set`, or `undefined` when it cannot be revoked. `logout --dry-run` calls it to say whether it would revoke; a revocation that throws a `CliError` is logged, and the sign-in is cleared either way.

`call` holds `fetch`, which is `ctx.fetch`, and three errors to throw:

- **`invalid({ error?, hint?, details? })`** makes the `AUTH_PROVIDER_INVALID` error for an answer the Device Grant cannot use. Put in `error` only a code that holds no secret, such as a registered OAuth error code, and in `details` only the provider's identifiers that hold none, such as its error code and trace id; they reach the error's `details` beside `error`.
- **`unavailable({ retryAt?, details? })`** makes the framework's `UNAVAILABLE` error, exit retryable, for a provider that turned the call away for now, such as Graph's rate limits, which come as error codes on a 400 or 403 that `ctx.fetch` returns, not as a 429 or 503. As for a 429 or 503, `retryAt`, a `Date`, goes into the hint and into `details.retryAt` as an ISO time; an invalid `Date` is left out, and the hint says to re-run later. Put in `details` only the provider's identifiers that hold no secret, as for `invalid()`; the Device Grant decides what is safe. `login`, a refresh in `auth`, and `logout`'s revocation fail with it; `logout` logs it and clears the sign-in.
- **`unreadable()`** makes the `TOKEN_STORE_UNREADABLE` error for the Grant's own data, read back from the store, that it cannot trust, such as recorded endpoints its issuer no longer publishes; its hint names `logout`. Throw it before sending a token anywhere that data points.

The Facebook example matches each state on Graph's code and subcode together, since code 17 is a slow-down with subcode 1349172 and a rate limit with any other.

agentcli turns `expiresIn` into times with its clock, keeps the old refresh token and scope when a refresh brings none, adds 5 s to the interval on `slow-down`, and fails `AUTH_PROVIDER_INVALID` when a `verificationUri` is not a server URL, an access token is not one an `Authorization: Bearer` header can carry, a lifetime is not positive, or a scope breaks RFC 6749 §3.3's grammar.

## Writing a Loopback Grant

A provider whose browser sign-in departs from `loopbackGrant` on the wire gets a `LoopbackGrant` of its own. agentcli runs the listener, makes `state` and the PKCE verifier and challenge, and checks the redirect; the Loopback Grant only speaks to the provider:

- **`kind`**: `"loopback"`.
- **`server`**, **`issuer`** and **`tokenData`**: as for a Device Grant. A Loopback Grant keeps no data in a pending flow.
- **`authorization(call, { redirectUri, state, codeChallenge })`** answers `url`, the URL the Operator opens, which must send all three, with the challenge as `S256`, and, when the Grant knows its issuer, `responseIssuer: { issuer, required }`, the `iss` the redirect must name (RFC 9207). A URL that is not a server URL fails the listener as a bug in the CLI; an error it throws, such as a failed discovery, fails `login` with that error.
- **`exchange(call, { code, codeVerifier, redirectUri })`** exchanges the code the redirect brought and answers `tokens`, as `poll`'s `approved` does.
- **`refresh(call, set)`** and **`revocation(set)`**: optional, as for a Device Grant.
