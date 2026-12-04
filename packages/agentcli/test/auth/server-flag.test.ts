import { expect, test } from "vitest";
import { z } from "zod";

import { oauth, deviceGrant } from "../../src/auth/index.ts";
import { createCli, defineCommand } from "../../src/index.ts";
import { cli, plans, PROD, scratch, SERVER_ENV, TOKEN_ENV } from "./fixture.ts";

const STAGING = "https://id.staging.example.com";

const runIn = async (server?: string) => {
  const home = await scratch();
  return (argv: readonly string[]) =>
    cli.run(argv, {
      env: { XDG_CONFIG_HOME: home, ...(server === undefined ? {} : { [SERVER_ENV]: server }) },
    });
};

test("a write without --server fails SERVER_REQUIRED, a Usage Error naming the Server the environment picks and the variables that pick it, before plan", async () => {
  const run = await runIn(STAGING);
  const r = await run(["change"]);
  expect([r.exitCode, r.error?.code]).toEqual([2, "SERVER_REQUIRED"]);
  expect(r.error?.message).toContain(STAGING);
  expect(r.error?.hint).toContain(SERVER_ENV);
  expect(r.error?.hint).not.toContain("acme");
  expect(plans).toEqual([]);
});

test("with no variable set, SERVER_REQUIRED names the Server the default picks", async () => {
  const run = await runIn();
  const r = await run(["change"]);
  expect(r.error?.code).toBe("SERVER_REQUIRED");
  expect(r.error?.message).toContain(PROD);
});

test("--server naming another origin fails SERVER_MISMATCH, a Usage Error naming both, before plan", async () => {
  const run = await runIn(STAGING);
  const r = await run(["change", "--server", PROD]);
  expect([r.exitCode, r.error?.code]).toEqual([2, "SERVER_MISMATCH"]);
  expect(r.error?.message).toContain(STAGING);
  expect(r.error?.message).toContain(PROD);
  expect(r.error?.hint).toContain(SERVER_ENV);
  expect(r.error?.hint).not.toContain("acme");
  expect(plans).toEqual([]);
});

test.each(["https://ID.example.com/", "HTTPS://id.example.com:443", "https://id.example.com"])(
  "--server %s restates https://id.example.com as the URL parser normalizes it",
  async (named) => {
    const run = await runIn();
    expect((await run(["change", "--server", named])).error?.code).toBe("AUTH_REQUIRED");
  },
);

test.each([[["change", "--dry-run"]], [["change", "--dry-run", "--server", PROD]]])(
  "a dry run %j fails as the call would, before plan, handing back no call",
  async (argv) => {
    const run = await runIn(STAGING);
    const r = await run(argv);
    expect(r.error?.code).toMatch(/^SERVER_(REQUIRED|MISMATCH)$/);
    expect(r.dryRun).toBeUndefined();
    expect(r.stderr).not.toContain('"command"');
    expect(plans).toEqual([]);
  },
);

test.each([[["erase", "--id", "1", "--confirm", "1"]], [["erase", "--id", "1", "--dry-run"]]])(
  "a destructive command %j without --server fails SERVER_REQUIRED, exit 2",
  async (argv) => {
    const run = await runIn(STAGING);
    const r = await run(argv);
    expect([r.exitCode, r.error?.code]).toEqual([2, "SERVER_REQUIRED"]);
    expect(r.error?.message).toContain(STAGING);
  },
);

test("--server stays required with the token variable set, since a token does not decide the Server", async () => {
  const home = await scratch();
  const env = { XDG_CONFIG_HOME: home, [SERVER_ENV]: STAGING, [TOKEN_ENV]: "pat-1" };
  expect((await cli.run(["change"], { env })).error?.code).toBe("SERVER_REQUIRED");
  expect((await cli.run(["change", "--server", PROD], { env })).error?.code).toBe(
    "SERVER_MISMATCH",
  );
  expect((await cli.run(["change", "--server", STAGING], { env })).data).toEqual({
    planned: true,
  });
});

test("a read accepts --server optionally and checks it when given", async () => {
  const home = await scratch();
  const env = { XDG_CONFIG_HOME: home, [SERVER_ENV]: STAGING, [TOKEN_ENV]: "pat-1" };
  expect((await cli.run(["token"], { env })).data).toEqual({ token: "pat-1" });
  expect((await cli.run(["token", "--server", STAGING], { env })).data).toEqual({
    token: "pat-1",
  });
  const r = await cli.run(["token", "--server", PROD], { env });
  expect([r.exitCode, r.error?.code]).toEqual([2, "SERVER_MISMATCH"]);
});

test("status accepts --server optionally and checks it when given", async () => {
  const run = await runIn(STAGING);
  expect((await run(["auth", "status"])).data).toEqual({ signedIn: false, server: STAGING });
  expect((await run(["auth", "status", "--server", STAGING])).data).toEqual({
    signedIn: false,
    server: STAGING,
  });
  expect((await run(["auth", "status", "--server", PROD])).error?.code).toBe("SERVER_MISMATCH");
});

test.each([
  ["auth", "login"],
  ["auth", "logout"],
])("%s %s declares no --server", async (...command) => {
  const run = await runIn();
  const r = await run([...command, "--server", PROD]);
  expect(r.error?.code).toBe("UNKNOWN_FLAG");
  expect((await run([...command, "--help"])).stdout).not.toContain("--server");
});

test("help and --schema show --server, and SERVER_REQUIRED and SERVER_MISMATCH join the errors of every command that uses auth", async () => {
  for (const command of [["change"], ["token"], ["api"], ["auth", "status"]]) {
    expect((await cli.run([...command, "--help"])).stdout).toContain("--server");
    const schema = (await cli.run([...command, "--schema"])).data;
    expect(schema).toMatchObject({
      input: { properties: { server: { type: "string" } } },
      errors: { SERVER_REQUIRED: { exitCode: 2 }, SERVER_MISMATCH: { exitCode: 2 } },
    });
  }
});

const onePlace = oauth({
  env: z.object({}),
  grant: () =>
    deviceGrant({
      clientId: "acme-cli",
      metadata: {
        tokenEndpoint: `${PROD}/token`,
        deviceAuthorizationEndpoint: `${PROD}/device`,
      },
    }),
  tokenEnv: TOKEN_ENV,
  tokenStore: "file",
});

const onePlaceCli = createCli({
  name: "acme",
  version: "1.0.0",
  commands: {
    auth: { login: onePlace.login, logout: onePlace.logout, status: onePlace.status },
    change: defineCommand({
      description: "Change something.",
      input: z.object({}),
      output: z.object({ planned: z.boolean() }),
      effect: "write",
      uses: { auth: onePlace.auth },
      plan: () => ({ planned: true }),
      apply: (planned) => planned,
    }),
  },
});

test("a CLI whose oauth env declares no variable declares no --server, and its writes need none", async () => {
  const env = { XDG_CONFIG_HOME: await scratch(), [TOKEN_ENV]: "pat-1" };
  expect((await onePlaceCli.run(["change"], { env })).data).toEqual({ planned: true });
  for (const command of [["change"], ["auth", "status"]]) {
    expect((await onePlaceCli.run([...command, "--help"])).stdout).not.toContain("--server");
    const schema = (await onePlaceCli.run([...command, "--schema"])).data;
    expect(JSON.stringify(schema)).not.toContain("SERVER_");
    expect(schema).not.toHaveProperty("input.properties.server");
  }
});

test.each(["prod", "id.example.com", "http://id.example.com", "https://id.example.com:8443"])(
  "--server %s is not https://id.example.com",
  async (named) => {
    const run = await runIn();
    expect((await run(["change", "--server", named])).error?.code).toBe("SERVER_MISMATCH");
  },
);
