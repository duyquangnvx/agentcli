import * as fc from "fast-check";
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";

import {
  type Clock,
  createCli,
  defineCommand,
  defineResource,
  type Resource,
} from "../src/index.ts";

const RUNS = 150;
const DISPOSE_GRACE_MS = 2000;
const MAX_RESOURCES = 6;
const MAX_DISPOSE_MS = 1500;

afterEach(() => {
  vi.useRealTimers();
});

const disposal = fc.oneof(
  fc.record({
    kind: fc.constant("waits" as const),
    ms: fc.integer({ min: 0, max: MAX_DISPOSE_MS }),
  }),
  fc.record({
    kind: fc.constant("blocks" as const),
    ms: fc.integer({ min: 0, max: MAX_DISPOSE_MS }),
  }),
);
type Disposal = typeof disposal extends fc.Arbitrary<infer T> ? T : never;

const graph = fc.integer({ min: 1, max: MAX_RESOURCES }).chain((count) =>
  fc.tuple(
    ...Array.from({ length: count }, (_, index) =>
      fc.record({
        uses: fc.subarray(Array.from({ length: index }, (_, used) => used)),
        disposal,
      }),
    ),
  ),
);

interface Times {
  readonly started: ReadonlyMap<number, number>;
  readonly ended: ReadonlyMap<number, number>;
}

test("for any uses DAG, a dispose starts only after every resource using it has ended, and none starts after the shared grace", async () => {
  await fc.assert(
    fc.asyncProperty(graph, async (nodes) => {
      vi.useFakeTimers({ now: 0 });
      let blocked = 0;
      const clock: Clock = {
        now: () => Date.now() + blocked,
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      };
      let times: Times = { started: new Map(), ended: new Map() };
      const dispose =
        (index: number, { kind, ms }: Disposal) =>
        () => {
          times = { ...times, started: new Map([...times.started, [index, clock.now()]]) };
          const end = () => {
            times = { ...times, ended: new Map([...times.ended, [index, clock.now()]]) };
          };
          if (kind === "blocks") {
            blocked += ms;
            end();
            return undefined;
          }
          return new Promise<void>((resolve) => setTimeout(resolve, ms)).then(end);
        };
      const resources = nodes.reduce<readonly Resource[]>(
        (made, { uses, disposal: how }, index) => [
          ...made,
          defineResource({
            uses: Object.fromEntries(
              uses.flatMap((used) => made.slice(used, used + 1).map((r) => [`r${used}`, r])),
            ),
            create: () => index,
            dispose: dispose(index, how),
          }),
        ],
        [],
      );
      const cli = createCli({
        name: "x",
        version: "1.0.0",
        commands: {
          go: defineCommand({
            description: "Go.",
            input: z.object({}),
            uses: Object.fromEntries(resources.map((resource, index) => [`r${index}`, resource])),
            examples: [{ input: {} }],
            run: () => null,
          }),
        },
      });
      let atEnd: Times = times;
      const call = cli.run(["go"], { clock }).then((result) => {
        atEnd = times;
        return result;
      });
      await vi.advanceTimersByTimeAsync(DISPOSE_GRACE_MS);
      const r = await call;
      expect(r.exitCode).toBe(0);
      for (const [index, startedAt] of times.started) {
        expect(startedAt).toBeLessThan(DISPOSE_GRACE_MS);
        const users = nodes.flatMap(({ uses }, user) => (uses.includes(index) ? [user] : []));
        for (const user of users) {
          expect(times.ended.get(user)).toBeLessThanOrEqual(startedAt);
        }
      }
      const notDisposed = r.stderr === "" ? [] : r.stderr.split("\n");
      expect(notDisposed).toHaveLength(nodes.length - atEnd.ended.size);
      vi.useRealTimers();
    }),
    { numRuns: RUNS },
  );
});
