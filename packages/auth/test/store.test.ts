import { expect, test } from "vitest";
import { cli, scratch, storeTokens } from "./fixture.ts";

const SECRET = "secret-access-token";

test("a stored Token Set is read by auth, and ctx.auth.token() returns its access token", async () => {
  const home = await scratch();
  await storeTokens(home, {
    accessToken: SECRET,
    refreshToken: "secret-refresh",
    expiresAt: 4_000_000_000_000,
    afterRejection: false,
  });
  expect((await cli.run(["api"], { env: { XDG_CONFIG_HOME: home } })).data).toEqual({
    token: SECRET,
  });
});

test("a Token Set without expiresAt is used", async () => {
  const home = await scratch();
  await storeTokens(home, { accessToken: SECRET, afterRejection: false });
  expect((await cli.run(["api"], { env: { XDG_CONFIG_HOME: home } })).data).toEqual({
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
    const r = await cli.run(["api"], { env: { XDG_CONFIG_HOME: home } });
    expect([r.exitCode, r.error?.code]).toEqual([1, "TOKEN_STORE_UNREADABLE"]);
    expect(r.error?.hint).toContain("Run: acme auth logout");
    expect(r.stderr).not.toContain(SECRET);
    expect(r.stderr).not.toContain("accessToken");
  },
);
