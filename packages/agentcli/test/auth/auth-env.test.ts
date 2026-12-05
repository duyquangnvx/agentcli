import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";

import {
  authDir,
  cli,
  plans,
  PROD,
  scratch,
  SERVER_ENV,
  storeTokens,
  TOKEN_ENV,
} from "./fixture.ts";

test("with tokenEnv set, ctx.auth.token() returns it, also when it is set only in the env file", async () => {
  const home = await scratch();
  const fromEnv = await cli.run(["token"], {
    env: { XDG_CONFIG_HOME: home, [TOKEN_ENV]: "pat-1" },
  });
  expect(fromEnv.data).toEqual({ token: "pat-1" });

  const envFile = join(home, "env");
  await writeFile(envFile, `${TOKEN_ENV}=pat-2\n`);
  const fromFile = await cli.run(["token"], { env: { XDG_CONFIG_HOME: home }, envFile });
  expect(fromFile.data).toEqual({ token: "pat-2" });
});

test("under cli.run with no HOME, a token from tokenEnv still works, as it needs no token store", async () => {
  const r = await cli.run(["token"], { env: { [TOKEN_ENV]: "pat-1" } });
  expect(r.data).toEqual({ token: "pat-1" });
});

test.each([["token"], ["auth", "status"], ["auth", "logout"]])(
  "under cli.run with no HOME, %s, which opens the token store, fails INTERNAL saying to pass HOME",
  async (...argv) => {
    const r = await cli.run(argv, { env: {} });
    expect(r.error?.code).toBe("INTERNAL");
    expect(r.error?.message).toMatch(/HOME/);
  },
);

test("signed out, a command using auth fails AUTH_REQUIRED, exit 5, before plan, with a hint running login by its real path", async () => {
  const home = await scratch();
  const r = await cli.run(["change", "--server", PROD], { env: { XDG_CONFIG_HOME: home } });
  expect([r.exitCode, r.error?.code]).toEqual([5, "AUTH_REQUIRED"]);
  expect(r.error?.hint).toContain("Run: acme auth login");
  expect(plans).toEqual([]);
});

test("ctx.auth.rejected() with tokenEnv set gives AUTH_REQUIRED naming the variable, and the store is untouched", async () => {
  const home = await scratch();
  await mkdir(authDir(home), { recursive: true });
  const stored = JSON.stringify({ accessToken: "stored-1", id: "set-1", afterRejection: false });
  await writeFile(join(authDir(home), "tokens.json"), stored);
  const r = await cli.run(["token", "--reject"], {
    env: { XDG_CONFIG_HOME: home, [TOKEN_ENV]: "pat-1" },
  });
  expect([r.exitCode, r.error?.code]).toEqual([5, "AUTH_REQUIRED"]);
  expect(r.error?.hint).toContain(TOKEN_ENV);
  expect(r.error?.hint).not.toContain("acme auth login");
  expect(r.error?.message).toContain("https://id.example.com");
  expect(await readFile(join(authDir(home), "tokens.json"), "utf8")).toBe(stored);
});

test("--schema lists tokenEnv and auth's Error Codes, each with its Exit Class, on each command using auth", async () => {
  for (const command of ["api", "change"]) {
    const schema = (await cli.run([command, "--schema"])).data;
    expect(schema).toMatchObject({
      env: { properties: { [TOKEN_ENV]: { type: "string" } } },
      errors: {
        AUTH_REQUIRED: { exitCode: 5 },
        TOKEN_REJECTED: { exitCode: 4 },
        TOKEN_STORE_UNREADABLE: { exitCode: 1 },
        TOKEN_STORE_BUSY: { exitCode: 4 },
        AUTH_PROVIDER_INVALID: { exitCode: 1 },
      },
    });
    expect(schema).toMatchObject({ env: { required: [] } });
  }
});

test("login, logout, status and each command using auth declare HOME and XDG_CONFIG_HOME as optional variables", async () => {
  for (const command of [["auth", "login"], ["auth", "logout"], ["auth", "status"], ["token"]]) {
    const schema = (await cli.run([...command, "--schema"])).data;
    expect(schema).toMatchObject({
      env: {
        properties: { HOME: { type: "string" }, XDG_CONFIG_HOME: { type: "string" } },
        required: [],
      },
    });
  }
});

test("with tokenEnv set, auth ignores the store, also a damaged one", async () => {
  const home = await scratch();
  await storeTokens(home, "{ not json");
  const r = await cli.run(["token"], { env: { XDG_CONFIG_HOME: home, [TOKEN_ENV]: "pat-1" } });
  expect(r.data).toEqual({ token: "pat-1" });
});

test("the store follows HOME when XDG_CONFIG_HOME is unset", async () => {
  const home = await scratch();
  await storeTokens(join(home, ".config"), {
    accessToken: "stored-1",
    id: "set-1",
    afterRejection: false,
  });
  expect((await cli.run(["token"], { env: { HOME: home } })).data).toEqual({ token: "stored-1" });
  expect(
    (await cli.run(["token"], { env: { HOME: home, XDG_CONFIG_HOME: join(home, "elsewhere") } }))
      .error?.code,
  ).toBe("AUTH_REQUIRED");
});

test("an empty tokenEnv in the environment falls through to the env file, and with both empty to the store", async () => {
  const home = await scratch();
  const envFile = join(home, "env");
  await writeFile(envFile, `${TOKEN_ENV}=pat-file\n`);
  const fromFile = await cli.run(["token"], {
    env: { XDG_CONFIG_HOME: home, [TOKEN_ENV]: "" },
    envFile,
  });
  expect(fromFile.data).toEqual({ token: "pat-file" });

  await writeFile(envFile, `${TOKEN_ENV}=\n`);
  await storeTokens(home, { accessToken: "stored-1", id: "set-1", afterRejection: false });
  const fromStore = await cli.run(["token"], {
    env: { XDG_CONFIG_HOME: home, [TOKEN_ENV]: "" },
    envFile,
  });
  expect(fromStore.data).toEqual({ token: "stored-1" });
});

const STAGING = "https://id.staging.example.com";

test("with the server set in the environment, a token only in the env file is ignored, and AUTH_REQUIRED says why", async () => {
  const home = await scratch();
  const envFile = join(home, "env");
  await writeFile(envFile, `${TOKEN_ENV}=pat-file\n`);
  const r = await cli.run(["token"], {
    env: { XDG_CONFIG_HOME: home, [SERVER_ENV]: STAGING },
    envFile,
  });
  expect([r.exitCode, r.error?.code]).toEqual([5, "AUTH_REQUIRED"]);
  expect(r.error?.hint).toBe(
    `${TOKEN_ENV} in ${envFile} was ignored because ${SERVER_ENV} is set in the environment; set ${TOKEN_ENV} in the environment too, or sign in. Run: acme auth login`,
  );
});

test("a token in the env file is still used when the environment sets the server to the env file's value", async () => {
  const home = await scratch();
  const envFile = join(home, "env");
  await writeFile(envFile, `${SERVER_ENV}=${STAGING}\n${TOKEN_ENV}=pat-file\n`);
  const r = await cli.run(["token"], {
    env: { XDG_CONFIG_HOME: home, [SERVER_ENV]: STAGING },
    envFile,
  });
  expect(r.data).toEqual({ token: "pat-file" });
});

test("a token set in the environment is used with the server from the env file", async () => {
  const home = await scratch();
  const envFile = join(home, "env");
  await writeFile(envFile, `${SERVER_ENV}=${STAGING}\n`);
  const r = await cli.run(["token"], {
    env: { XDG_CONFIG_HOME: home, [TOKEN_ENV]: "pat-shell" },
    envFile,
  });
  expect(r.data).toEqual({ token: "pat-shell" });
});

test("status reports on the store when the env file's token is ignored for the environment's server", async () => {
  const home = await scratch();
  const envFile = join(home, "env");
  await writeFile(envFile, `${TOKEN_ENV}=pat-file\n`);
  const r = await cli.run(["auth", "status"], {
    env: { XDG_CONFIG_HOME: home, [SERVER_ENV]: STAGING },
    envFile,
  });
  expect(r.data).toEqual({ signedIn: false, server: STAGING });
});

test("with the env file's token ignored, auth uses the store of the server the environment picks", async () => {
  const home = await scratch();
  const envFile = join(home, "env");
  await writeFile(envFile, `${TOKEN_ENV}=pat-file\n`);
  await storeTokens(home, { accessToken: "stored-1", id: "set-1", afterRejection: false });
  const run = (argv: readonly string[]) =>
    cli.run(argv, { env: { XDG_CONFIG_HOME: home, [SERVER_ENV]: PROD }, envFile });
  expect((await run(["token"])).data).toEqual({ token: "stored-1" });
  expect((await run(["auth", "status"])).data).toMatchObject({
    signedIn: true,
    server: PROD,
    source: "store",
  });
});
