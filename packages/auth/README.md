# @duyquangnvx/agentcli-auth

Sign-in for a CLI built on [`@duyquangnvx/agentcli`](https://github.com/duyquangnvx/agentcli/blob/main/packages/agentcli/README.md) that calls an API on the Operator's behalf. `oauth()` gives the CLI `login`, `logout` and `status` commands and an `auth` Resource that hands API commands the Operator's token. The Token Set lives in the CLI's config folder, at mode 0600, behind a lock.

Sign-in takes two calls: the first `login` returns a code for the Operator, and the call its `next` names waits for their approval. It was checked against GitHub's device flow on 2026-11-22 with [`examples/github`](https://github.com/duyquangnvx/agentcli/tree/main/examples/github), and is tested against a fake server that follows RFC 8628, RFC 6749, RFC 6750 and RFC 7009. The how-to [Sign in to an API](https://github.com/duyquangnvx/agentcli/blob/main/packages/agentcli/docs/how-to/sign-in-to-an-api.md), which also ships in the kernel package, covers the whole API and what an agent sees at each step.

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

`metadata` takes the provider's RFC 8414 metadata names in camelCase, each an `https://` URL; `oauth()` copies them, so changing the object later has no effect. With `revocationEndpoint`, `logout` revokes the stored token before clearing it. Pass `rejected` the token the rejected request carried, as `token()` returned it. `tokenEnv` names a variable that, when set in the environment or the env file, is sent instead of the stored token, for a personal access token or CI.

The package requires Node 22+ and Zod 4.
