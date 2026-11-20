# @duyquangnvx/agentcli-auth

Sign-in for a CLI built on [`@duyquangnvx/agentcli`](https://github.com/duyquangnvx/agentcli/blob/main/packages/agentcli/README.md) that calls an API on the Operator's behalf. `oauth()` gives the CLI `login`, `logout` and `status` commands and an `auth` Resource that hands API commands the Operator's token. The Token Set lives in the CLI's config folder, at mode 0600, behind a lock.

Work in progress: `login`, `status` and `auth` work, with the token from the environment or from the Token Set `login` stored, refreshed near expiry and after the API rejects it; `logout` is not built yet.

```sh
npm install @duyquangnvx/agentcli @duyquangnvx/agentcli-auth zod
```

The kernel and `zod` are peer dependencies, so the CLI runs on one kernel; install the same version of both packages, which are released together.

```ts
import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { oauth } from "@duyquangnvx/agentcli-auth";
import { z } from "zod";

const { login, logout, status, auth } = oauth({
  clientId: "acme-cli",
  metadata: {
    tokenEndpoint: "https://id.acme.dev/oauth/token",
    deviceAuthorizationEndpoint: "https://id.acme.dev/oauth/device",
  },
  tokenEnv: "ACME_TOKEN",
});

const whoami = defineCommand({
  description: "Show who the API says you are.",
  input: z.object({}),
  uses: { auth },
  run: async (_input, ctx) => {
    const token = await ctx.auth.token();
    const response = await ctx.fetch("https://api.acme.dev/me", {
      headers: { authorization: `Bearer ${token}` },
    });
    if (response.status === 401) throw await ctx.auth.rejected(token);
    return response.json();
  },
});

export const cli = createCli({
  name: "acme",
  version: "1.0.0",
  commands: { auth: { login, logout, status }, whoami },
});
```

`metadata` takes the provider's RFC 8414 metadata names in camelCase; `oauth()` copies them, so changing the object later has no effect. Pass `rejected` the token the rejected request carried, as `token()` returned it. `tokenEnv` names a variable that, when set in the environment or the env file, is sent instead of the stored token, for a personal access token or CI.

The package requires Node 22+ and Zod 4.
