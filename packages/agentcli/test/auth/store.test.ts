import { mkdir, readdir, symlink } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";

import { authDir, cli, noServer, scratch, storeTokens } from "./fixture.ts";

const SECRET = "secret-access-token";

test("a stored Token Set is read by auth, and ctx.auth.token() returns its access token", async () => {
  const home = await scratch();
  await storeTokens(home, {
    accessToken: SECRET,
    refreshToken: "secret-refresh",
    expiresAt: 4_000_000_000_000,
    id: "set-1",
    afterRejection: false,
  });
  expect((await cli.run(["token"], { env: { XDG_CONFIG_HOME: home } })).data).toEqual({
    token: SECRET,
  });
});

test("a Token Set without expiresAt is used", async () => {
  const home = await scratch();
  await storeTokens(home, { accessToken: SECRET, id: "set-1", afterRejection: false });
  expect((await cli.run(["token"], { env: { XDG_CONFIG_HOME: home } })).data).toEqual({
    token: SECRET,
  });
});

test.each([
  ["not JSON", `{"accessToken":"${SECRET}"`],
  ["JSON of the wrong shape", JSON.stringify({ accessToken: SECRET, refreshToken: 7 })],
])(
  "a tokens.json that is %s fails TOKEN_STORE_UNREADABLE with a hint running logout, and none of its content on stderr",
  async (_kind, contents) => {
    const home = await scratch();
    await storeTokens(home, contents);
    const r = await cli.run(["token"], { env: { XDG_CONFIG_HOME: home } });
    expect([r.exitCode, r.error?.code]).toEqual([1, "TOKEN_STORE_UNREADABLE"]);
    expect(r.error?.hint).toContain("Run: acme auth logout");
    expect(r.stderr).not.toContain(SECRET);
    expect(r.stderr).not.toContain("accessToken");
  },
);

test.each(["token", "auth status"])(
  "a stored expiresAt outside the range of a Date fails %s with TOKEN_STORE_UNREADABLE and a hint running logout",
  async (command) => {
    const home = await scratch();
    await storeTokens(home, {
      accessToken: SECRET,
      expiresAt: 8_700_000_000_000_000,
      id: "set-1",
      afterRejection: false,
    });
    const r = await cli.run(command.split(" "), { env: { XDG_CONFIG_HOME: home } });
    expect([r.exitCode, r.error?.code]).toEqual([1, "TOKEN_STORE_UNREADABLE"]);
    expect(r.error?.hint).toContain("Run: acme auth logout");
  },
);

test.each([
  ["auth/", (dir: string) => join(dir, "..")],
  ["server folder in auth/", (dir: string) => dir],
])(
  "a symlink in place of the %s fails token, auth status and auth login with TOKEN_STORE_UNREADABLE, without reading or writing through it",
  async (_, linked) => {
    for (const command of ["token", "auth status", "auth login"]) {
      const home = await scratch();
      const elsewhere = join(home, "elsewhere");
      await storeTokens(elsewhere, { accessToken: SECRET, id: "set-1", afterRejection: false });
      const before = await readdir(authDir(elsewhere));
      await mkdir(join(linked(authDir(home)), ".."), { recursive: true });
      await symlink(linked(authDir(elsewhere)), linked(authDir(home)));
      const r = await cli.run(command.split(" "), {
        env: { XDG_CONFIG_HOME: home },
        fetch: noServer().fetch,
      });
      expect([command, r.exitCode, r.error?.code]).toEqual([command, 1, "TOKEN_STORE_UNREADABLE"]);
      expect(r.stderr).not.toContain(SECRET);
      expect(await readdir(authDir(elsewhere))).toEqual(before);
    }
  },
);
