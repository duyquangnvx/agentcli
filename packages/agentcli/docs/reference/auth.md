---
title: auth
description: Sign a CLI in to an OAuth API with the device flow, and send the stored token from commands.
type: reference
version: 0.3.x
prerequisites: [index]
related: [define-command, define-resource, contract]
---

# auth

`oauth(options)` from `@duyquangnvx/agentcli/auth` returns three commands, `login`, `logout` and `status`, plus a Resource, `auth`, for an API that signs in with the OAuth 2.0 device flow (RFC 8628). An agent runs `login` and shows the Operator a code. The Operator approves it in a browser. After that, every command that uses `auth` sends a token that is kept fresh automatically. No client secret is involved. This page assumes the [setup](../index.md#install).

```ts
// github.ts
import { oauth } from "@duyquangnvx/agentcli/auth";
import { z } from "zod";

export const { login, logout, status, auth } = oauth({
  clientId: "<YOUR_OAUTH_CLIENT_ID>",
  env: z.object({}),
  metadata: () => ({
    deviceAuthorizationEndpoint: "https://github.com/login/device/code",
    tokenEndpoint: "https://github.com/login/oauth/access_token",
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

Before signing in, `gh-agent whoami` fails as `AUTH_REQUIRED` (exit 5), and its hint is `Run: gh-agent auth login`. With `GITHUB_TOKEN` set, it sends that token and does not touch the store.

## Options

- **`clientId`**: the OAuth client ID of your app at the provider. It is public by design in the device flow. The app must have the device flow enabled.
- **`env`**: the variables that pick the server to sign in to, a Zod object declared like a command's `env`. `z.object({})` for a CLI with one server. They join the `env` of `login`, `logout`, `status` and every command that uses `auth`, so a missing or malformed one fails `MISSING_ENV` or `ENV_INVALID`. It may not declare `HOME`, `XDG_CONFIG_HOME` or the `tokenEnv` variable, which auth reads itself; `oauth()` throws naming the variable.
- **`metadata`**: a function from `env`'s parsed values to the server's endpoints, named as in RFC 8414, called once per call. `deviceAuthorizationEndpoint` and `tokenEndpoint` are required. `revocationEndpoint` (RFC 7009) is optional, and a sign-in made without one is only cleared by `logout`. Each endpoint must be an `https://` URL, or `http://` on `127.0.0.1`, `[::1]` or `localhost` as the URL parser normalizes the host (so `127.1` counts), with no user name or password; otherwise the call fails as `INTERNAL`, naming the field and the origin. A sign-in records the token and revocation endpoints its device flow started with, and its tokens are refreshed and revoked only there, whatever `metadata` gives later: removing `revocationEndpoint` from `metadata` does not stop `logout` from revoking a sign-in that recorded one, and adding one does not make `logout` revoke a sign-in that recorded none. A stored sign-in or pending flow whose token endpoint is not on the origin its folder is named from is a damaged store (`TOKEN_STORE_UNREADABLE`), which `logout` clears without revoking. When a variable holds a free URL, check it in `env` so a bad value fails `ENV_INVALID` instead.
- **`scope`**: optional, sent as is.
- **`tokenEnv`**: the variable that holds a token to use instead of the stored one, such as a personal access token in CI. It is declared on `auth` and `status`, so help lists it.

## Several servers

A CLI that signs in to prod, staging and a local test server picks one with a variable of its own:

```ts
const SERVERS = { prod: "https://id.example.com", staging: "https://id.staging.example.com" };

export const { login, logout, status, auth } = oauth({
  clientId: "<YOUR_OAUTH_CLIENT_ID>",
  env: z.object({
    ACME_SERVER: z.enum(["prod", "staging"]).default("prod").describe("The server to call"),
  }),
  metadata: ({ ACME_SERVER }) => ({
    deviceAuthorizationEndpoint: `${SERVERS[ACME_SERVER]}/device`,
    tokenEndpoint: `${SERVERS[ACME_SERVER]}/token`,
  }),
  tokenEnv: "ACME_TOKEN",
});
```

Each server keeps its own sign-in, so `ACME_SERVER=staging acme auth login` leaves prod as it was. Set the variable for the whole session (`export ACME_SERVER=staging`) rather than per command: `login`'s `next` repeats the command line only, and run without the variable it acts on the default server instead, starting a new flow there when that server has none. `login`, `logout` and `status` act on the server the environment picks. In a command, `ctx.auth.env` holds the same values, so the command calls that server's API.

## Signing in: `login`

`login` is a `write` command with no input. An agent signs in like this:

1. The agent runs `gh-agent auth login`. It prints `{"state":"pending","userCode":"WDJB-MJHT","verificationUri":"https://github.com/login/device","expiresAt":"...","server":"https://github.com","hint":"..."}`, sometimes with `verificationUriComplete`, and writes `{"next":{"command":"gh-agent auth login"}}`. `server` is the origin the flow is with, and `hint` says to run `next` in the same environment, naming the variables of `env`: `next` never carries the environment, which belongs to the caller and may hold secrets.
2. The agent shows the Operator the code and the URL.
3. The agent runs the `next` call. It waits up to 600 s for the approval, polling at the interval the provider asks for, and then prints `{"state":"signed-in"}`. If the wait ends first, it prints `pending` again with the same `next`.

A `login` while already signed in prints `{"state":"signed-in"}` and changes nothing. If the Operator denies the request, the call fails as `LOGIN_DENIED`, and the agent should not retry unless asked. Concurrent calls share one pending flow under a lock. A `logout` cancels a pending flow: a `login` still polling it, in this process or another, changes the store only while it still holds that flow, so it stores nothing, even if the Operator approves, and starts no new flow. At its next answer it fails as `LOGIN_CANCELLED`, except that `access_denied` still fails as `LOGIN_DENIED`. Once its flow has expired, a `login` that finds another login's unexpired flow in the store returns `pending` for that flow without writing.

## Sending the token: the `auth` Resource

Put `uses: { auth }` on each command that calls the API. Then `ctx.auth.env` holds the parsed values of `oauth()`'s `env`, and `ctx.auth` has two methods:

- **`token()`** returns an access token to send. A stored token is refreshed with its refresh token, under the store's lock, when it is within 60 s of expiry. A token that lives for less than 2 minutes is refreshed halfway through its life instead. During `plan`, which may only read, `token()` returns the stored token as it is.
- **`rejected(token)`** returns the error to throw when the API answered 401 to that token. If a refresh then stores a fresh token, the error is `TOKEN_REJECTED` (exit 4, retryable), and re-running the same call works. Otherwise it is `AUTH_REQUIRED` (exit 5), with the hint to run `login`. A token from `tokenEnv` always gives `AUTH_REQUIRED`, with a hint to fix the variable.

Handle 403, rate limits and other statuses yourself with your own Error Codes. `auth` adds `AUTH_REQUIRED`, `TOKEN_REJECTED`, `TOKEN_STORE_UNREADABLE`, `TOKEN_STORE_BUSY` and `AUTH_PROVIDER_INVALID` to every command that uses it. They are described in the [Contract](contract.md#error-codes).

## `status` and `logout`

- **`status`** reads the store without calling the provider. It prints `{"signedIn":false,"server":"<origin>"}`, or `{"signedIn":true,"server":"<origin>","source":"env"|"store","expiresAt"?:"..."}`, where `server` is the origin of the token endpoint the environment picks.
- **`logout`** is a `write` command. When there is a `revocationEndpoint`, it asks the provider to revoke the refresh token, or else the access token. Then it clears the stored sign-in and any pending flow. It prints `{"revoked":boolean,"cleared":boolean}`. A failed revocation is logged, and the call still signs out. `logout --dry-run` prints `{"revoke":boolean,"clear":boolean}`. It is also the fix that the hint of `TOKEN_STORE_UNREADABLE` names.

## The token store

The tokens live in `<config folder>/auth/<server>/`, where the config folder is `$XDG_CONFIG_HOME/<name>` or `~/.config/<name>` (see [`configDir`](create-cli.md#the-config-folder)) and `<server>` is named from the token endpoint's origin, such as `https_id.example.com` or `http_127.0.0.1_8080`; a name over 100 characters is shortened and ends in `~` and a hash of the origin. A link or file in place of `auth/` or of the server's folder makes the store unreadable, and `logout` removes it. The folder and files are created readable only by the user, and every change happens under a lock file. Point `XDG_CONFIG_HOME` at a scratch folder to keep tests and trial runs away from the real store.

On Windows, the folder's `0700` and the files' `0600` modes have no effect. The store relies on the ACL of the user profile it sits in, which by default lets the user, SYSTEM and Administrators read it. An `XDG_CONFIG_HOME` outside the profile takes that folder's ACL instead.
