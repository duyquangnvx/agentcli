import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { type Clock, DEFAULT_WAIT_S } from "../../src/index.ts";
import {
  authDir,
  cli,
  EPOCH_MS,
  fakeClock,
  noServer,
  scratch,
  storeTokens,
  TOKEN_ENV,
} from "./fixture.ts";
import {
  accessTokenOf,
  DEVICE_ENDPOINT,
  DEVICE_GRANT,
  deviceCodeOf,
  fakeProvider,
  type ProviderOptions,
  refreshTokenOf,
  TOKEN_ENDPOINT,
  userCodeOf,
  VERIFICATION_URI,
} from "./provider.ts";

const LOGIN = ["auth", "login"];
const MODE_BITS = 0o777;

const modeOf = async (path: string): Promise<number> => (await stat(path)).mode & MODE_BITS;

/** A scratch store, a fake clock and a fake provider on that clock. */
const setUp = async (options: ProviderOptions = {}) => {
  const home = await scratch();
  const time = fakeClock();
  const provider = fakeProvider(time.clock, options);
  const run = (extra: { signal?: AbortSignal; env?: Record<string, string> } = {}) =>
    cli.run(LOGIN, {
      env: { XDG_CONFIG_HOME: home, ...extra.env },
      fetch: provider.fetch,
      clock: time.clock,
      ...(extra.signal ? { signal: extra.signal } : {}),
    });
  return { home, time, provider, run };
};

test("the first login returns pending with the codes and next naming the same call, and no device code anywhere", async () => {
  const { provider, run } = await setUp();
  const r = await run();
  expect(r.exitCode).toBe(0);
  expect(r.data).toEqual({
    state: "pending",
    userCode: userCodeOf(1),
    verificationUri: VERIFICATION_URI,
    expiresAt: new Date(EPOCH_MS + 900_000).toISOString(),
  });
  expect(r.next).toEqual({ command: "acme auth login" });
  expect(r.stdout + r.stderr).not.toContain(deviceCodeOf(1));
  expect(provider.requests).toEqual([
    {
      url: DEVICE_ENDPOINT,
      method: "POST",
      body: { client_id: "acme-cli", scope: "read write" },
      at: EPOCH_MS,
    },
  ]);
});

test("verificationUriComplete appears when the server sends it, and is absent otherwise", async () => {
  const withIt = await (await setUp({ complete: true })).run();
  expect(withIt.data).toMatchObject({ verificationUriComplete: `${VERIFICATION_URI}?code=1` });
  const without = await (await setUp()).run();
  expect(without.data).not.toHaveProperty("verificationUriComplete");
});

test("a second login after the Operator approves returns signed-in and stores the Token Set at 0600 in a 0700 folder", async () => {
  const { home, provider, run } = await setUp();
  await run();
  provider.approve();
  const r = await run();
  expect(r.exitCode).toBe(0);
  expect(r.data).toEqual({ state: "signed-in" });
  expect(r.next).toBeUndefined();
  expect(provider.polls().map((p) => p.body)).toEqual([
    { grant_type: DEVICE_GRANT, device_code: deviceCodeOf(1), client_id: "acme-cli" },
  ]);
  expect(JSON.parse(await readFile(join(authDir(home), "tokens.json"), "utf8"))).toEqual({
    accessToken: accessTokenOf(1),
    refreshToken: refreshTokenOf(1),
    expiresAt: EPOCH_MS + 5000 + 3_600_000,
    issuedAt: EPOCH_MS + 5000,
    id: expect.any(String),
    afterRejection: false,
  });
  expect(await modeOf(join(authDir(home), "tokens.json"))).toBe(0o600);
  expect(await modeOf(authDir(home))).toBe(0o700);
  expect(await readdir(authDir(home))).toEqual(["tokens.json"]);
  expect((await cli.run(["token"], { env: { XDG_CONFIG_HOME: home } })).data).toEqual({
    token: accessTokenOf(1),
  });
});

test("a login that planned start returns the flow another call stored since its plan, without polling", async () => {
  const { home, time, provider, run } = await setUp();
  await run();
  time.pass(900_000);
  const other = {
    deviceCode: "secret-other-device-code",
    userCode: "OTHER-1",
    verificationUri: VERIFICATION_URI,
    expiresAt: time.clock.now() + 900_000,
    interval: 5,
  };
  let landed = false;
  // login's first clock read is plan judging the expired flow; another call's fresh flow lands right after it.
  const clock: Clock = {
    now: () => {
      if (!landed && new Error().stack?.includes("/src/auth/login.ts")) {
        landed = true;
        writeFileSync(join(authDir(home), "device.json"), JSON.stringify(other));
      }
      return time.clock.now();
    },
    sleep: time.clock.sleep,
  };
  const r = await cli.run(LOGIN, { env: { XDG_CONFIG_HOME: home }, fetch: provider.fetch, clock });
  expect(r.data).toMatchObject({ state: "pending", userCode: "OTHER-1" });
  expect(provider.polls()).toEqual([]);
  expect(provider.deviceRequests()).toHaveLength(1);
});

/** A promise to await and the function that settles it. */
const gate = () => {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
};

const deltas = (times: readonly number[], from: number): number[] =>
  times.map((at, i) => at - (i === 0 ? from : (times[i - 1] ?? from)));

test("a second login before approval returns pending with the same codes once DEFAULT_WAIT_S ends, exit 0", async () => {
  const { time, provider, run } = await setUp();
  const first = await run();
  const started = time.clock.now();
  const r = await run();
  expect(r.exitCode).toBe(0);
  expect(r.data).toEqual(first.data);
  expect(r.next).toEqual({ command: "acme auth login" });
  expect(time.clock.now() - started).toBe(DEFAULT_WAIT_S * 1000);
  expect(provider.polls()).toHaveLength(DEFAULT_WAIT_S / 5 - 1);
  expect(provider.deviceRequests()).toHaveLength(1);
});

/** A clock on `time` whose `nth` sleep cancels the call and then waits for the call's signal, so a sleep that ignores the signal never ends. */
const cancellingClock = (
  time: ReturnType<typeof fakeClock>,
  cancel: AbortController,
  nth: number,
) => {
  let sleeps = 0;
  const clock: Clock = {
    now: time.clock.now,
    sleep: (ms, signal) => {
      sleeps += 1;
      if (sleeps !== nth) return time.clock.sleep(ms, signal);
      const woken = new Promise<void>((resolve) => {
        signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      queueMicrotask(() => cancel.abort("SIGINT"));
      return woken;
    },
  };
  return clock;
};

test("a second login cancelled while it sleeps between polls returns pending with the same codes, exit 0, and sends no further poll", async () => {
  const { home, time, provider, run } = await setUp();
  const first = await run();
  const cancel = new AbortController();
  const r = await cli.run(LOGIN, {
    env: { XDG_CONFIG_HOME: home },
    fetch: provider.fetch,
    clock: cancellingClock(time, cancel, 3),
    signal: cancel.signal,
  });
  expect([r.exitCode, r.data, r.next]).toEqual([0, first.data, { command: "acme auth login" }]);
  expect(provider.polls()).toHaveLength(2);
});

test("a second login cancelled during a poll returns pending with the same codes, exit 0", async () => {
  const { home, time, provider, run } = await setUp();
  const first = await run();
  const cancel = new AbortController();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (provider.polls().length < 2) return provider.fetch(input, init);
    cancel.abort("SIGINT");
    throw init?.signal?.reason;
  };
  const r = await cli.run(LOGIN, {
    env: { XDG_CONFIG_HOME: home },
    fetch,
    clock: time.clock,
    signal: cancel.signal,
  });
  expect([r.exitCode, r.data, r.next]).toEqual([0, first.data, { command: "acme auth login" }]);
});

test.each(["slow_down", "authorization_pending", "access_denied", "expired_token"] as const)(
  "a cancel that arrives with a %s answer returns pending with the same codes, exit 0, and keeps the flow",
  async (answer) => {
    const { home, time, provider, run } = await setUp();
    const first = await run();
    provider.answerPolls(answer);
    const cancel = new AbortController();
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const response = await provider.fetch(input, init);
      cancel.abort("SIGINT");
      return response;
    };
    const r = await cli.run(LOGIN, {
      env: { XDG_CONFIG_HOME: home },
      fetch,
      clock: time.clock,
      signal: cancel.signal,
    });
    expect([r.exitCode, r.data, r.next]).toEqual([0, first.data, { command: "acme auth login" }]);
    expect(existsSync(join(authDir(home), "device.json"))).toBe(true);
    expect(provider.deviceRequests()).toHaveLength(1);
  },
);

test("a poll the provider does not answer ends at the flow's expiresAt, not ctx.fetch's deadline, and starts a new flow", async () => {
  const { home, time, provider, run } = await setUp({ expiresIn: 5.05 });
  await run();
  // A provider that never answers a poll, whose wait the fake clock sees as real time passing.
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (provider.deviceRequests().length > 1 || String(input) !== TOKEN_ENDPOINT) {
      return provider.fetch(input, init);
    }
    const sent = Date.now();
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        time.pass(Date.now() - sent);
        reject(init.signal?.reason);
      });
    });
  };
  const r = await cli.run(LOGIN, { env: { XDG_CONFIG_HOME: home }, fetch, clock: time.clock });
  expect(r.exitCode).toBe(0);
  expect(r.data).toMatchObject({ state: "pending", userCode: userCodeOf(2) });
}, 5000);

test("the wait ends at the flow's expiresAt when that comes first, starting a new flow", async () => {
  const { time, provider, run } = await setUp({ expiresIn: 30 });
  await run();
  const r = await run();
  expect(time.clock.now()).toBe(EPOCH_MS + 30_000);
  expect(provider.polls().map((p) => p.at - EPOCH_MS)).toEqual([
    5000, 10_000, 15_000, 20_000, 25_000,
  ]);
  expect(r.exitCode).toBe(0);
  expect(r.data).toEqual({
    state: "pending",
    userCode: userCodeOf(2),
    verificationUri: VERIFICATION_URI,
    expiresAt: new Date(EPOCH_MS + 60_000).toISOString(),
  });
  expect(provider.deviceRequests()).toHaveLength(2);
});

test("polls are interval apart when the server sends one", async () => {
  const { provider, run } = await setUp({ interval: 7, expiresIn: 70 });
  await run();
  await run();
  expect(
    new Set(
      deltas(
        provider.polls().map((p) => p.at),
        EPOCH_MS,
      ),
    ),
  ).toEqual(new Set([7000]));
});

test("polls are 5 s apart without interval, and 5 s further apart after each slow_down, also in the next call", async () => {
  const { home, time, provider, run } = await setUp();
  await run();
  provider.answerPolls("authorization_pending", "slow_down", "authorization_pending", "slow_down");
  await run();
  const second = deltas(
    provider.polls().map((p) => p.at),
    EPOCH_MS,
  );
  expect(second.slice(0, 5)).toEqual([5000, 5000, 10_000, 10_000, 15_000]);
  expect(new Set(second.slice(4))).toEqual(new Set([15_000]));
  expect(JSON.parse(await readFile(join(authDir(home), "device.json"), "utf8"))).toMatchObject({
    interval: 15,
  });

  const before = provider.polls().length;
  const started = time.clock.now();
  await run();
  const third = provider
    .polls()
    .slice(before)
    .map((p) => p.at);
  expect(new Set(deltas(third, started))).toEqual(new Set([15_000]));
});

test("two concurrent first logins request one device code and return the same codes", async () => {
  const { provider, run } = await setUp();
  const [a, b] = await Promise.all([run(), run()]);
  expect(provider.deviceRequests()).toHaveLength(1);
  expect(a.data).toEqual(b.data);
  expect(provider.polls()).toEqual([]);
});

test.each([
  ["invalid_grant with 400", {}, /^400 .*"error":"invalid_grant"/],
  [
    "slow_down with 200, as GitHub answers a redeemed code",
    { github: true },
    /^200 .*"error":"slow_down"/,
  ],
] as const)(
  "two concurrent second logins on one flow both return signed-in within one interval and store one set, though the later poll gets %s",
  async (_kind, options, laterAnswer) => {
    const { home, time, provider, run } = await setUp(options);
    await run();
    provider.approve();
    const answers: string[] = [];
    const firstDone = gate();
    // The later answer arrives once the first call has stored its set and ended, as a poll answered second does.
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const response = await provider.fetch(input, init);
      const later = answers.length > 0;
      answers.push(`${response.status} ${await response.clone().text()}`);
      if (later) await firstDone.opened;
      return response;
    };
    const start = time.clock.now();
    const clocks = [0, 1].map(() => fakeClock(start).clock);
    const runs = clocks.map((clock) =>
      cli.run(LOGIN, { env: { XDG_CONFIG_HOME: home }, fetch, clock }),
    );
    void Promise.race(runs).then(firstDone.open);
    const both = await Promise.all(runs);
    expect(both.map((r) => [r.exitCode, r.data])).toEqual([
      [0, { state: "signed-in" }],
      [0, { state: "signed-in" }],
    ]);
    expect(clocks.map((clock) => clock.now() - start)).toEqual([5000, 5000]);
    expect(answers).toEqual([
      expect.stringMatching(/^200 .*"access_token"/),
      expect.stringMatching(laterAnswer),
    ]);
    expect(provider.deviceRequests()).toHaveLength(1);
    expect(await readdir(authDir(home))).toEqual(["tokens.json"]);
    expect(JSON.parse(await readFile(join(authDir(home), "tokens.json"), "utf8"))).toMatchObject({
      accessToken: accessTokenOf(1),
    });
  },
);

test("access_denied fails LOGIN_DENIED and clears the flow, so the next login starts a new one", async () => {
  const { home, provider, run } = await setUp();
  await run();
  provider.answerPolls("access_denied");
  const r = await run();
  expect([r.exitCode, r.error?.code]).toEqual([1, "LOGIN_DENIED"]);
  expect(existsSync(join(authDir(home), "device.json"))).toBe(false);
  expect((await run()).data).toMatchObject({ state: "pending", userCode: userCodeOf(2) });
  expect(provider.deviceRequests()).toHaveLength(2);
});

test.each(["expired_token", "invalid_grant"] as const)(
  "%s starts a new flow and returns pending for it",
  async (answer) => {
    const { provider, run } = await setUp();
    await run();
    provider.answerPolls(answer);
    const r = await run();
    expect(r.exitCode).toBe(0);
    expect(r.data).toMatchObject({ state: "pending", userCode: userCodeOf(2) });
    expect(r.next).toEqual({ command: "acme auth login" });
  },
);

test("expired_token when device.json already holds a different flow returns pending for that flow", async () => {
  const { home, time, provider, run } = await setUp();
  await run();
  provider.answerPolls("expired_token");
  const other = {
    deviceCode: "secret-other-device-code",
    userCode: "OTHER-1",
    verificationUri: VERIFICATION_URI,
    expiresAt: EPOCH_MS + 900_000,
    interval: 5,
  };
  // Another login started a new flow while this one's poll was on its way.
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const response = await provider.fetch(input, init);
    await writeFile(join(authDir(home), "device.json"), JSON.stringify(other));
    return response;
  };
  const r = await cli.run(LOGIN, { env: { XDG_CONFIG_HOME: home }, fetch, clock: time.clock });
  expect(r.data).toMatchObject({ state: "pending", userCode: "OTHER-1" });
  expect(provider.deviceRequests()).toHaveLength(1);
});

test("with a Token Set stored, login and login --dry-run return signed-in and send no request", async () => {
  const home = await scratch();
  await storeTokens(home, { accessToken: "secret-stored", id: "set-1", afterRejection: false });
  const { fetch, requests } = noServer();
  const r = await cli.run(LOGIN, { env: { XDG_CONFIG_HOME: home }, fetch });
  expect([r.exitCode, r.data, r.next]).toEqual([0, { state: "signed-in" }, undefined]);
  const dry = await cli.run([...LOGIN, "--dry-run"], { env: { XDG_CONFIG_HOME: home }, fetch });
  expect(dry.data).toEqual({ step: "signed-in" });
  expect(requests).toEqual([]);
});

test("with tokenEnv set, login still signs in to the store", async () => {
  const { home, provider, run } = await setUp();
  const env = { [TOKEN_ENV]: "pat-1" };
  expect((await run({ env })).data).toMatchObject({ state: "pending" });
  provider.approve();
  expect((await run({ env })).data).toEqual({ state: "signed-in" });
  expect(existsSync(join(authDir(home), "tokens.json"))).toBe(true);
});

test("a token answer without expires_in or refresh_token is stored, and auth uses it", async () => {
  const { home, provider, run } = await setUp({ tokenExpiresIn: null, refreshToken: false });
  await run();
  provider.approve();
  await run();
  expect(JSON.parse(await readFile(join(authDir(home), "tokens.json"), "utf8"))).toEqual({
    accessToken: accessTokenOf(1),
    issuedAt: expect.any(Number),
    id: expect.any(String),
    afterRejection: false,
  });
  expect((await cli.run(["token"], { env: { XDG_CONFIG_HOME: home } })).data).toEqual({
    token: accessTokenOf(1),
  });
});

test("login --dry-run returns its plan, start, poll or start again once the flow expired, and sends no request", async () => {
  const { home, time, provider, run } = await setUp();
  const dry = () =>
    cli.run([...LOGIN, "--dry-run"], {
      env: { XDG_CONFIG_HOME: home },
      fetch: provider.fetch,
      clock: time.clock,
    });
  expect((await dry()).data).toEqual({ step: "start" });
  await run();
  const before = provider.requests.length;
  expect((await dry()).data).toEqual({ step: "poll" });
  time.pass(900_000);
  expect((await dry()).data).toEqual({ step: "start" });
  expect(provider.requests.length).toBe(before);
});

test.each([
  ["a non-JSON token answer", { status: 200, body: "<html>secret-body</html>" }],
  ["a token answer of the wrong shape", { status: 200, body: '{"access_token":"secret-body"}' }],
  ["a non-JSON error", { status: 400, body: "secret-body" }],
])("%s fails AUTH_PROVIDER_INVALID without any of its content on stderr", async (_kind, raw) => {
  const { home, provider, run } = await setUp();
  await run();
  provider.answerPolls(raw);
  const r = await run();
  expect([r.exitCode, r.error?.code]).toEqual([1, "AUTH_PROVIDER_INVALID"]);
  expect(r.error?.details).toBeUndefined();
  expect(r.stderr).not.toContain("secret-body");
  expect(existsSync(join(authDir(home), "tokens.json"))).toBe(false);
});

const errorBody = (error: string) =>
  JSON.stringify({ error, error_description: "secret-description" });

test("invalid_client from the device authorization endpoint fails AUTH_PROVIDER_INVALID with details.error", async () => {
  const { home, provider, run } = await setUp();
  provider.answerDevice({ status: 401, body: errorBody("invalid_client") });
  const r = await run();
  expect([r.exitCode, r.error?.code]).toEqual([1, "AUTH_PROVIDER_INVALID"]);
  expect(r.error?.details).toEqual({ error: "invalid_client" });
  expect(r.stderr).not.toContain("secret-description");
  expect(existsSync(join(authDir(home), "device.json"))).toBe(false);
});

test("an OAuth error with no rule from the token endpoint fails AUTH_PROVIDER_INVALID with details.error, and one with characters RFC 6749 does not allow carries none", async () => {
  const { provider, run } = await setUp();
  await run();
  provider.answerPolls({ status: 400, body: errorBody("invalid_scope") });
  expect((await run()).error).toMatchObject({
    code: "AUTH_PROVIDER_INVALID",
    details: { error: "invalid_scope" },
  });
  provider.answerPolls({ status: 400, body: errorBody('secret"quote') });
  const r = await run();
  expect(r.error?.code).toBe("AUTH_PROVIDER_INVALID");
  expect(r.error?.details).toBeUndefined();
  expect(r.stderr).not.toContain("secret");
});

test.each([
  [503, "UNAVAILABLE", 4],
  [500, "UNANSWERED", 1],
])(
  "a %i from the token endpoint fails %s, as ctx.fetch fails a POST, and keeps the flow",
  async (status, code, exit) => {
    const { home, provider, run } = await setUp();
    await run();
    provider.answerPolls({ status, body: "secret-body" });
    const r = await run();
    expect([r.exitCode, r.error?.code]).toEqual([exit, code]);
    expect(r.stderr).not.toContain("secret-body");
    expect(existsSync(join(authDir(home), "device.json"))).toBe(true);
    provider.approve();
    expect((await run()).data).toEqual({ state: "signed-in" });
  },
);

test("an approval that finds a Token Set already stored returns signed-in and keeps that set", async () => {
  const { home, time, provider, run } = await setUp();
  await run();
  provider.approve();
  const first = { accessToken: "secret-first", id: "set-1", afterRejection: false };
  // Another login stored its set while this one's approving poll was on its way.
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const response = await provider.fetch(input, init);
    await storeTokens(home, first);
    return response;
  };
  const r = await cli.run(LOGIN, { env: { XDG_CONFIG_HOME: home }, fetch, clock: time.clock });
  expect(r.data).toEqual({ state: "signed-in" });
  expect(JSON.parse(await readFile(join(authDir(home), "tokens.json"), "utf8"))).toEqual(first);
  expect(existsSync(join(authDir(home), "device.json"))).toBe(false);
});

test("login sets an auth/ folder that already existed as 0755 to 0700, and a lock left by a dead pid does not block it", async () => {
  const { home, run } = await setUp();
  await mkdir(authDir(home), { recursive: true, mode: 0o755 });
  await chmod(authDir(home), 0o755);
  const { pid } = spawnSync(process.execPath, ["-e", ""]);
  await writeFile(
    join(authDir(home), "lock"),
    JSON.stringify({ pid, takenAt: EPOCH_MS, id: "dead-holder" }),
  );
  const r = await run();
  expect(r.data).toMatchObject({ state: "pending" });
  expect(await modeOf(authDir(home))).toBe(0o700);
  expect(await modeOf(join(authDir(home), "device.json"))).toBe(0o600);
  expect(await readdir(authDir(home))).toEqual(["device.json"]);
});

test("a lock held by a live call fails login TOKEN_STORE_BUSY after LOCK_WAIT_MS, and the wait stops on cancel", async () => {
  const { home, time, provider, run } = await setUp();
  await mkdir(authDir(home), { recursive: true });
  await writeFile(
    join(authDir(home), "lock"),
    JSON.stringify({ pid: process.pid, takenAt: EPOCH_MS, id: "live-holder" }),
  );
  const started = time.clock.now();
  const r = await run();
  expect([r.exitCode, r.error?.code]).toEqual([4, "TOKEN_STORE_BUSY"]);
  expect(time.clock.now() - started).toBeGreaterThanOrEqual(45_000);
  expect(provider.requests).toEqual([]);

  const cancel = new AbortController();
  let sleeps = 0;
  const clock: Clock = {
    now: time.clock.now,
    sleep: async (ms, signal) => {
      sleeps += 1;
      cancel.abort("SIGINT");
      await time.clock.sleep(ms, signal);
    },
  };
  const cancelled = await cli.run(LOGIN, {
    env: { XDG_CONFIG_HOME: home },
    fetch: provider.fetch,
    clock,
    signal: cancel.signal,
  });
  expect(cancelled.error?.code).toBe("TOKEN_STORE_BUSY");
  expect(sleeps).toBe(1);
});

test("an approval that arrives as the call is cancelled is still stored", async () => {
  const { home, time, provider, run } = await setUp();
  await run();
  provider.approve();
  const cancel = new AbortController();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const response = await provider.fetch(input, init);
    cancel.abort("SIGINT");
    return response;
  };
  const r = await cli.run(LOGIN, {
    env: { XDG_CONFIG_HOME: home },
    fetch,
    clock: time.clock,
    signal: cancel.signal,
  });
  expect([r.exitCode, r.data]).toEqual([0, { state: "signed-in" }]);
  expect(existsSync(join(authDir(home), "tokens.json"))).toBe(true);
});

test("on a TTY, a pending login shows the code and URL and ends with waiting: <command>", async () => {
  const { home, time, provider } = await setUp();
  const r = await cli.run(LOGIN, {
    env: { XDG_CONFIG_HOME: home },
    fetch: provider.fetch,
    clock: time.clock,
    isTTY: true,
  });
  expect(r.stdout).toContain(userCodeOf(1));
  expect(r.stdout).toContain(VERIFICATION_URI);
  expect(r.stdout + r.stderr).not.toContain(deviceCodeOf(1));
  expect(r.stderr.trimEnd().split("\n").at(-1)).toBe("waiting: acme auth login");
});

test("two pollers that both get slow_down store both increases", async () => {
  const { home, time, provider, run } = await setUp();
  await run();
  provider.answerPolls("slow_down", "slow_down");
  const bothAnswered = gate();
  let answered = 0;
  // Both slow_down answers arrive before either call acts on its own.
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const response = await provider.fetch(input, init);
    if (String(input) === TOKEN_ENDPOINT && answered < 2) {
      answered += 1;
      if (answered === 2) bothAnswered.open();
      await bothAnswered.opened;
    }
    return response;
  };
  // Each call has a clock of its own, so one call's instant polling cannot run out the other's lock wait.
  const both = await Promise.all(
    [0, 1].map(() =>
      cli.run(LOGIN, {
        env: { XDG_CONFIG_HOME: home },
        fetch,
        clock: fakeClock(time.clock.now()).clock,
      }),
    ),
  );
  expect(both.map((r) => r.exitCode)).toEqual([0, 0]);
  expect(JSON.parse(await readFile(join(authDir(home), "device.json"), "utf8"))).toMatchObject({
    deviceCode: deviceCodeOf(1),
    interval: 15,
  });
});

const errorAnswer = (error: string) => ({ status: 401, body: JSON.stringify({ error }) });

test.each([
  ["the device code", deviceCodeOf(1)],
  ["an unregistered code", "made_up_error"],
])("an OAuth error that is %s carries no details.error", async (_kind, error) => {
  const { provider, run } = await setUp();
  await run();
  provider.answerPolls(errorAnswer(error));
  const r = await run();
  expect(r.error?.code).toBe("AUTH_PROVIDER_INVALID");
  expect(r.error?.details).toBeUndefined();
  expect(r.stdout + r.stderr).not.toContain(error);
});

test.each(["invalid_request", "unauthorized_client", "unsupported_grant_type"])(
  "the registered OAuth error %s fails AUTH_PROVIDER_INVALID with details.error",
  async (error) => {
    const { provider, run } = await setUp();
    provider.answerDevice(errorAnswer(error));
    expect((await run()).error).toMatchObject({
      code: "AUTH_PROVIDER_INVALID",
      details: { error },
    });
  },
);

test("a device answer whose expires_in is out of range fails AUTH_PROVIDER_INVALID and writes nothing", async () => {
  const { home, provider, run } = await setUp();
  provider.answerDevice({
    status: 200,
    body: '{"device_code":"secret-dc","user_code":"U-1","verification_uri":"https://id.example.com/a","expires_in":1e308}',
  });
  const r = await run();
  expect([r.exitCode, r.error?.code]).toEqual([1, "AUTH_PROVIDER_INVALID"]);
  expect(existsSync(join(authDir(home), "device.json"))).toBe(false);
  expect((await run()).data).toMatchObject({ state: "pending", userCode: userCodeOf(1) });
});

test.each([
  [
    "whose expires_in is out of range",
    '{"access_token":"secret-at","token_type":"Bearer","expires_in":1e308}',
  ],
  ["whose token_type is not Bearer", '{"access_token":"secret-at","token_type":"DPoP"}'],
  [
    "whose access token is not RFC 6750 token syntax",
    '{"access_token":"secret-at\\r\\nX-Evil: 1","token_type":"Bearer"}',
  ],
])("a token answer %s fails AUTH_PROVIDER_INVALID and stores nothing", async (_kind, body) => {
  const { home, provider, run } = await setUp();
  await run();
  provider.answerPolls({ status: 200, body });
  const r = await run();
  expect([r.exitCode, r.error?.code]).toEqual([1, "AUTH_PROVIDER_INVALID"]);
  expect(existsSync(join(authDir(home), "tokens.json"))).toBe(false);
  expect((await cli.run(["auth", "status"], { env: { XDG_CONFIG_HOME: home } })).data).toEqual({
    signedIn: false,
  });
});

test("a token_type of bearer in any case is accepted", async () => {
  const { home, provider, run } = await setUp();
  await run();
  provider.answerPolls({ status: 200, body: '{"access_token":"secret-at","token_type":"bEaReR"}' });
  expect((await run()).data).toEqual({ state: "signed-in" });
  expect(existsSync(join(authDir(home), "tokens.json"))).toBe(true);
});

test.each([
  ["verification_uri", "not a url"],
  ["verification_uri", "http://id.example.com/activate"],
  ["verification_uri", "javascript:alert(1)"],
  ["verification_uri_complete", "http://id.example.com/activate?code=1"],
])(
  "a device answer whose %s is %s fails AUTH_PROVIDER_INVALID and writes nothing",
  async (field, uri) => {
    const { home, provider, run } = await setUp();
    provider.answerDevice({
      status: 200,
      body: JSON.stringify({
        device_code: "secret-dc",
        user_code: "U-1",
        verification_uri: VERIFICATION_URI,
        expires_in: 900,
        [field]: uri,
      }),
    });
    const r = await run();
    expect([r.exitCode, r.error?.code]).toEqual([1, "AUTH_PROVIDER_INVALID"]);
    expect(existsSync(join(authDir(home), "device.json"))).toBe(false);
  },
);

test("a device.json whose verificationUri is not an https URL is a damaged store", async () => {
  const { home, run } = await setUp();
  await mkdir(authDir(home), { recursive: true });
  await writeFile(
    join(authDir(home), "device.json"),
    JSON.stringify({
      deviceCode: "secret-device-code-1",
      userCode: "USER-1",
      verificationUri: "http://id.example.com/activate",
      expiresAt: EPOCH_MS + 900_000,
      interval: 5,
    }),
  );
  const r = await run();
  expect([r.exitCode, r.error?.code]).toEqual([1, "TOKEN_STORE_UNREADABLE"]);
});

test("a symlink or a FIFO in place of the lock file is a damaged store, failing at once, and logout repairs it", async () => {
  for (const make of ["symlink", "fifo"] as const) {
    const { home, run, time } = await setUp();
    await mkdir(authDir(home), { recursive: true });
    const lock = join(authDir(home), "lock");
    if (make === "symlink") {
      const target = join(await scratch(), "elsewhere");
      writeFileSync(target, JSON.stringify({ pid: process.pid, takenAt: EPOCH_MS, id: "x" }));
      await symlink(target, lock);
    } else {
      expect(spawnSync("mkfifo", [lock]).status).toBe(0);
    }
    const started = time.clock.now();
    const r = await run();
    expect([r.exitCode, r.error?.code]).toEqual([1, "TOKEN_STORE_UNREADABLE"]);
    expect(time.clock.now()).toBe(started);
    const out = await cli.run(["auth", "logout"], {
      env: { XDG_CONFIG_HOME: home },
      clock: time.clock,
    });
    expect(out.exitCode).toBe(0);
    expect((await run()).data).toMatchObject({ state: "pending" });
  }
});
