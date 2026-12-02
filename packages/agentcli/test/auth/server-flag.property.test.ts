import * as fc from "fast-check";
import { expect, test } from "vitest";

import { cli, PROD, scratch, SERVER_ENV } from "./fixture.ts";

const RUNS = 300;

const ORIGINS = [
  PROD,
  "https://id.staging.example.com",
  "https://id.example.com:8443",
  "http://127.0.0.1:8080",
];

const spelled = (origin: string): fc.Arbitrary<string> =>
  fc.constantFrom(origin, `${origin}/`, origin.toUpperCase(), `${origin}/path?q=1`);

const environment = fc.option(fc.constantFrom(...ORIGINS), { nil: undefined });

const serverFlag = fc.option(
  fc.oneof(fc.constantFrom(...ORIGINS).chain(spelled), fc.string({ maxLength: 30 })),
  { nil: undefined },
);

const COMMANDS = [["auth", "status"], ["change"], ["token"]] as const;

const actedOn = (r: Awaited<ReturnType<typeof cli.run>>): string | undefined => {
  if (r.error?.code === "AUTH_REQUIRED")
    return /Not signed in to (\S+)\.$/.exec(r.error.message)?.[1];
  const data: unknown = r.data;
  return typeof data === "object" &&
    data !== null &&
    "server" in data &&
    typeof data.server === "string"
    ? data.server
    : undefined;
};

test("for every environment and --server, a call acts on the Server the environment picks, or fails SERVER_* before acting", async () => {
  const home = await scratch();
  await fc.assert(
    fc.asyncProperty(
      environment,
      serverFlag,
      fc.constantFrom(...COMMANDS),
      async (picking, named, command) => {
        const picked = new URL(picking ?? PROD).origin;
        const r = await cli.run([...command, ...(named === undefined ? [] : ["--server", named])], {
          env: {
            XDG_CONFIG_HOME: home,
            ...(picking === undefined ? {} : { [SERVER_ENV]: picking }),
          },
        });
        if (named === "") {
          expect(r.error?.code).toBe("INVALID_INPUT");
          return;
        }
        if (r.error?.code === "SERVER_REQUIRED" || r.error?.code === "SERVER_MISMATCH") {
          expect(r.error.message).toContain(picked);
          expect(named === picked).toBe(false);
          return;
        }
        expect(actedOn(r)).toBe(picked);
        if (named !== undefined) expect(new URL(named).origin).toBe(picked);
        if (command[0] === "change") expect(named).toBeDefined();
      },
    ),
    { numRuns: RUNS },
  );
});
