# Sign in to an API

When your CLI calls an API on the Operator's behalf, `@duyquangnvx/agentcli-auth` signs them in with the OAuth device flow and keeps their token for you. A coding agent can drive it: sign-in never opens a browser or asks a question. The agent passes a short code to the Operator and runs the call the result names. After that, each command gets a fresh access token. [ADR 0013](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0013-sign-in-tokens-behind-a-resource.md) has the reasoning.

**Checked against GitHub's device flow on 2026-11-22** with [`examples/github`](https://github.com/duyquangnvx/agentcli/tree/main/examples/github), an example CLI that signs in to GitHub; no other provider has been tried. The tests use a fake server that follows the RFCs: device authorization ([RFC 8628](https://www.rfc-editor.org/rfc/rfc8628)), token and refresh answers ([RFC 6749](https://www.rfc-editor.org/rfc/rfc6749)), bearer tokens ([RFC 6750](https://www.rfc-editor.org/rfc/rfc6750)) and revocation ([RFC 7009](https://www.rfc-editor.org/rfc/rfc7009)). GitHub's departures from them are supported: a provider may send its OAuth errors, such as `authorization_pending`, with HTTP 200 instead of 400, as GitHub does; a 200 whose body has an `error` and no `access_token` is read as that error. GitHub's own codes are read as the registered ones they stand for: `bad_refresh_token` as `invalid_grant`, and `token_expired`, `incorrect_device_code` and `bad_verification_code` as `expired_token`; `device_flow_disabled` and `incorrect_client_credentials` fail `AUTH_PROVIDER_INVALID` with a hint to check the client ID and that Device Flow is enabled on the app, except that a refresh answered `incorrect_client_credentials`, as GitHub answers a refresh token already rotated away, ends the sign-in as `invalid_grant` does. A device code another `login` already redeemed may get `slow_down` on every poll, as GitHub sends it; `login` then finds the stored sign-in and returns `signed-in`. Other departures are not supported. Try sign-in against yours before you rely on it.

```sh
npm install @duyquangnvx/agentcli @duyquangnvx/agentcli-auth zod
```

Install the same version of the kernel and auth: the two are released together, and auth takes the kernel and `zod` as peer dependencies.

## Wire it up

```ts
import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { oauth } from "@duyquangnvx/agentcli-auth";
import { z } from "zod";

const { login, logout, status, auth } = oauth({
  clientId: "acme-cli",
  metadata: {
    tokenEndpoint: "https://id.acme.dev/oauth/token",
    deviceAuthorizationEndpoint: "https://id.acme.dev/oauth/device",
    revocationEndpoint: "https://id.acme.dev/oauth/revoke",
  },
  scope: "issues:read",
  tokenEnv: "ACME_TOKEN",
});

const Me = z.object({ id: z.string(), name: z.string() });

const whoami = defineCommand({
  description: "Show who the API says you are.",
  input: z.object({}),
  output: Me,
  uses: { auth },
  errors: { FORBIDDEN: { exit: "permission", description: "The token lacks a scope this call needs." } },
  run: async (_input, ctx) => {
    const token = await ctx.auth.token();
    const response = await ctx.fetch("https://api.acme.dev/me", {
      headers: { authorization: `Bearer ${token}` },
    });
    if (response.status === 401) throw await ctx.auth.rejected(token);
    if (response.status === 403) {
      throw ctx.fail("FORBIDDEN", "The API refused this call for the signed-in account.");
    }
    return Me.parse(await response.json());
  },
});

export const cli = createCli({
  name: "acme",
  version: "1.0.0",
  commands: { auth: { login, logout, status }, whoami },
});
```

- **`oauth({ clientId, metadata, scope?, tokenEnv })`** returns three commands and a Resource: `login`, `logout`, `status` and `auth`. `clientId` is your CLI's public client id at the provider. The device flow has no client secret.
- **`metadata`** takes the provider's endpoints by their RFC 8414 names in camelCase. If the provider publishes `/.well-known/oauth-authorization-server`, copy `token_endpoint`, `device_authorization_endpoint` and `revocation_endpoint` from it. Nothing is fetched at run time. `revocationEndpoint` is optional; without it, `logout` only clears the stored sign-in.
- **Every endpoint must be `https://`**, loopback included. `oauth()` throws when one is not, because the device code and tokens travel to them. It keeps a frozen copy, so changing `metadata` later has no effect.
- **Place `login`, `logout` and `status` anywhere in the tree**, such as `acme login` or `acme auth login`. Every hint renders the path you chose, such as `Run: acme auth login`.
- **`tokenEnv`** names a variable that, when set, is sent instead of the stored token. Use it for a personal access token or for CI. The Operator sets it in the environment or in the env file, `~/.config/acme/.env`. Commands that use `auth` declare it, so help and `--schema` list it. An empty value counts as unset. Its value is the Operator's and is sent as it is.

## Use the token

- **List `auth` in `uses`** on every command that calls the API. The framework creates it before `plan` or `run`. Signed out, the call fails `AUTH_REQUIRED` there, before your code runs. A token close to expiry is refreshed first, so a dry run sees the API as the real call will.
- **Call `await ctx.auth.token()` for each request.** It returns the access token to send as `Authorization: Bearer`, and refreshes it again if a long call outlives it. Inside `plan`, which may only read, it returns the token as it is.
- **On a 401, `throw await ctx.auth.rejected(token)`**, passing the token that request carried. RFC 6750 gives a 401 to an expired or revoked token. `rejected` refreshes the stored sign-in and returns `TOKEN_REJECTED`, which is retryable, so the caller re-runs the call with the fresh token. A token rejected again after that refresh returns `AUTH_REQUIRED` and clears the sign-in, so the caller never loops. Call it in `run` or `apply`: in `plan`, which cannot send the refresh, it fails `UNSAFE_METHOD_IN_PLAN` whenever its answer needs one.
- **A 403 is your own error, not `rejected`.** A missing scope is not fixed by signing in again with the same scopes, so declare an error of your own for it, as `FORBIDDEN` above.
- **Never print the token.** No output of `login`, `logout` or `status` holds a token or the device code. Keep it that way in your own commands.

## Ask only for the scopes you need

Request in `scope` only what your commands call. `--dry-run` and `--confirm` guard against a wrong choice. The token's own permissions guard against everything else, including a command misused by an agent. Without `scope`, the provider grants its default scopes or refuses the request (RFC 6749 §3.3).

## What the agent sees

Piped, a success prints its data alone on stdout. The framework adds a last line on stderr only when it has something to say, as in the [README](../../README.md#what-the-calling-agent-gets): an Error Line on a failure, `next` on a pending `login`, and `dryRun` on a dry run. A `signed-in` `login`, `status` and a real `logout` end with no such line. Piped, the flow reads like this.

A command that uses `auth`, signed out:

```text
$ acme whoami                     # exit 5
{"error":{"code":"AUTH_REQUIRED","message":"Not signed in.","hint":"Run: acme auth login","retryable":false}}
```

The first `login` starts a flow and returns the code at once. Its `next` names the same call:

```text
$ acme auth login                 # exit 0
stdout: {"state":"pending","userCode":"WDJB-MJHT","verificationUri":"https://id.acme.dev/activate","verificationUriComplete":"https://id.acme.dev/activate?user_code=WDJB-MJHT","expiresAt":"2027-01-15T08:15:00.000Z"}
stderr: {"next":{"command":"acme auth login"}}
```

The agent tells the Operator to open `verificationUri` and enter `userCode`, or to open `verificationUriComplete` when the provider sent one. Then it runs `next`. That second call polls the provider at the pace it asks for, and waits up to 600 s (`DEFAULT_WAIT_S`, the same wait as a Job Command) or until the code expires:

```text
$ acme auth login                 # exit 0, once the Operator approves
{"state":"signed-in"}
```

- **Not approved yet, or cancelled.** If the wait ends first, or SIGINT or SIGTERM arrives, the call returns `pending` again with the same codes, exit 0 and the same `next`. Run it again; nothing starts over. On a TTY the last line reads `waiting: acme auth login`.
- **The code expired.** The next `login` starts a new flow with new codes, which the agent passes on.
- **The Operator denied it.** `login` fails `LOGIN_DENIED`. Tell the Operator, and sign in again only if they ask.
- **Already signed in.** `login` returns `signed-in` at once and sends nothing. To switch accounts, `logout` first.
- **Two agents at once.** Two `login` calls share one flow, so the Operator gets one code.
- **Looking first.** `login --dry-run` returns `{"step":"start"}`, `"poll"` or `"signed-in"`, calls nobody, and ends stderr with `{"dryRun":{"command":"acme auth login"}}`, the call to run.

Then:

- **`status`** reads `{"signedIn":true,"source":"store","expiresAt":"…"}`, `{"signedIn":true,"source":"env"}` when `tokenEnv` is set, or `{"signedIn":false}`. It reads only local files, so it never fails on a lost connection. Check it before acting as the Operator.
- **`logout`** asks the provider to revoke the refresh token, or the access token when there is none, then clears the stored sign-in and any pending flow. It returns `{"revoked":true,"cleared":true}`. A revocation that fails is logged on stderr and the store is cleared anyway: `{"revoked":false,"cleared":true}`. Signed out already, it succeeds with `{"revoked":false,"cleared":false}`. A damaged store is cleared without revoking: a file that is not a plain file, such as a symlink, is removed itself and never followed, and a folder in a file's place is moved aside within `auth/` and named in a log line. Before acting, look:

```text
$ acme auth logout --dry-run      # exit 0
stdout: {"revoke":true,"clear":true}
stderr: {"dryRun":{"command":"acme auth logout"}}
```

The auth Error Codes, which `--schema` lists on each command that uses `auth`:

| Code | Exit | What the caller does |
| --- | --- | --- |
| `AUTH_REQUIRED` | 5 | Run the `login` the hint names. With `tokenEnv` set, the hint names the variable to fix instead. |
| `TOKEN_REJECTED` | 4 | Re-run the same call; a fresh token is stored. |
| `TOKEN_STORE_BUSY` | 4 | Re-run the same call; another call held the store's lock too long. |
| `TOKEN_STORE_UNREADABLE` | 1 | Run the `logout` the hint names, which clears the damaged store, then sign in again. |
| `AUTH_PROVIDER_INVALID` | 1 | Stop: the provider sent an answer that cannot be used. `details.error` holds its OAuth error code when it sent a registered one. |
| `LOGIN_DENIED` | 1 | `login` only: tell the Operator. |

A refresh that cannot reach the provider fails as `ctx.fetch` fails: `UNAVAILABLE` (retryable) when it could not connect or got a 429 or 503, `UNANSWERED` for another 5xx or a lost answer. The stored sign-in is kept either way. See [Call an API](call-an-api.md).

## Where the token lives

The Token Set is stored in `auth/` in the CLI's config folder: `$XDG_CONFIG_HOME/acme/auth/`, else `~/.config/acme/auth/`. It holds `tokens.json`, `device.json` while a flow is pending, and a lock file. The folder is mode 0700 and the files 0600, set even on a folder that already existed. Each file must be a plain file in `auth/`: a symlink or anything else in its place counts as a damaged store. The config folder itself may be a symlink you made. Every change happens under the lock, and a lock left by a killed process is taken over. `login`, `logout`, `status` and `auth` declare `HOME` and `XDG_CONFIG_HOME`, so a test points them at a scratch folder.

## Test it

Run the CLI in-process, as in [Test a CLI](test-a-cli.md), with a scratch config folder, a fake provider as `fetch` and a fake clock, so the polling interval and the 600 s wait pass at once:

```ts
const r = await cli.run(["auth", "login"], {
  env: { XDG_CONFIG_HOME: scratchDir },
  fetch: fakeProvider,
  clock: fakeClock,
});
expect(r.next).toEqual({ command: "acme auth login" });
```

`checkConformance` needs nothing skipped for these commands. `login` and `logout` run only as dry runs there, which call nobody, and a command that uses `auth` fails `AUTH_REQUIRED` in the testkit's empty config folder. See [Check a CLI from outside](check-conformance.md).
