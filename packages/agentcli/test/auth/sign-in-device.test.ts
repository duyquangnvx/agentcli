import { expect, test } from "vitest";

import { deviceSignIn } from "../../src/auth/sign-in-device.ts";
import { type SignInCall, signInStore } from "../../src/auth/sign-in-finish.ts";
import { CliError } from "../../src/index.ts";
import { CLI_NAME, EPOCH_MS, fakeClock, prodServer, prodStore, scratch } from "./fixture.ts";
import { accessTokenOf, fakeProvider, userCodeOf, VERIFICATION_URI } from "./provider.ts";

const signingIn = async () => {
  const home = await scratch();
  const time = fakeClock();
  const provider = fakeProvider(time.clock);
  const server = prodServer(home);
  const call: SignInCall<unknown, unknown> = {
    clock: time.clock,
    signal: new AbortController().signal,
    log: () => undefined,
    fetch: (input, init) => provider.fetch(input, init),
    fail: (code, message, options) => new CliError(code, message, options),
    server,
  };
  const signIn = () =>
    deviceSignIn(
      call,
      server.grant,
      signInStore(call, () => `${CLI_NAME} auth logout`),
    );
  return { home, provider, signIn };
};

test("a first sign-in plans start, and settles pending with the code the Operator enters", async () => {
  const { signIn } = await signingIn();
  expect(await signIn().planned()).toBe("start");
  expect(await signIn().settle("start")).toEqual({
    kind: "pending",
    prompt: {
      userCode: userCodeOf(1),
      verificationUri: VERIFICATION_URI,
      expiresAt: new Date(EPOCH_MS + 900_000).toISOString(),
    },
  });
  expect(await signIn().planned()).toBe("poll");
});

test("once the Operator approves, the next sign-in polls, stores the Token Set and settles signed in", async () => {
  const { home, provider, signIn } = await signingIn();
  await signIn().settle("start");
  provider.approve();
  expect(await signIn().settle("poll")).toEqual({ kind: "signed-in" });
  expect((await prodStore(home).tokens())?.accessToken).toBe(accessTokenOf(1));
  expect(await signIn().planned()).toBe("signed-in");
});

test("a denied sign-in fails LOGIN_DENIED and leaves no pending flow", async () => {
  const { provider, signIn } = await signingIn();
  await signIn().settle("start");
  provider.answerPolls("access_denied");
  await expect(signIn().settle("poll")).rejects.toMatchObject({ code: "LOGIN_DENIED" });
  expect(await signIn().planned()).toBe("start");
});
