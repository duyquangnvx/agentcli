import * as fc from "fast-check";
import { expect, test } from "vitest";

import { cli, PROD, scratch, SERVER_ENV, TOKEN_ENV } from "./fixture.ts";
import { namedCli, type ServerName, SERVERS } from "./named-cli.ts";

const RUNS = 300;

const ORIGINS = [
  PROD,
  "https://id.staging.example.com",
  "https://id.example.com:8443",
  "http://127.0.0.1:8080",
];

interface Named {
  readonly value: string;
  readonly origin?: string | undefined;
}

const spelled = (origin: string): fc.Arbitrary<Named> =>
  fc
    .constantFrom(origin, `${origin}/`, origin.toUpperCase(), `${origin}/path?q=1`)
    .map((value) => ({ value, origin }));

const NOT_A_SERVER_URL = fc.string({ maxLength: 30 }).filter((value) => !URL.canParse(value));

const environment = fc.option(fc.constantFrom(...ORIGINS), { nil: undefined });

const serverFlag = fc.option(
  fc.oneof(
    fc.constantFrom(...ORIGINS).chain(spelled),
    NOT_A_SERVER_URL.map((value): Named => ({ value })),
  ),
  { nil: undefined },
);

const COMMANDS = [["auth", "status"], ["change"], ["token"]] as const;

const SERVER_ERRORS = ["SERVER_REQUIRED", "SERVER_MISMATCH"];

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

test("for every environment and --server, a call acts on the Server the environment picks when --server restates its origin, and fails SERVER_* before acting otherwise", async () => {
  const home = await scratch();
  await fc.assert(
    fc.asyncProperty(
      environment,
      serverFlag,
      fc.constantFrom(...COMMANDS),
      async (picking, named, command) => {
        const picked = picking ?? PROD;
        const r = await cli.run(
          [...command, ...(named === undefined ? [] : ["--server", named.value])],
          {
            env: {
              XDG_CONFIG_HOME: home,
              ...(picking === undefined ? {} : { [SERVER_ENV]: picking }),
            },
          },
        );
        if (named?.value === "") {
          expect(r.error?.code).toBe("INVALID_INPUT");
          return;
        }
        if (named === undefined && command[0] === "change") {
          expect(r.error?.code).toBe("SERVER_REQUIRED");
          expect(r.error?.message).toContain(picked);
          return;
        }
        if (named !== undefined && named.origin !== picked) {
          expect(r.error?.code).toBe("SERVER_MISMATCH");
          expect(r.error?.message).toContain(picked);
          return;
        }
        expect(SERVER_ERRORS).not.toContain(r.error?.code);
        expect(actedOn(r)).toBe(picked);
      },
    ),
    { numRuns: RUNS },
  );
});

const NAMES = Object.keys(SERVERS) as ServerName[];

const anyCase = (name: string): fc.Arbitrary<string> =>
  fc
    .array(fc.boolean(), { minLength: name.length, maxLength: name.length })
    .map((upper) =>
      upper.map((up, i) => (up ? name.charAt(i).toUpperCase() : name.charAt(i))).join(""),
    );

const SPACES = fc.constantFrom(" ", "\t", "  ");

const notTheName = (name: ServerName): fc.Arbitrary<string> =>
  fc.oneof(
    fc.tuple(SPACES, anyCase(name)).map(([space, value]) => `${space}${value}`),
    fc.tuple(anyCase(name), SPACES).map(([value, space]) => `${value}${space}`),
    anyCase(name).map((value) => value.slice(1)),
    fc.constantFrom(...NAMES.filter((other) => other !== name)).chain(anyCase),
    NOT_A_SERVER_URL.filter(
      (value) => value !== "" && !NAMES.some((any) => any === value.toLowerCase()),
    ),
  );

const named = namedCli((env) => env[SERVER_ENV]);

test("on a CLI with serverName, --server restates the picked Server by any case of its name, and fails SERVER_MISMATCH on any value differing other than by case", async () => {
  const home = await scratch();
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(...NAMES).chain((name) =>
        fc.record({
          name: fc.constant(name),
          flag: fc.oneof(
            anyCase(name).map((value) => ({ value, restates: true })),
            notTheName(name).map((value) => ({ value, restates: false })),
          ),
        }),
      ),
      async ({ name, flag }) => {
        const r = await named.run(["change", "--server", flag.value], {
          env: { XDG_CONFIG_HOME: home, [SERVER_ENV]: name, [TOKEN_ENV]: "pat-1" },
        });
        if (flag.restates) {
          expect(r.data).toEqual({ planned: true });
          return;
        }
        expect(r.error?.code).toBe("SERVER_MISMATCH");
        expect(r.error?.message).toContain(`${name} (${SERVERS[name]})`);
      },
    ),
    { numRuns: RUNS },
  );
});
