import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";

import { DEFAULT_WAIT_S } from "../../src/index.ts";
import { urlOf } from "../fetch-input.ts";
import { authDir, cli, EPOCH_MS, PROD } from "./fixture.ts";
import { LOGIN, setUp } from "./login-fixture.ts";
import { TOKEN_ENDPOINT, userCodeOf, VERIFICATION_URI } from "./provider.ts";

const POLLING_THROUGH_THE_WAIT_TEST_MS = 15_000;
const SHORTER_THAN_FETCH_DEADLINE_TEST_MS = 5000;

const deltas = (times: readonly number[], from: number): number[] =>
  times.map((at, i) => at - (i === 0 ? from : (times[i - 1] ?? from)));

test(
  "a second login before approval returns pending with the same codes once DEFAULT_WAIT_S ends, exit 0",
  async () => {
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
  },
  POLLING_THROUGH_THE_WAIT_TEST_MS,
);

test(
  "a poll the provider does not answer ends at the flow's expiresAt, not ctx.fetch's deadline, and starts a new flow",
  async () => {
    const { home, time, provider, run } = await setUp({ expiresIn: 5.05 });
    await run();
    const neverAnsweringPolls: typeof globalThis.fetch = async (input, init) => {
      if (provider.deviceRequests().length > 1 || urlOf(input) !== TOKEN_ENDPOINT) {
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
    const r = await cli.run(LOGIN, {
      env: { XDG_CONFIG_HOME: home },
      fetch: neverAnsweringPolls,
      clock: time.clock,
    });
    expect(r.exitCode).toBe(0);
    expect(r.data).toMatchObject({ state: "pending", userCode: userCodeOf(2) });
  },
  SHORTER_THAN_FETCH_DEADLINE_TEST_MS,
);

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

    server: PROD,
    hint: expect.stringContaining("same environment"),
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
