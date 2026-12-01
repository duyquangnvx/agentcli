import { type Clock, createCli, defineCommand } from "@duyquangnvx/agentcli";
import { expect, test } from "vitest";
import { z } from "zod";

import { tempDir } from "../../../scripts/temp-dir.ts";
import { auth, github, login } from "../github.ts";
import { fakeGitHub, OCTOCAT } from "./fake-github.ts";

const User = z.object({ login: z.string() });

const EPOCH_MS = 1_800_000_000_000;

const sleepsPassAtOnce = (): Clock => {
  let now = EPOCH_MS;
  return {
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
  };
};

const cliRequiring = (scope: string[]) =>
  createCli({
    name: "gh-agent",
    version: "1.0.0",
    commands: {
      auth: { login },
      whoami: defineCommand({
        description: "Show the account, needing a scope.",
        input: z.object({}),
        output: User,
        uses: { github },
        requires: [auth.requiring({ scope })],
        run: (_input, ctx) => ctx.github.request({ method: "GET", path: "/user", output: User }),
      }),
    },
  });

test("a command reaching auth only through github states the scope it needs, and fails SCOPE_NOT_GRANTED before calling GitHub without it", async () => {
  const home = await tempDir("gh-agent-");
  const fake = fakeGitHub({ scope: "repo read:org" });
  const clock = sleepsPassAtOnce();
  const run = (cli: ReturnType<typeof cliRequiring>, argv: readonly string[]) =>
    cli.run(argv, {
      env: { XDG_CONFIG_HOME: home, AGENTCLI_TOKEN_STORE: "file" },
      fetch: fake.fetch,
      clock,
    });
  const granted = cliRequiring(["repo"]);
  await run(granted, ["auth", "login"]);
  fake.approve();
  expect((await run(granted, ["auth", "login"])).exitCode).toBe(0);

  expect((await run(granted, ["whoami"])).data).toEqual({ login: OCTOCAT.login });
  const calls = fake.userCalls().length;
  const lacking = await run(cliRequiring(["repo", "workflow"]), ["whoami"]);
  expect(lacking.error).toMatchObject({
    code: "SCOPE_NOT_GRANTED",
    details: { needed: ["repo", "workflow"], missing: ["workflow"], granted: ["repo", "read:org"] },
  });
  expect(fake.userCalls()).toHaveLength(calls);
  expect((await run(granted, ["whoami", "--help"])).stdout).toContain("Needs scope: repo\n");
});
