import { stat } from "node:fs/promises";

import { cli, fakeClock, scratch } from "./fixture.ts";
import { fakeProvider, type ProviderOptions } from "./provider.ts";

export const LOGIN = ["auth", "login"];
const MODE_BITS = 0o777;

export const modeOf = async (path: string): Promise<number> => (await stat(path)).mode & MODE_BITS;

/** A scratch store, a fake clock (`time`, fakeClock's unless given) and a fake provider on that clock. */
export const setUp = async ({
  time = fakeClock(),
  ...options
}: ProviderOptions & { readonly time?: ReturnType<typeof fakeClock> } = {}) => {
  const home = await scratch();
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
