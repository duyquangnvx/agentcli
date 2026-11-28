---
title: auth
description: Sign a CLI in to an OAuth API with the device flow, and send the stored token from commands.
type: reference
version: 0.3.x
prerequisites: [index]
related: [define-command, define-resource, contract]
---

# auth

`oauth(options)` from `@duyquangnvx/agentcli/auth` returns three commands, `login`, `logout` and `status`, plus a Resource, `auth`, for an API that signs in with a device flow. `rfc8628(...)` is the Device Grant for the OAuth 2.0 device flow (RFC 8628); a provider whose device flow speaks another wire format gets a [Device Grant of its own](#writing-a-device-grant). An agent runs `login` and shows the Operator a code. The Operator approves it in a browser. After that, every command that uses `auth` sends a token that is kept fresh automatically. No client secret is involved. This page assumes the [setup](../index.md#install).

```ts
// github.ts
import { oauth, rfc8628 } from "@duyquangnvx/agentcli/auth";
import { z } from "zod";

export const { login, logout, status, auth } = oauth({
  env: z.object({}),
  grant: () =>
    rfc8628({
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

Before signing in, `gh-agent whoami` fails as `AUTH_REQUIRED` (exit 5), and its hint is `Run: gh-agent auth login`. With `GITHUB_TOKEN` set, it sends that token and does not touch the store.

## Options

- **`env`**: the variables that pick the server to sign in to, a Zod object declared like a command's `env`. `z.object({})` for a CLI with one server. They join the `env` of `login`, `logout`, `status` and every command that uses `auth`, so a missing or malformed one fails `MISSING_ENV` or `ENV_INVALID`. It may not declare `HOME`, `XDG_CONFIG_HOME` or the `tokenEnv` variable, which auth reads itself; `oauth()` throws naming the variable.
- **`grant`**: a function from `env`'s parsed values to the Device Grant that signs in to that server, called once per call. A Device Grant whose `server` is not an `https://` URL, or `http://` on a loopback host, fails the call as `INTERNAL`.
- **`tokenEnv`**: the variable that holds a token to use instead of the stored one, such as a personal access token in CI. It is declared on `auth` and `status`, so help lists it.

## `rfc8628(options)`

The Device Grant for the OAuth 2.0 device flow (RFC 8628), with refresh (RFC 6749), Bearer tokens (RFC 6750), revocation (RFC 7009) when there is a `revocationEndpoint`, and GitHub's departures from them. Its server is the token endpoint's origin.

- **`clientId`**: the OAuth client ID of your app at the provider. It is public by design in the device flow. The app must have the device flow enabled.
- **`metadata`**: the server's endpoints, named as in RFC 8414. `deviceAuthorizationEndpoint` and `tokenEndpoint` are required. `revocationEndpoint` is optional, and a sign-in made without one is only cleared by `logout`. Each endpoint must be an `https://` URL, or `http://` on `127.0.0.1`, `[::1]` or `localhost` as the URL parser normalizes the host (so `127.1` counts), with no user name or password; otherwise `rfc8628()` throws, and the call fails as `INTERNAL`, naming the field and the origin. A sign-in records the token and revocation endpoints its device flow started with, and its tokens are refreshed and revoked only there, whatever `metadata` gives later: removing `revocationEndpoint` does not stop `logout` from revoking a sign-in that recorded one, and adding one does not make `logout` revoke a sign-in that recorded none. A stored sign-in or pending flow whose token endpoint is not on the server's origin is a damaged store (`TOKEN_STORE_UNREADABLE`), which `logout` clears without revoking. When a variable holds a free URL, check it in `env` so a bad value fails `ENV_INVALID` instead.
- **`scope`**: optional, sent as is.

## Several servers

A CLI that signs in to prod, staging and a local test server picks one with a variable of its own:

```ts
const SERVERS = { prod: "https://id.example.com", staging: "https://id.staging.example.com" };

export const { login, logout, status, auth } = oauth({
  env: z.object({
    ACME_SERVER: z.enum(["prod", "staging"]).default("prod").describe("The server to call"),
  }),
  grant: ({ ACME_SERVER }) =>
    rfc8628({
      clientId: "<YOUR_OAUTH_CLIENT_ID>",
      metadata: {
        deviceAuthorizationEndpoint: `${SERVERS[ACME_SERVER]}/device`,
        tokenEndpoint: `${SERVERS[ACME_SERVER]}/token`,
      },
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

- **`status`** reads the store without calling the provider. It prints `{"signedIn":false,"server":"<origin>"}`, or `{"signedIn":true,"server":"<origin>","source":"env"|"store","expiresAt"?:"..."}`, where `server` is the origin of the server of the Device Grant the environment picks.
- **`logout`** is a `write` command. When the Device Grant can revoke the stored sign-in (with `rfc8628`, when it recorded a `revocationEndpoint`), it asks the provider to revoke it: `rfc8628` revokes the refresh token, or else the access token. Then it clears the stored sign-in and any pending flow. It prints `{"revoked":boolean,"cleared":boolean}`. A failed revocation is logged, and the call still signs out. `logout --dry-run` prints `{"revoke":boolean,"clear":boolean}`. It is also the fix that the hint of `TOKEN_STORE_UNREADABLE` names.

## The token store

The tokens live in `<config folder>/auth/<server>/`, where the config folder is `$XDG_CONFIG_HOME/<name>` or `~/.config/<name>` (see [`configDir`](create-cli.md#the-config-folder)) and `<server>` is named from the origin of the Device Grant's server, such as `https_id.example.com` or `http_127.0.0.1_8080`; a name over 100 characters is shortened and ends in `~` and a hash of the origin. Each file records that origin, and a file recorded for another server, or written before agentcli recorded it, is a damaged store: `logout`, then sign in again. A link or file in place of `auth/` or of the server's folder makes the store unreadable, and `logout` removes it. The folder and files are created readable only by the user, and every change happens under a lock file. Point `XDG_CONFIG_HOME` at a scratch folder to keep tests and trial runs away from the real store.

On Windows, the folder's `0700` and the files' `0600` modes have no effect. The store relies on the ACL of the user profile it sits in, which by default lets the user, SYSTEM and Administrators read it. An `XDG_CONFIG_HOME` outside the profile takes that folder's ACL instead.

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

- **`server`**: an `https://` URL, or `http://` on a loopback host. Its origin names the store folder, is recorded in each store file, and is what `status` and a pending `login` print.
- **`flowData`** and **`tokenData`**: Zod schemas for the Device Grant's own data in a pending flow and in a sign-in, such as a device code or the endpoints it started with. The store keeps that data as it is and reads it back through them, so a file they refuse is a damaged store.
- **`start(call)`** starts a flow and answers its `userCode`, `verificationUri`, optional `verificationUriComplete`, `expiresIn` and `interval` in seconds, and `data`. Set `interval` to the provider's default when it sends none.
- **`poll(call, flow, timeoutMs)`** polls once, within `timeoutMs`, and answers `pending`, `slow-down`, `denied`, `expired`, or `approved` with `tokens`: `accessToken`, optional `expiresIn` in seconds and `refreshToken`, and `data`.
- **`refresh(call, set)`**, optional, sends `set.refreshToken` and answers `refreshed` with new `tokens`, or `invalid-grant` for a refresh token the provider no longer takes. Without it, a sign-in is used until it expires, and then fails `AUTH_REQUIRED`.
- **`revocation(set)`**, optional, answers a function that revokes `set`, or `undefined` when it cannot be revoked. `logout --dry-run` calls it to say whether it would revoke; a revocation that throws a `CliError` is logged, and the sign-in is cleared either way.

`call` holds `fetch`, which is `ctx.fetch`, and two errors to throw:

- **`invalid({ error?, hint?, details? })`** makes the `AUTH_PROVIDER_INVALID` error for an answer the Device Grant cannot use. Put in `error` only a code that holds no secret, such as a registered OAuth error code, and in `details` only the provider's identifiers that hold none, such as its error code and trace id; they reach the error's `details` beside `error`.
- **`unavailable({ retryAt?, details? })`** makes the framework's `UNAVAILABLE` error, exit retryable, for a provider that turned the call away for now, such as Graph's rate limits, which come as error codes on a 400 or 403 that `ctx.fetch` returns, not as a 429 or 503. As for a 429 or 503, `retryAt`, a `Date`, goes into the hint and into `details.retryAt` as an ISO time; an invalid `Date` is left out, and the hint says to re-run later. Put in `details` only the provider's identifiers that hold no secret, as for `invalid()`; the Device Grant decides what is safe. `login`, a refresh in `auth`, and `logout`'s revocation fail with it; `logout` logs it and clears the sign-in.

The Facebook example matches each state on Graph's code and subcode together, since code 17 is a slow-down with subcode 1349172 and a rate limit with any other.

agentcli turns `expiresIn` into times with its clock, keeps the old refresh token when a refresh brings none, adds 5 s to the interval on `slow-down`, and fails `AUTH_PROVIDER_INVALID` when a `verificationUri` is not a server URL, an access token is not one an `Authorization: Bearer` header can carry, or a lifetime is not positive.
